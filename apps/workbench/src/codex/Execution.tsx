import { invoke } from "@tauri-apps/api/core";
import { ArrowUpRight } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Button, IconButton } from "../design/ui";
import { ApprovalCard, approvalLabels, type Approval } from "./Approval";
import "./Execution.css";

type Status = {
  stream?: string | null;
  running: boolean;
  canResume?: boolean;
  error: string | null;
  approval: Approval | null;
};

type Controls = {
  refresh: () => void;
  open: () => void;
  cancel: () => void;
  stop: () => void;
  answer: (id: string, allow: boolean) => void;
};

// A transcript can look interrupted while another process is still writing.
// Only the local writer can tell us if it has released this conversation.
export function useExecution(
  link: string,
  visible: boolean,
  refresh: () => void,
  scope: string,
) {
  const controls = useRef<Controls | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  // The panel is keyed by workspace and thread. Its current text stream
  // survives a collapse, while polling, controls and deferred opens stop.
  const [stream, setStream] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  const [opening, setOpening] = useState(false);
  const [action, setAction] = useState("");
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const refreshMessages = useEffectEvent(refresh);

  // A deferred launch belongs to this visit. Switching chats, closing the
  // panel or hiding the window must not bring another app to the foreground.
  useLayoutEffect(() => {
    setWaiting(false);
    setOpening(false);
    setAction("");
    setError("");
    setReadError("");
    setStatus(null);
    if (!visible || !link) return;
    let disposed = false;
    let requested = false;
    let previous: Status | null = null;
    let pending = "";
    let version = 0;
    let timer: ReturnType<typeof setTimeout>;
    const hidden = () => document.visibilityState === "hidden";
    function cancel() {
      requested = false;
      setWaiting(false);
    }
    async function open() {
      cancel();
      setOpening(true);
      try {
        await invoke("codex_thread_open", { link });
      } catch (err) {
        if (!disposed) setError(String(err));
      } finally {
        if (!disposed) setOpening(false);
      }
    }
    async function read() {
      clearTimeout(timer);
      const current = ++version;
      if (hidden()) return;
      try {
        const next = await invoke<Status>("codex_thread_status", {
          link,
          scope,
        });
        if (disposed || current !== version || hidden()) return;
        setReadError("");
        if (
          next.running !== previous?.running ||
          next.canResume !== previous?.canResume ||
          next.stream !== previous?.stream ||
          next.approval?.id !== previous?.approval?.id ||
          next.error !== previous?.error
        ) {
          setStatus(next);
          setStream(next.running ? (next.stream ?? undefined) : undefined);
        }
        // The stream refreshes history on message boundaries. Keep polling
        // controls independently, but avoid re-reading an entire conversation
        // on every status tick while text is arriving.
        if (
          previous?.running &&
          (!next.running ||
            next.stream !== previous.stream ||
            next.approval?.id !== previous.approval?.id ||
            (!next.stream && !next.approval))
        )
          refreshMessages();
        previous = next;
        if (
          !next.running ||
          (pending !== "stop" && pending !== next.approval?.id)
        ) {
          pending = "";
          setAction("");
        }
        if (next.running) {
          setWaiting(requested);
          timer = setTimeout(read, 800);
        } else if (requested) void open();
      } catch (err) {
        if (disposed || current !== version) return;
        cancel();
        setReadError(String(err));
      }
    }
    async function act(
      method: string,
      args: { id: string; allow: boolean } | null,
    ) {
      if (pending) return;
      pending = args?.id ?? "stop";
      setAction(pending);
      clearTimeout(timer);
      version++;
      setError("");
      try {
        await invoke(method, { link, ...args });
      } catch (err) {
        if (!disposed) {
          pending = "";
          setAction("");
          setError(String(err));
        }
      } finally {
        if (!disposed) void read();
      }
    }
    controls.current = {
      refresh: () => {
        setError("");
        void read();
      },
      open: () => {
        setError("");
        requested = true;
        setWaiting(!!previous?.running);
        void read();
      },
      cancel,
      stop: () => {
        cancel();
        void act("codex_thread_stop", null);
      },
      answer: (id, allow) => void act("codex_thread_approve", { id, allow }),
    };
    const onVisibility = () => {
      if (hidden()) cancel();
      void read();
    };
    void read();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      controls.current = null;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [link, visible, scope]);

  const approval = status?.approval;
  const issue = readError || error || status?.error;
  const openButton = (inQueue = false) => {
    const Action = inQueue ? Button : IconButton;
    return (
      <Action
        type="button"
        variant="ghost"
        aria-label="在 Codex 中打开"
        data-tip={
          status?.running
            ? "回答结束后在 Codex 中打开"
            : "在 Codex 中打开原对话"
        }
        disabled={waiting || opening}
        onClick={() => controls.current?.open()}
      >
        {inQueue && "打开 Codex"}
        <ArrowUpRight size={16} aria-hidden />
      </Action>
    );
  };
  const feedback = (
    <>
      {issue && (
        <div className="codex-error" role="alert">
          <span>{issue}</span>
          {readError && (
            <Button
              variant="ghost"
              color="gray"
              onClick={() => controls.current?.refresh()}
            >
              重试
            </Button>
          )}
        </div>
      )}
      {status?.running && (
        <div className="codex-execution">
          <div className="codex-execution-row">
            <span role="status">
              {!approval && <span className="spinner" aria-hidden />}
              {action === "stop"
                ? "正在停止…"
                : approval
                  ? approvalLabels(approval.action).title
                  : waiting
                    ? "回答结束后打开 Codex"
                    : "正在回答…"}
            </span>
            {waiting && (
              <Button
                color="gray"
                variant="ghost"
                aria-label="取消打开 Codex"
                onClick={() => controls.current?.cancel()}
              >
                {approval ? "取消打开 Codex" : "取消"}
              </Button>
            )}
          </div>
          {approval && (
            <ApprovalCard
              key={approval.id}
              approval={approval}
              disabled={!!action || !!readError}
              answer={(allow) => controls.current?.answer(approval.id, allow)}
            />
          )}
        </div>
      )}
    </>
  );
  return {
    openButton,
    open: () => controls.current?.open(),
    running: status?.running === true,
    stopping: action === "stop",
    stop:
      status?.running && !action && !readError
        ? () => controls.current?.stop()
        : undefined,
    stream,
    idleHere: status?.running === false && !readError,
    canResume: !!status?.canResume && !status.running && !readError && !issue,
    feedback,
    refresh() {
      controls.current?.refresh();
      refresh();
    },
  };
}
