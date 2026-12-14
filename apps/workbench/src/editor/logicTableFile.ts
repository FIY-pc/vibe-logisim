export type TableSheet = { name: string } & (
  { text: string } | { error: string }
);

function csvText(bytes: Uint8Array) {
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? "utf-16le"
      : bytes[0] === 254 && bytes[1] === 255
        ? "utf-16be"
        : "utf-8";
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    // Older Chinese Excel installations may export CSV in the local code page.
    if (encoding !== "utf-8") throw new Error("请将 CSV 另存为 UTF-8 后重试。");
    try {
      text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("请将 CSV 另存为 UTF-8 后重试。");
    }
  }
  if (/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(text))
    throw new Error("无法读取 CSV，请检查文件内容和编码。");
  text = text.replace(/\r\n?/g, "\n");
  if (!text.trim()) throw new Error("CSV 文件为空。");
  if (text.length > 65536)
    throw new Error("CSV 内容过长，请只复制真值表区域。");
  return text;
}

function excelSheets(bytes: Uint8Array, signal: AbortSignal) {
  const worker = new Worker(
    new URL("./logicWorkbook.worker.ts", import.meta.url),
    { type: "module" },
  );
  let timer: ReturnType<typeof setTimeout>;
  let cancel: () => void;
  return new Promise<TableSheet[]>((resolve, reject) => {
    cancel = () => reject(new Error("已取消读取。"));
    timer = setTimeout(
      () => reject(new Error("工作簿读取超时，请只复制真值表区域。")),
      15000,
    );
    signal.addEventListener("abort", cancel, { once: true });
    worker.onerror = () =>
      reject(new Error("无法打开 Excel 文件，请从 Excel 复制真值表区域。"));
    worker.onmessage = ({
      data,
    }: MessageEvent<{ sheets: TableSheet[] } | { error: string }>) => {
      if ("error" in data) reject(new Error(data.error));
      else resolve(data.sheets);
    };
    worker.postMessage(bytes, [bytes.buffer]);
  }).finally(() => {
    worker.terminate();
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  });
}

export async function readTableFile(
  file: File | string,
  signal: AbortSignal,
): Promise<TableSheet[]> {
  const name = typeof file === "string" ? file : file.name;
  if (!/\.(csv|xlsx?)$/i.test(name))
    throw new Error("请拖入 CSV、XLSX 或 XLS 文件。");
  const csv = /\.csv$/i.test(name);
  if (
    typeof file !== "string" &&
    file.size > (csv ? 256 * 1024 : 8 * 1024 * 1024)
  )
    throw new Error("文件过大，请只复制真值表区域。");
  const data =
    typeof file === "string"
      ? await (
          await import("@tauri-apps/api/core")
        ).invoke<ArrayBuffer>("read_table_drop", { path: file })
      : await file.arrayBuffer();
  signal.throwIfAborted();
  const bytes = new Uint8Array(data);
  if (csv) return [{ name: "CSV", text: csvText(bytes) }];
  return excelSheets(bytes, signal);
}
