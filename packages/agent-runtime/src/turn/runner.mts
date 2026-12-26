/**
 * One conversation at a time on one model service: the TurnRunner owns the
 * pi-agent-core Agent for the current turn, the conversation's UI history and
 * model transcript, the service selection, and the per-turn folder
 * checkpoint. The worker (worker.mts) dispatches UI methods onto it.
 *
 * A turn: `ask` builds the tool set (file tools rooted at the folder plus the
 * circuit tools), prepends the workspace context to the question, runs the
 * Agent and streams its events to the UI as RuntimeEvents. When the turn
 * ends, the folder checkpoint captures writes since the last record.
 * These may include concurrent edits by the user or other tools.
 */
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { retryDelayMs } from "@earendil-works/pi-ai/utils/retry";
import { modelFailure, RETRY_POLICY, type RetryPolicy } from "./recovery.mts";
import path from "node:path";
import { ToolOutputStore } from "../tools/output-store.mts";
import { findTraceBaseline, listTraceChecks } from "../tools/trace-history.mts";
import { preserveToolOutput } from "../tools/preserve-output.mts";
import type { Message } from "@earendil-works/pi-ai";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import { ServiceStore, transport } from "../models/services.mts";
import { normaliseBaseUrl } from "../models/validate.mts";
import { overridesFor } from "../models/parameters.mts";
import { estimateInput } from "../models/generation.mts";
import {
  ModelCatalog,
  URL as CATALOG_URL,
  providerFor,
} from "../models/catalog.mts";
import { accountFacts, ChatGPTAccounts } from "../models/chatgpt.mts";
import {
  chatgptFetch,
  chatgptPayload,
  chatgptInput,
  chatgptContextScope,
  compactedChatGPTInput,
  observeChatGPTCompaction,
} from "../models/chatgpt-responses.mts";
import { observeLevel } from "../models/feedback.mts";
import { modelRequest } from "../models/request.mts";
import {
  defaultEffortFor,
  resolveCapabilities,
} from "../models/capabilities.mts";
import { loadSdk } from "../models/sdk-loader.mts";
import {
  configurationIssue,
  recoverHistory,
  sameService,
  selectionFor,
} from "../models/selection.mts";
import type { ServiceConfig, ServiceSelection } from "../models/types.mts";
import { resolveSystemProxy } from "../network/system-proxy.mts";
import { networkFetch, systemProxy } from "../network/fetch.mts";
import { ConversationStore } from "../conversations/store.mts";
import type {
  ConversationRecord,
  RuntimeMessage,
} from "../conversations/types.mts";
import type { StoredReference } from "../conversations/reference-types.ts";
import { fileTools } from "../tools/files.mts";
import { circuitTools, TOOL_LABELS } from "../tools/index.mts";
import { ToolContext } from "../tools/context.mts";
import { toolActivity } from "./activity.mts";
import { ConversationContext, compactAt } from "./context-budget.mts";
import { systemInstructions } from "./instructions.mts";
import type {
  FolderChange,
  HostClient,
  HostFolder,
  HostStatus,
} from "../protocol/host.mts";
import type { RuntimeEvent } from "../protocol/messages.mts";

export interface RunnerOptions {
  host: HostClient;
  /** `<state>/profile`: service registry and model metadata cache. */
  profileDir: string;
  /** `<state>/conversations.json`. */
  conversationsFile: string;
  /** Where the bundled Java runtime lives, for exec_command's PATH; optional. */
  runtimeRoot?: string | null;
  /** Replaces the system prompt entirely (tests). */
  instructions?: string | null;
  /** Bounded overrides for local fault-injection tests. */
  retryPolicy?: Partial<RetryPolicy>;
}

/** What the UI asked, with everything the turn needs resolved. */
export interface AskRequest {
  question: string;
  references: StoredReference[];
  documentId: string | null;
  circuit: string | null;
  selection: string[];
  /** Append a revised question with the original references and target. */
  followUpMessageId?: string | null;
  /** Reissue only a transient failure without progress or side effects. */
  retryTurnId?: string | null;
  /** Continue the latest failed/interrupted turn without rewinding any history. */
  continueTurnId?: string | null;
}

interface PendingTurn {
  fileHistoryWarning?: string;
  turnId: string;
  conversationId: string;
  folder: HostFolder | null;
}

/** Recover unfinished tool executions when reopening a conversation. */
export function recoverTranscript(messages: AgentMessage[]): AgentMessage[] {
  const results = new Set(
    messages
      .filter((m: any) => m.role === "toolResult")
      .map((m: any) => m.toolCallId),
  );
  return messages.flatMap((m: any) => [
    m,
    ...(m.role === "assistant" && !["error", "aborted"].includes(m.stopReason)
      ? (m.content || [])
          .filter((c: any) => c.type === "toolCall" && !results.has(c.id))
          .map((c: any) => ({
            role: "toolResult" as const,
            toolCallId: c.id,
            toolName: c.name,
            content: [
              {
                type: "text" as const,
                text: "应用在这次调用完成前退出，结果未知。请先检查工作区，不要直接重复有副作用的操作。",
              },
            ],
            isError: true,
            timestamp: Date.now(),
          }))
      : []),
  ]);
}

export class TurnRunner extends EventEmitter {
  readonly services: ServiceStore;
  readonly chatgpt: ChatGPTAccounts;
  readonly conversations: ConversationStore;
  readonly catalog: ModelCatalog;
  private readonly host: HostClient;
  private readonly runtimeRoot: string | null;
  private readonly instructionsOverride: string | null;

  status: "idle" | "ready" | "auth-required" | "busy" | "stopped" = "idle";
  /** The conversation scope the UI bound: a project or standalone circuit. */
  workspaceKey: string | null = null;
  workspace(status: HostStatus, documentId: string | null) {
    if (status.folder)
      return { key: status.folder.id, name: status.folder.name };
    const document = status.documents.find((doc) => doc.id === documentId);
    return document
      ? { key: this.conversations.documentKey(document), name: document.name }
      : null;
  }
  conversationId: string | null = null;
  activeTurnId: string | null = null;
  history: RuntimeMessage[] = [];
  transcript: AgentMessage[] = [];
  checkpoints: Record<string, { raw: number; history: number }> = {};
  selection: ServiceSelection | null = null;
  private context = new ConversationContext();
  private remoteCompaction: {
    scope: string;
    through: number;
    output: Record<string, unknown>[];
  } | null = null;
  private compactContext: ((force?: boolean) => Promise<boolean>) | null = null;
  /** The stream retry notice while the model service is busy; null otherwise. */
  transmission: { phase: string; message: string | null } | null = null;
  network: Record<string, unknown> | null = null;
  private agent: Agent | undefined;
  private turnAbort: AbortController | null = null;
  private pending: PendingTurn | null = null;
  private run: Promise<void> | null = null;
  private starting = false;
  private cancelStarting = false;
  private stoppedByUser = false;
  private messageId = "";
  private partialText = "";
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private runError: string | null = null;
  private retryAttempt = 0;
  private readonly retryPolicy: RetryPolicy;

