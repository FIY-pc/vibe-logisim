import { useMemo, useState } from "react";
import { libraryDescriptor } from "../editor/componentLabels";
import { Button } from "../design/ui";
import { desktop } from "../shared/transport";
import { requiresCopy, sourceStatusOf } from "./documents";
import { useDocuments, useNotices, useShell, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** Notices about the active document's source file and failed saves. */
export function SourceNotices() {
  const { actions } = useWorkbench();
  const view = useView();
  const { doc } = view;
  const sourceStatus = useDocuments((state) => sourceStatusOf(state, doc));
  const copy = useDocuments((s) => requiresCopy(s, doc));
  const saveFailures = useDocuments((state) => state.saveFailures);
  const recheck = useDocuments((state) => state.recheck);
  const pending = useShell((state) => state.pending);
  const onError = useNotices((state) => state.onError);
  const opening = useDocuments((state) =>
    doc ? state.opening(doc.id) : undefined,
  );
  const [dismissed, dismiss] = useState<symbol>();
  const hasOldDisplay = useMemo(
    () =>
      doc?.circuits.some((sheet) =>
        sheet.components.some(
          (part) =>
            part.name === "DotMatrix" &&
            Object.hasOwn(part.attributes, "vibePicture") &&
            libraryDescriptor(doc, part.library) === "#I/O",
        ),
      ),
    [doc],
  );
  if (!doc) return null;
  const save = (saveAs = false) => actions.workspace.save(view, saveAs);
  return (
    <>
      {hasOldDisplay && opening !== dismissed && (
        <div className="source-notice" role="status">
          <span>
            旧版图片显示器现在按普通点阵显示。原图片数据仍保留在文件中。
          </span>
          <Button variant="ghost" color="gray" onClick={() => dismiss(opening)}>
            知道了
          </Button>
        </div>
      )}
      {sourceStatus && copy && (
        <div className="source-notice" role="status">
          <span>
            {sourceStatus.state === "modified"
              ? "源文件已被其他程序修改"
              : sourceStatus.state === "missing"
                ? "原文件已被移除"
                : "无法读取源文件"}
          </span>
          {sourceStatus.state === "modified" && (
            <Button
              variant="ghost"
              color="gray"
              disabled={Boolean(pending)}
              onClick={() =>
                void actions.workspace.requestReload(view).catch(onError)
              }
            >
              重新载入
            </Button>
          )}
          <Button
            variant="ghost"
            color="gray"
            disabled={Boolean(pending)}
            onClick={() => save(true)}
          >
            {desktop() ? "另存为…" : "下载副本"}
          </Button>
          {sourceStatus.state !== "modified" && (
            <Button variant="ghost" color="gray" onClick={() => void recheck()}>
              重试
            </Button>
          )}
        </div>
      )}
      {saveFailures[doc.id] && !copy && (
        <div className="source-notice" role="alert">
          <span>修改已保留，写回文件失败：{saveFailures[doc.id]}</span>
          <Button
            variant="ghost"
            color="gray"
            disabled={Boolean(pending)}
            onClick={() => save()}
          >
            重试保存
          </Button>
        </div>
      )}
    </>
  );
}
