import { lazy, Suspense } from "react";
import type { Ref } from "react";
import type { CodeEditorHandle } from "../shared/CodeEditor";

const Diff = lazy(() =>
  import("../shared/CodeEditor").then(({ XmlDiff }) => ({ default: XmlDiff })),
);

interface HistorySide {
  kind: "text" | "binary" | "large" | "directory";
  text?: string;
  truncated?: boolean;
}
export interface FileDetail {
  before: HistorySide | null;
  after: HistorySide | null;
}

function Side({ value }: { value: HistorySide }) {
  if (value.kind === "text")
    return value.text ? <pre tabIndex={0}>{value.text}</pre> : <p>空文件</p>;
  return (
    <p>
      {
        {
          directory: "文件夹",
          large: "未保存内容副本，无法预览",
          binary: "二进制文件，无法预览文本",
        }[value.kind]
      }
    </p>
  );
}

/** The server bounds previews independently of the full bytes restored on disk. */
export function FileComparison({
  path,
  detail: { before, after },
  search,
}: {
  path: string;
  detail: FileDetail;
  search: Ref<CodeEditorHandle>;
}) {
  const clipped = before?.truncated || after?.truncated;
  const xml = /\.(circ|xml)$/i.test(path);
  const compare =
    before?.kind === "text" &&
    after?.kind === "text" &&
    (xml ||
      [before.text, after.text].some(
        (text) => text && (text.length > 120 || text.includes("\n")),
      ));
  return (
    <div className="file-history-comparison" data-pair={!!before && !!after}>
      {clipped && (
        <p role="note">仅预览前 200,000 个字符。撤销会影响整个文件。</p>
      )}
      <div className="file-comparison-labels">
        {before && <span>改动前</span>}
        {after && <span>改动后</span>}
      </div>
      {compare ? (
        <Suspense fallback={<p role="status">正在对照内容…</p>}>
          <Diff
            ref={search}
            original={before.text ?? ""}
            revised={after.text ?? ""}
            plain={!xml}
            wrap
            beforeLabel="改动前"
            afterLabel="改动后"
          />
        </Suspense>
      ) : (
        <div className="file-comparison-values">
          {before && (
            <section aria-label="改动前">
              <Side value={before} />
            </section>
          )}
          {after && (
            <section aria-label="改动后">
              <Side value={after} />
            </section>
          )}
        </div>
      )}
    </div>
  );
}
