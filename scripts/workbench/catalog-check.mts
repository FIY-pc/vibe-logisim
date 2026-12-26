/** Check inventory and public data through injected responses only. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ModelCatalog,
  URL as feed,
} from "../../packages/agent-runtime/src/models/catalog.mts";
import { discoverModels } from "../../packages/agent-runtime/src/models/probe.mts";
import type { ServiceConfig } from "../../packages/agent-runtime/src/models/types.mts";

const root = mkdtempSync(path.join(tmpdir(), "catalog-"));
const connection: ServiceConfig = {
  api: "openai-responses",
  apiKey: "opaque-test-key",
  id: "saved",
  name: "Fixture",
  baseUrl: "https://api.openai.com/v1",
  model: "later",
  effort: "minimal",
};
const other = { ...connection, baseUrl: "https://school.invalid/v1" };
const sample = (patch: object) => ({
  openai: { models: { later: { id: "later", name: "Later", ...patch } } },
});

async function publicData() {
  const profileDir = path.join(root, "public");
  const first = sample({
    limit: { context: 64000, input: 60000, output: 12000 },
    reasoning: true,
    reasoning_options: [
      { type: "effort", values: ["none", "minimal", "high", "future"] },
      { type: "toggle" },
      { type: "budget_tokens", min: 0, max: 8000 },
    ],
    modalities: { input: ["text", "image"] },
    tool_call: true,
    headers: { ignored: connection.apiKey },
    url: other.baseUrl,
  });
  let count = 0;
  const catalog = new ModelCatalog({
    profileDir,
    fetchMetadata: async () => async (url, init) => {
      assert.equal(url, feed);
      assert.deepEqual(init?.headers, { Accept: "application/json" });
      assert.equal(init?.body, undefined);
      count++;
      return Response.json(first, {
        headers: {
          ETag: '"one"',
          "Last-Modified": "Sat, 01 Jan 2022 00:00:00 GMT",
        },
      });
    },
  });
  assert.equal(catalog.metadataFor(connection, "later"), null);
  await Promise.all([catalog.refreshMetadata(), catalog.refreshMetadata()]);
  await catalog.refreshMetadata();
  assert.equal(count, 1);
  const saved = readFileSync(catalog.file, "utf8");
  assert.ok(
    !saved.includes(connection.apiKey) && !saved.includes(other.baseUrl),
  );
  const old = catalog.metadataFor(connection, "later")!;
  assert.deepEqual(old.efforts, ["none", "minimal", "high", "future"]);
  assert.equal(old.toggleThinking, true);
  assert.equal(old.budgetMin, 0);
  assert.equal(old.budgetMax, 8000);
  assert.equal(old.maxInput, 60000);
  assert.equal(catalog.metadataFor(other, "later"), null);
  assert.deepEqual(
    catalog.rows(connection)[0].reasoning.options.map((o) => o.value),
    ["none", "off", "minimal", "high", "future"],
  );
  const reopened = new ModelCatalog({
    profileDir,
    fetchMetadata: async () => async (url, init) => {
      assert.equal(url, feed);
      assert.deepEqual(init?.headers, {
        Accept: "application/json",
        "If-None-Match": '"one"',
      });
      count++;
      return new Response(null, { status: 304 });
    },
  });
  const previous = reopened.metadata;
  await reopened.refreshMetadata(false, connection);
  assert.equal(count, 1);
  await reopened.refreshMetadata(false, { ...connection, model: "missing" });
  assert.equal(count, 2);
  assert.equal(reopened.metadata, previous);
  assert.equal(reopened.error, null);
  await reopened.refreshMetadata(false, { ...connection, model: "missing" });
  assert.equal(count, 2);
  const update = async (body: object, headers?: Record<string, string>) => {
    reopened.fetchMetadata = async () => async () =>
      Response.json(body, { headers });
    await reopened.refreshMetadata(true);
  };
  await update(sample({ name: undefined, limit: { context: 48000 } }));
  await update({
    anthropic: {
      models: { other: { id: "other", name: "Other", reasoning: false } },
    },
  });
  const reduced = { ...old, contextWindow: 48000 };
  assert.deepEqual(reopened.metadataFor(connection, "later"), reduced);
  for (const bad of [
    {},
    sample({ limit: { context: -1 } }),
    sample({ reasoning_options: "invalid" }),
    sample({ reasoning: "yes" }),
  ]) {
    await update(bad);
    assert.ok(reopened.error);
  }
  await update(first, { "Last-Modified": "Fri, 01 Jan 2021 00:00:00 GMT" });
  assert.ok(reopened.error);
  reopened.fetchMetadata = async () => {
    throw new Error("offline");
  };
  await reopened.refreshMetadata(true);
  assert.deepEqual(
    new ModelCatalog({ profileDir }).metadataFor(connection, "later"),
    reduced,
  );
  await update(sample({ reasoning_options: [{ type: "toggle" }] }));
  assert.deepEqual(reopened.metadataFor(connection, "later")?.efforts, []);
  assert.equal(reopened.metadataFor(connection, "later")?.budgetMax, undefined);
  await update(sample({ reasoning: false, modalities: { input: ["text"] } }));
  const disabled = new ModelCatalog({ profileDir }).metadataFor(
    connection,
    "later",
  );
  assert.equal(disabled?.toggleThinking, false);
  assert.equal(disabled?.vision, false);
  await update(
    sample({ reasoning_options: [{ type: "effort", values: ["high"] }] }),
  );
  assert.deepEqual(reopened.rows(connection)[0].efforts, [
    { value: "none" },
    { value: "high" },
  ]);
}

async function opaqueDeployment() {
  const c = { ...other, effort: "high" };
  const profileDir = path.join(root, "opaque");
  const item = { id: c.model, name: "Local" };
  const catalog = new ModelCatalog({
    profileDir,
    fetchProvider: async () => async () => Response.json({ data: [item] }),
  });
  await catalog.discover(c);
  // A name alone leaves an explicit setting intact. An explicit empty list
  // must withdraw it, even after an offline restart.
  assert.equal(catalog.rows(c)[0].defaultEffort, "high");
  assert.deepEqual(catalog.rows(c)[0].efforts, [
    { value: "none" },
    { value: "high" },
  ]);
  catalog.fetchProvider = async () => async () =>
    Response.json({ data: [{ ...item, reasoning_options: [] }] });
  await catalog.discover(c);
  assert.equal(catalog.rows(c)[0].defaultEffort, "none");
  assert.deepEqual(new ModelCatalog({ profileDir }).rows(c)[0].efforts, [
    { value: "none" },
  ]);
}

async function accounts() {
  const profileDir = path.join(root, "accounts");
  const saved = {
    ...other,
    api: "anthropic-messages",
    models: ["old-list"],
    model: "~alias",
    effort: "high",
  };
  const { id, ...draft } = saved;
  const page1 = Array.from({ length: 450 }, (_, i) => ({ id: "model-" + i }));
  const alias = {
    id: saved.model,
    display_name: "Alias",
    max_input_tokens: 32000,
    max_tokens: 4500,
    capabilities: {
      image_input: { supported: false },
      thinking: {
        supported: true,
        types: {
          enabled: { supported: false },
          adaptive: { supported: true },
          disabled: { supported: false },
        },
      },
      effort: {
        supported: true,
        high: { supported: true },
        max: { supported: false },
      },
    },
  };
  let calls = 0;
  const catalog = new ModelCatalog({
    profileDir,
    fetchProvider: async () => async (url, init) => {
      calls++;
      assert.equal(init?.redirect, "error");
      assert.equal(
        new Headers(init?.headers).get("x-api-key"),
        connection.apiKey,
      );
      if (calls === 1) {
        assert.equal(url, other.baseUrl + "/models");
        return Response.json({
          data: page1,
          has_more: true,
          last_id: "next/id",
        });
      }
      assert.equal(url, other.baseUrl + "/models?after_id=next%2Fid");
      return Response.json({
        data: [
          alias,
          "ok:batch",
          "model-0",
          connection.apiKey,
          { id: "hidden", name: connection.apiKey },
        ],
        has_more: false,
      });
    },
  });
  const [result] = await Promise.all([
    catalog.discover(draft),
    catalog.discover(saved),
  ]);
  assert.equal(calls, 2);
  assert.equal(result?.models.length, 453);
  assert.ok(result?.models.includes("ok:batch"));
  assert.ok(!JSON.stringify(result).includes(connection.apiKey));
  const metadata = catalog.metadataFor(saved, saved.model)!;
  assert.equal(metadata.maxInput, 32000);
  assert.equal(metadata.contextWindow, null);
  assert.equal(metadata.maxOutput, 4500);
  assert.equal(metadata.vision, false);
  assert.equal(metadata.adaptiveThinking, true);
  assert.equal(metadata.budgetThinking, false);
  assert.deepEqual(metadata.efforts, ["high"]);
  for (const change of [
    { apiKey: "another-key" },
    { api: "openai-responses" },
    { baseUrl: "https://other.invalid" },
  ])
    assert.equal(
      catalog.metadataFor({ ...saved, ...change }, saved.model),
      null,
    );
  const dir = path.join(profileDir, "model-lists");
  assert.equal(readdirSync(dir).length, 1);
  assert.ok(
    !readFileSync(path.join(dir, readdirSync(dir)[0]), "utf8").includes(
      connection.apiKey,
    ),
  );
  const offline = new ModelCatalog({ profileDir });
  const rows = offline.rows({ ...saved, baseUrl: saved.baseUrl + "/" });
  assert.equal(rows.length, 453);
  assert.deepEqual(rows[0].metadata, metadata);
  assert.equal(rows[0].available, true);
  assert.deepEqual(
    rows[0].efforts.map((o) => o.value),
    ["none", "auto", "high"],
  );
  assert.ok(!rows.some((row) => row.model === "old-list"));
  assert.equal(rows[1].defaultEffort, "none");
  assert.deepEqual(rows[1].efforts, [{ value: "none" }]);
  catalog.fetchProvider = async () => async () =>
    Response.json({ data: [alias], has_more: true, last_id: "repeated" });
  await assert.rejects(catalog.discover(saved), /不完整/);
  assert.equal(catalog.rows(saved).length, 453);
  catalog.fetchProvider = async () => async () =>
    Response.json({ data: [{ id: saved.model, max_tokens: 3000 }] });
  await catalog.discover(saved);
  assert.equal(catalog.metadataFor(saved, saved.model)?.maxOutput, 3000);
  assert.equal(catalog.metadataFor(saved, saved.model)?.vision, false);
  catalog.fetchProvider = async () => async () =>
    Response.json({ data: ["new"] });
  await catalog.discover(saved);
  assert.deepEqual(
    catalog.rows(saved).map((r) => [r.model, r.available]),
    [
      [saved.model, false],
      ["new", true],
    ],
  );
}

async function router() {
  const profileDir = path.join(root, "router");
  const c = {
    ...connection,
    api: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
  };
  const data = [
    {
      id: "later",
      context_length: 65536,
      top_provider: { context_length: 32768, max_completion_tokens: 4096 },
      architecture: { input_modalities: ["text", "image"] },
      supported_parameters: ["tools", "reasoning"],
      reasoning: {
        mandatory: true,
        supported_efforts: ["none", "low", "high"],
      },
    },
    {
      id: "~alias",
      reasoning: { mandatory: false, supports_max_tokens: true },
    },
    "later:batch",
    "future-image",
  ];
  const catalog = new ModelCatalog({
    profileDir,
    fetchProvider: async () => async (url) => {
      assert.equal(url, c.baseUrl + "/models/user");
      return Response.json({ data });
    },
  });
  const list = await catalog.discover(c);
  assert.equal(list?.filtered, 1);
  assert.equal(list?.models.length, 3);
  const reversed = await discoverModels({
    ...c,
    fetch: async () => Response.json({ data: data.toReversed() }),
  });
  assert.deepEqual(reversed?.models, list?.models);
  const row = catalog.rows(c)[0];
  assert.equal(row.metadata?.contextWindow, 32768);
  assert.equal(row.metadata?.maxOutput, 4096);
  assert.equal(row.metadata?.toolCall, true);
  assert.equal(row.metadata?.vision, true);
  assert.deepEqual(
    row.efforts.map((o) => o.value),
    ["none", "low", "high"],
  );
  assert.equal(catalog.metadataFor(c, "~alias")?.budgetThinking, true);
  assert.equal(catalog.metadataFor(c, "~alias")?.toggleThinking, true);
}
try {
  await publicData();
  await opaqueDeployment();
  await accounts();
  await router();
  console.log(
    "Verified model declarations, partial updates, conditional refresh, pagination and account isolation.",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
