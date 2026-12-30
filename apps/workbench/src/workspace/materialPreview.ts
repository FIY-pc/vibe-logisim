/** Stop before a binary document is treated as UTF-8 text or hits its size limit. */
export function rejectUnsupportedMaterial(path: string) {
  if (/\.pptx?$/i.test(path))
    throw new Error(
      "暂不支持这种文件格式。请将文件导出为 PDF 后再打开或引用。",
    );
}

/** Formats whose original bytes the host supplies to the document reader. */
export function usesFolderPreview(path: string): boolean {
  return /\.(pdf|png|jpe?g|webp)$/i.test(path);
}
