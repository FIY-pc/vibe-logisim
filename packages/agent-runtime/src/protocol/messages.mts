/**
 * The JSONL protocol between the Rust host and this process. One JSON object
 * per line in both directions; stdout carries nothing else. The host side is
 * crates/workbench-host/src/agent/mod.rs.
 */
import type { Request } from "../generated/Request.ts";
import type { HostError } from "../generated/HostError.ts";

/** Host → sidecar. */
export type HostMessage =
  | { id: string; method: RuntimeMethod; args?: Record<string, any> }
  | { kind: "hostResult"; id: string; result?: unknown; error?: HostError };

/** Sidecar → host. */
export type WorkerMessage =
  | { kind: "ready" }
  | { kind: "result"; id: string; result?: unknown; error?: string }
  | { kind: "event"; event: RuntimeEvent }
  | { kind: "host"; id: string; request: Request };

/**
 * The methods the UI calls through `{"op":"agent","method":…,"args":…}`.
 * `events` is answered by the host from its buffer and never reaches here.
 */
export type RuntimeMethod =
  | "status"
  | "history"
  | "exportConversations"
  | "readToolOutput"
  | "bind"
  | "ask"
  | "stop"
  | "markUndone"
  | "reconnect"
  | "conversations"
  | "models"
  | "selectModel"
  | "loginChatGPT"
  | "chatGPTLoginStatus"
  | "cancelChatGPTLogin"
  | "logoutChatGPT"
  | "configure"
  | "removeProvider"
  | "modelParameters"
  | "refreshModelCatalog"
  | "discover"
  | "probe"
  | "defaultProvider"
  | "bindProvider"
  | "stageReferences"
  | "readReferences"
  | "readMaterial";
// Material reads do not start or consume a model turn.

/**
 * Methods that change which conversation or service is current. They run one
 * at a time so a bind cannot change the conversation under a starting turn.
 */
export const TRANSITIONS: ReadonlySet<RuntimeMethod> = new Set<RuntimeMethod>([
  "bind",
  "ask",
  "conversations",
  "loginChatGPT",
  "logoutChatGPT",
  "configure",
  "removeProvider",
  "selectModel",
  "bindProvider",
  "defaultProvider",
  "reconnect",
]);

/** Events pushed to the UI (host topic `agent`, each wrapped as {sequence, event}). */
export type RuntimeEvent =
  /** The runtime's state (`status` without the conversation). */
  | ({ type: "status" } & Record<string, unknown>)
  /** The whole conversation, after it was replaced (switched, resumed or cut back for a resend). */
  | { type: "history"; messages: unknown[] }
  /** One conversation entry was added or replaced (matched by id): a turn record starting or ending. */
  | { type: "message"; message: unknown }
  | {
      type: "user-message";
      id: string;
      text: string;
      context?: unknown;
      canEdit?: boolean;
    }
  | { type: "assistant-started"; itemId: string; turnId: string | null }
  | {
      type: "assistant-delta" | "reasoning-delta";
      itemId: string;
      turnId: string | null;
      delta: string;
    }
  | {
      type: "assistant-completed";
      itemId: string;
      turnId: string | null;
      text: string;
      phase: string;
    }
  | ({ type: "activity" } & Record<string, unknown>)
  | ({ type: "conversations-changed"; activate?: boolean } & Record<
      string,
      unknown
    >)
  | { type: "runtime-error"; message: string }
  | { type: "turn-started"; turnId: string }
  | {
      type: "turn-completed";
      turnId: string;
      status: string;
      error: string | null;
    }
  /** The turn's folder checkpoint recorded changed files; the UI links to the matching group for review. */
  | {
      type: "files-changed";
      folderId: string;
      conversationId: string | null;
      change: unknown;
    };
