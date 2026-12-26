import { rejectedLevels } from "./feedback.mts";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { ProtocolObject } from "../protocol/types.mts";
import type { ServiceConfig } from "./types.mts";
import bundled from "./catalog.snapshot.json" with { type: "json" };
import direct from "./catalog.direct.json" with { type: "json" };
import { atomic } from "./storage.mts";
import { discoverModels } from "./probe.mts";
import { readDeclaration } from "./inventory.mts";
import { overridesFor } from "./parameters.mts";
import { defaultEffortFor, resolveCapabilities } from "./capabilities.mts";
import { isModelId, normaliseBaseUrl } from "./validate.mts";
import { hasCredential } from "./public-fields.mts";
import {
  mergeDeclaration,
  normalize,
  overlay,
  providerFor,
  toFeed,
  URL,
  VERSION,
  type Declarations,
  type Metadata,
  type MetadataCatalog,
} from "./catalog-data.mts";

type Connection = Pick<ServiceConfig, "api" | "apiKey" | "baseUrl">;
interface Inventory {
  models: string[];
  details: Declarations;
  known: boolean;
  error: string | null;
}
interface CatalogOptions {
  profileDir: string;
  fetchMetadata?: () => Promise<typeof fetch>;
  fetchProvider?: (config: ServiceConfig) => Promise<typeof fetch>;
  onUpdate?: () => void;
  timeoutMs?: number;
}
type Discovered = Omit<
  NonNullable<Awaited<ReturnType<typeof discoverModels>>>,
  "details"
> | null;
const TTL = 6 * 60 * 60 * 1000;
const MAX_BYTES = 12 * 1024 * 1024;
const original = normalize(bundled.providers);
const current = normalize(direct.providers);
const offline = overlay(original, current);

