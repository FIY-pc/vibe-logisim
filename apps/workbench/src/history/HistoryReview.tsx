import { Copy } from "lucide-react";
import { copyHistory, copyRecordKey, copyTip } from "./copyHistory";
import { Button } from "../design/ui";
import { LogicPicture } from "../editor/LogicPicture";
import { DecisionDialog } from "../shared/DecisionDialog";

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type {
  HistoryEntry,
  HistoryReview as Review,
} from "../../../../sdk/typescript/index.ts";
import { command } from "../shared/transport";
import type { Document } from "../shared/types";
import type { CodeEditorHandle } from "../shared/CodeEditor";
import { Checkbox } from "../shared/Checkbox";
import { Select } from "../shared/Select";
import { DialogFrame, DialogBody, DialogFooter } from "../shared/Dialog";

const XmlDiff = lazy(() =>
  import("../shared/CodeEditor").then((module) => ({
    default: module.XmlDiff,
  })),
);

interface Preview {
  image: string | null;
  missing?: boolean;
  warnings?: string[];
}
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
type Mode = "change" | "current";

function choices(review: Review, mode: Mode) {
  const before = new Set(review.originalCircuits);
  const after = new Set(review.revisedCircuits);
  const changes = new Set(review.changedCircuits);
  return [...new Set([...changes, ...after, ...before])].map((name) => {
    const difference = !before.has(name)
      ? mode === "change"
        ? "新增"
        : "仅当前"
      : !after.has(name)
        ? mode === "change"
          ? "删除"
          : "仅历史"
        : changes.has(name)
          ? "有改动"
          : "";
    return {
      value: name,
      label: difference ? name + " · " + difference : name,
    };
  });
}

/** One entry of the document history: the source before and after it, a
 * rendering of either side, and restoring the document to it. */
