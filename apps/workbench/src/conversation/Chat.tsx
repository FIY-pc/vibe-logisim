import { isComposing } from "../shared/shortcuts";
import { ReviewClose } from "../shell/ReviewClose";
import {
  ActionRow,
  Button,
  IconButton,
  MessageComposer,
  TextArea,
} from "../design/ui";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
} from "@assistant-ui/react";
import { useWorkbench } from "../app/provider";
import { useImageDrop } from "./useImageDrop";
import {
  ArrowUpRight,
  BookOpen,
  CircuitBoard,
  Pencil,
  Paperclip,
  Plus,
  Play,
  ScanSearch,
  Send,
  Settings2,
  Square,
  Timer,
} from "lucide-react";
import type { JsonValue } from "../generated/serde_json/JsonValue";
import { subscribeEvents } from "../shared/events";
import { Menu, MenuItem } from "../shared/Menu";
import type { Quotation } from "./references";
import { useConversation } from "../app/hooks";
import { command } from "../shared/transport";
import type { Document } from "../shared/types";
import { useChatReferences } from "./ChatReferences";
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
import {
  ProviderSettings,
  type ProviderConfiguration,
} from "./ProviderSettings";
import { TextPrompt } from "../shared/TextPrompt";
import { Select } from "../shared/Select";
import { useAutoSize } from "../shared/useAutoSize";
import { ConversationExport } from "./ConversationExport";
import { ChatEmpty } from "./ChatEmpty";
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
  customProvider: Partial<ProviderConfiguration> | null;
  services: ProviderConfiguration[];
  defaultServiceId?: string | null;
  /** The conversation; only `history` carries it. */
  messages?: Message[];
  /** The stream retry notice while the model service is busy. */
  transmission?: { phase: string; message: string } | null;
  modelConfigurationError?: { message: string } | null;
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
// One-click first prompts. Build prompts adapt to what is open: an empty
// circuit is built in place, otherwise a new file keeps existing work intact.
const STARTER_HOW =
  "优先用结构化的电路工具放置元件和连线，再用仿真核对真值表；用清晰的连线和布局表达电路。";
function starterActions(
  emptyOpen: boolean,
  readable: boolean,
  selected: boolean,
  standalone: boolean,
) {
  const adder = {
    id: "build",
    label: "构建一个全加器",
    icon: CircuitBoard,
    prompt:
      (emptyOpen
        ? "在当前打开的这个空电路里构建一个全加器，输入为 A、B、Cin，输出为 Sum、Cout。"
        : standalone
          ? "请在当前文档中添加一个新的全加器子电路，保留已有定义，输入为 A、B、Cin，输出为 Sum、Cout。"
          : "帮我在工作区中新建一份全加器电路，输入为 A、B、Cin，输出为 Sum、Cout。保留已有文件。") +
      STARTER_HOW +
      "最后简要说明原理和如何操作它。",
  };
  if (!readable)
    return [
      adder,
      {
        id: "explain",
        label: "认识与门、或门和非门",
        icon: BookOpen,
        prompt:
          "我是逻辑电路新手。用简单的输入输出例子，讲解与门、或门和非门分别做什么，以及怎样在画布上操作和观察它们。",
      },
      {
        id: "check",
        label: "构建一个计数器",
        icon: Timer,
        prompt:
          (emptyOpen
            ? "在当前打开的这个空电路里构建一个四位二进制计数器，带时钟和复位输入，能直观看到计数变化。"
            : "帮我在工作区中新建一份四位二进制计数器电路，带时钟和复位输入，能直观看到计数变化。保留已有文件。") +
          STARTER_HOW +
          "最后简要说明怎么启动、单步和复位。",
      },
    ];
  const target = selected ? "选中的部分" : "当前电路";
  return [
    adder,
    {
      id: "explain",
      label: `讲解一下${target}`,
      icon: BookOpen,
      prompt: `请结合实际电路讲解${target}：它要完成什么功能，输入和输出是什么，信号怎样流动，各部分为什么这样连接。用初学者能理解的方式说明，先不要修改文件。`,
    },
    {
      id: "check",
      label: selected ? "检查选中部分的问题" : "检查电路中的问题",
      icon: ScanSearch,
      prompt: `帮我检查${target}中可能的问题，结合实际连线、元件属性和可用的运行反馈，指出具体位置和原因。不确定的地方请说明，先不要修改文件。`,
    },
  ];
}
const runtime = <T,>(method: string, args: unknown = {}) =>
  command<T>({ op: "agent", method, args: args as JsonValue });
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const defaultEfforts = [
  ["none", "默认"],
  ["low", "轻度"],
  ["medium", "中"],
  ["high", "高"],
  ["xhigh", "极高"],
  ["max", "最高"],
];

