// Excel parsing is lazy, offline and interruptible. Only plain cell values
// leave this worker. Do not recalculate formulas or trust cached results.
import type { Worksheet } from "ooxml-core/xlsx";
import {
  detectWorkbookFormat,
  isWorkbookTooLargeError,
  loadWorkbook,
} from "ooxml-core/xlsx/load";
import type { TableSheet } from "./logicTableFile";

function readSheet(sheet: Worksheet): TableSheet | undefined {
  const { name, rows } = sheet;
  if (sheet.dataTables?.length)
    return {
      name,
      error: "工作表含模拟运算表，请在 Excel 中复制计算结果并粘贴。",
    };
  let top = Infinity,
    left = Infinity,
    bottom = -1,
    right = -1;
  for (const [row, cells] of rows) {
    for (const [col, cell] of cells) {
      if (cell.formula !== undefined || cell.arrayRange)
        return {
          name,
          error: "工作表含公式，请在 Excel 中复制计算结果并粘贴。",
        };
      if (cell.value === null || cell.value === "") continue;
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
      left = Math.min(left, col);
      right = Math.max(right, col);
    }
  }
  if (bottom < 0) return;
  if (right - left >= 18 || bottom - top >= 1025)
    return { name, error: "工作表超出 1,025 行或 18 列，请只复制真值表区域。" };
  if (
    sheet.merges.some(
      ({ start, end }) =>
        start.row <= bottom &&
        end.row >= top &&
        start.col <= right &&
        end.col >= left,
    )
  )
    return { name, error: "工作表含合并单元格，请只复制完整的真值表区域。" };
  const hidden = "表格中有隐藏的行或列，请先取消隐藏或复制所需区域。";
  if (sheet.columns.some((c) => c.hidden && c.min <= right && c.max >= left))
    return { name, error: hidden };
  const lines: string[] = [];
  let length = 0;
  for (let row = top; row <= bottom; row++) {
    const info = sheet.rowInfo.get(row);
    if (info?.hidden || info?.filteredOut) return { name, error: hidden };
    const cells = rows.get(row);
    const values: string[] = [];
    for (let col = left; col <= right; col++) {
      const value = cells?.get(col)?.value ?? "";
      if (typeof value === "object" || /[\r\n\t]/.test(String(value)))
        return {
          name,
          error: `第 ${row + 1} 行有错误值、换行或制表符，请检查原表。`,
        };
      const token = String(value);
      length += token.length + 1;
      if (length > 65537)
        return { name, error: "数据过长，请只复制真值表区域。" };
      values.push(token);
    }
    // Empty cells within the occupied rectangle stay empty, so a missing
    // value cannot move later bits into an adjacent column.
    lines.push(values.join("\t"));
  }
  return { name, text: lines.join("\n") };
}

async function readWorkbook(bytes: Uint8Array) {
  const format = detectWorkbookFormat(bytes);
  if (format === "encrypted")
    return { error: "工作簿已加密，请从 Excel 复制真值表区域。" };
  if (format !== "xlsx" && format !== "xls")
    return { error: "请使用 XLSX 或 XLS 格式的工作簿。" };
  const workbook = await loadWorkbook(bytes, {
    limits: {
      maxInputBytes: 8 * 1024 * 1024,
      maxParts: 512,
      maxPartBytes: 12 * 1024 * 1024,
      maxTotalBytes: 24 * 1024 * 1024,
      maxXmlElements: 200000,
    },
  });
  // Some legacy formulas are surfaced only as cached values plus a
  // workbook-level warning. There is no safe way to identify their sheet.
  if (format === "xls" && workbook.warnings.some((w) => /formula/i.test(w)))
    return {
      error: "旧版工作簿含无法核对的公式，请在 Excel 中复制计算结果并粘贴。",
    };
  const sheets: TableSheet[] = [];
  for (const sheet of workbook.sheets) {
    if (sheet.state !== "visible") continue;
    const result = readSheet(sheet);
    if (result) sheets.push(result);
    if (sheets.length > 64) return { error: "工作表过多，请只复制所需区域。" };
  }
  return sheets.length ? { sheets } : { error: "没有可读取的非空工作表。" };
}

self.onmessage = async (event: MessageEvent<Uint8Array>) => {
  try {
    self.postMessage(await readWorkbook(event.data));
  } catch (error) {
    self.postMessage({
      error: isWorkbookTooLargeError(error)
        ? "工作簿内容过大，请只复制真值表区域。"
        : "无法读取工作簿，请检查文件格式或复制真值表区域。",
    });
  }
};