function read(file: string) {
  try {
    if (fs.statSync(file).size > MAX_BYTES) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
function save(file: string, data: unknown) {
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_BYTES)
    throw new Error("模型目录过大");
  atomic(file, data);
}
function inventoryKey(c: Connection) {
  // A draft does not have a persisted service ID yet. Changing the account,
  // API or destination must still invalidate every private declaration.
  return createHash("sha256")
    .update(
      JSON.stringify([
        normaliseBaseUrl(c.baseUrl).replace(/\/+$/, ""),
        c.api,
        c.apiKey,
      ]),
    )
    .digest("hex");
}
function etag(value: unknown) {
  return typeof value === "string" && /^(?:W\/)?"[!#-~]{0,512}"$/.test(value)
    ? value
    : undefined;
}
async function download(response: Response) {
  if (!response.ok) throw new Error("模型资料刷新失败");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("模型目录为空");
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new Error("模型目录过大");
    }
    chunks.push(Buffer.from(value));
  }
  return normalize(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

export class ModelCatalog {
  file: string;
  metadata = offline;
  private updates: MetadataCatalog = {};
  private tag?: string;
  private modified = 0;
  updatedAt = 0;
  version = 0;
  error: string | null = null;
  lastAttempt = 0;
  inventories = new Map<string, Inventory>();
  refreshes = new Map<string, Promise<Discovered>>();
  pending: Promise<void> | null = null;
  profileDir: string;
  fetchMetadata: NonNullable<CatalogOptions["fetchMetadata"]>;
  fetchProvider: NonNullable<CatalogOptions["fetchProvider"]>;
  onUpdate: () => void;
  timeoutMs: number;
  constructor({
    profileDir,
    fetchMetadata = async () => globalThis.fetch,
    fetchProvider = async () => globalThis.fetch,
    onUpdate = () => {},
    timeoutMs = 12000,
  }: CatalogOptions) {
    this.profileDir = profileDir;
    this.fetchMetadata = fetchMetadata;
    this.fetchProvider = fetchProvider;
    this.onUpdate = onUpdate;
    this.timeoutMs = timeoutMs;
    this.file = path.join(profileDir, "model-metadata.json");
    const cached = read(this.file);
    if (cached?.version === VERSION || cached?.version === 2) {
      try {
        const saved = normalize(cached.providers);
        const timestamp = cached.updatedAt;
        if (
          !Number.isSafeInteger(timestamp) ||
          timestamp < 0 ||
          timestamp > Date.now()
        )
          return;
        if (
          cached.version === VERSION &&
          timestamp >= Date.parse(direct.retrievedAt)
        ) {
          this.updates = saved;
          this.updatedAt = timestamp;
          this.tag = etag(cached.etag);
          if (Number.isSafeInteger(cached.modified))
            this.modified = cached.modified;
        } else {
          // The v2 writer lost control types. Keep learned IDs, but newer
          // package specifications win on upgrade, including after re-saving.
          this.updates = overlay(saved, current);
        }
        this.metadata = overlay(offline, this.updates);
      } catch {}
    }
  }
  metadataFor(
    c: Partial<ServiceConfig>,
    id: string | undefined,
  ): Metadata | null {
    if (!isModelId(id)) return null;
    const provider = providerFor(c);
    const published = provider ? this.metadata[provider]?.[id] : undefined;
    const list =
      c.apiKey && c.api && c.baseUrl
        ? this.inventory(c as Connection).details
        : undefined;
    const local = list?.[id];
    const rejectedEfforts = list && rejectedLevels(list, this.metadata, id);
    if (!published && !local && !rejectedEfforts) return null;
    const fields = local ? mergeDeclaration(published, local) : published!;
    return {
      id,
      name: id,
      contextWindow: null,
      maxInput: null,
      maxOutput: null,
      vision: null,
      reasoning: null,
      toolCall: null,
      budgetThinking: false,
      toggleThinking: false,
      status: null,
      ...fields,
      provider,
      ...(rejectedEfforts ? { rejectedEfforts } : {}),
      source: rejectedEfforts
        ? "服务拒绝了该档位"
        : local
          ? published
            ? "服务列表与 models.dev"
            : "服务列表"
          : "models.dev",
    };
  }
  inventory(c: Connection) {
    const key = inventoryKey(c);
    if (!this.inventories.has(key)) {
      const saved = read(
        path.join(this.profileDir, "model-lists", key + ".json"),
      );
      const known =
        Array.isArray(saved?.models) &&
        saved.models.length <= 10000 &&
        saved.models.every(
          (id: unknown) => isModelId(id) && !hasCredential(id, c.apiKey),
        );
      const models = known ? saved.models : [];
      const details: Declarations = Object.create(null);
      for (const id of models) {
        if (saved.details && Object.hasOwn(saved.details, id))
          details[id] = readDeclaration(saved.details[id], c.apiKey);
      }
      this.inventories.set(key, { models, details, known, error: null });
    }
    return this.inventories.get(key)!;
  }
  rows(
    c: ServiceConfig | null,
    selected: Pick<ServiceConfig, "model" | "effort"> | null = c,
  ) {
    if (!c) return [];
    const inventory = this.inventory(c);
    const listed = new Set(inventory.models);
    // Old saved configurations contained a copy of the whole list. Only use
    // it until a complete account response supersedes it. Keep selected IDs.
    const ids = [
      selected?.model,
      c.model,
      ...(inventory.known ? [] : (c.models ?? [])),
      ...listed,
    ];
    return [...new Set(ids.filter(isModelId))].map((id) => {
      const metadata = this.metadataFor(c, id);
      const fields = overridesFor(c, id);
      const custom = Object.values(fields).some((v) => v != null);
      const defaultEffort = defaultEffortFor(c, id, metadata);
      const effort = id === selected?.model ? selected.effort : defaultEffort;
      const { reasoning, contextWindow, maxOutput, vision } =
        resolveCapabilities({ ...c, ...fields, effort }, metadata);
      return {
        model: id,
        name: metadata?.name || id,
        description:
          inventory.known && !listed.has(id) ? "已保存，服务本次未列出" : "",
        metadata: custom
          ? {
              ...metadata,
              contextWindow:
                fields.contextWindow != null
                  ? contextWindow
                  : (metadata?.contextWindow ?? null),
              maxOutput: maxOutput ?? null,
              vision: vision ?? null,
              source: metadata ? metadata.source + " 与服务设置" : "服务设置",
            }
          : metadata,
        available: inventory.known ? listed.has(id) : null,
        isDefault: id === selected?.model,
        defaultEffort,
        reasoning,
        efforts: reasoning.options,
      };
    });
  }
  status(c: ServiceConfig | null) {
    return {
      version: this.version,
      status:
        c &&
        (this.refreshes.has(inventoryKey(c)) ||
          (providerFor(c) && this.pending))
          ? "refreshing"
          : "ready",
      error: c
        ? this.inventory(c).error || (providerFor(c) ? this.error : null)
        : null,
    };
  }
  async refreshMetadata(force = false, lookup?: Partial<ServiceConfig>) {
    if (this.pending) return this.pending;
    const now = Date.now();
    const provider = providerFor(lookup);
    const missing =
      provider &&
      isModelId(lookup?.model) &&
      !this.metadata[provider]?.[lookup.model];
    if (
      !force &&
      ((!missing && now - this.updatedAt < TTL) ||
        now - this.lastAttempt < 60000)
    )
      return;
    this.lastAttempt = now;
    this.pending = this.updateMetadata()
      .catch(() => {
        this.error = "模型资料未更新，仍使用已有目录。";
      })
      .finally(() => {
        this.pending = null;
        this.version++;
        this.onUpdate();
      });
    return this.pending;
  }
  private async updateMetadata() {
    const fetch = await this.fetchMetadata();
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.tag) headers["If-None-Match"] = this.tag;
    const response = await fetch(URL, {
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: "error",
      headers,
    });
    const unchanged = response.status === 304 && !!this.tag;
    const modified = Date.parse(response.headers.get("Last-Modified") ?? "");
    if (!unchanged && modified < this.modified)
      throw new Error("模型目录版本过旧");
    const updates = unchanged
      ? this.updates
      : overlay(this.updates, await download(response));
    const snapshot = {
      version: VERSION,
      updatedAt: Date.now(),
      etag:
        etag(response.headers.get("ETag")) ??
        (unchanged ? this.tag : undefined),
      modified: Number.isFinite(modified) ? modified : this.modified,
      providers: toFeed(updates),
    };
    save(this.file, snapshot);
    this.updates = updates;
    if (!unchanged) this.metadata = overlay(offline, updates);
    this.updatedAt = snapshot.updatedAt;
    this.tag = snapshot.etag;
    this.modified = snapshot.modified;
    this.error = null;
  }

  /** Draft and saved services share a single account-scoped operation. */
  discover(
    c: Omit<ServiceConfig, "id"> & { id?: string },
    network?: ProtocolObject | null,
  ) {
    const key = inventoryKey(c);
    const running = this.refreshes.get(key);
    if (running) return running;
    const inventory = this.inventory(c);
    const task = (async () => {
      const fetch = await this.fetchProvider({ id: "", ...c });
      const result = await discoverModels({
        ...c,
        fetch,
        network,
        timeoutMs: this.timeoutMs,
      });
      if (!result) {
        inventory.error = "此服务不提供模型列表，可在助手设置中填写模型 ID。";
        return null;
      }
      const { models, filtered, elapsedMs } = result;
      const details: Declarations = Object.create(null);
      for (const id of models) {
        const patch = result.details[id];
        const prior = inventory.details[id];
        if (patch) details[id] = mergeDeclaration(prior, patch);
        else if (prior) details[id] = prior;
      }
      save(path.join(this.profileDir, "model-lists", key + ".json"), {
        models,
        details,
      });
      Object.assign(inventory, { models, details, known: true, error: null });
      return { models, filtered, elapsedMs };
    })()
      .catch((error: unknown) => {
        inventory.error = "模型列表未更新，仍使用已有列表。";
        throw error;
      })
      .finally(() => {
        this.refreshes.delete(key);
        this.version++;
        this.onUpdate();
      });
    this.refreshes.set(key, task);
    return task;
  }
  async refresh(c: ServiceConfig | null) {
    if (!c) return;
    await Promise.all([
      this.discover(c).catch(() => null),
      providerFor(c) ? this.refreshMetadata(true) : null,
    ]);
  }
}

export {
  normalize,
  compact,
  providerFor,
  URL,
  VERSION,
  type Metadata,
} from "./catalog-data.mts";
