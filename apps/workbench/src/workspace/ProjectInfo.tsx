import { isInstrument } from "../peripherals/parts";
import { Button, IconButton, Heading, Text } from "../design/ui";

import { useEffect, useState } from "react";
import { Checkbox } from "../shared/Checkbox";
import { tip } from "../shared/Tooltips";
import {
  portableArtwork,
  recover,
  sourceFor,
  isDevice,
} from "../peripherals/binding";
import { portableProfile, type Profile } from "../peripherals/profile";
import { Copy, Download } from "lucide-react";
import { command, desktop } from "../shared/transport";
import type { Document } from "../shared/types";
import { DialogFrame, DialogBody, DialogFooter } from "../shared/Dialog";
interface Info {
  documentId: string;
  revision: string;
  name: string;
  path: string | null;
  dirty: boolean;
  circuits: number;
  builtInLibraries: number;
  hasPictureDisplays: boolean;
  libraries: {
    name: string;
    kind: string;
    available: boolean;
    error?: string;
  }[];
  issues: string[];
  exportable: boolean;
  runtimeAvailable: boolean;
  pictureExportAvailable: boolean;
  runtimeVersion: string | null;
  sourceStatus: { state: string };
  entry: string;
}
export function ProjectInfo({
  doc,
  onClose,
}: {
  doc: Document;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<Info | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [saved, setSaved] = useState(false);
  const [profile, setProfile] = useState<Profile>();
  const [artwork, setArtwork] = useState<string>();
  const [includeNative, setIncludeNative] = useState(false);
  const [includePanel, setIncludePanel] = useState(false);
  const [replacement, setReplacement] = useState<{
    path: string;
    revision: string;
  } | null>(null);
  useEffect(() => {
    let live = true;
    setInfo(null);
    setProfile(undefined);
    setArtwork(undefined);
    setIncludePanel(false);
    setIncludeNative(false);
    // An optional profile must never prevent exporting the circuit itself.
    const devices = doc.circuits
      .find((c) => c.name === doc.main)
      ?.components.filter((c) => isDevice(doc, c));
    if (
      devices?.length ||
      doc.circuits.some((c) => c.components.some((p) => isInstrument(doc, p)))
    )
      void sourceFor(doc)
        .then((source) => {
          if (!live) return;
          setArtwork(portableArtwork(doc, source));
          const raw = recover(doc, doc.main, source)?.profile ?? source.profile;
          if (!raw) return;
          const data = portableProfile(raw);
          if (devices?.some((c) => c.name === data.device)) setProfile(data);
        })
        .catch(() => {});
    setSaved(false);
    setReplacement(null);
    setError("");
    void command<Info>({
      op: "projectInfo",
      id: doc.id,
      revision: doc.revision,
    })
      .then((value) => {
        if (!live) return;
        setInfo(value);
        setIncludeNative(
          value.hasPictureDisplays && value.pictureExportAvailable,
        );
      })
      .catch((error) => {
        if (live) setError(String(error));
      });
    return () => {
      live = false;
    };
  }, [doc.id, doc.revision, doc.path]);
  const exportFile = async (path?: string, expected_revision?: string) => {
    if (!info) return;
    const result = await command<{ data?: string; name: string }>({
      op: "projectExport",
      id: info.documentId,
      revision: info.revision,
      path,
      expected_revision,
      ...(includeNative && info.hasPictureDisplays
        ? { native_display: true }
        : {}),
      ...(includePanel && artwork ? { artwork } : {}),
      ...(includePanel && profile ? { panel: JSON.stringify(profile) } : {}),
    });
    if (result.data) {
      const bytes = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(
        new Blob([bytes], { type: "application/zip" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = result.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    setReplacement(null);
    setSaved(true);
  };
  const download = async () => {
    if (!info || busy) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      if (replacement) {
        await exportFile(replacement.path, replacement.revision);
        return;
      }
      if (!desktop()) {
        await exportFile();
        return;
      }
      const { save } = await import("@tauri-apps/plugin-dialog");
      const path = await save({
        defaultPath: info.name.replace(/\.circ$/i, "") + ".zip",
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      });
      if (!path) return;
      const target = await command<{ revision: string | null }>({
        op: "projectExportTarget",
        path,
      });
      if (target.revision) {
        setReplacement({ path, revision: target.revision });
        return;
      }
      await exportFile(path);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setReplacement(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogFrame
      title={doc.name}
      className="project-info"
      maxWidth="540px"
      onClose={onClose}
      closeLabel="关闭文件信息"
      closeDisabled={busy}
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
              <dt>Logisim 运行版本</dt>
              <dd>
                {info.runtimeVersion ||
                  (info.runtimeAvailable ? "尚未载入" : "不可用")}
              </dd>
              <dt>内置组件库</dt>
              <dd>{info.builtInLibraries}</dd>
            </dl>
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
                磁盘文件已改变，导出使用当前打开的版本。
              </p>
            )}
            {info.sourceStatus.state === "missing" && (
              <p role="alert" className="project-warning">
                源文件已移除，导出使用当前打开的版本。
              </p>
            )}
            {info.sourceStatus.state === "unreadable" && (
              <p role="alert" className="project-warning">
                源文件无法读取，导出使用当前打开的版本。
              </p>
            )}
            {(profile || artwork) && (
              <label className="project-panel">
                <Checkbox
                  checked={includePanel}
                  disabled={busy || !!replacement}
                  onCheckedChange={(value) => {
                    setSaved(false);
                    setIncludePanel(value);
                  }}
                />
                <span>
                  包含{artwork ? "作品排版" : ""}
                  {artwork && profile ? "、" : ""}
                  {profile
                    ? profile.device +
                      " 的外设描述" +
                      (profile.screen ? "和图像" : "")
                    : ""}
                </span>
              </label>
            )}
            {info.hasPictureDisplays && (
              <section aria-label="图片显示器">
                <label
                  className="project-panel"
                  {...tip(
                    info.pictureExportAvailable && "附带电路副本和图片扩展库。",
                  )}
                >
                  <Checkbox
                    checked={includeNative}
                    disabled={
                      busy || !!replacement || !info.pictureExportAvailable
                    }
                    onCheckedChange={(value) => {
                      setSaved(false);
                      setIncludeNative(value);
                    }}
                  />
                  <span>让原版 Logisim 也能显示图片</span>
                </label>
                {!info.pictureExportAvailable ? (
                  <p>当前只能导出 Vibe Logisim 版本。</p>
                ) : (
                  !includeNative && <p>用原版 Logisim 重新保存会丢失图片。</p>
                )}
              </section>
            )}
            {info.dirty && <p className="muted">导出包含当前未保存的改动。</p>}
          </>
        )}
        {!info && !error && <p role="status">正在读取…</p>}
        {error && (
          <p className="dialog-error" role="alert">
            {error}
          </p>
        )}
        {saved && <p role="status">工程包已导出。</p>}
        {replacement && <p>目标文件已存在，确认替换？</p>}
      </DialogBody>
      <DialogFooter>
        {replacement && (
          <Button
            type="button"
            variant="soft"
            color="gray"
            disabled={busy}
            onClick={() => setReplacement(null)}
          >
            取消
          </Button>
        )}
        <Button
          type="button"
          disabled={!info?.exportable || busy}
          onClick={() => void download()}
        >
          <Download size={16} />
          {busy
            ? "正在导出…"
            : replacement
              ? "替换文件"
              : desktop()
                ? "导出工程 ZIP…"
                : "导出工程 ZIP"}
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