  constructor(options: RunnerOptions) {
    super();
    this.retryPolicy = { ...RETRY_POLICY, ...options.retryPolicy };
    this.host = options.host;
    this.runtimeRoot = options.runtimeRoot ?? null;
    this.instructionsOverride = options.instructions ?? null;
    this.chatgpt = new ChatGPTAccounts(options.profileDir, {
      fetchFor: (url) => this.requestFetch({ baseUrl: url }),
      changed: () => {
        if (this.catalog) this.emitStatus();
      },
    });
    this.services = new ServiceStore(options.profileDir, this.chatgpt);
    this.conversations = new ConversationStore(options.conversationsFile);
    this.catalog = new ModelCatalog({
      profileDir: options.profileDir,
      fetchMetadata: async () =>
        networkFetch(await this.resolveNetwork(CATALOG_URL)),
      fetchProvider: (c: any) => this.requestFetch(c),
      onUpdate: () => this.emitStatus(),
    });
  }

  // ---- status -----------------------------------------------------------

  private selectedModel(service: ServiceConfig) {
    const selected = this.selection || service;
    const metadata =
      service.auth === "chatgpt"
        ? this.chatgpt.facts(service.id, selected.model)
        : this.catalog.metadataFor(service, selected.model);
    const config = {
      ...service,
      ...this.selection,
      ...(service.auth === "chatgpt"
        ? {}
        : overridesFor(service, selected.model)),
    };
    return { config, metadata };
  }

  snapshot() {
    const registry = this.services.registry();
    const service = this.services.resolve(this.selection);
    const config = this.services.visibleSelection(this.selection);
    const selected = this.selection || config;
    const active = service && this.selectedModel(service);
    const parameters =
      active && resolveCapabilities(active.config, active.metadata);
    const issue = configurationIssue(
      this.selection,
      config,
      this.history.some((m) => m.type === "user"),
    );
    return {
      status: this.status,
      available: this.status === "ready" || this.status === "busy",
      busy: this.starting || Boolean(this.run) || Boolean(this.pending),
      workspaceKey: this.workspaceKey,
      conversationId: this.conversationId,
      model: selected?.model || null,
      effort: selected?.effort === "none" ? null : (selected?.effort ?? null),
      defaultEffort:
        service && active
          ? defaultEffortFor(service, active.config.model, active.metadata)
          : null,
      reasoning: parameters?.reasoning,
      vision: parameters?.vision,
      customProvider: config,
      services: this.services.list(),
      defaultServiceId: registry.defaultId,
      preferCodex: registry.preferCodex === true,
      network: this.network,
      transmission: this.transmission,
      contextUsage: parameters
        ? {
            ...this.context.usage(
              this.transcript,
              parameters.contextWindow,
              chatgptContextScope(config, this.selection),
              parameters.maxInput,
              parameters.minOutput,
            ),
            provisionalWindow:
              active?.config.contextWindow == null &&
              active?.metadata?.contextWindow == null,
          }
        : null,
      modelConfigurationError: issue,
      modelCatalog:
        config?.auth === "chatgpt"
          ? { error: null }
          : this.catalog.status(service),
    };
  }
  /** The conversation as the window shows it. */
  messages() {
    return this.history.map((m) => ({
      ...m,
      ...(m.type === "activity"
        ? {
            workspaceKey: this.workspaceKey ?? undefined,
            conversationId: this.conversationId ?? undefined,
          }
        : {}),
      canEdit: m.type === "user" && Boolean(this.checkpoints[m.id]),
    }));
  }
  /** The snapshot plus the whole conversation: what a window loads once
   * (binding, switching conversations, after missing events); afterwards
   * events carry every change. */
  historySnapshot() {
    return {
      ...this.snapshot(),
      messages: this.messages(),
    };
  }
  emitStatus() {
    this.emit("event", { type: "status", ...this.snapshot() });
  }
  private emitEvent(event: RuntimeEvent) {
    this.emit("event", event);
  }
  /** Tells the window the conversation was replaced. */
  private emitHistory() {
    this.emitEvent({ type: "history", messages: this.messages() });
  }
  /** Tells the window one conversation entry was added or replaced. */
  private emitMessage(message: RuntimeMessage) {
    this.emitEvent({ type: "message", message: { ...message } });
  }
  private refreshPublicFacts(c: ServiceConfig | null) {
    if (c && !c.auth && providerFor(c))
      void this.catalog.refreshMetadata(false, {
        baseUrl: c.baseUrl,
        model: this.selection?.model || c.model,
      });
  }
  async start() {
    const service = this.services.resolve(this.selection);
    // The first account can become available after an empty editor was
    // opened. Its draft needs the same binding as a freshly resumed one.
    if (
      service &&
      this.workspaceKey &&
      !this.selection &&
      !this.history.length
    ) {
      this.selection = selectionFor(service);
      this.persist();
    }
    this.refreshPublicFacts(service);
    this.status = service ? "ready" : "auth-required";
    this.emitStatus();
    return this.snapshot();
  }
  async reconnect() {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    return this.start();
  }
  async stop() {
    this.chatgpt.cancel();
    await this.interrupt(false);
    this.status = "stopped";
    this.emitStatus();
  }
  async interrupt(byUser = true) {
    this.stoppedByUser ||= byUser;
    this.cancelStarting = true;
    this.turnAbort?.abort();
    this.agent?.abort();
    if (this.run) await this.run;
    return { interrupted: true };
  }

  // ---- network ----------------------------------------------------------

  private resolveNetwork(url?: string) {
    return resolveSystemProxy({
      targetUrl: url || this.services.visible()?.baseUrl,
      env: process.env,
      resolver: systemProxy,
    });
  }
  private async requestFetch(config: { baseUrl: string }) {
    this.network = await this.resolveNetwork(config.baseUrl);
    return networkFetch(this.network as any);
  }

