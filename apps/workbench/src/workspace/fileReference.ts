import { command } from "../shared/transport";
import { openPdf, pageText } from "./pdf";
import type { ReferenceInput } from "../conversation/references";
import { PPTX_MIME, usesFolderPreview } from "./materialPreview";

interface Read {
  revision?: string;
  pathVersion?: number;
}

/** A project file as a conversation reference: its text, or the image itself. */
export async function fileReference(
  folderId: string,
  path: string,
  inline = false,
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
    if (file.mime === PPTX_MIME) {
      const { presentationText } = await import("./reader/presentationText");
      return { ...base, ...read, text: await presentationText(file.data) };
    }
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