export function Chat({
  onNewCircuit,
  visible,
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
    [editingMessage, setEditingMessage] = useState<Message | null>(null),
    [editedText, setEditedText] = useState("");
  // Projects share a conversation; standalone circuits retain their own scope.
  const scope = folder ? folder.id : doc ? "document:" + doc.id : "global";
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
  const editInput = useRef<HTMLTextAreaElement>(null);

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
    if ((!visible && !busy) || bound.current === destination) return;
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
      setBoundTo(destination);
      setRuntimeError("");
      await loadConversations();
    }).catch(async (error) => {
      if (!current()) return;
      // Another folder's turn is still running; the binding follows its end.
      const next = await refresh().catch(() => null);
      if (current() && !next?.busy) setRuntimeError(errorText(error));
    });
  }, [destination, busy, connection, visible]);
  const reconnect = () =>
    runtime("reconnect")
      .then(() => {
        setRuntimeError("");
        bound.current = null;
        setConnection((value) => value + 1);
      })
      .catch((error) => setRuntimeError(errorText(error)));

  const draftKey = scopeReady
    ? "vibe.draft:" + workspaceKey + ":" + (state?.conversationId || "")
    : "";
  useAutoSize(editInput, editedText);
  // Editing a question starts typing at its end, as the composer would.
  useEffect(() => {
    const input = editInput.current;
    if (!editingMessage || !input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [editingMessage]);
  const cancelEdit = () => {
    setEditingMessage(null);
    requestAnimationFrame(() => composerInput.current?.focus());
  };
  const references = useChatReferences({
    draftKey,
    documentId: doc?.id,
    quotation,
    onQuoted,
    onError,
    ready: ready && Boolean(state?.conversationId),
    busy,
    sendDisabled: pending || !state?.available,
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
  const draft = references.text;
  // Hidden panes have zero width in WebKit; retain the workspace-aware sizing.
  useAutoSize(composerInput, draft);
  const changeDraft = references.setText;
  const workbench = useWorkbench();
  const nativeImageDrop = useImageDrop(
    ready,
    references.addImage,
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
    setEditedText("");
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

  const send = (text = draft) => {
    if (!ready || busy || references.unresolved) return;
    if (text !== draft) changeDraft(text);
    references.send();
  };
  /** Editing intentionally replaces the conversation from this question. */
  const resubmit = (message: Message, text: string) => {
    if (
      !ready ||
      (!text.trim() && !message.context?.references?.length) ||
      busy
    )
      return;
    conversationList.current?.latest();
    void act(async () => {
      await runtime("ask", {
        question: text,
        references:
          message.context?.references?.map((reference) => reference.id) || [],
        documentId: doc?.id,
        circuit: circuit ?? undefined,
        selection,
        editMessageId: message.id,
      });
      setEditingMessage(null);
      await refresh();
      await loadConversations();
    });
  };
  const continueTurn = (turnId: string) => {
    if (!ready || busy || pending) return;
    conversationList.current?.latest();
    void act(async () => {
      await runtime("ask", {
        question: "继续",
        references: [],
        documentId: doc?.id,
        circuit: circuit ?? undefined,
        selection,
        continueTurnId: turnId,
      });
      await refresh();
      await loadConversations();
    });
  };
  const switchConversation = (action: string, id?: string) => {
    if (!ready || busy) return;
    void act(async () => {
      await runtime("conversations", { action, id });
      await refresh(true);
      await loadConversations();
    });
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
  const startRequest = useConversation((state) => state.startRequest);
  useEffect(() => {
    if (!startRequest) return;
    const requests = workbench.stores.conversation.getState();
    if (requests.startRequest !== startRequest) return;
    const matches =
      startRequest.document === doc?.id && startRequest.folder === folder?.id;
    if (matches && visible && !busy && (!ready || runtimeError)) return;
    requests.setStartRequest(null);
    if (matches && visible && !runtimeError) switchConversation("new");
  }, [startRequest, visible, ready, runtimeError, busy, doc?.id, folder?.id]);

  const modelScope = JSON.stringify([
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
    if (modelScope !== modelScopeRef.current)
      throw new Error("模型服务已变化，请重新打开列表");
    setModels(response.models);
    return response;
  };
  const currentModel = models.find((model) => model.model === state?.model);
  const effortOptions = [...defaultEfforts];
  if (state?.effort && !effortOptions.some(([value]) => value === state.effort))
    effortOptions.unshift([state.effort, state.effort]);
  const shown = doc?.circuits.find((c) => c.name === circuit);
  const readable = Boolean(
    shown && (shown.components.length || shown.wires.length),
  );
  const locked = !ready || pending || busy;
  const userMessage = (m: Message) => (
    <div className="message user">
      {editingMessage?.id === m.id ? (
        <div className="message-edit">
          <TextArea
            ref={editInput}
            className="message-edit-input"
            aria-label="编辑消息"
            value={editedText}
            onChange={(e) => setEditedText(e.target.value)}
            onKeyDown={(e) => {
              if (isComposing(e.nativeEvent)) return;
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                resubmit(m, editedText);
              } else if (e.key === "Escape" && !pending) {
                e.preventDefault();
                cancelEdit();
              }
            }}
          />
          <div className="message-edit-actions">
            <Button
              variant="ghost"
              color="gray"
              disabled={pending}
              onClick={cancelEdit}
            >
              取消
            </Button>
            <Button
              variant="solid"
              disabled={
                pending ||
                (!editedText.trim() && !m.context?.references?.length)
              }
              onClick={() => resubmit(m, editedText)}
            >
              重新发送
            </Button>
          </div>
        </div>
      ) : (
        m.text
      )}
      {references.renderContext(m.context)}
      {!editingMessage && (
        <div className="message-actions">
          <CopyButton text={m.text || ""} onError={onError} />
          {!busy && m.canEdit && (
            <IconButton
              variant="ghost"
              color="gray"
              data-tip="编辑并重新发送"
              aria-label="编辑并重新发送"
              disabled={pending}
              onClick={() => {
                setEditingMessage(m);
                setEditedText(m.text || "");
              }}
            >
              <Pencil size={16} />
            </IconButton>
          )}
        </div>
      )}
    </div>
  );
  return (
    <AssistantRuntimeProvider runtime={references.assistant}>
      <div
        className="chat"
        style={visible ? undefined : { display: "none" }}
        // Files dragged from the tree or the desktop become references here.
        data-reference-drop={ready ? "" : undefined}
        data-image-drop={ready ? "" : undefined}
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
            workspaceName={folder?.name || doc?.name || "电路"}
            conversations={conversations}
            onClose={() => setExportOpen(false)}
          />
        )}
        <div className="chat-header">
          <ConversationPicker
            conversations={conversations}
            active={state?.conversationId || null}
            disabled={locked}
            onSelect={(id) => switchConversation("select", id)}
            onRestore={(id) => switchConversation("restore", id)}
            onExport={scopeReady ? () => setExportOpen(true) : undefined}
          />
          <IconButton
            variant="ghost"
            color="gray"
            data-tip="新建对话"
            aria-label="新建对话"
            disabled={locked}
            onClick={() => switchConversation("new")}
          >
            <Plus size={16} />
          </IconButton>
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
          <IconButton
            variant="ghost"
            color="gray"
            data-tip="AI 设置"
            aria-label="AI 设置"
            onClick={() => setConfigure(!configure)}
          >
            <Settings2 size={16} />
          </IconButton>
          {visible && <ReviewClose />}
        </div>
        {(!runtimeError || turns.length > 0) &&
          (runtimeError || state?.detail || state?.modelConfigurationError) && (
            <div className="error-bar" role="alert">
              {runtimeError ||
                state?.modelConfigurationError?.message ||
                state?.detail}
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
            provider={state?.customProvider || null}
            defaultServiceId={state?.defaultServiceId}
            conversationId={ready ? state?.conversationId : null}
            hasHistory={messages.some((message) => message.type === "user")}
            configurationError={state?.modelConfigurationError?.message}
            busy={pending || busy}
            request={runtime}
            onSaved={async () => {
              setModels([]);
              await refresh();
            }}
            onClose={() => setConfigure(false)}
          />
        )}
        <ConversationList
          key={draftKey}
          ref={conversationList}
          visible={visible}
          items={turns}
          empty={
            <ChatEmpty
              phase={
                !folder && !doc
                  ? "start"
                  : runtimeError
                    ? "error"
                    : !ready
                      ? "connecting"
                      : !state?.services.length
                        ? "configure"
                        : "ready"
              }
              error={runtimeError}
              documentName={doc?.name}
              standalone={!folder}
              onStart={onNewCircuit}
              onConfigure={() => setConfigure(true)}
              onReconnect={() => void reconnect()}
            >
              {!draft.trim() && (
                <div className="conversation-starters">
                  {starterActions(
                    Boolean(shown) && !readable,
                    readable,
                    selection.length > 0,
                    !folder,
                  ).map((starter) => (
                    <ActionRow
                      variant="soft"
                      color="gray"
                      key={starter.id}
                      className="conversation-starter"
                      data-tip="立即发送"
                      disabled={
                        locked || references.unresolved || !state?.available
                      }
                      onClick={() => {
                        changeDraft(starter.prompt);
                        send(starter.prompt);
                      }}
                    >
                      <starter.icon size={16} />
                      <span>{starter.label}</span>
                      <ArrowUpRight size={16} />
                    </ActionRow>
                  ))}
                </div>
              )}
            </ChatEmpty>
          }
          renderItem={(segment, index) => {
            const live =
              busy &&
              index === turns.length - 1 &&
              (!segment.turn || segment.turn.status === "running");
            const user = segment.user;
            return (
              <Fragment key={segment.key}>
                {user && userMessage(user)}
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
                    index === turns.length - 1 &&
                    segment.turn &&
                    (segment.turn.status === "failed" ||
                      (segment.turn.status === "interrupted" &&
                        !segment.turn.stoppedByUser))
                      ? () => continueTurn(segment.turn!.id)
                      : undefined
                  }
                  onError={onError}
                  onConfigure={
                    index === turns.length - 1 &&
                    segment.turn?.status === "failed" &&
                    segment.turn.recovery === "settings"
                      ? () => setConfigure(true)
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
        {(folder || doc) && (
          <ComposerPrimitive.AttachmentDropzone asChild>
            <ComposerPrimitive.Root
              className="ui-message-composer composer"
              aria-label="消息编辑器"
              data-reference-drop={
                referenceDrop || nativeImageDrop || undefined
              }
            >
              {references.composer}
              <ComposerPrimitive.Input
                ref={composerInput}
                className="ui-message-composer-input composer-input"
                placeholder="描述你的想法，或粘贴图片与文件…"
                aria-label="消息"
                render={<textarea />}
                cancelOnEscape={false}
                unstable_focusOnRunStart={false}
                unstable_focusOnThreadSwitched={false}
                onKeyDown={(event) => {
                  if (
                    resumeTurnId &&
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !isComposing(event.nativeEvent)
                  ) {
                    event.preventDefault();
                    continueTurn(resumeTurnId);
                  }
                }}
                onPaste={(event) => {
                  const files = workbench.stores.files.getState();
                  const copied = files.copiedFile;
                  if (!copied || !ready || event.clipboardData.files.length)
                    return;
                  if (
                    copied.text !== event.clipboardData.getData("text/plain") ||
                    copied.folderId !== folder?.id
                  ) {
                    files.setCopiedFile(null);
                    return;
                  }
                  event.preventDefault();
                  references.addFiles(copied.folderId, [copied.path]);
                }}
              />
              <MessageComposer.Actions>
                <ComposerPrimitive.AddAttachment asChild>
                  <IconButton
                    type="button"
                    aria-label="添加图片"
                    data-tip="添加图片（也可粘贴或拖入）"
                  >
                    <Paperclip size={16} />
                  </IconButton>
                </ComposerPrimitive.AddAttachment>
                <ModelPicker
                  scope={modelScope}
                  model={state?.model || null}
                  name={currentModel?.name || currentModel?.label}
                  disabled={!ready || pending}
                  busy={busy}
                  configurationError={state?.modelConfigurationError?.message}
                  allowCustom={Boolean(
                    state?.customProvider &&
                    state.customProvider.auth !== "chatgpt",
                  )}
                  load={loadModels}
                  select={async (model) => {
                    await runtime("selectModel", {
                      model: model.model,
                      effort: model.efforts
                        ? model.efforts.some(
                            (entry) => entry.value === state?.effort,
                          )
                          ? state?.effort
                          : (model.defaultEffort ?? null)
                        : state?.effort || "none",
                    });
                    await refresh();
                  }}
                />
                <Select
                  label="思考深度"
                  variant="plain"
                  className="composer-effort"
                  value={state?.effort || "none"}
                  disabled={locked || !state?.model}
                  options={effortOptions.map(([value, label]) => ({
                    value,
                    label,
                  }))}
                  onChange={(effort) =>
                    void runtime("selectModel", { model: state?.model, effort })
                      .then(() => refresh())
                      .catch(onError)
                  }
                />
                <ContextUsageRing
                  usage={scopeReady ? state?.contextUsage : null}
                />
                {busy ? (
                  <IconButton
                    variant="solid"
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
                    aria-label="继续回答"
                    data-tip="继续回答"
                    data-tip-key="Enter"
                    disabled={!ready || pending}
                    onClick={() => continueTurn(resumeTurnId)}
                  >
                    <Play size={16} />
                  </IconButton>
                ) : (
                  <ComposerPrimitive.Send asChild>
                    <IconButton
                      type="button"
                      variant="solid"
                      aria-label="发送"
                      data-tip="发送"
                      data-tip-key="Enter"
                    >
                      <Send size={16} />
                    </IconButton>
                  </ComposerPrimitive.Send>
                )}
              </MessageComposer.Actions>
            </ComposerPrimitive.Root>
          </ComposerPrimitive.AttachmentDropzone>
        )}
      </div>
    </AssistantRuntimeProvider>
  );
}