  async loginChatGPT(args: { id?: string; consent?: boolean }) {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    return this.chatgpt.begin(args.id, args.consent);
  }
  async chatGPTLoginStatus(id: string) {
    const result = this.chatgpt.status(id);
    if (result.status === "complete" && !this.services.registry().defaultId) {
      this.services.setDefault(result.serviceId!, { initial: true });
      await this.start();
    }
    return result;
  }
  async logoutChatGPT(id: string) {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    const result = await this.chatgpt.logout(id);
    await this.start();
    return result;
  }

  // ---- services and models ---------------------------------------------

  async refreshModelCatalog(input: Pick<ServiceConfig, "baseUrl" | "model">) {
    const baseUrl = normaliseBaseUrl(input.baseUrl);
    if (!providerFor({ baseUrl })) return false;
    const previous = this.catalog.metadata;
    await this.catalog.refreshMetadata(false, { baseUrl, model: input.model });
    return this.catalog.metadata !== previous;
  }

  // Editing only reads local evidence. An unsaved connection can use its
  // discovered facts, but cannot borrow another connection's account list.
  modelParameters(input: Partial<ServiceConfig>) {
    const baseUrl = normaliseBaseUrl(input.baseUrl);
    const api = input.api || "openai-completions";
    const old = input.id ? this.services.read(input.id) : null;
    const apiKey =
      input.apiKey?.trim() ||
      (sameService({ baseUrl, api }, old) ? old?.apiKey : undefined);
    const specs = this.catalog.metadataFor(
      { baseUrl, api, apiKey },
      input.model?.trim(),
    );
    const { reasoning } = resolveCapabilities({ ...input, api }, specs);
    if (!specs && reasoning.kind === "none") return null;
    const { contextWindow, maxInput, maxOutput, vision, source } = specs ?? {};
    return {
      contextWindow,
      maxInput,
      maxOutput,
      vision,
      source,
      reasoningControl: reasoning,
    };
  }

  /** `discover` lists the service's models; `test` runs one tiny completion. */
  async probeService(
    action: "discover" | "test",
    input: Partial<ServiceConfig>,
  ) {
    try {
      const config = this.services.validate({
        ...input,
        model: action === "discover" ? "probe" : input.model,
      });
      if (action === "discover") {
        const data = await this.catalog.discover(config);
        return { ok: true, models: data?.models || null };
      }
      const fetch = await this.requestFetch(config);
      const { normalizeContext } =
        await import("@earendil-works/pi-ai/utils/transcript");
      const api = await transport(config.api);
      const started = Date.now();
      const metadata = this.catalog.metadataFor(config, config.model);
      // A connectivity check does not purchase the selected thinking budget.
      const test = modelRequest({ ...config, effort: "none" }, metadata);
      const output = await api.streamSimple(
        test.model,
        normalizeContext({
          messages: [
            { role: "user", content: "Reply OK.", timestamp: Date.now() },
          ],
        }),
        {
          apiKey: config.apiKey,
          fetch,
          signal: AbortSignal.timeout(30000),
          maxTokens: 64,
          maxRetries: 0,
          onPayload: (payload: any) => test.payload(payload, 0, 64),
        },
      );
      const response = await output.result();
      if (["error", "aborted"].includes(response.stopReason))
        throw new Error(response.errorMessage || "连接检测失败");
      return { ok: true, elapsedMs: Date.now() - started };
    } catch (e: any) {
      return { ok: false, code: "connection", message: e.message };
    }
  }
  async configureService({
    preserveConversation,
    ...settings
  }: Partial<ServiceConfig> & { preserveConversation?: boolean }) {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    const config = this.services.validate(settings);
    modelRequest(config, this.catalog.metadataFor(config, config.model));
    const next = this.services.save(settings);
    if (this.selection && this.selection.serviceId === next.id) {
      this.selection = {
        ...this.selection,
        ...overridesFor(next, this.selection.model),
      };
      this.persist();
    }
    // A blank conversation can use the newly added service; existing history never moves.
    if (
      !preserveConversation &&
      !this.history.some((m) => m.type === "user") &&
      this.workspaceKey
    ) {
      this.selection = selectionFor(this.services.read(next.id));
      this.persist();
    }
    return this.start();
  }
  async removeService(settings: { id?: string } = {}) {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    this.services.clear(settings.id);
    return this.start();
  }
  async defaultService(
    settings:
      | { codex: true }
      | {
          id: string;
          draftId?: string;
        },
  ) {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    if ("codex" in settings && settings.codex === true) {
      this.services.setDefault({ codex: true });
    } else {
      if (!("id" in settings) || !settings.id)
        throw new Error("模型服务不存在");
      const draft = settings.draftId;
      if (
        draft !== undefined &&
        (!draft ||
          draft !== this.conversationId ||
          this.history.length ||
          !this.workspaceKey)
      )
        throw new Error("对话已变化，请重新选择。");
      const service = this.services.read(settings.id);
      if (!service) throw new Error("模型服务不存在");
      this.services.setDefault(settings.id);
      if (draft && this.selection?.serviceId !== settings.id) {
        this.selection = selectionFor(service);
        this.persist();
      }
    }
    return this.start();
  }
  async listModels(refresh = false) {
    const c = this.services.resolve(this.selection);
    const scope = this.conversationId;
    if (c?.auth === "chatgpt") {
      const issue = configurationIssue(this.selection, c, false);
      if (issue)
        return { state: this.snapshot(), models: [], warning: issue.message };
      const models = await this.chatgpt.models(c.id, refresh);
      if (
        scope !== this.conversationId ||
        c.id !== this.services.resolve(this.selection)?.id
      )
        throw new Error("模型服务已变化，请重新打开列表");
      return {
        state: this.snapshot(),
        models: models.map((row) => {
          const facts = accountFacts(row);
          return {
            ...row,
            defaultEffort: defaultEffortFor(c, row.model, facts),
            reasoning: resolveCapabilities(c, facts).reasoning,
          };
        }),
        warning: models.length ? null : "这个 ChatGPT 账号暂未提供可用模型",
      };
    }
    if (refresh) await this.catalog.refresh(c);
    else this.refreshPublicFacts(c);
    // An async refresh must never return rows for a different conversation or service.
    const current = this.services.resolve(this.selection);
    if (
      scope !== this.conversationId ||
      c?.id !== current?.id ||
      c?.baseUrl !== current?.baseUrl ||
      c?.apiKey !== current?.apiKey
    )
      throw new Error("模型服务已变化，请重新打开列表");
    const state = this.snapshot();
    return {
      state,
      models: state.modelConfigurationError
        ? []
        : this.catalog.rows(current, this.selection || current),
      warning: state.modelCatalog.error,
    };
  }
  async selectModel(selection: { model: string; effort?: string } | null) {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    const c = this.services.resolve(this.selection);
    const issue = configurationIssue(
      this.selection,
      c,
      this.history.some((m) => m.type === "user"),
    );
    if (issue) throw new Error(issue.message);
    if (c?.auth === "chatgpt") {
      const models = await this.chatgpt.models(c.id);
      const picked = models.find((m) => m.model === selection?.model);
      if (!picked) throw new Error("请选择 ChatGPT 账号可用的模型");
      const facts = accountFacts(picked);
      const effort =
        selection?.effort || defaultEffortFor(c, picked.model, facts);
      if (
        !resolveCapabilities(c, facts).reasoning.options.some(
          (o) => o.value === effort,
        )
      )
        throw new Error("不支持这个思考深度");
      if (this.workspaceKey) {
        this.selection = selectionFor({
          ...c,
          model: picked.model,
          effort: effort as ServiceConfig["effort"],
          contextWindow: picked.metadata.contextWindow,
          vision: picked.metadata.vision,
        });
        this.persist();
      } else
        this.chatgpt.select(
          c.id,
          picked.model,
          effort as ServiceConfig["effort"],
        );
      this.emitStatus();
      return this.snapshot();
    }
    if (!c || !selection?.model) throw new Error("请选择当前服务的模型");
    const metadata = this.catalog.metadataFor(c, selection.model);
    const next = {
      ...this.services.validate({
        ...c,
        ...overridesFor(c, selection.model),
        model: selection.model,
        effort:
          selection.effort || defaultEffortFor(c, selection.model, metadata),
      }),
      id: c.id,
    };
    modelRequest(next, metadata);
    if (this.workspaceKey) {
      this.selection = selectionFor(next);
      this.persist();
    } else this.services.save(next);
    this.emitStatus();
    return this.snapshot();
  }
  async bindService(request: {
    id?: string;
    conversationId?: string;
    baseUrl?: string;
    api?: string;
  }) {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    const c = this.services.read(request?.id);
    if (
      !this.workspaceKey ||
      request?.conversationId !== this.conversationId ||
      !c ||
      !sameService(request, c)
    )
      throw new Error("会话或服务已变化，请重试");
    this.selection = selectionFor(c);
    this.persist();
    return this.start();
  }

