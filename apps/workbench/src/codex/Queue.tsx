import { invoke } from "@tauri-apps/api/core";
import { type ReactNode, useEffect, useState } from "react";
import { Clock3, Pencil, X } from "lucide-react";
import { useConversation } from "../app/hooks";
import type { Projection, QueuedMessage } from "../conversation/store";
import { Button, IconButton } from "../design/ui";
import { isComposing } from "../shared/shortcuts";
import { fullText } from "../shared/Tooltips";

// Each transcript refresh also refreshes the independently identified queue.
// A queue item disappearing says nothing about whether a turn succeeded.
export function useQueue(thread: Projection, revision: object | string | null) {
  const { scope, link, submitting, pendingChange } = thread;
  const [head, setHead] = useState<{ id: string; repeated: boolean } | null>(
    null,
  );
  const update = useConversation((s) => s.updateProjection);
  const [readError, setReadError] = useState("");
  const [unsupported, setUnsupported] = useState(false);
  const [retry, setRetry] = useState(0);
  const busy = !!pendingChange || !!submitting;
  useEffect(() => {
    if (!revision || busy || unsupported) return;
    let current = true;
    void invoke<QueuedMessage[] | null>("codex_queue_list", { link }).then(
      (items) => {
        if (!current) return;
        setReadError("");
        if (items === null) {
          setUnsupported(true);
          return;
        }
        // Seeing the same item on two reads is a reason to surface the
        // original conversation, never evidence that its owner has exited.
        const id = items[0]?.id;
        setHead((prev) => (id ? { id, repeated: prev?.id === id } : null));
        update(scope, link, (state) =>
          state.submitting || state.pendingChange ? {} : { queue: items },
        );
      },
      (e) => {
        if (current) {
          setHead(null);
          setReadError(String(e));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [scope, link, revision, busy, retry, update, unsupported]);
  return {
    readError,
    unsupported,
    confirmed:
      !!head && head.id === thread.queue?.[0]?.id && !readError && !unsupported,
    refresh: () => setRetry((v) => v + 1),
    waiting:
      !!revision &&
      !readError &&
      !unsupported &&
      !!head?.repeated &&
      head.id === thread.queue?.[0]?.id,
  };
}

export function Queue({
  thread,
  status,
  open,
  waitingHere,
}: {
  thread: Projection;
  status: ReturnType<typeof useQueue>;
  open: ReactNode;
  waitingHere?: boolean;
}) {
  const {
    scope,
    link,
    submitting,
    pendingChange,
    queue = [],
    edit,
    queueError,
  } = thread;
  const { readError, unsupported } = status;
  const update = useConversation((s) => s.updateProjection);
  const busy = !!pendingChange || !!submitting;
  const change = (patch: Partial<Projection>) =>
    update(scope, link, () => patch);
  async function commit(id: string, editing?: NonNullable<Projection["edit"]>) {
    if (busy) return;
    change({ pendingChange: id, queueError: "" });
    try {
      const result = editing
        ? await invoke<QueuedMessage>("codex_queue_update", {
            link,
            id,
            text: editing.text.trim(),
            original: editing.original,
          })
        : await invoke<void>("codex_queue_delete", { link, id });
      update(scope, link, (state) => ({
        queue: state.queue?.flatMap((item) =>
          item.id !== id ? [item] : result ? [result] : [],
        ),
        edit: state.edit?.id === id ? undefined : state.edit,
        pendingChange: undefined,
      }));
    } catch (e) {
      change({ pendingChange: undefined, queueError: String(e) });
    }
  }
  const original = queue.find((item) => item.id === edit?.id);
  const changed =
    edit && (!original?.editable || original.text !== edit.original);
  const content = edit?.text.trim();
  const saveable = !busy && !changed && !!content && content.length <= 12000;
  function cancel() {
    change({ edit: undefined, queueError: "" });
  }
  const editor = edit && (
    <div className="codex-edit" key={edit.id}>
      <textarea
        autoFocus
        rows={2}
        aria-label="编辑待发消息"
        value={edit.text}
        readOnly={!!pendingChange}
        onChange={(e) =>
          change({
            edit: { ...edit, text: e.currentTarget.value },
            queueError: "",
          })
        }
        onKeyDown={(e) => {
          if (isComposing(e.nativeEvent)) return;
          if (e.key === "Escape" && !busy) {
            e.stopPropagation();
            cancel();
          }
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (saveable && !e.repeat) void commit(edit.id, edit);
          }
        }}
      />
      <div>
        {changed ? (
          <span role="status">
            {original ? "原消息已更改" : "原消息已离开队列"}
          </span>
        ) : content && content.length > 12000 ? (
          <span role="alert">已超出 {content.length - 12000} 字</span>
        ) : null}
        <Button variant="ghost" color="gray" disabled={busy} onClick={cancel}>
          取消
        </Button>
        {changed ? (
          <Button
            variant="soft"
            disabled={busy}
            onClick={() =>
              update(scope, link, (state) => ({
                draft: [state.draft, edit.text].filter(Boolean).join("\n"),
                edit: undefined,
                queueError: "",
              }))
            }
          >
            放入草稿
          </Button>
        ) : (
          <Button
            variant="soft"
            disabled={!saveable}
            onClick={() => void commit(edit.id, edit)}
          >
            保存
          </Button>
        )}
      </div>
    </div>
  );
  if (unsupported)
    return queue.length ? (
      <div role="status" className="codex-progress">
        已提交，当前 Codex 版本无法查看队列
        <IconButton aria-label="关闭" onClick={() => change({ queue: [] })}>
          <X size={15} />
        </IconButton>
      </div>
    ) : null;
  if (!queue.length && !edit && !queueError && !readError) return null;
  return (
    <section className="codex-queue" aria-label="待发消息">
      {!!queue.length && (
        <div className="codex-waiting">
          <Clock3 size={14} />
          {waitingHere ? "待发送" : "排队中"} · {queue.length}
          {open}
        </div>
      )}
      {queue.map((item, index) =>
        edit?.id === item.id ? (
          editor
        ) : (
          <div className="codex-pending" key={item.id}>
            <span {...fullText(item.text)}>{item.text}</span>
            {item.editable && (
              <IconButton
                aria-label={`编辑第 ${index + 1} 条`}
                data-tip="编辑"
                disabled={busy || !!edit}
                onClick={() =>
                  change({
                    edit: { id: item.id, text: item.text, original: item.text },
                    queueError: "",
                  })
                }
              >
                <Pencil size={15} />
              </IconButton>
            )}
            <IconButton
              aria-label={`撤回第 ${index + 1} 条`}
              data-tip="撤回"
              disabled={busy || !!edit}
              onClick={() => void commit(item.id)}
            >
              <X size={16} />
            </IconButton>
          </div>
        ),
      )}
      {!original && editor}
      {(queueError || readError) && (
        <div className="codex-error" role="alert">
          <span>{queueError || readError}</span>
          <Button
            variant="ghost"
            color="gray"
            onClick={() => {
              change({ queueError: "" });
              status.refresh();
            }}
          >
            刷新
          </Button>
        </div>
      )}
    </section>
  );
}
