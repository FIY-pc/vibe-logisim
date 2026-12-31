import { isDraft, draftTitle } from "./store";
import { isComposing } from "../shared/shortcuts";
import { ReviewClose } from "../shell/ReviewClose";
import { Button, IconButton, MessageComposer, Text } from "../design/ui";
import { FollowUpDialog } from "./FollowUpDialog";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
} from "@assistant-ui/react";
import { useWorkbench } from "../app/provider";
import {
  describeSelection,
  selectionPrompt,
  temporaryAttachmentHint,
} from "./quotation";
import { projectRelativePath } from "../workspace/fileReference";
import { useNativeAttachments } from "./useNativeAttachments";
import {
  ArrowUp,
  ChevronDown,
  Pencil,
  Paperclip,
  Plus,
  Play,
  Settings2,
  Square,
} from "lucide-react";
import type { JsonValue } from "../../../../sdk/typescript/index.ts";
import { subscribeEvents } from "../shared/events";
import { Menu, MenuItem } from "../shared/Menu";
import type { Quotation } from "./references";
import { useConversation, useEditor } from "../app/hooks";
import { command, desktop } from "../shared/transport";
import { pasteThread } from "../codex/link";
import { CodexPanel } from "../codex/Panel";
import { useCodexDiscovery } from "../codex/Navigation";
import type { Document } from "../shared/types";
import { loadDraftReferences, useChatReferences } from "./ChatReferences";
import { ContextUsageRing, type ContextUsage } from "./ContextUsageRing";
import {
  ConversationPicker,
  CopyButton,
  mergeActivity,
  type ConversationSummary,
  type Message,
} from "./ConversationContent";
import { Turn, type TurnChange } from "./Turn";
import { segments } from "./turns";
import {
  ConversationList,
  type ConversationListHandle,
} from "./ConversationList";
import type { ProjectFolder } from "../workspace/Files";
import { FileHistoryDialog } from "../workspace/FileHistoryDialog";
import {
  ModelPicker,
  type ModelListResult,
  type ModelOption,
} from "./ModelPicker";
import { configurationName } from "./AssistantServices";
import {
  ProviderSettings,
  type ProviderConfiguration,
} from "./ProviderSettings";
import { TextPrompt } from "../shared/TextPrompt";
import { conversationReasoning } from "./RuntimeReasoning";
import { acceptsReasoning } from "../../../../packages/agent-runtime/src/models/choice.mts";
import type { ReasoningControl } from "../../../../packages/agent-runtime/src/models/parameters.mts";
import { useAutoSize } from "../shared/useAutoSize";
import { ConversationExport } from "./ConversationExport";
import { ChatEmpty } from "./ChatEmpty";
import "./Chat.css";
export type { Message } from "./ConversationContent";

/** The sidecar's `status` snapshot; the host adds `eventCursor`. Only
 * `history` carries the conversation (`messages`). */
