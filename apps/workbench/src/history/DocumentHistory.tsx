import { ReviewClose } from "../shell/ReviewClose";
import { useEffect, useState } from "react";
import { Copy, RefreshCw, Undo2, Redo2 } from "lucide-react";
import type {
  HistoryEntry,
  HistoryList,
} from "../../../../sdk/typescript/index.ts";
import { subscribeEvents } from "../shared/events";
import { command } from "../shared/transport";
import type { Document } from "../shared/types";
import { useDocuments, useShell } from "../app/hooks";
import { useAutoSave } from "../workspace/useAutoSave";
import { copyHistory, copyRecordKey, copyTip } from "./copyHistory";
import { HistoryReview } from "./HistoryReview";

/** The active document's history; an entry opens its review. */
export function DocumentHistory({
  doc,
  circuit,
  visible,
  onDocument,
  onHistory,
}: {
  doc: Document | null;
  circuit: string | null;
  visible: boolean;
  onHistory?: (op: "undo" | "redo") => void;
  onDocument: (doc: Document, expectedBaseRevision?: string) => void;
}) {
  const opening = useDocuments((state) => doc && state.opening(doc.id));
  const busy = useShell((state) => state.pending);
  const automatic = useAutoSave(doc?.path);
  const [connection, setConnection] = useState(0);
  const [history, setHistory] = useState<{
      documentId: string;
      data: HistoryList;
    } | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<{
    documentId: string;
    entry: HistoryEntry;
  } | null>(null);
  useEffect(
    () =>
      subscribeEvents((event) => {
        if (event.topic === "resync") setConnection((v) => v + 1);
      }),
    [],
  );
  useEffect(() => setSelected(null), [doc?.id, opening]);
  useEffect(() => {
    if (!doc || !visible) return;
    let live = true;
    setLoading(true);
    setError("");
    void command<HistoryList>({ op: "historyList", id: doc.id })
      .then((data) => {
        if (live) setHistory({ documentId: doc.id, data });
      })
      .catch((e) => {
        if (live) setError(String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [
    doc?.id,
    doc?.revision,
    doc?.path,
    doc?.dirty,
    opening,
    visible,
    connection,
  ]);
  const data =
    history?.documentId === doc?.id &&
    history?.data?.currentRevision === doc?.revision
      ? history?.data
      : null;
  const saved = data?.entries.find(
    (entry) => entry.revision === data.savedRevision,
  );
  const current = data?.entries.find(
    (entry) => entry.revision === data.currentRevision,
  );
  return (
    <section
      className="document-history"
      style={{ display: visible ? undefined : "none" }}
      aria-label="修改历史"
    >
      <nav>
        <span>修改历史</span>
        {doc && <strong data-tip={doc.path || doc.name}>{doc.name}</strong>}
        {doc && onHistory && (
          <>
            <button
              data-tip="撤销上一步改动"
              aria-label="撤销上一步改动"
              disabled={!!busy || !doc.canUndo}
              onClick={() => onHistory("undo")}
            >
              <Undo2 size={14} />
            </button>
            <button
              data-tip="重做上一步改动"
              aria-label="重做上一步改动"
              disabled={!!busy || !doc.canRedo}
              onClick={() => onHistory("redo")}
            >
              <Redo2 size={14} />
            </button>
          </>
        )}
        <button
          data-tip="刷新"
          aria-label="刷新修改历史"
          onClick={() => setConnection((v) => v + 1)}
        >
          <RefreshCw size={14} />
        </button>
        {visible && <ReviewClose />}
      </nav>
      {!doc ? (
        <p className="quiet-empty">打开电路后查看修改历史。</p>
      ) : (
        <div className="document-history-list">
          {loading && <p role="status">正在读取历史…</p>}
          {error && (
            <p className="dialog-error" role="alert">
              {error}
            </p>
          )}
          {data?.entries.map((entry) => (
            <div
              className="history-row"
              key={entry.id}
              onKeyDown={(e) =>
                copyRecordKey(e, () => copyHistory(doc, entry, setError))
              }
            >
              <button
                className="history-entry"
                onClick={() => setSelected({ documentId: doc.id, entry })}
              >
                <span className="history-entry-title">
                  {entry.kind === "open" ? "打开文件" : entry.title}
                  {entry === current && <small className="current">当前</small>}
                  {entry === saved && (
                    <small data-tip="与最近一次保存的文件内容相同">
                      已保存
                    </small>
                  )}
                  {entry.kind === "open" && <small>打开时</small>}
                </span>
                <time dateTime={new Date(entry.createdAt).toISOString()}>
                  {new Date(entry.createdAt).toLocaleString()}
                </time>
              </button>
              <button
                type="button"
                className="history-copy"
                aria-label="复制这条记录"
                data-tip={copyTip()}
                onClick={() => copyHistory(doc, entry, setError)}
              >
                <Copy size={15} />
              </button>
            </div>
          ))}
          {!loading && !error && !data?.entries.length && (
            <p className="quiet-empty">还没有修改记录。</p>
          )}
        </div>
      )}
      {doc && selected?.documentId === doc.id && (
        <HistoryReview
          key={selected.entry.id}
          automatic={automatic}
          entry={selected.entry}
          doc={doc}
          circuit={circuit}
          onClose={() => setSelected(null)}
          onDocument={(document, expectedBaseRevision) => {
            onDocument(document, expectedBaseRevision);
            setConnection((v) => v + 1);
          }}
        />
      )}
    </section>
  );
}
