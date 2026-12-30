import { command } from "../shared/transport";
import type { ObservationRecord } from "../../../../sdk/typescript/index.ts";
import type { CanvasReference } from "../editor/canvasReference";
import type { Quotation, ReferenceInput } from "./references";
import { fileReference, pdfText } from "../workspace/fileReference";
import { binaryFile } from "../workspace/materialPreview";

export const attachmentTypes =
  "image/png,image/jpeg,image/webp,text/*,.pdf,.circ";
export interface Material {
  id: string;
  label: string;
  text: string;
  image?: string;
  selectionKey?: string;
  live?: { documentId: string; generation: number };
}

export function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("无法读取附件"));
    reader.readAsDataURL(blob);
  });
}

export function selectionPrompt(prompt: string, data: CanvasReference) {
  const target = data.label.split(" · ").slice(1).join(" · ") || data.label;
  return prompt.replace("选中部分", () => "「" + target + "」");
}

// Frozen geometry, independent of the next selection, live clock, or access grant.
// Only include the explicitly selected items; never serialize the document.
export function describeSelection(data: CanvasReference) {
  const point = (p: { x: number; y: number }) => "(" + p.x + ", " + p.y + ")";
  const items = data.items.map((item) =>
    item.kind === "wire"
      ? "导线 " + point(item.from) + " → " + point(item.to)
      : [item.name, item.label, point(item.location)].filter(Boolean).join(" "),
  );
  return items.join("\n");
}

async function observation(
  documentId: string,
  record: string,
): Promise<Material> {
  const [snapshot, image] = await Promise.all([
    command<ObservationRecord>({
      op: "observationGet",
      id: documentId,
      record,
      limit: 0,
    }),
    command<string>({ op: "observationImage", record }),
  ]);
  const label = snapshot.title;
  const details = snapshot.signals.map((s) => s.label + " = " + s.bits);
  if (!image) throw new Error("这次观察没有可用的画面，请重新留存。");
  return {
    id: crypto.randomUUID(),
    label,
    image,
    text: details.join("\n"),
  };
}

export async function quotedMaterials(quote: Quotation): Promise<Material[]> {
  const inputs = quote.files
    ? await Promise.all(
        quote.files.paths.map((path) =>
          fileReference(
            quote.files!.folderId,
            path,
            "codex",
            quote.files!.pathOnly,
          ),
        ),
      )
    : quote.references;
  return Promise.all(inputs.map(material));
}

export async function material(input: ReferenceInput): Promise<Material> {
  if (input.kind === "observation")
    return observation(input.documentId, input.recordId);
  const label = [
    input.label,
    input.page && "第 " + input.page + " 页",
    input.region ? "选区" : input.textSelection ? "选文" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  if (!input.text?.trim() && !input.image)
    throw new Error("没有可引用的内容，请选取文字或画面。");
  return {
    id: crypto.randomUUID(),
    label,
    text: input.text ?? "",
    image: input.image,
  };
}

export const temporaryAttachmentHint =
  "临时附件支持文本、PDF 和图片。工程内的文件可以引用路径。";

export async function temporaryFile(file: File): Promise<ReferenceInput> {
  const label = file.name || "截图.png";
  if (binaryFile(label)) throw new Error(temporaryAttachmentHint);
  if (file.size > 8 * 1024 * 1024)
    throw new Error("附件超过 8 MB，请只引用需要的部分。");
  const base = { kind: "material", label, path: "" } as const;
  if (/^image\/(png|jpeg|webp)$/.test(file.type))
    return { ...base, image: await dataUrl(file) };
  if (/\.pdf$/i.test(label)) {
    const data = (await dataUrl(file)).split(",")[1];
    return { ...base, text: await pdfText(data) };
  }
  const bytes = await file.arrayBuffer();
  if (new Uint8Array(bytes).includes(0))
    throw new Error("无法读取这份附件，请引用文本、PDF 或图片。");
  try {
    return {
      ...base,
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    };
  } catch {
    throw new Error("请使用 UTF-8 文本文件，或直接粘贴文字。");
  }
}