  // ---- conversations ----------------------------------------------------

  conversationState(key: string) {
    this.conversations.ensure(key);
    return { workspaceKey: key, ...this.conversations.state(key) };
  }
  exportConversations(key: string, ids: string[]) {
    return this.conversations.selected(key, ids).map((record) =>
      key === this.workspaceKey && record.id === this.conversationId
        ? {
            ...record,
            messages: structuredClone(this.history),
            transcript: structuredClone(
              this.run && this.agent
                ? this.agent.state.messages
                : this.transcript,
            ),
            selection: structuredClone(this.selection),
            checkpoints: structuredClone(this.checkpoints),
            compactions: structuredClone(this.context.checkpoints),
          }
        : record,
    );
  }
  outputStore(workspaceKey: string, conversationId: string) {
    this.conversations.selected(workspaceKey, [conversationId]);
    if (!/^[a-f0-9-]{36}$/.test(conversationId))
      throw new Error("会话编号无效");
    return new ToolOutputStore(
      path.join(
        path.dirname(this.conversations.file!),
        "tool-outputs",
        conversationId,
      ),
    );
  }
  /** Loads the active conversation of a scope (the folder id) into memory. */
  async resume(workspaceKey: string, fresh = false) {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    const saved: ConversationRecord = this.conversations.ensure(workspaceKey);
    this.workspaceKey = workspaceKey;
    this.conversationId = saved.id;
    // A draft can already have text and attachments in the window before
    // its first message reaches the runtime. Pin its destination now.
    this.selection =
      !saved.messages?.length && (fresh || !saved.selection)
        ? selectionFor(this.services.read())
        : saved.selection || null;
    const service = this.services.resolve(this.selection);
    this.status = service ? "ready" : "auth-required";
    this.refreshPublicFacts(service);
    this.history = recoverHistory(saved.messages || []);
    this.transmission = null;
    this.transcript = recoverTranscript(saved.transcript || []);
    this.context = new ConversationContext(saved.compactions || []);
    this.compactContext = null;
    this.checkpoints = saved.checkpoints || {};
    if (
      JSON.stringify(this.history) !== JSON.stringify(saved.messages || []) ||
      this.selection?.serviceId !== saved.selection?.serviceId ||
      (fresh && !!saved.selection)
    )
      this.persist();
    this.emitEvent({
      type: "conversations-changed",
      activate: true,
      ...this.conversationState(workspaceKey),
    });
    this.emitHistory();
    this.emitStatus();
  }
  /** Releases the active workspace without deleting its saved conversations. */
  async detach() {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    this.persist();
    this.workspaceKey = null;
    this.conversationId = null;
    this.activeTurnId = null;
    this.selection = null;
    this.history = [];
    this.transcript = [];
    this.checkpoints = {};
    this.context = new ConversationContext();
    this.compactContext = null;
    this.transmission = null;
    this.agent = undefined;
    this.emitHistory();
    await this.start();
  }
  async changeConversation(key: string, action: string, request: any) {
    if (this.snapshot().busy) throw new Error("请先停止当前回答");
    this.conversations.change(key, action, request);
    await this.resume(key, action === "new");
    return this.conversationState(key);
  }
  /** The window undid a turn's file change in the folder history. */
  markUndone(changeId: string) {
    const turn = this.history.find(
      (m) => m.type === "turn" && m.change?.id === changeId,
    );
    if (!turn?.change) throw new Error("这次改动不在当前对话里");
    turn.change = { ...turn.change, undone: true };
    this.persist();
    this.emitMessage(turn);
    return { undone: true };
  }
  persist() {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (!this.workspaceKey) return;
    const active = this.history.find(
      (m) =>
        m.type === "turn" &&
        m.id === this.activeTurnId &&
        m.status === "running",
    );
    if (active)
      active.elapsedMs = Date.now() - (active.startedAt || Date.now());
    this.conversations.remember(this.workspaceKey, {
      messages: this.history,
      expectedId: this.conversationId,
      data: {
        selection: this.selection,
        transcript: this.transcript,
        checkpoints: this.checkpoints,
        compactions: this.context.checkpoints,
      },
    });
  }

