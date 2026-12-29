import { IconButton, Heading, Text } from "../design/ui";
import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import type { Document } from "../shared/types";
import { DialogFrame, DialogBody } from "../shared/Dialog";
import { readProjectInfo, type Info } from "./projectExport";

export function ProjectInfo({
  doc,
  onClose,
}: {
  doc: Document;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<Info | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setInfo(null);
    setError("");
    void readProjectInfo(doc)
      .then((value) => {
        if (live) setInfo(value);
      })
      .catch((error) => {
        if (live) setError(String(error));
      });
    return () => {
      live = false;
    };
  }, [doc.id, doc.revision, doc.path]);
  return (
    <DialogFrame
      title={doc.name}
      className="project-info"
      maxWidth="540px"
      onClose={onClose}
      closeLabel="关闭文件信息"
      aria-label="文件信息"
    >
      <DialogBody>
        {info && (
          <>
            <div className="project-source">
              <span>{info.path || "未命名文件"}</span>
              {info.path && (
                <IconButton
                  type="button"
                  variant="soft"
                  color="gray"
                  data-tip="复制路径"
                  aria-label="复制源文件路径"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(info.path!)
                      .catch((error) => setError(String(error)))
                  }
                >
                  <Copy size={16} />
                </IconButton>
              )}
            </div>
            <dl>
              <dt>电路</dt>
              <dd>{info.circuits}</dd>
              <dt>原版 Logisim</dt>
              <dd>
                {info.runtimeVersion ||
                  (info.runtimeAvailable
                    ? "尚未载入"
                    : "未安装 · 使用内置引擎")}
              </dd>
              <dt>内置组件库</dt>
              <dd>{info.builtInLibraries}</dd>
            </dl>
            {(info.originalLimitations.length > 0 ||
              info.hasPictureDisplays) && (
              <section aria-label="原版兼容性">
                <Heading as="h3">直接用原版 Logisim-ITA 打开</Heading>
                {info.hasPictureDisplays && (
                  <div>图片显示器只显示点阵，覆盖保存会丢失图片。</div>
                )}
                {info.originalLimitations.map((item) => (
                  <div key={item}>{item}</div>
                ))}
                <p>要保留这些设置，请用 Vibe Logisim 编辑和保存。</p>
              </section>
            )}
            {info.libraries.length > 0 && (
              <section aria-label="外部组件库">
                <Heading as="h3">外部组件库</Heading>
                <ul>
                  {info.libraries.map((library, index) => (
                    <li key={index}>
                      <span>{library.name}</span>
                      <Text
                        kind="meta"
                        className={library.available ? "" : "dialog-error"}
                      >
                        {library.available
                          ? library.kind === "jar"
                            ? "JAR"
                            : "电路"
                          : library.error}
                      </Text>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {info.sourceStatus.state === "modified" && (
              <p role="alert" className="project-warning">
                磁盘文件已改变。
              </p>
            )}
            {info.sourceStatus.state === "missing" && (
              <p role="alert" className="project-warning">
                源文件已移除。
              </p>
            )}
            {info.sourceStatus.state === "unreadable" && (
              <p role="alert" className="project-warning">
                源文件无法读取。
              </p>
            )}
            {info.dirty && <p className="muted">有未保存的改动</p>}
          </>
        )}
        {!info && !error && <p role="status">正在读取…</p>}
        {error && (
          <p className="dialog-error" role="alert">
            {error}
          </p>
        )}
      </DialogBody>
    </DialogFrame>
  );
}
