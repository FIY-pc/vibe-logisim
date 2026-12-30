import type { Document } from "../shared/types";
import type { NoticesState } from "../shared/notices";
import { command, desktop } from "../shared/transport";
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
  originalLimitations: string[];
  libraryRevision: string | null;
  libraries: {
    name: string;
    kind: string;
    available: boolean;
    error?: string;
  }[];
  issues: string[];
  exportable: boolean;
  runtimeAvailable: boolean;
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

interface ExportResult {
  data?: string;
  name: string;
  logisim:
    | { status: "included"; entry: string }
    | { status: "unavailable"; reason: string }
    | null;
  verification: { trial: "completed" | "externalLibraries" | "unavailable" };
}

interface ExportPreview {
  libraryRevision: string;
  packageRevision: string;
  logisim:
    { status: "available" } | { status: "unavailable"; reason: string } | null;
}

export async function previewProjectExport(doc: Document) {
  const { artwork, panel, incomplete } = await presentation(doc);
  const source = {
    id: doc.id,
    revision: doc.revision,
    ...(artwork && { artwork }),
    ...(panel && { panel }),
  };
  const preview = await command<ExportPreview>({
    op: "projectExportPreview",
    ...source,
  });
  return {
    name: doc.name.replace(/\.circ$/i, "") + ".zip",
    logisim: preview.logisim,
    incomplete,
    source: {
      ...source,
      expected_libraries: preview.libraryRevision,
      expected_package: preview.packageRevision,
    },
  };
}

export type ExportPlan = Awaited<ReturnType<typeof previewProjectExport>>;

function exportNotice({ data, logisim, verification }: ExportResult) {
  const done = data ? "已开始下载工程包" : "工程包已导出";
  if (verification.trial === "unavailable")
    return done + "，但主电路未完成自检，建议先打开复核。";
  return (
    done +
    (logisim?.status === "included" ? "（含原版 Logisim 可运行版本）。" : "。")
  );
}

export async function exportProject(
  plan: ExportPlan,
  includeLogisim: boolean,
  notices: Pick<NoticesState, "setDecision" | "setNotice">,
) {
  if (includeLogisim && plan.logisim?.status !== "available")
    throw Error(plan.logisim?.reason ?? "当前工程无需转换。");
  const path = desktop()
    ? await (
        await import("@tauri-apps/plugin-dialog")
      ).save({
        defaultPath: plan.name,
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      })
    : undefined;
  if (path === null) return false;
  const target = path
    ? await command<{ revision: string | null }>({
        op: "projectExportTarget",
        path,
      })
    : null;
  const request = {
    op: "projectExport" as const,
    ...plan.source,
    include_logisim: includeLogisim,
    path,
    expected_revision: target?.revision ?? undefined,
  };
  const proceed = async () => {
    const result = await command<ExportResult>(request);
    if (includeLogisim && result.logisim?.status !== "included")
      throw Error("未能生成原版可运行版本，请重新检查。");
    if (result.data) download(result.data, result.name);
    notices.setNotice(exportNotice(result));
    return true;
  };
  if (target?.revision) {
    notices.setDecision({
      title: "替换已有工程包？",
      message: `「${path}」已存在。替换后将覆盖原来的文件。`,
      actions: [{ label: "替换文件", primary: true, run: proceed }],
    });
  } else await proceed();
  return true;
}