  // ---- turns ------------------------------------------------------------

  /** The message the model receives: the question plus what the app knows. */
  private async workspaceContext(request: AskRequest, status: HostStatus) {
    const current = request.documentId
      ? status.documents.find((d) => d.id === request.documentId)
      : null;
    return {
      folder: status.folder
        ? { path: status.folder.path, name: status.folder.name }
        : null,
      openDocuments: (status.folder
        ? status.documents
        : current
          ? [current]
          : []
      ).map((d) => ({
        id: d.id,
        path: d.path,
        name: d.name,
        main: d.main,
        circuits: d.circuits,
      })),
      currentDocument: current
        ? { id: current.id, path: current.path, circuit: request.circuit }
        : null,
      selection: request.selection,
      references: request.references.map(
        ({ image: _image, workspaceKey: _key, text, ...rest }) => ({
          ...rest,
          text,
        }),
      ),
    };
  }
  private userContent(
    question: string,
    context: unknown,
    images: { data: string; mimeType: string }[],
  ) {
    const text =
      question +
      "\n\n<workspace_context>\n" +
      JSON.stringify(context) +
      "\n</workspace_context>";
    return images.length
      ? [
          { type: "text" as const, text },
          ...images.map((image) => ({ type: "image" as const, ...image })),
        ]
      : text;
  }
  private referenceImages(references: StoredReference[]) {
    return references
      .filter((r) => r.image)
      .map((r) => {
        const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(
          r.image!,
        );
        if (!match) throw new Error("引用图片格式无效，请重新添加图片");
        return { data: match[2], mimeType: match[1] };
      });
  }

  /** An action on history must never take the target of a newer selection. */
  private resolveRequest(request: AskRequest, status: HostStatus): AskRequest {
    const { followUpMessageId, continueTurnId, retryTurnId } = request;
    if (!followUpMessageId && !continueTurnId && !retryTurnId) {
      // An explicit attachment outranks whatever the user clicked later.
      // A frozen drawing remains useful after an edit, but its IDs must never
      // be described as selected in a different revision or document.
      if (!request.references.some((r) => r.target)) return request;
      const document = status.documents.find(
        (item) => item.id === request.documentId,
      );
      const live = request.references.flatMap(({ target, revision }) =>
        target &&
        document &&
        target.documentId === document.id &&
        revision &&
        revision === document.revision &&
        document.circuits.includes(target.circuit)
          ? [target]
          : [],
      );
      const circuit = live[0]?.circuit ?? request.circuit;
      return {
        ...request,
        circuit,
        selection: [
          ...new Set(
            live
              .filter((t) => t.circuit === circuit)
              .flatMap((t) => t.selection),
          ),
        ],
      };
    }
    if (
      [followUpMessageId, continueTurnId, retryTurnId].filter(Boolean)
        .length !== 1
    )
      throw new Error("请一次只选择一种发送方式");
    if (!followUpMessageId) {
      const latest = this.history.findLast((m) => m.type === "turn");
      if (
        !latest ||
        latest.id !== (retryTurnId || continueTurnId) ||
        !(retryTurnId
          ? latest.status === "failed" && latest.recovery === "retry"
          : latest.status === "interrupted" ||
            (latest.status === "failed" &&
              (!latest.recovery || latest.recovery === "continue")))
      )
        throw new Error("会话已变化，请查看最近一次回答");
    }
    const original = this.history.findLast(
      (m) =>
        m.type === "user" && (!followUpMessageId || m.id === followUpMessageId),
    );
    if (!original?.context) throw new Error("找不到原问题，请重新提问");
    const source = original.context;
    const originalId = source.documentId ?? null;
    const document = status.documents.find((item) => item.id === originalId);
    if (
      (originalId &&
        (originalId !== request.documentId ||
          !document ||
          (source.circuit && !document.circuits.includes(source.circuit)))) ||
      (!originalId && !status.folder)
    )
      throw new Error("请先切回原问题所在的电路，或在输入框里重新提问");
    // A continuation after a tool write still has the original target in
    // history. Don't reassert obsolete IDs as the current selection.
    const selection: string[] = source.selection ?? [];
    const changed = source.revision && source.revision !== document?.revision;
    if (changed && (retryTurnId || (selection.length && !continueTurnId)))
      throw new Error("电路已改变，请核对当前电路并重新提问");
    if (!continueTurnId) {
      const refs = (source.references ?? []).map(
        (ref: { id: string }) => ref.id,
      );
      if (
        refs.length !== request.references.length ||
        request.references.some((ref, i) => ref.id !== refs[i])
      )
        throw new Error("原问题的引用已变化，请检查后再发送");
    }
    return {
      ...request,
      documentId: originalId,
      circuit: source.circuit ?? null,
      selection: changed ? [] : selection,
      question: retryTurnId ? original.text || "" : request.question,
    };
  }

