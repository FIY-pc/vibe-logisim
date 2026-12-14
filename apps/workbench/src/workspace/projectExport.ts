import type { Document } from "../shared/types";
import type { NoticesState } from "../shared/notices";
import { command, desktop } from "../shared/transport";
import { HostError } from "../shared/host-error";
import {
  isDevice,
  portableArtwork,
  recover,
  sourceFor,
} from "../peripherals/binding";
import { isInstrument } from "../peripherals/parts";
import { portableProfile } from "../peripherals/profile";

export interface Info {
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
}

export function readProjectInfo(doc: Document) {
  return command<Info>({
    op: "projectInfo",
    id: doc.id,
    revision: doc.revision,
  });
}

// A sibling descriptor alone is not permission to redistribute its images.
// Only a display actually bound in this revision can contribute a profile.
async function presentation(doc: Document) {
  if (
    !doc.circuits.some((c) =>
      c.components.some((p) => isInstrument(doc, p) || isDevice(doc, p)),
    )
  )
    return {};
  // A missing or externally changed source must not prevent exporting the open draft.
  const source = await sourceFor(doc).catch(() => null);
  if (!source) return { incomplete: true };
  let panel: string | undefined;
  for (const circuit of doc.circuits) {
    const bound = recover(doc, circuit.name, source);
    if (circuit.name !== doc.main || !bound?.display || !bound.profile)
      continue;
    const device = circuit.components.find((c) => c.id === bound.display);
    const profile = portableProfile(bound.profile);
    if (device?.name === profile.device) panel = JSON.stringify(profile);
  }
  const artwork = portableArtwork(doc);
  const incomplete = !!source.artworkError || (!!source.artwork && !artwork);
  return { artwork, panel, incomplete };
}

function download(data: string, name: string) {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "application/zip" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportProject(
  doc: Document,
  notices: Pick<NoticesState, "setDecision" | "setNotice">,
) {
  const info = await readProjectInfo(doc);
  if (!info.exportable)
    throw Error(info.issues.join("\n") || "请先检查缺少的组件库。");
  const path = desktop()
    ? await (
        await import("@tauri-apps/plugin-dialog")
      ).save({
        defaultPath: info.name.replace(/\.circ$/i, "") + ".zip",
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      })
    : undefined;
  if (path === null) return;
  const target = path
    ? await command<{ revision: string | null }>({
        op: "projectExportTarget",
        path,
      })
    : null;
  const { artwork, panel, incomplete } = await presentation(doc);
  const request = {
    op: "projectExport" as const,
    id: doc.id,
    revision: doc.revision,
    path,
    expected_revision: target?.revision ?? undefined,
    ...(artwork && { artwork }),
    ...(panel && { panel }),
  };

  async function write(native: boolean): Promise<boolean> {
    try {
      const result = await command<{ data?: string; name: string }>({
        ...request,
        ...(native && { native_display: true }),
      });
      if (result.data) download(result.data, result.name);
      const done = result.data ? "已开始下载工程包" : "工程包已导出";
      notices.setNotice(incomplete ? done + "，未能读取完整的作品设置" : done);
      return true;
    } catch (error) {
      if (
        native &&
        error instanceof HostError &&
        error.context === "pictureCopy"
      )
        return offerVibeOnly();
      throw error;
    }
  }

  function offerVibeOnly(): false {
    notices.setDecision({
      title: "无法为原版 Logisim 打包图片",
      message:
        "图片仍可在 Vibe Logisim 中查看。用原版打开只会看到点阵，覆盖保存会丢失图片。",
      actions: [
        { label: "仅导出 Vibe 工程", primary: true, run: () => write(false) },
      ],
    });
    return false;
  }

  const proceed = async () =>
    info.hasPictureDisplays && !info.pictureExportAvailable
      ? offerVibeOnly()
      : write(info.hasPictureDisplays);
  if (target?.revision) {
    notices.setDecision({
      title: "替换已有工程包？",
      message: `「${path}」已存在。替换后将覆盖原来的文件。`,
      actions: [{ label: "替换文件", primary: true, run: proceed }],
    });
  } else await proceed();
}