export function HistoryReview({
  entry,
  doc,
  circuit,
  automatic = false,
  onClose,
  onDocument,
}: {
  entry: HistoryEntry;
  doc: Document;
  circuit: string | null;
  automatic?: boolean;
  onClose: () => void;
  onDocument: (doc: Document, expectedBaseRevision?: string) => void;
}) {
  const editor = useRef<CodeEditorHandle>(null);
  const initial = useRef({
    id: doc.id,
    revision: doc.revision,
    path: doc.path,
    automatic,
  }).current;
  const hasChange =
    !!entry.beforeRevision && entry.beforeRevision !== entry.revision;
  const [mode, setMode] = useState<Mode>(hasChange ? "change" : "current");
  // When this change is the current revision, the useful comparison is
  // the state immediately before it. The current side cannot be restored.
  const showAfter = hasChange && entry.revision !== initial.revision;
  const [after, setAfter] = useState(showAfter);
  const [data, setData] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [copyError, setCopyError] = useState("");
  const copy = () => copyHistory(doc, entry, setCopyError);
  const [retry, setRetry] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [selected, setSelected] = useState(circuit || doc.main);
  const [frame, setFrame] = useState<{
    key: string;
    preview?: Preview;
    error?: string;
  } | null>(null);
  const [showSource, setShowSource] = useState(false),
    [allLines, setAllLines] = useState(false);
  const binding = {
    id: initial.id,
    revision: initial.revision,
    entry: entry.id,
    mode,
  };
  const stale =
    doc.id !== initial.id ||
    doc.revision !== initial.revision ||
    doc.path !== initial.path ||
    automatic !== initial.automatic;
  const beforeLabel = mode === "change" ? "修改前" : "历史版本";
  const afterLabel = mode === "change" ? "修改后" : "当前文件";
  const side = after ? afterLabel : beforeLabel;
  const current = mode === "current" && after;
  const before = mode === "change" && !after;
  const target = current
    ? doc.revision
    : before
      ? entry.beforeRevision
      : entry.revision;
  const review =
    data?.mode === mode && data.entry.id === entry.id ? data : null;
  const options = review
    ? choices(review, mode)
    : [{ value: selected, label: selected }];
  const key = JSON.stringify([entry.id, mode, after, selected, retry]);
  const preview = frame?.key === key ? frame.preview : undefined;
  const previewError = frame?.key === key ? frame.error : undefined;
  const ready =
    !stale &&
    !!review &&
    !!target &&
    target !== doc.revision &&
    !!(preview || previewError);
  const count = (after ? review?.revisedCircuits : review?.originalCircuits)
    ?.length;
  const write = automatic ? "自动写入文件" : "手动保存后写入文件";
  const inputPath = doc.path || doc.name;
  useEffect(() => {
    let live = true;
    setData(null);
    setError("");
    void command<Review>({ op: "historyReview", ...binding })
      .then((next) => {
        if (!live) return;
        setData(next);
        const changed = next.changedCircuits;
        const all = choices(next, mode);
        setSelected((old) => {
          if (changed.includes(old)) return old;
          if (changed.length) return changed[0];
          return all.some((o) => o.value === old) ? old : all[0]?.value || old;
        });
      })
      .catch((e) => {
        if (live) setError(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [entry.id, mode, retry]);
  useEffect(() => {
    if (!review || stale) return;
    let live = true;
    setFrame(null);
    void command<Preview>({
      op: "historyPreview",
      ...binding,
      circuit: selected,
      candidate: after,
    })
      .then((next) => {
        if (live) setFrame({ key, preview: next });
      })
      .catch((e) => {
        if (live) setFrame({ key, error: errorText(e) });
      });
    return () => {
      live = false;
    };
  }, [review, key, stale]);
  useEffect(() => {
    if (!ready) setConfirming(false);
  }, [ready]);
  const restore = async () => {
    if (!ready) return;
    const updated = await command<Document>({
      op: "historyRestore",
      id: initial.id,
      revision: initial.revision,
      entry: {
        id: entry.id,
        before,
        path: initial.path,
        automatic: initial.automatic,
      },
    });
    onDocument(updated, initial.revision);
    onClose();
  };
  const switchMode = (value: string) => {
    const next = value as Mode;
    setMode(next);
    setAfter(next === "change" && showAfter);
  };
  return (
    <DialogFrame
      title={
        <>
          <span className="history-review-title" data-tip={inputPath}>
            {doc.name}
          </span>
          <small>
            {entry.kind === "open" ? "打开文件" : entry.title} ·{" "}
            {new Date(entry.createdAt).toLocaleString()}
          </small>
        </>
      }
      className="history-review"
      maxWidth="min(960px, calc(100vw - 32px))"
      height="min(760px, 90dvh)"
      aria-label="历史版本"
      closeDisabled={confirming && ready}
      onClose={onClose}
      onKeyDown={(event) => {
        if (!confirming) copyRecordKey(event, copy);
      }}
      onEscapeKeyDown={(event) => {
        if (editor.current?.closeSearch()) event.preventDefault();
      }}
    >
      <DialogBody>
        <nav aria-label="对照方式">
          <Select
            label="对照方式"
            value={mode}
            options={[
              {
                value: "change",
                label: "这次修改",
                disabled: !hasChange,
              },
              { value: "current", label: "与当前文件比较" },
            ]}
            onChange={switchMode}
          />
          <Select
            label="电路"
            value={selected}
            title={selected}
            options={options}
            onChange={setSelected}
          />
          <Button
            type="button"
            variant="ghost"
            color="gray"
            aria-label="复制这条记录"
            data-tip={copyTip()}
            onClick={copy}
          >
            <Copy size={15} />
          </Button>
          <span className="history-static">
            {showSource ? "选中版本" : "静态预览"}
          </span>
          <Button
            type="button"
            variant={!after ? "solid" : "soft"}
            color={!after ? undefined : "gray"}
            aria-pressed={!after}
            onClick={() => setAfter(false)}
          >
            {beforeLabel}
          </Button>
          <Button
            type="button"
            variant={after ? "solid" : "soft"}
            color={after ? undefined : "gray"}
            aria-pressed={after}
            onClick={() => setAfter(true)}
          >
            {afterLabel}
          </Button>
        </nav>
        {copyError && (
          <p className="dialog-error" role="alert">
            {copyError}
          </p>
        )}
        {stale && (
          <p className="history-review-note" role="status">
            文件或保存范围已变化，请关闭后重新查看。
          </p>
        )}
        {error && (
          <p className="dialog-error" role="alert">
            {error}{" "}
            <Button variant="soft" onClick={() => setRetry((v) => v + 1)}>
              重新读取
            </Button>
          </p>
        )}
        <div className="history-review-image">
          {previewError ? (
            <p role="alert">
              {previewError}{" "}
              <Button variant="soft" onClick={() => setRetry((v) => v + 1)}>
                重试预览
              </Button>
            </p>
          ) : !review ? (
            <p>{error ? "" : "正在读取…"}</p>
          ) : preview?.image ? (
            <LogicPicture
              key={key}
              image={preview.image}
              alt={selected + " · " + side + " · 静态图"}
            />
          ) : preview ? (
            <p>
              {side}没有「{selected}」电路。
            </p>
          ) : stale ? (
            <p>预览已过期。</p>
          ) : (
            <p>正在生成预览…</p>
          )}
        </div>
        {preview?.warnings && preview.warnings.length > 0 && (
          <details className="history-review-note">
            <summary>加载提示</summary>
            <ul>
              {preview.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          </details>
        )}
        <details
          className="history-review-source"
          open={showSource}
          onToggle={(e) => {
            setShowSource(e.currentTarget.open);
            if (e.currentTarget.open)
              e.currentTarget.scrollIntoView?.({ block: "nearest" });
          }}
        >
          <summary>
            原始 XML
            {showSource && (
              <label onClick={(e) => e.stopPropagation()}>
                <Checkbox checked={allLines} onCheckedChange={setAllLines} />
                显示完整源码
              </label>
            )}
          </summary>
          {showSource && review && (
            <>
              <div className="history-review-source-labels" aria-hidden="true">
                <span data-selected={!after}>{beforeLabel}</span>
                <span data-selected={after}>{afterLabel}</span>
              </div>
              <Suspense fallback={<p role="status">正在打开源码对照…</p>}>
                <XmlDiff
                  ref={editor}
                  original={review.original}
                  revised={review.xml}
                  beforeLabel={beforeLabel}
                  afterLabel={afterLabel}
                  allLines={allLines}
                />
              </Suspense>
              {review.original === review.xml && (
                <p className="quiet-empty">两个版本的源码相同</p>
              )}
            </>
          )}
        </details>
      </DialogBody>
      <DialogFooter>
        <span role="status">
          {stale ? (
            "版本已过期"
          ) : current ? (
            "正在查看当前文件"
          ) : target === doc.revision ? (
            "与当前文件内容相同"
          ) : review ? (
            <>
              恢复整份文件{count ? "（" + count + " 个电路）" : ""} · {write}
            </>
          ) : (
            ""
          )}
        </span>
        <Button
          type="button"
          disabled={!ready}
          onClick={() => setConfirming(true)}
        >
          {current ? "当前文件" : "恢复" + side + "…"}
        </Button>
      </DialogFooter>
      {confirming && ready && (
        <DecisionDialog
          onClose={() => setConfirming(false)}
          decision={{
            title: "将整份文件恢复到" + side + "？",
            message: [
              inputPath,
              (entry.kind === "open" ? "打开文件" : entry.title) +
                " · " +
                new Date(entry.createdAt).toLocaleString(),
              automatic
                ? "恢复和撤销都会写入文件。"
                : "可撤销，手动保存后才写入文件。",
              preview?.missing ? "该版本没有「" + selected + "」电路。" : "",
              previewError ? "图面无法验证，请先核对原始 XML。" : "",
            ]
              .filter(Boolean)
              .join("\n"),
            actions: [
              {
                label: automatic ? "恢复并写入文件" : "恢复到工作区",
                primary: true,
                run: restore,
              },
            ],
          }}
        />
      )}
    </DialogFrame>
  );
}