  async ask(request: AskRequest) {
    const status = await this.host.call<HostStatus>({
      op: "status",
      summary: true,
    });
    const workspace = this.workspace(status, request.documentId);
    if (!workspace) throw new Error("请先新建或打开电路");

    if (this.snapshot().busy) throw new Error("请先等待或停止当前回答");
    const workspaceKey = workspace.key;
    if (
      this.workspaceKey !== workspaceKey ||
      this.conversationId !== this.conversations.ensure(workspaceKey).id
    )
      await this.resume(workspaceKey);
    request = this.resolveRequest(request, status);
    if (!request.question.trim() && !request.references.length)
      throw new Error("请输入问题或添加引用");
    const images = this.referenceImages(request.references);
    const service = this.services.resolve(this.selection);
    const issue = configurationIssue(
      this.selection,
      service,
      this.history.some((m) => m.type === "user"),
    );
    if (issue) throw new Error(issue.message);
    if (!service) throw new Error("请先登录 ChatGPT 或添加 API 服务");
    this.selection ||= selectionFor(service);
    const { config, metadata } = this.selectedModel(service);
    if (!config.model) throw new Error("请先选择模型，可在模型列表中刷新重试");
    if (
      request.retryTurnId &&
      this.context.project(this.transcript, chatgptContextScope(config)).at(-1)
        ?.role !== "user"
    )
      throw new Error("无法确认原请求，请核对记录后再提问");
    const plan = modelRequest(config, metadata);
    const { model, capability, thinkingLevel } = plan;
    const snapshot = this.catalog.metadata;
    const list = config.auth
      ? undefined
      : this.catalog.inventory(config).details;
    if (images.length && capability.vision === false)
      throw new Error("当前模型未启用图片输入，请更换模型或移除图片引用。");
    this.starting = true;
    this.cancelStarting = false;
    this.stoppedByUser = false;
    this.emitStatus();
    try {
      const sdk = await loadSdk();
      const { Agent, createInitialSystemMessage, toToolDeclaration } = sdk;
      const api = await transport(config.api);
      const baseFetch = await this.requestFetch(config);
      const fetch =
        config.auth === "chatgpt"
          ? chatgptFetch(
              this.chatgpt.api,
              () => this.chatgpt.access(config.id),
              baseFetch,
            )
          : observeLevel(
              baseFetch,
              list!,
              snapshot,
              config.model,
              config.effort,
              capability.apply({}),
              () => {
                this.catalog.version++;
                this.emitStatus();
              },
            );
      if (this.cancelStarting) throw new Error("已停止");
      this.transcript = recoverTranscript(this.transcript);
      // Keep edits predating the request in a separate group when possible.
      // The history is an interval of disk activity, not proof of authorship.
      let fileHistoryWarning: string | undefined;
      if (status.folder) {
        const start = await this.host
          .call<{ historyWarning?: string }>({
            op: "folderCheckpoint",
            folder_id: status.folder.id,
            title: "文件改动",
          })
          .catch((error: unknown) => ({
            historyWarning:
              error instanceof Error ? error.message : String(error),
          }));
        if (start?.historyWarning)
          fileHistoryWarning =
            "开始时未能记录工程状态，可能包含本轮之前的改动。" +
            start.historyWarning;
      }
      const turnId = randomUUID();
      const pending: PendingTurn = {
        turnId,
        conversationId: this.conversationId!,
        folder: status.folder,
        fileHistoryWarning,
      };
      this.activeTurnId = turnId;
      this.pending = pending;
      this.turnAbort = new AbortController();
      const assertCurrent = () => {
        if (this.pending !== pending || this.agent?.signal?.aborted)
          throw new Error("工具调用已停止或过期");
      };
      const history = () => this.agent?.state.messages ?? this.transcript;
      const context = new ToolContext({
        host: this.host,
        folder: status.folder,
        emit: (event) => this.emitEvent(event),
        assertCurrent,
        userDocumentId: request.documentId,
        userCircuit: request.circuit,
        documents: status.documents,
        findTrace: (id) => findTraceBaseline(history(), id),
        listTraces: (...args) => listTraceChecks(history(), ...args),
      });
      const outputs = this.outputStore(workspaceKey, pending.conversationId);
      const tools = !capability.tools
        ? []
        : [
            ...fileTools({
              outputs,
              root: status.folder?.path || null,
              runtimeRoot: this.runtimeRoot,
              vision: capability.vision === true,
              assertCurrent,
              validateCirc: status.folder
                ? async (relativePath: string) => {
                    await this.host.call({
                      op: "folderValidateCirc",
                      path: relativePath,
                      folder_id: status.folder!.id,
                    });
                  }
                : undefined,
            }),
            ...circuitTools({ context, vision: capability.vision === true }),
          ].map((tool) => preserveToolOutput(tool, outputs));
      const instructions = !capability.tools
        ? "Help with the digital circuit question using the supplied content. Tools are unavailable. Do not claim to have inspected or edited the workspace."
        : systemInstructions(
            this.instructionsOverride,
            process.platform,
            status.folder ? "folder" : "document",
          );
      const remoteScope = chatgptContextScope(config);
      let remoteThrough = 0;
      const onPayload =
        config.auth === "chatgpt"
          ? (payload: any, messages: AgentMessage[]) => {
              const next = chatgptPayload({
                ...plan.payload(payload, 0),
                input: chatgptInput(model, messages),
              });
              const checkpoint = this.context.checkpoint(
                this.transcript,
                remoteScope!,
              );
              next.input = compactedChatGPTInput(
                next.input,
                checkpoint?.kind === "openai" ? checkpoint : undefined,
              );
              next.context_management = [
                {
                  type: "compaction",
                  compact_threshold: compactAt(
                    model.contextWindow,
                    capability.maxInput,
                    capability.minOutput,
                  ),
                },
              ];
              return next;
            }
          : (payload: any, messages: Message[]) =>
              plan.payload(payload, estimateInput(messages));
      if (this.transcript[0]?.role === "system") {
        const system = createInitialSystemMessage(
          instructions,
          tools.map(toToolDeclaration),
        )!;
        const prior = this.transcript[0];
        // Keep the prefix timestamp and usage valid when instructions/tools did not change.
        const same =
          JSON.stringify({ ...system, timestamp: 0 }) ===
          JSON.stringify({ ...prior, timestamp: 0 });
        if (!same) this.transcript = [system, ...this.transcript.slice(1)];
      }
      // Retrying reuses the already persisted model input, including images.
      // A follow-up or explicit continuation is a new message in both logs.
      if (!request.retryTurnId) {
        const userId = randomUUID();
        this.checkpoints[userId] = {
          raw: this.transcript.length,
          history: this.history.length,
        };
        const document = status.documents.find(
          (item) => item.id === request.documentId,
        );
        const frozen = {
          documentId: request.documentId,
          documentName: document?.name,
          revision: document?.revision,
          circuit: request.circuit,
          selection: [...request.selection],
          references: request.references.map(
            ({ text: _t, image: _i, workspaceKey: _k, ...r }) => r,
          ),
        };
        this.history.push({
          type: "user",
          id: userId,
          text: request.question,
          context: frozen,
        });
        this.emitEvent({
          type: "user-message",
          id: userId,
          text: request.question,
          context: frozen,
          canEdit: true,
        });
      }
      this.transmission = null;
      const record: RuntimeMessage = {
        type: "turn",
        id: turnId,
        ...(request.retryTurnId ? { retryOf: request.retryTurnId } : {}),
        status: "running",
        startedAt: Date.now(),
      };
      this.history.push(record);
      this.emitMessage(record);

      const compactionOptions = {
        question: request.question,
        thinkingLevel,
        maxInput: capability.maxInput,
        minOutput: capability.minOutput,
      };
      const streamFn = (model: any, ctx: any, opts: any) =>
        api.streamSimple(model, ctx, {
          ...opts,
          apiKey: config.auth === "chatgpt" ? "chatgpt-session" : config.apiKey,
          fetch: remoteScope
            ? observeChatGPTCompaction(fetch, {
                started: () => {
                  this.context.compacting = true;
                  this.emitStatus();
                },
                completed: (output) => {
                  this.remoteCompaction = {
                    scope: remoteScope,
                    through: remoteThrough,
                    output,
                  };
                },
              })
            : fetch,
          // The turn owns retries, including mid-stream disconnects.
          maxRetries: 0,
          onPayload: (payload: any) => onPayload(payload, ctx.messages),
        });
      this.agent = new Agent({
        initialState: {
          model,
          systemPrompt: instructions,
          messages: this.transcript,
          tools,
          thinkingLevel,
        },
        toolExecution: "sequential",
        maxRetryDelayMs: 30_000,
        streamFn,
        sessionId: this.conversationId!,
        prepareRequest: async ({ context: requestContext }, signal) => {
          this.transcript = requestContext.messages;
          if (remoteScope) {
            // Freeze the boundary before streaming mutates Pi's transcript.
            remoteThrough = requestContext.messages.length + 1;
            return;
          }
          await this.context.prepare(
            requestContext.messages,
            model,
            streamFn,
            signal
              ? AbortSignal.any([signal, this.turnAbort!.signal])
              : this.turnAbort!.signal,
            () => {
              this.persist();
              this.emitStatus();
            },
            false,
            compactionOptions,
          );
          this.emitStatus();
        },
        transformContext: async (messages) =>
          this.context.project(messages, remoteScope),
      });
      this.compactContext = (force = false) =>
        remoteScope
          ? Promise.resolve(false)
          : this.context.prepare(
              this.agent!.state.messages,
              model,
              streamFn,
              this.turnAbort!.signal,
              () => {
                this.persist();
                this.emitStatus();
              },
              force,
              compactionOptions,
            );
      this.agent.subscribe((e: any) => {
        if (this.pending === pending && this.activeTurnId === pending.turnId)
          this.onAgentEvent(e);
      });
      this.persist();
      this.status = "busy";
      this.starting = false;
      this.emitStatus();
      this.emitEvent({ type: "turn-started", turnId });
      const prompt: AgentMessage | AgentMessage[] = request.retryTurnId
        ? []
        : {
            role: "user",
            content: this.userContent(
              request.question,
              await this.workspaceContext(request, status),
              images,
            ),
            timestamp: Date.now(),
          };
      this.run = this.runTurn(prompt, pending, request.question);
      return { turnId };
    } catch (e) {
      this.starting = false;
      this.pending = null;
      this.activeTurnId = null;
      this.status = "ready";
      this.emitStatus();
      throw e;
    }
  }

