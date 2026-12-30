import { command } from "../shared/transport";
import { openPdf, pageText } from "./pdf";
import type { ReferenceInput } from "../conversation/references";
import {
  binaryFile,
  previewFailure,
  usesFolderPreview,
} from "./materialPreview";

interface Read {
  revision?: string;
  pathVersion?: number;
}

// A path names a live file, not a frozen copy of its contents. Built-in
// tools run in the project. An existing Codex thread may use a different cwd.
const displayPath = (path: string) =>
  path.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");

// A native drop can use a different drive-letter spelling. The host
// independently resolves the relative path inside the original directory.
export function projectRelativePath(root: string, path: string) {
  const windows = root.includes("\\");
  const normalize = (s: string) =>
    windows ? displayPath(s).replaceAll("\\", "/") : s;
  const prefix = normalize(root).replace(/\/$/, "") + "/";
  const file = normalize(path);
  const matches = windows
    ? file.toLowerCase().startsWith(prefix.toLowerCase())
    : file.startsWith(prefix);
  return matches ? file.slice(prefix.length) : null;
}

export function pathReference(path: string) {
  const label = path.split(/[\\/]/).at(-1) || path;
  const text = displayPath(path);
  return {
    label: label + " · 路径",
    text: /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text) ? JSON.stringify(text) : text,
  };
}

export async function fileReference(
  folderId: string,
  path: string,
  destination: "project" | "codex" = "project",
  pathOnly = false,
): Promise<ReferenceInput> {
  if (!pathOnly && !binaryFile(path)) {
    try {
      return await fileContent(folderId, path, destination === "codex");
    } catch (error) {
      if (!previewFailure(error)) throw error;
    }
  }
  const file = await command<{
    folderId: string;
    path: string;
    location: string;
  }>({
    op: "folderFilePath",
    folder_id: folderId,
    path,
  });
  if (file.folderId !== folderId || !file.path || !file.location)
    throw new Error("无法确认文件位置，请重新选择。");
  return {
    kind: "material",
    folderId,
    path: file.path,
    ...pathReference(destination === "codex" ? file.location : file.path),
  };
}

async function fileContent(
  folderId: string,
  path: string,
  inline: boolean,
): Promise<ReferenceInput> {
  const label = path.split("/").at(-1) || path;
  const base = { kind: "material", label, path, folderId } as const;
  if (usesFolderPreview(label)) {
    const file = await command<Read & { data: string; mime: string }>({
      op: "folderPreview",
      folder_id: folderId,
      path,
    });
    const read = { revision: file.revision, pathVersion: file.pathVersion };
    if (file.mime !== "application/pdf")
      return {
        ...base,
        ...read,
        image: `data:${file.mime};base64,${file.data}`,
      };
    if (inline) return { ...base, ...read, text: await pdfText(file.data) };
    const pdf = await openPdf(file.data);
    try {
      return {
        ...base,
        ...read,
        text: `PDF 文件，共 ${pdf.numPages} 页。完整文件可通过 read_material 按页读取或搜索；本引用没有截取正文。`,
      };
    } finally {
      await pdf.loadingTask.destroy();
    }
  }
  const file = await command<Read & { text: string }>({
    op: "folderRead",
    folder_id: folderId,
    path,
  });
  return {
    ...base,
    revision: file.revision,
    pathVersion: file.pathVersion,
    text: file.text,
  };
}

export async function pdfText(data: string) {
  const pdf = await openPdf(data);
  try {
    let text = "";
    for (let i = 1; i <= pdf.numPages; i++) {
      text += (await pageText(pdf, i)) + "\n";
      if (text.length > 24000)
        throw new Error("PDF 较长，请在资料阅读器里引用需要的页或选区。");
    }
    if (!text.trim())
      throw new Error("这份 PDF 没有可提取的文字，请引用页面截图。");
    return text;
  } finally {
    await pdf.loadingTask.destroy();
  }
}
