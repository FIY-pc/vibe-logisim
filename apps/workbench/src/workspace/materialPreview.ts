export const noPreview = "暂不支持在工作台内预览此文件";

// Skip content requests for known binary formats. A file can still be
// referenced by location even when the reader can't render it.
export function binaryFile(path: string): boolean {
  return /\.(pptx?|pptm|ppsx?|docx?|xlsx?|od[pts]|zip|jar|7z|rar|tar|gz|xz)$/i.test(
    path,
  );
}

export function previewFailure(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message === noPreview || message.includes("文件不是 UTF-8 文本"))
    return noPreview;
  if (/文件超过 \d+ MB，无法预览/.test(message)) return message;
  return null;
}

/** Formats whose original bytes the host supplies to the document reader. */
export function usesFolderPreview(path: string): boolean {
  return /\.(pdf|png|jpe?g|webp)$/i.test(path);
}