  private onAgentEvent(e: any) {
    if (!this.agent) return;
    const turnId = this.activeTurnId;
    if (e.type === "message_start" && e.message.role === "assistant") {
      this.messageId = randomUUID();
      this.partialText = "";
      this.emitEvent({
        type: "assistant-started",
        itemId: this.messageId,
        turnId,
      });
    }
    if (e.type === "message_update") {
      const delta = e.assistantMessageEvent;
      if (delta.type === "text_delta") {
        this.partialText += delta.delta;
        let m = this.history.find((m) => m.id === this.messageId);
        if (!m) {
          m = {
            type: "assistant",
            id: this.messageId,
            text: "",
            phase: "pending",
          };
          this.history.push(m);
        }
        m.text = this.partialText;
        this.persistSoon();
        this.emitEvent({
          type: "assistant-delta",
          itemId: this.messageId,
          turnId,
          delta: delta.delta,
        });
      }
      if (delta.type === "thinking_delta") {
        const id = this.messageId + ":reasoning";
        let m = this.history.find((m) => m.id === id);
        if (!m) {
          m = { type: "reasoning", id, text: "" };
          this.history.push(m);
        }
        m.text += delta.delta;
        this.persistSoon();
        this.emitEvent({
          type: "reasoning-delta",
          itemId: id,
          turnId,
          delta: delta.delta,
        });
      }
    }
    if (
      [
        "tool_execution_start",
        "tool_execution_update",
        "tool_execution_end",
      ].includes(e.type)
    ) {
      const activity: RuntimeMessage = {
        type: "activity",
        id: turnId + ":" + e.toolCallId,
        itemId: e.toolCallId,
        turnId,
        kind: "tool",
        label: TOOL_LABELS[e.toolName] || e.toolName,
        activityKey: "tool:" + e.toolName,
      };
      const existing = this.history.find(
        (m) => m.type === "activity" && m.id === activity.id,
      );
      if (
        existing &&
        existing.status !== "running" &&
        e.type !== "tool_execution_end"
      )
        return;
      Object.assign(activity, toolActivity(e, existing), {
        workspaceKey: this.workspaceKey,
        conversationId: this.conversationId,
      });
      if (existing) Object.assign(existing, activity);
      else this.history.push(activity);
      this.persistSoon();
      this.emitEvent(activity as any);
    }
    if (e.type === "turn_end" && this.checkpoints[this.messageId]) {
      this.checkpoints[this.messageId].raw = this.agent.state.messages.length;
      this.transcript = this.agent.state.messages;
      this.persistSoon();
    }
    if (e.type === "message_end") {
      if (e.message.role === "assistant") {
        const remote = this.remoteCompaction;
        if (
          remote &&
          !["error", "aborted", "length"].includes(e.message.stopReason)
        )
          this.context.acceptRemote(
            remote.through,
            remote.scope,
            remote.output,
          );
        this.remoteCompaction = null;
        this.context.compacting = false;
        const thought = this.history.find(
          (m) => m.id === this.messageId + ":reasoning",
        );
        if (thought)
          this.emitEvent({
            type: "assistant-completed",
            itemId: thought.id,
            turnId,
            text: thought.text!,
            phase: "commentary",
          });
        const text = (e.message.content || [])
          .filter((c: any) => c.type === "text")
          .map((c: any) => c.text)
          .join("");
        const phase = (e.message.content || []).some(
          (c: any) => c.type === "toolCall",
        )
          ? "commentary"
          : ["error", "aborted", "length"].includes(e.message.stopReason)
            ? "incomplete"
            : "final";
        if (text) {
          const existing = this.history.find((m) => m.id === this.messageId);
          if (existing) Object.assign(existing, { text, phase });
          else
            this.history.push({
              type: "assistant",
              id: this.messageId,
              text,
              phase,
            });
        }
        this.emitEvent({
          type: "assistant-completed",
          itemId: this.messageId,
          turnId,
          text,
          phase,
        });
        if (
          e.message.stopReason !== "error" &&
          e.message.stopReason !== "aborted"
        ) {
          this.runError = null;
          this.retryAttempt = 0;
        }
        if (["error", "aborted", "length"].includes(e.message.stopReason))
          this.runError =
            e.message.errorMessage ||
            (e.message.stopReason === "length"
              ? "模型输出达到长度限制，任务尚未完成"
              : "运行已停止");
        if (text)
          this.checkpoints[this.messageId] = {
            history: this.history.length,
            raw: this.agent.state.messages.length,
          };
      }
      this.transcript = this.agent.state.messages;
      this.persistSoon();
      this.emitStatus();
    }
  }
  /**
   * Saves the conversation within half a second. A running turn's events
   * (deltas, tool starts and ends, messages) are saved this way, not one by
   * one: every save writes the whole conversation store. The turn's end
   * saves at once.
   */
  private persistSoon() {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      try {
        this.persist();
      } catch (error: any) {
        // The turn's own save at its end reports the failure.
        console.error("conversation save failed:", error?.message ?? error);
      }
    }, 500);
  }

  private async runTurn(
    prompt: AgentMessage | AgentMessage[],
    pending: PendingTurn,
    question: string,
  ) {
    if (!this.agent) throw new Error("运行时未准备好");
    this.runError = null;
    let status = "completed";
    let error: string | null = null;
    let recovery: RuntimeMessage["recovery"];
    let detail: string | undefined;
    try {
      this.retryAttempt = 0;
      let compacted = false;
      await this.agent.prompt(prompt);
      while (this.runError) {
        this.turnAbort!.signal.throwIfAborted();
        const failure = this.runError;
        if (
          !compacted &&
          /context.{0,30}(length|window|limit)|too many tokens|prompt.{0,20}too long/i.test(
            failure,
          )
        ) {
          compacted = true;
          if (await this.compactContext?.(true)) {
            this.turnAbort!.signal.throwIfAborted();
            this.runError = null;
            await this.agent.prompt([]);
            continue;
          }
        }
        const problem = modelFailure(failure);
        if (
          !problem.retryable ||
          this.retryAttempt >= this.retryPolicy.maxRetries
        )
          throw new Error(failure);
        const delayMs = retryDelayMs(this.retryPolicy, ++this.retryAttempt);
        this.transmission = {
          phase: "retrying",
          message: `${problem.reason}，${Math.ceil(delayMs / 1000)} 秒后自动继续（${this.retryAttempt}/${this.retryPolicy.maxRetries}）`,
        };
        this.persist();
        this.emitStatus();
        await sleep(delayMs, undefined, { signal: this.turnAbort!.signal });
        this.transmission = null;
        this.emitStatus();
        this.runError = null;
        // An empty prompt appends no user message. Pi sees our valid context
        // projection; failed attempts remain in raw history and in the UI.
        await this.agent.prompt([]);
      }
      this.turnAbort!.signal.throwIfAborted();
    } catch (e: any) {
      status =
        this.turnAbort?.signal.aborted ||
        this.agent.signal?.aborted ||
        this.cancelStarting
          ? "interrupted"
          : "failed";
      const problem = modelFailure(
        e.message,
        this.services.resolve(this.selection)?.auth === "chatgpt",
      );
      error = status === "interrupted" ? "已停止" : problem.reason;
      if (status === "failed" && e.message !== error) detail = e.message;
      recovery = status === "interrupted" ? "continue" : problem.action;
    } finally {
      let change: FolderChange | null = null;
      let fileHistoryWarning = pending.fileHistoryWarning;
      try {
        this.transcript = [...this.agent.state.messages];
        this.persist();
        // A checkpoint failure does not imply the files stayed unchanged.
        const recorded = pending.folder
          ? await this.host.call<{
              change: FolderChange | null;
              historyWarning?: string;
            }>({
              op: "folderCheckpoint",
              folder_id: pending.folder.id,
              title:
                question.replace(/\s+/g, " ").trim().slice(0, 40) || "文件改动",
            })
          : null;
        if (recorded?.historyWarning)
          fileHistoryWarning =
            "未能记录本轮文件改动，请检查工程文件。" + recorded.historyWarning;
        change = recorded?.change ?? null;
        if (change && pending.folder)
          this.emitEvent({
            type: "files-changed",
            folderId: pending.folder.id,
            conversationId: pending.conversationId,
            change,
          });
      } catch (e: any) {
        status = "failed";
        error = "工作区刷新或会话保存失败，请先核对已做的改动";
        detail = e.message;
        recovery = "review";
      }
      this.context.finishTurn();
      this.pending = null;
      this.activeTurnId = null;
      this.run = null;
      this.status = "ready";
      const turn = this.history.find(
        (m) => m.type === "turn" && m.id === pending.turnId,
      );
      // The record says how the turn ended, how long it took and which
      // file history result, so a reloaded window shows the same review.
      if (turn) {
        if (
          (recovery === "retry" || recovery === "review") &&
          (change || fileHistoryWarning || this.history.at(-1) !== turn)
        ) {
          // Even one tool attempt (including an unconfirmed mutation) rules
          // out offering a replay of the original question.
          recovery = "continue";
        }
        Object.assign(turn, {
          status,
          error,
          ...(detail ? { detail } : {}),
          elapsedMs: Date.now() - (turn.startedAt || Date.now()),
          recovery,
          stoppedByUser: status === "interrupted" && this.stoppedByUser,
          ...(change ? { change } : {}),
          ...(fileHistoryWarning ? { fileHistoryWarning } : {}),
        });
        this.emitMessage(turn);
      }
      for (const m of this.history)
        if (
          m.type === "activity" &&
          m.turnId === pending.turnId &&
          m.status === "running"
        ) {
          m.status = "warning";
          m.resultStatus = "unknown";
          m.detail = [m.detail, "调用未确认结束，结果未知。"]
            .filter(Boolean)
            .join("\n");
          this.emitEvent(m as any);
        }
      try {
        this.persist();
      } catch (e: any) {
        status = "failed";
        error = "会话保存失败：" + e.message;
      }
      this.transmission = null;
      this.emitStatus();
      this.emitEvent({
        type: "turn-completed",
        turnId: pending.turnId,
        status,
        error,
      });
    }
  }
}
