import type { LogicRead } from "../../../../sdk/typescript/index.ts";
import { names, type LogicFields } from "./logicDraft";
import {
  readCell,
  tableColumns,
  TableIssue,
  type ColumnEdit,
} from "./logicTableDraft";

export type TableSource = {
  text: string;
  header?: boolean;
  count?: number;
  inputs?: string;
  outputs?: string;
};

function readTable(text: string) {
  if (text.length > 65536) throw new Error("内容太长，请只复制真值表区域。");
  const lines = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n$/, "")
    .split("\n");
  if (lines.length > 1025) throw new Error("最多支持 1,024 行数据和一行表头。");
  // A real delimiter preserves empty cells. Only plain space-separated
  // text treats runs of spaces as alignment.
  const separator = text.includes("\t")
    ? "\t"
    : text.includes(",")
      ? ","
      : undefined;
  const grid: string[][] = [];
  for (const [i, line] of lines.entries()) {
    if (!line.trim())
      throw new TableIssue(i + 1, `第 ${i + 1} 行为空，请补全或删除空行。`);
    const cells = separator ? line.split(separator) : line.trim().split(/ +/);
    if (cells.length > 18)
      throw new TableIssue(
        i + 1,
        `第 ${i + 1} 行超过 18 列。最多支持 10 个输入和 8 个输出。`,
      );
    const row = cells.map((cell, column) => {
      const where = `第 ${i + 1} 行第 ${column + 1} 列`;
      let value;
      try {
        value = readCell(cell);
      } catch {
        throw new TableIssue(i + 1, where + "的双引号不完整。");
      }
      if (!value) throw new TableIssue(i + 1, where + "为空，请明确填写。");
      return value;
    });
    if (i && row.length !== grid[0].length)
      throw new TableIssue(
        i + 1,
        `第 ${i + 1} 行有 ${row.length} 列，首行有 ${grid[0].length} 列。`,
      );
    grid.push(row);
  }
  return grid;
}

function checkNames(labels: string[], sourceLine: number) {
  const seen = new Set<string>();
  for (const [i, name] of labels.entries()) {
    if (
      !/^\p{Alphabetic}[\p{Alphabetic}\p{N}_]*$/u.test(name) ||
      [...name].length > 32
    )
      throw new TableIssue(
        sourceLine,
        `${sourceLine ? "表头" : "信号"}第 ${i + 1} 列须以字母或汉字开头，只含字母、汉字、数字和下划线，最多 32 个字符。`,
      );
    if (seen.has(name))
      throw new TableIssue(sourceLine, `第 ${i + 1} 列名称「${name}」重复。`);
    seen.add(name);
  }
}

export function inspectTable(
  source: TableSource,
  fields: LogicFields,
  sheet: LogicRead,
) {
  let header = source.header ?? false;
  let count = source.count;
  let width = 0;
  let rows = 0;
  let inputs = source.inputs ?? "";
  let outputs = source.outputs ?? "";
  let edits: ColumnEdit[] | undefined;
  let error = "";
  let line = 0;
  try {
    const grid = readTable(source.text);
    const top = grid[0];
    width = top.length;
    if (width < 2 && count !== 0)
      throw new Error(
        "请一并复制输入列和输出列。单列可直接粘贴到表格的输出列。",
      );
    // Never discard a malformed first vector just to reach a power of two.
    header =
      source.header ??
      (top.every((name) => /^\p{Alphabetic}/u.test(name)) &&
        !top.every((name) => /^[xX]$/.test(name)));
    const data = header ? grid.slice(1) : grid;
    rows = data.length;
    // A known column layout is stronger evidence than a row count.
    // Never search for a permutation that would make the rows pass.
    const previous = names(fields.inputs);
    const layout = [...previous, ...names(fields.outputs)];
    if (
      count === undefined &&
      previous.length > 0 &&
      previous.length < width &&
      layout.length === width &&
      (!header || layout.every((name, i) => name === top[i]))
    )
      count = previous.length;
    const bits = Math.log2(rows);
    if (count === undefined && Number.isInteger(bits) && bits >= 1)
      count = bits;
    if (count === undefined)
      throw new Error(
        `收到 ${rows} 行数据。请检查表头和缺行、多行，或指定输入列数。`,
      );
    if (count < 0 || count > 10 || width <= count || width - count > 8)
      throw new Error(
        `共 ${width} 列，无法分为 ${count} 个输入和 1–8 个输出。请检查行列数和表头。`,
      );
    function suggest(previous: string, size: number, start: number) {
      if (header) return top.slice(start, start + size).join(" ");
      if (names(previous).length === size) return previous;
      if (!sheet.blank) return "";
      return Array.from({ length: size }, (_, i) =>
        start
          ? size === 1
            ? "Y"
            : "Y" + (i + 1)
          : String.fromCharCode(65 + i),
      ).join(" ");
    }
    inputs = source.inputs ?? suggest(fields.inputs, count, 0);
    outputs = source.outputs ?? suggest(fields.outputs, width - count, count);
    if (header) checkNames(top, 1);
    if (rows !== 2 ** count)
      throw new Error(
        `${count} 个输入需要 ${2 ** count} 行数据，收到 ${rows} 行。`,
      );
    const left = names(inputs),
      right = names(outputs);
    if (left.length !== count || right.length !== width - count)
      throw new Error(
        `请按列顺序指定 ${count} 个输入和 ${width - count} 个输出。`,
      );
    checkNames([...left, ...right], 0);
    const values = tableColumns(data, left, right, rows, header ? 2 : 1);
    // An all-x output is an editable draft. Preview still requires a
    // specified bit in each column, just as it does for hand-edited cells.
    if (!sheet.blank) {
      const unknown = left.find(
        (name) => !sheet.inputs.includes(name) && !sheet.signals.includes(name),
      );
      if (unknown)
        throw new Error(`「${unknown}」不是当前页的输入或已有信号。`);
      const unavailable = right.find(
        (name) =>
          !(fields.compare ? sheet.comparable : sheet.outputs).includes(name),
      );
      if (unavailable)
        throw new Error(
          fields.compare
            ? `「${unavailable}」不是可核对的输出。`
            : `「${unavailable}」不是可接的空输出。`,
        );
    }
    edits = values;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    if (e instanceof TableIssue) line = e.line;
  }
  return { header, count, width, rows, inputs, outputs, edits, error, line };
}