interface RuntimeState {
  eventCursor: number;
  workspaceKey?: string | null;
  status: string;
  detail?: string | null;
  available: boolean;
  busy: boolean;
  conversationId: string | null;
  model: string | null;
  effort: string | null;
  defaultEffort?: string | null;
  reasoning?: ReasoningControl;
  vision?: boolean;
  customProvider: Partial<ProviderConfiguration> | null;
  services: ProviderConfiguration[];
  defaultServiceId?: string | null;
  preferCodex?: boolean;
  /** The conversation; only `history` carries it. */
  messages?: Message[];
  /** The stream retry notice while the model service is busy. */
  transmission?: { phase: string; message: string } | null;
  modelConfigurationError?: { code?: string; message: string } | null;
  contextUsage?: ContextUsage | null;
}
interface Props {
  onNewCircuit?: () => void;
  visible: boolean;
  doc: Document | null;
  folder: ProjectFolder | null;
  circuit: string | null;
  onError: (e: unknown) => void;
  /** Files in the project folder changed outside the open documents. */
  onFilesChanged: () => Promise<void>;
  selection: string[];
  quotation: Quotation | null;
  onQuoted: (id: string) => void;
  /** A dragged file is over the conversation. */
  referenceDrop?: boolean;
  onFollowReference?: (href: string, message: Message) => void;
}
const runtime = <T,>(method: string, args: unknown = {}) =>
  command<T>({ op: "agent", method, args: args as JsonValue });
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function Chat({
  onNewCircuit,
  visible: panelVisible,
  doc,
  folder,
  circuit,
  onError,
  onFilesChanged,
  selection,
  quotation,
  onQuoted,
  referenceDrop,
  onFollowReference,
}: Props) {
  const [state, setState] = useState<RuntimeState | null>(null),
    [messages, setMessages] = useState<Message[]>([]),
    [conversations, setConversations] = useState<ConversationSummary[]>([]),
    [exportOpen, setExportOpen] = useState(false),
    [models, setModels] = useState<ModelOption[]>([]);
  const [configure, setConfigure] = useState(false),
    [pending, setPending] = useState(false),
    [stopping, setStopping] = useState(false),
    [runtimeError, setRuntimeError] = useState(""),
    [renameConversation, setRenameConversation] = useState(false),
    [editingMessage, setEditingMessage] = useState<Message | null>(null);
  // Projects share a conversation; standalone circuits retain their own scope.
  const scope = folder ? folder.id : doc ? "document:" + doc.id : "global";
  const startRequest = useConversation((state) => state.startRequest);
  const projections = useConversation((state) => state.projections);
  const showProjection = useConversation((state) => state.showProjection);
  const threads = projections.filter((item) => item.scope === scope);
  const projected = threads.find((item) => item.active);
  const newProjection = useConversation((s) => s.newProjection);
  const localChosen = useConversation((s) => s.localScopes.has(scope));
  const discovery = useCodexDiscovery(panelVisible);
  const codex = discovery.status === "ready";
  const requestedHere = !!quotation;
  const visible = panelVisible && !projected;
  const workspaceKey = state?.workspaceKey || scope;
  const destination = useMemo(
    () => ({ scope, documentId: doc?.id, documentPath: doc?.path }),
    [scope, doc?.id, doc?.path],
  );
  const [boundTo, setBoundTo] = useState<typeof destination | null>(null);
  const [connection, setConnection] = useState(0);
  const bound = useRef<typeof destination | null>(null);
  const target = useRef(destination);
  target.current = destination;
  // The folder binding keeps the draft; sending and staging references also
  // wait for the current document to be bound.
  const scopeReady =
    Boolean(folder || doc) && Boolean(state) && boundTo?.scope === scope;
  const ready = scopeReady && boundTo === destination;
  const busy = Boolean(state?.busy);
  useEffect(() => {
    if (!busy) setStopping(false);
  }, [busy]);
  const conversationList = useRef<ConversationListHandle>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const openModels = useRef<() => void>(null);

  // Runtime calls that change the conversation run one after another.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = <T,>(action: () => Promise<T>): Promise<T> => {
    const next = queue.current.catch(() => {}).then(action);
    queue.current = next;
    return next;
  };
  const actionPending = useRef(false);
  const act = async (work: () => Promise<void>, propagate = false) => {
    if (actionPending.current) {
      if (propagate) throw new Error("上一项操作尚未完成，请稍后重试");
      return;
    }
    actionPending.current = true;
    setPending(true);
    try {
      await enqueue(work);
    } catch (e) {
      if (propagate) throw e;
      onError(e);
    } finally {
      actionPending.current = false;
      setPending(false);
    }
  };

  // Events carry a sequence; a snapshot carries the cursor it was taken at.
  // `history` (state and conversation) replays the buffered events newer than
  // it; `status` (state only) is dropped when a newer status event arrived.
  const cursor = useRef(0),
    snapshotCursor = useRef(0),
    stateCursor = useRef(0),
    buffered = useRef<{ sequence: number; event: any }[]>([]),
    applyEvent = useRef<(event: any, sequence: number) => void>(() => {});
  const refreshing = useRef<Promise<unknown> | null>(null);
  const refresh = async (whole = false): Promise<RuntimeState> => {
    const next = await runtime<RuntimeState>(whole ? "history" : "status");
    if (!whole) {
      if (next.eventCursor >= stateCursor.current) {
        stateCursor.current = next.eventCursor;
        setState(next);
      }
      return next;
    }
    if (next.eventCursor < snapshotCursor.current) return next;
    if (
      buffered.current.length === 2048 &&
      buffered.current[0].sequence > next.eventCursor + 1
    )
      return refresh(true);
    snapshotCursor.current = next.eventCursor;
    cursor.current = next.eventCursor;
    stateCursor.current = next.eventCursor;
    setState(next);
    setMessages(next.messages || []);
    for (const item of buffered.current)
      if (item.sequence > cursor.current) {
        cursor.current = item.sequence;
        applyEvent.current(item.event, item.sequence);
      }
    return next;
  };
  // A list event that arrives while a list request is in flight is newer than
  // the request's answer; the epoch lets the late answer be dropped.
  const listEpoch = useRef(0);
  const loadConversations = async () => {
    const epoch = ++listEpoch.current;
    const result = await runtime<{
      conversations: ConversationSummary[];
    } | null>("conversations");
    if (
      listEpoch.current === epoch &&
      bound.current?.scope === target.current.scope
    )
      setConversations(result?.conversations || []);
  };
  applyEvent.current = (e, sequence) => {
    switch (e.type) {
      case "status":
        // A snapshot taken after this event already holds it.
        if (sequence <= stateCursor.current) break;
        stateCursor.current = sequence;
        setState(e);
        break;
      case "history":
        setMessages(e.messages);
        break;
      case "message":
        setMessages((previous) =>
          previous.some((m) => m.id === e.message.id)
            ? previous.map((m) => (m.id === e.message.id ? e.message : m))
            : [...previous, e.message],
        );
        break;
      case "user-message":
        setMessages((previous) => [
          ...previous,
          {
            id: e.id,
            type: "user",
            text: e.text,
            context: e.context,
            canEdit: e.canEdit,
          },
        ]);
        break;
      case "assistant-delta":
      case "reasoning-delta": {
        const id =
          e.type === "reasoning-delta" && !e.itemId.endsWith(":reasoning")
            ? e.itemId + ":reasoning"
            : e.itemId;
        setMessages((previous) =>
          previous.some((m) => m.id === id)
            ? previous.map((m) =>
                m.id === id ? { ...m, text: (m.text || "") + e.delta } : m,
              )
            : [
                ...previous,
                {
                  id,
                  type:
                    e.type === "reasoning-delta" ? "reasoning" : "assistant",
                  text: e.delta,
                  phase: "pending",
                },
              ],
        );
        break;
      }
      case "assistant-completed":
        // A reply that only called tools completes without text; the runtime
        // keeps no message for it, and neither does the view.
        if (!e.text) break;
        setMessages((previous) =>
          previous.some((m) => m.id === e.itemId)
            ? previous.map((m) =>
                m.id === e.itemId ? { ...m, text: e.text, phase: e.phase } : m,
              )
            : [
                ...previous,
                {
                  id: e.itemId,
                  type: "assistant",
                  text: e.text,
                  phase: e.phase,
                },
              ],
        );
        break;
      case "activity":
        setMessages((previous) =>
          previous.some((m) => m.id === e.id)
            ? previous.map((m) => (m.id === e.id ? mergeActivity(m, e) : m))
            : [...previous, e],
        );
        break;
      case "conversations-changed":
        // Lists are per folder; one for a folder this view has left is stale.
        if (e.workspaceKey && e.workspaceKey !== workspaceKey) break;
        listEpoch.current++;
        setConversations(e.conversations || []);
        break;
      case "runtime-error":
        setRuntimeError(e.message);
        setState((old) => (old ? { ...old, busy: false } : old));
        break;
    }
  };
  useEffect(
    () =>
      subscribeEvents((event) => {
        if (event.topic === "resync") {
          // Events may have been missed and the runtime may have restarted:
          // bind again, keeping the conversation on screen meanwhile.
          bound.current = null;
          setConnection((value) => value + 1);
          return;
        }
        if (event.topic !== "agent") return;
        const item = event.data;
        buffered.current.push(item);
        if (buffered.current.length > 2048) buffered.current.shift();
        if (item.sequence <= cursor.current) return;
        const missed =
          snapshotCursor.current > 0 && item.sequence > cursor.current + 1;
        cursor.current = item.sequence;
        applyEvent.current(item.event, item.sequence);
        // A gap in the sequence: the conversation is loaded again.
        if (missed && !refreshing.current)
          refreshing.current = refresh(true)
            .catch(() => {})
            .finally(() => (refreshing.current = null));
      }),
    [],
  );
  // A folder id is stable across close/reopen. A binding belongs to this
  // visit, and an answer from a previous visit cannot re-enable the editor.
  useEffect(() => {
    if (!folder && !doc) {
      bound.current = null;
      setBoundTo(null);
      setConversations([]);
      return;
    }
    if ((!panelVisible && !busy) || bound.current === destination) return;
    if (busy && boundTo && boundTo.scope !== destination.scope) return;
    const current = () => target.current === destination;
    void enqueue(async () => {
      // A fresh subscription can deliver a resync while the first bind
      // awaits the host. Recheck inside the serialized command queue.
      if (!current() || bound.current === destination) return;
      bound.current = null;
      setBoundTo((old) => (old?.scope === destination.scope ? old : null));
      await runtime("bind", { documentId: destination.documentId });
      if (!current()) return;
      await refresh(true);
      if (!current()) return;
      bound.current = destination;
      setRuntimeError("");
      await loadConversations();
      if (current()) setBoundTo(destination);
    }).catch(async (error) => {
      if (!current()) return;
      // Another folder's turn is still running; the binding follows its end.
      const next = await refresh().catch(() => null);
      if (current() && !next?.busy) setRuntimeError(errorText(error));
    });
  }, [destination, busy, connection, panelVisible]);
  const reconnect = () =>
    runtime("reconnect")
      .then(() => {
        setRuntimeError("");
        bound.current = null;
        setConnection((value) => value + 1);
      })
      .catch((error) => setRuntimeError(errorText(error)));

  const draftPrefix = "vibe.draft:" + workspaceKey + ":";
  const draftKey = scopeReady
    ? draftPrefix + (state?.conversationId || "")
    : "";
  // Opening a linked conversation never depends on a local model service.
  const needsService =
    ready &&
    !busy &&
    (state?.status === "auth-required" ||
      Boolean(state?.modelConfigurationError) ||
      (!state?.available && !state?.services.length));
  const references = useChatReferences({
    draftKey,
    documentId: doc?.id,
    quotation: projected ? null : quotation,
    onQuoted,
    onError,
    ready: ready && Boolean(state?.conversationId),
    busy,
    sendDisabled: pending || needsService || !state?.available,
    messages: scopeReady ? messages : [],
    onSend: async (question, ids) => {
      if (!ready || busy) throw new Error("对话尚未就绪，请稍后重试");
      conversationList.current?.latest();
      await act(async () => {
        await runtime("ask", {
          question,
          references: ids,
          documentId: doc?.id,
          circuit: circuit ?? undefined,
          selection,
        });
      }, true);
      // A refresh failure cannot turn an accepted request into an unsent draft.
      void refresh()
        .then(() => loadConversations())
        .catch(onError);
    },
  });
  // The first paste can arrive before the local conversation has even
  // started. Never block navigation on that runtime or send text on bind.
  const initial = useConversation(
    (state) => state.initialDrafts.get(scope) || "",
  );
  const setInitial = useConversation((state) => state.setInitialDraft);
  const preparing = !scopeReady;
  const keepFocus = useRef(false);
  const draft = preparing ? initial : references.text;
  useEffect(() => {
    if (!ready || !state?.conversationId || !initial) return;
    const saved = references.assistant.thread.composer.getState().text;
    references.setText(saved ? saved + "\n" + initial : initial);
    setInitial(scope, "");
  }, [
    scope,
    initial,
    ready,
    state?.conversationId,
    references.assistant,
    setInitial,
  ]);
  useEffect(() => {
    if (visible && desktop())
      composerInput.current?.focus({ preventScroll: true });
  }, [visible]);
  useEffect(() => {
    if (visible && keepFocus.current && !preparing)
      composerInput.current?.focus({ preventScroll: true });
    if (!preparing) keepFocus.current = false;
  }, [preparing, visible]);
  // Hidden panes have zero width in WebKit; retain the workspace-aware sizing.
  useAutoSize(composerInput, draft);
  const capture = useEditor((s) => s.captureSelection);
  const attachSelection = () => {
    const captured = capture.current?.();
    if (!captured || !doc) {
      onError(new Error("选区已变化，请重新选择。"));
      return;
    }
    const { data } = captured;
    void captured.image.catch(() => null);
    if (
      references.references.some(
        (r) =>
          r.target?.documentId === doc.id &&
          r.revision === doc.revision &&
          r.target?.circuit === data.circuit &&
          JSON.stringify(r.target.selection) === JSON.stringify(data.selection),
      )
    )
      return data;
    workbench.stores.conversation.getState().queueQuotation({
      documentId: doc.id,
      folderId: folder?.id,
      id: crypto.randomUUID(),
      references: [
        {
          kind: "material",
          label: data.label,
          path: "",
          text: describeSelection(data),
          revision: data.revision,
          target: {
            documentId: data.id,
            circuit: data.circuit,
            selection: data.selection,
          },
        },
      ],
    });
    return data;
  };
  const suggest = (prompt: string) => {
    if (selection.length && readable) {
      const data = attachSelection();
      if (!data) return;
      prompt = selectionPrompt(prompt, data);
    }
    // Rebinding within one folder temporarily suspends draft persistence.
    // Append new text after the saved draft is restored in that case, too.
    const staging = !ready || !state?.conversationId;
    const text = staging ? initial : draft;
    const next = text ? text + "\n" + prompt : prompt;
    if (staging) setInitial(scope, next);
    else references.setText(next);
    composerInput.current?.focus();
  };
  const workbench = useWorkbench();
  const nativeFiles = useNativeAttachments(
    visible && ready,
    (file) => {
      if (typeof file !== "string")
        return file.type.startsWith("image/")
          ? references.addImage(file)
          : references.addTemporary(file);
      // Built-in tools can only rely on the project, never the user's home.
      const path = folder && projectRelativePath(folder.path, file);
      if (!folder || !path) throw new Error(temporaryAttachmentHint);
      references.addFiles(folder.id, [path]);
    },
    onError,
    draftKey + ":" + doc?.id,
  );
  useEffect(() => {
    const clearTextCopy = (event: Event) => {
      if (!event.defaultPrevented)
        workbench.stores.files.getState().setCopiedFile(null);
    };
    window.addEventListener("copy", clearTextCopy);
    window.addEventListener("cut", clearTextCopy);
    return () => {
      window.removeEventListener("copy", clearTextCopy);
      window.removeEventListener("cut", clearTextCopy);
    };
  }, [workbench]);
  useEffect(() => {
    setEditingMessage(null);
    setRuntimeError("");
  }, [scope, state?.conversationId]);
  const turns = useMemo(
    () => (scopeReady ? segments(messages) : []),
    [scopeReady, messages],
  );
  const latestTurn = turns.at(-1)?.turn;
  const resumeTurnId =
    !busy &&
    latestTurn?.status === "interrupted" &&
    latestTurn.stoppedByUser === true &&
    !draft.trim() &&
    references.references.length === 0 &&
    !references.unresolved
      ? latestTurn.id
      : null;

  const askFromHistory = async (
    source: Message,
    question: string,
    action:
      | { followUpMessageId: string }
      | { retryTurnId: string }
      | { continueTurnId: string },
  ) => {
    if (!ready || busy || pending) throw new Error("请先等待或停止当前回答");
    const context = source.context;
    await act(async () => {
      await runtime("ask", {
        ...action,
        question,
        references:
          "continueTurnId" in action
            ? []
            : context?.references?.map((ref) => ref.id) || [],
        documentId: doc?.id,
        circuit: context?.circuit,
        selection: context?.selection || [],
      });
      conversationList.current?.latest();
    }, true);
    void refresh()
      .then(() => loadConversations())
      .catch(onError);
  };
  const continueTurn = (turnId: string) => {
    const user = turns.at(-1)?.user;
    if (user)
      void askFromHistory(user, "继续", { continueTurnId: turnId }).catch(
        onError,
      );
  };
  const newLocalConversation = async () => {
    await runtime("conversations", {
      action: "new",
      reuseEmpty:
        !draft && !references.references.length && !references.unresolved,
      draftTitle: draft,
    });
    const next = await refresh(true);
    await loadConversations();
    return next;
  };
  const switchConversation = (action: string, id?: string) => {
    if (!ready || busy || pending) return;
    return act(
      async () => {
        if (action === "new") await newLocalConversation();
        else {
          await runtime("conversations", {
            action,
            id,
            ...(action === "restore" ? { activate: true } : {}),
          });
          await refresh(true);
          await loadConversations();
        }
        if (target.current === destination) {
          showProjection(scope);
          if (action !== "archive")
            composerInput.current?.focus({ preventScroll: true });
        }
      },
      action === "select" || action === "restore",
    );
  };
  const [review, setReview] = useState<{
    folderId: string;
    conversation: string;
    id: string;
    undone?: boolean;
    warning?: string;
  } | null>(null);
  useEffect(() => {
    setReview(null);
  }, [scope, state?.conversationId]);
  // The folder history also serves manual work without a chat session.
  // While this turn owns a checkpoint, browsing must not take another one.
  useEffect(() => {
    if (!folder || !(pending || busy)) return;
    const store = workbench.stores.conversation;
    store.setState({ writingFolder: folder.id });
    return () => {
      if (store.getState().writingFolder === folder.id)
        store.setState({ writingFolder: null });
    };
  }, [folder?.id, pending, busy, workbench]);
  const reviewFiles = (change: TurnChange, warning?: string) => {
    if (!ready || busy || pending || !folder || !state?.conversationId) return;
    setReview({
      folderId: folder.id,
      conversation: state.conversationId,
      id: change.id,
      undone: change.undone,
      warning,
    });
  };
  const [serviceVersion, setServiceVersion] = useState(0);
  const modelScope = JSON.stringify([
    serviceVersion,
    scope,
    state?.conversationId,
    state?.customProvider?.id,
    state?.customProvider?.baseUrl,
    state?.customProvider?.api,
  ]);
  const modelScopeRef = useRef(modelScope);
  modelScopeRef.current = modelScope;
  useEffect(() => setModels([]), [modelScope]);
  const loadModels = async (force: boolean): Promise<ModelListResult> => {
    const response = await runtime<ModelListResult>("models", {
      refresh: force,
    });
    // Subscription model discovery can change the active model's controls
    // even on first open, before an explicit refresh.
    if (
      (force || state?.customProvider?.auth === "chatgpt") &&
      modelScope === modelScopeRef.current
    )
      await refresh();
    if (modelScope !== modelScopeRef.current)
      throw new Error("模型服务已变化，请重新打开列表");
    setModels(response.models);
    return response;
  };
  const currentModel = models.find((model) => model.model === state?.model);
  const reasoning = conversationReasoning(
    state?.reasoning ?? currentModel?.reasoning,
    state?.effort ?? "none",
    state?.defaultEffort ?? currentModel?.defaultEffort ?? "none",
  );
  const shown = doc?.circuits.find((c) => c.name === circuit);
  const readable = Boolean(
    shown && (shown.components.length || shown.wires.length),
  );
  const locked = !ready || pending || busy;
  const first = turns.length === 0;
  const placeholder = busy
    ? "可以先写草稿，回答结束后再发送"
    : first
      ? "想搭什么，或遇到了什么问题？"
      : "输入消息…";
  const canConfigureToSend =
    !locked &&
    !references.unresolved &&
    (Boolean(draft.trim()) || references.references.length > 0);
  const chooseService = () => {
    // After setup the trigger may be replaced by the selected model.
    // Give the settings dialog a stable element to restore focus to.
    composerInput.current?.focus({ preventScroll: true });
    setConfigure(true);
  };
  const empty = {
    name:
      doc || folder
        ? circuit || doc?.name || folder?.name || "电路"
        : undefined,
    circuit: readable
      ? ("existing" as const)
      : shown
        ? ("empty" as const)
        : ("none" as const),
    selected: selection.length > 0,
    onStart: onNewCircuit,
  };
  const plain =
    first && !references.references.length && !references.unresolved;

  const provider =
    state?.modelConfigurationError?.code === "unbound-history"
      ? null
      : state?.customProvider;
  const activeName = projected
    ? "Codex"
    : scopeReady && provider
      ? configurationName(provider, state?.services || [])
      : undefined;
  const activeChoice = projected
    ? "codex"
    : provider?.id
      ? "service:" + provider.id
      : null;
  // Only a first installation without a configured local service can
  // discover a default. Opening history never makes it a preference.
  const automaticCodex =
    codex && !state?.services.length && !state?.defaultServiceId;
  const useCodex = state?.preferCodex || automaticCodex;
  const selectedChoice = useCodex
    ? "codex"
    : state?.defaultServiceId
      ? "service:" + state.defaultServiceId
      : null;
  const imageNotice =
    !needsService &&
    references.references.some((r) => r.hasImage) &&
    state?.vision !== true;
  const unsupported = imageNotice && state?.vision === false;
  // The runtime keeps a blank record for the editor. Only offer work the
  // user can return to, including drafts made entirely of attachments.
  const savedDrafts = useMemo(() => {
    const saved = new Map<string, string>();
    if (scopeReady) {
      for (const c of conversations) {
        if (c.id === state?.conversationId) continue;
        const key = draftPrefix + c.id;
        const text = [
          localStorage.getItem(key)?.trim(),
          ...loadDraftReferences(key).map((ref) => ref.label),
          references.jobs.some((job) => job.key === key) ? "待发送引用" : "",
        ]
          .filter(Boolean)
          .join("\n");
        if (text) saved.set(c.id, text);
      }
    }
    return saved;
  }, [
    scopeReady,
    draftPrefix,
    state?.conversationId,
    conversations,
    references.jobs,
  ]);
  const localDraft =
    draft.trim().split("\n")[0]?.slice(0, 60) ||
    references.references[0]?.label ||
    (references.unresolved ? "待发送引用" : "");
  const localList = scopeReady
    ? conversations.flatMap((item) => {
        const current = item.id === state?.conversationId;
        const text = current
          ? [draft.trim(), ...references.references.map((ref) => ref.label)]
              .filter(Boolean)
              .join("\n")
          : savedDrafts.get(item.id);
        const label = current ? localDraft : text?.split("\n")[0].slice(0, 60);
        const hasHistory = current ? !first : !!item.preview;
        if (
          !item.customTitle &&
          !item.archived &&
          !hasHistory &&
          !label &&
          item.title === "新对话"
        )
          return [];
        return [
          {
            ...item,
            title:
              !item.customTitle && !hasHistory && label ? label : item.title,
            draft: text,
            source: label ? (hasHistory ? "有草稿" : "草稿") : undefined,
          },
        ];
      })
    : [];
  // Never let a late availability check redirect a draft or replace an
  // already configured service. Only decide on a pristine workspace.
  const openCodexOnFirstVisit =
    visible &&
    useCodex &&
    plain &&
    !locked &&
    !requestedHere &&
    !localChosen &&
    !threads.length &&
    !configure &&
    !draft &&
    !initial &&
    !localStorage.getItem(draftKey) &&
    !loadDraftReferences(draftKey).length &&
    !localList.length &&
    !conversations.some((c) => c.preview || c.title !== "新对话");
  useEffect(() => {
    if (openCodexOnFirstVisit && !startRequest) newProjection(scope);
  }, [openCodexOnFirstVisit, startRequest, scope, newProjection]);
  const fresh = () => {
    if (useCodex) newProjection(scope);
    else switchConversation("new");
  };
  useEffect(() => {
    if (!startRequest) return;
    const requests = workbench.stores.conversation.getState();
    if (requests.startRequest !== startRequest) return;
    const matches =
      startRequest.document === doc?.id && startRequest.folder === folder?.id;
    if (
      matches &&
      panelVisible &&
      !runtimeError &&
      (!ready || pending || (desktop() && !discovery.status))
    )
      return;
    requests.setStartRequest(null);
    if (matches && panelVisible && (projected || !runtimeError)) fresh();
  }, [
    startRequest,
    panelVisible,
    ready,
    runtimeError,
    busy,
    doc?.id,
    folder?.id,
    projected,
    discovery.status,
    useCodex,
    pending,
  ]);

  const chooseConfiguration = (id: string) =>
    act(async () => {
      const changed = () =>
        target.current !== destination || bound.current !== destination;
      if (changed() || !ready || busy)
        throw new Error("当前工作区已改变，请重新选择。");
      const transfer = projected
        ? isDraft(projected) &&
          !projected.materials?.length &&
          !projected.attaching &&
          !projected.submitting
        : plain && !requestedHere;
      if (id === selectedChoice && (!transfer || id === activeChoice)) return;
      if (id === "codex") {
        if (!codex) throw new Error("Codex 暂不可用，请重新检查。");
        await runtime("defaultProvider", { codex: true });
      } else {
        const service = state?.services.find(
          (item) => "service:" + item.id === id,
        );
        if (!service?.id) throw new Error("服务已变化，请重新选择。");
        await runtime("defaultProvider", {
          id: service.id,
          ...(transfer && !projected && state?.conversationId
            ? { draftId: state.conversationId }
            : {}),
        });
      }
      await refresh();
      if (changed() || !transfer || id === activeChoice) return;
      if (!projected) {
        if (id === "codex") {
          newProjection(scope, draft);
          if (draft) references.setText("");
        }
        return;
      }
      // The local editor behind Codex may hold another conversation.
      // Only reuse an empty editor, exactly as for “+”.
      const next = await newLocalConversation();
      if ("service:" + next.customProvider?.id !== id || next.messages?.length)
        throw new Error("对话或服务已变化，草稿仍保留在 Codex。");
      const store = workbench.stores.conversation.getState();
      const current = store.projections.find(
        (t) => t.scope === scope && t.link === projected.link && t.active,
      );
      if (
        changed() ||
        !current ||
        current.submitting ||
        current.attaching ||
        current.materials?.length
      )
        return;
      if (current.draft) {
        setInitial(scope, current.draft);
        store.updateProjection(scope, current.link, () => ({ draft: "" }));
      }
      showProjection(scope);
    }, true);
  const linked = threads.flatMap((t) => {
    const label = draftTitle(t);
    if (isDraft(t) && !label && !t.attaching && !t.submitting) return [];
    return [
      {
        title: isDraft(t) ? label || "正在附上选区…" : t.title || "未命名对话",
        source: isDraft(t) ? "Codex 草稿" : label ? "Codex · 有草稿" : "Codex",
        draft: [t.draft, ...(t.materials ?? []).map((m) => m.label)]
          .filter(Boolean)
          .join("\n"),
        link: t.link,
      },
    ];
  });
  const starting = projected ? isDraft(projected) : first;
  const setup = (
    <Button
      type="button"
      variant="ghost"
      color="gray"
      className="composer-setup"
      disabled={locked}
      onClick={chooseService}
    >
      选择模型
      <ChevronDown size={16} aria-hidden />
    </Button>
  );
  const current = conversations.find((c) => c.id === state?.conversationId);
  const canStart =
    !starting ||
    !!(projected ? draftTitle(projected) : localDraft || current?.customTitle);
  const heading = projected
    ? starting
      ? "新对话"
      : projected.title || "未命名对话"
    : scopeReady
      ? current?.title
      : undefined;
  const settingsButton = panelVisible && (
    <Button
      className="assistant-settings"
      variant="ghost"
      color="gray"
      data-tip={activeName ? "助手设置 · " + activeName : "助手设置"}
      aria-description={activeName}
      aria-label="助手设置"
      onClick={() => setConfigure(true)}
    >
      {activeName && <span>{activeName}</span>}
      <Settings2 size={16} aria-hidden />
    </Button>
  );
  const picker = panelVisible && (
    <ConversationPicker
      key={folder ? scope : JSON.stringify([scope, doc?.path])}
      scope={scope}
      title={heading}
      threads={linked}
      catalog={codex}
      onThread={desktop() ? (link) => showProjection(scope, link) : undefined}
      conversations={localList}
      active={projected?.link || state?.conversationId || null}
      disabled={locked}
      onSelect={(id) =>
        id === state?.conversationId
          ? showProjection(scope)
          : switchConversation("select", id)
      }
      onRestore={(id) => switchConversation("restore", id)}
      onExport={scopeReady ? () => setExportOpen(true) : undefined}
    />
  );
  const newButton = canStart && (
    <IconButton
      variant="ghost"
      color="gray"
      data-tip="新建对话"
      aria-label="新建对话"
      disabled={locked && !useCodex}
      onClick={fresh}
    >
      <Plus size={16} />
    </IconButton>
  );
  const userMessage = (m: Message) => (
    <div className="message user">
      {m.text}
      {references.renderContext(m.context)}
      <div className="message-actions">
        <CopyButton text={m.text || ""} onError={onError} />
        {!busy && m.canEdit && (
          <IconButton
            variant="ghost"
            color="gray"
            data-tip="改写后追问"
            aria-label="改写后追问"
            disabled={locked}
            onClick={() => setEditingMessage(m)}
          >
            <Pencil size={16} />
          </IconButton>
        )}
      </div>
    </div>
  );
  return (
    <AssistantRuntimeProvider runtime={references.assistant}>
      {projected && (
        <CodexPanel
          key={JSON.stringify([scope, projected.link])}
          thread={projected}
          picker={picker}
          newButton={newButton}
          empty={empty}
          discovery={discovery}
          settingsButton={settingsButton}
          setup={setup}
          quote={quotation}
          take={onQuoted}
          referenceDrop={!!referenceDrop}
          visible={panelVisible}
        />
      )}
      <div
        className="chat"
        style={visible ? undefined : { display: "none" }}
        // Files dragged from the tree or the desktop become references here.
        data-reference-drop={ready && visible ? "" : undefined}
        data-image-drop={ready && visible ? "" : undefined}
      >
        {review &&
          folder?.id === review.folderId &&
          state?.conversationId === review.conversation && (
            <FileHistoryDialog
              key={review.id}
              folder={folder}
              turn={review}
              writing={locked}
              onClose={() => setReview(null)}
              onChanged={onFilesChanged}
              run={(undo) =>
                act(async () => {
                  if (
                    locked ||
                    bound.current !== destination ||
                    target.current !== destination
                  )
                    throw new Error("当前工作区已改变，请重新查看文件改动。");
                  await undo();
                  await runtime("markUndone", { changeId: review.id });
                }, true)
              }
            />
          )}
        {visible && editingMessage && (
          <FollowUpDialog
            source={editingMessage}
            references={references.renderContext(editingMessage.context)}
            disabled={locked}
            onSend={(question) =>
              askFromHistory(editingMessage, question, {
                followUpMessageId: editingMessage.id,
              })
            }
            onSentFocus={() =>
              composerInput.current?.focus({ preventScroll: true })
            }
            onClose={() => setEditingMessage(null)}
          />
        )}
        {renameConversation && (
          <TextPrompt
            title="重命名对话"
            initial={
              conversations.find((c) => c.id === state?.conversationId)?.title
            }
            onClose={() => setRenameConversation(false)}
            onSubmit={async (title) => {
              await runtime("conversations", {
                action: "rename",
                id: state?.conversationId,
                title,
              });
              await loadConversations();
            }}
          />
        )}
        {exportOpen && scopeReady && (
          <ConversationExport
            key={workspaceKey}
            workspaceKey={workspaceKey}
            active={state?.conversationId}
            workspaceName={folder?.name || doc?.name || "电路"}
            conversations={conversations}
            onClose={() => setExportOpen(false)}
          />
        )}
        <div className="chat-header">
          {visible && picker}
          {visible && !preparing && newButton}
          {visible &&
            !preparing &&
            (canStart || conversations.some((c) => c.archived)) && (
              <Menu label="对话操作">
                <MenuItem
                  disabled={!scopeReady}
                  onSelect={() => setExportOpen(true)}
                >
                  导出会话…
                </MenuItem>
                <MenuItem
                  disabled={locked || !state?.conversationId}
                  onSelect={() => setRenameConversation(true)}
                >
                  重命名…
                </MenuItem>
                <MenuItem
                  disabled={locked || !state?.conversationId}
                  onSelect={() =>
                    switchConversation(
                      "archive",
                      state?.conversationId || undefined,
                    )
                  }
                >
                  归档
                </MenuItem>
              </Menu>
            )}
          {visible && settingsButton}
          {visible && <ReviewClose />}
        </div>
        {(runtimeError ||
          (scopeReady &&
            (state?.detail || state?.modelConfigurationError))) && (
          <div className="error-bar" role="alert">
            <span>
              {runtimeError ||
                state?.modelConfigurationError?.message ||
                state?.detail}
            </span>
            {!runtimeError && state?.modelConfigurationError ? (
              <Button
                variant="ghost"
                color="gray"
                onClick={() => setConfigure(true)}
              >
                {state.services.length ? "选择模型服务" : "添加模型服务"}
              </Button>
            ) : (
              <Button
                variant="ghost"
                color="gray"
                onClick={() => void reconnect()}
              >
                重新连接
              </Button>
            )}
          </div>
        )}
        {configure && (
          <ProviderSettings
            services={state?.services || []}
            provider={projected ? null : provider || null}
            choice={{
              selected: selectedChoice,
              choose: chooseConfiguration,
              currentName:
                selectedChoice && activeChoice !== selectedChoice
                  ? activeName
                  : undefined,
              start: () => {
                setConfigure(false);
                fresh();
              },
            }}
            discovery={desktop() ? discovery : undefined}
            preserveConversation={!!projected || !!provider || !plain}
            defaultServiceId={state?.defaultServiceId}
            conversationId={
              ready && !projected && (!first || needsService)
                ? state?.conversationId
                : null
            }
            hasHistory={messages.some((message) => message.type === "user")}
            configurationError={
              projected ? undefined : state?.modelConfigurationError?.message
            }
            busy={locked || !!projected?.attaching || !!projected?.submitting}
            request={runtime}
            onSaved={async () => {
              setServiceVersion((version) => version + 1);
              const updated = await refresh();
              // Adding the first API or account must not change a checked Codex card.
              if (
                automaticCodex &&
                !updated.preferCodex &&
                updated.defaultServiceId
              ) {
                await runtime("defaultProvider", { codex: true });
                await refresh();
              }
            }}
            onClose={() => setConfigure(false)}
          />
        )}
        {!first && (
          <ConversationList
            key={draftKey}
            ref={conversationList}
            visible={visible}
            items={turns}
            empty={null}
            renderItem={(segment, index) => {
              const live =
                busy &&
                index === turns.length - 1 &&
                (!segment.turn || segment.turn.status === "running");
              const user = segment.user;
              const last = index === turns.length - 1 ? segment.turn : null;
              const failure = last?.status === "failed" ? last : null;
              return (
                <Fragment key={segment.key}>
                  {user && !segment.turn?.retryOf && userMessage(user)}
                  <Turn
                    segment={segment}
                    live={live}
                    notice={
                      live && state?.transmission?.phase === "retrying"
                        ? state.transmission.message
                        : null
                    }
                    locked={locked}
                    onReview={reviewFiles}
                    onContinue={
                      user &&
                      last &&
                      ((failure &&
                        (!failure.recovery ||
                          failure.recovery === "continue")) ||
                        (last.status === "interrupted" && !last.stoppedByUser))
                        ? () => continueTurn(last.id)
                        : undefined
                    }
                    onRetry={
                      failure?.recovery === "retry" && user
                        ? () =>
                            void askFromHistory(user, user.text || "", {
                              retryTurnId: failure.id,
                            }).catch(onError)
                        : undefined
                    }
                    onError={onError}
                    onConfigure={
                      failure?.recovery === "settings"
                        ? chooseService
                        : failure?.recovery === "model"
                          ? () =>
                              openModels.current
                                ? openModels.current()
                                : chooseService()
                          : undefined
                    }
                    onEdit={
                      failure &&
                      user?.canEdit &&
                      failure.recovery &&
                      ["settings", "model", "review"].includes(failure.recovery)
                        ? () => setEditingMessage(user)
                        : undefined
                    }
                    onFollowReference={
                      onFollowReference
                        ? (href, item) =>
                            onFollowReference(href, {
                              ...item,
                              context: item.context || user?.context,
                            })
                        : undefined
                    }
                  />
                </Fragment>
              );
            }}
          />
        )}
        <ChatEmpty first={first} {...empty} onSuggest={suggest}>
          <ComposerPrimitive.AttachmentDropzone asChild>
            <ComposerPrimitive.Root
              className="ui-message-composer composer local-composer"
              aria-label="消息编辑器"
              onSubmit={(event) => {
                // The editor requests submission on Enter. The arrow uses its
                // own action. Never submit via a nested control like a preview.
                if (
                  event.nativeEvent.submitter ||
                  busy ||
                  (!draft.trim() && !references.references.length)
                ) {
                  event.preventDefault();
                  return;
                }
                if (unsupported) {
                  event.preventDefault();
                  return;
                }
                if (!needsService) return;
                event.preventDefault();
                if (canConfigureToSend) chooseService();
              }}
              data-reference-drop={
                referenceDrop || nativeFiles.hovering || undefined
              }
            >
              {references.composer}
              {imageNotice && (
                <div className="composer-image-notice" role="status">
                  {unsupported
                    ? "当前模型未启用图片，请换模型或移除图片。"
                    : "尚不确定当前模型能否接收图片，可以尝试发送。"}
                </div>
              )}
              {preparing ? (
                <textarea
                  key={scope}
                  disabled={busy || pending}
                  ref={composerInput}
                  aria-label="消息"
                  className="ui-message-composer-input composer-input"
                  placeholder={placeholder}
                  value={initial}
                  onFocus={() => {
                    keepFocus.current = true;
                  }}
                  onBlur={() => {
                    keepFocus.current = false;
                  }}
                  onChange={(event) =>
                    setInitial(scope, event.currentTarget.value)
                  }
                  onPaste={(event) =>
                    pasteThread(event, (link) => showProjection(scope, link))
                  }
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !isComposing(event.nativeEvent)
                    )
                      event.preventDefault();
                  }}
                />
              ) : (
                <ComposerPrimitive.Input
                  ref={composerInput}
                  className="ui-message-composer-input composer-input"
                  placeholder={placeholder}
                  aria-label="消息"
                  render={<textarea />}
                  cancelOnEscape={false}
                  unstable_focusOnRunStart={false}
                  unstable_focusOnThreadSwitched={false}
                  onKeyDown={(event) => {
                    // While running the editor would insert a newline. Once
                    // idle, let the form check both text and attachments.
                    if (
                      busy &&
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !isComposing(event.nativeEvent)
                    ) {
                      event.preventDefault();
                    }
                  }}
                  onPaste={(event) => {
                    if (
                      !references.references.length &&
                      !references.unresolved &&
                      pasteThread(event, (link) => showProjection(scope, link))
                    )
                      return;
                    const files = workbench.stores.files.getState();
                    const copied = files.copiedFile;
                    if (!copied || !ready || event.clipboardData.files.length)
                      return;
                    if (
                      copied.text !==
                        event.clipboardData.getData("text/plain") ||
                      copied.folderId !== folder?.id
                    ) {
                      files.setCopiedFile(null);
                      return;
                    }
                    event.preventDefault();
                    references.addFiles(copied.folderId, [copied.path]);
                  }}
                />
              )}
              {busy && (draft.trim() || references.references.length > 0) && (
                <Text
                  role="status"
                  kind="meta"
                  color="gray"
                  className="composer-busy"
                >
                  草稿未发送。可停止回答后再发送。
                </Text>
              )}
              <MessageComposer.Actions>
                {preparing || needsService ? (
                  setup
                ) : (
                  <>
                    <ModelPicker
                      openModelsRef={openModels}
                      scope={modelScope}
                      composer={composerInput}
                      placement={first ? "bottom" : "top"}
                      reasoning={
                        reasoning && {
                          ...reasoning,
                          select: async (effort) => {
                            await runtime("selectModel", {
                              model: state?.model,
                              effort,
                            });
                            await refresh();
                          },
                        }
                      }
                      model={state?.model || null}
                      name={currentModel?.name || currentModel?.label}
                      disabled={!ready || pending}
                      busy={busy}
                      configurationError={
                        state?.modelConfigurationError?.message
                      }
                      allowCustom={Boolean(
                        state?.customProvider &&
                        state.customProvider.auth !== "chatgpt",
                      )}
                      load={loadModels}
                      select={async (model) => {
                        if (model.model === state?.model) return;
                        await runtime("selectModel", {
                          model: model.model,
                          effort:
                            state?.effort &&
                            model.reasoning &&
                            acceptsReasoning(model.reasoning, state.effort)
                              ? state.effort
                              : (model.defaultEffort ?? "none"),
                        });
                        await refresh();
                      }}
                    />
                    <ContextUsageRing
                      usage={scopeReady ? state?.contextUsage : null}
                    />
                  </>
                )}
                {ready &&
                  selection.length > 0 &&
                  !references.references.some(
                    (r) =>
                      r.target?.documentId === doc?.id &&
                      r.revision === doc?.revision &&
                      r.target?.circuit === circuit &&
                      JSON.stringify(r.target.selection) ===
                        JSON.stringify(selection),
                  ) && (
                    <Button
                      type="button"
                      variant="ghost"
                      color="gray"
                      disabled={pending || references.pending}
                      onClick={() => {
                        attachSelection();
                        composerInput.current?.focus();
                      }}
                    >
                      <Plus size={16} />
                      附上选区
                    </Button>
                  )}
                {desktop() ? (
                  <IconButton
                    type="button"
                    disabled={!ready}
                    aria-label="添加附件"
                    data-tip="添加附件"
                    onClick={nativeFiles.choose}
                  >
                    <Paperclip size={16} />
                  </IconButton>
                ) : (
                  <ComposerPrimitive.AddAttachment asChild>
                    <IconButton
                      type="button"
                      aria-label="添加附件"
                      data-tip="添加附件"
                    >
                      <Paperclip size={16} />
                    </IconButton>
                  </ComposerPrimitive.AddAttachment>
                )}
                {preparing || needsService ? (
                  <IconButton
                    type="button"
                    variant="solid"
                    radius="full"
                    className="composer-send"
                    aria-label="发送"
                    data-tip="先选择模型"
                    data-tip-key="Enter"
                    disabled={!canConfigureToSend}
                    onClick={chooseService}
                  >
                    <ArrowUp size={18} strokeWidth={2.2} />
                  </IconButton>
                ) : busy ? (
                  <IconButton
                    type="button"
                    variant="solid"
                    radius="full"
                    className="composer-stop"
                    aria-label="停止回答"
                    data-tip={stopping ? "正在停止…" : "停止回答"}
                    disabled={stopping}
                    onClick={() => {
                      setStopping(true);
                      void runtime("stop")
                        .then(() => refresh())
                        .catch((error) => {
                          setStopping(false);
                          onError(error);
                        });
                    }}
                  >
                    <Square size={16} />
                  </IconButton>
                ) : resumeTurnId ? (
                  <IconButton
                    type="button"
                    variant="solid"
                    radius="full"
                    aria-label="继续回答"
                    data-tip="发送「继续」，接着上次的进度回答"
                    disabled={!ready || pending}
                    onClick={() => continueTurn(resumeTurnId)}
                  >
                    <Play size={16} />
                  </IconButton>
                ) : (
                  <ComposerPrimitive.Send asChild disabled={unsupported}>
                    <IconButton
                      type="button"
                      variant="solid"
                      radius="full"
                      className="composer-send"
                      aria-label="发送"
                      data-tip="发送"
                      data-tip-key="Enter"
                    >
                      <ArrowUp size={18} strokeWidth={2.2} />
                    </IconButton>
                  </ComposerPrimitive.Send>
                )}
              </MessageComposer.Actions>
            </ComposerPrimitive.Root>
          </ComposerPrimitive.AttachmentDropzone>
        </ChatEmpty>
      </div>
    </AssistantRuntimeProvider>
  );
}
