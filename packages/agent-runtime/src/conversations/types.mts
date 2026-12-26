import type { CompactionCheckpoint } from "../turn/context-budget.mts";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ProtocolObject } from "../protocol/types.mts";
import type { ServiceSelection } from "../models/types.mts";
import type { FolderChange } from "../protocol/host.mts";
import type { OutputArtifact } from "../tools/output-store.mts";

/** One entry of the conversation the UI shows: user, assistant, reasoning, activity or turn. */
export interface RuntimeMessage {
  id: string;
  type: string;
  text?: string;
  phase?: string;
  status?: string;
  startedAt?: number;
  elapsedMs?: number;
  error?: string | null;
  recovery?: "settings" | "model" | "continue" | "retry" | "review";
  /** A manual retry of a failed request adds a turn but no user message. */
  retryOf?: string;
  stoppedByUser?: boolean;
  context?: ProtocolObject;
  turnId?: string | null;
  itemId?: string;
  kind?: string;
  label?: string;
  activityKey?: string;
  workspaceKey?: string;
  conversationId?: string;
  toolOutput?: {
    type?: string;
    target?: string;
    input?: Record<string, unknown> | null;
    text?: string;
    exitCode?: number | null;
    truncated?: boolean;
    outputArtifacts?: OutputArtifact[];
  } | null;
  detail?: string | null;
  resultStatus?: string;
  canEdit?: boolean;
  /** Changes observed between folder checkpoints can include outside edits. */
  fileHistoryWarning?: string;
  change?: FolderChange & { undone?: boolean };
}
export interface ConversationRecord {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  messages: RuntimeMessage[];
  customTitle?: boolean;
  titleGenerated?: boolean;
  selection?: ServiceSelection | null;
  /** The model transcript and where each message starts in it and in `messages`. */
  transcript?: AgentMessage[];
  compactions?: CompactionCheckpoint[];
  checkpoints?: Record<string, { raw: number; history: number }>;
}
export interface ConversationWorkspace {
  activeId: string;
  conversations: Record<string, ConversationRecord>;
}
export interface ConversationIndex {
  schema: string;
  workspaces: Record<string, ConversationWorkspace>;
  /** Stable conversation scope across an untitled document's Save As and later reopen. */
  documentScopes?: Record<string, string>;
}
export interface ConversationChange {
  id?: string;
  title?: string;
  activate?: boolean;
  reuseEmpty?: boolean;
  draftTitle?: string;
}
