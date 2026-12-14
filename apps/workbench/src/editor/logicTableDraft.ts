import type { LogicDraft } from "../generated/LogicDraft";
import type { LogicFunction } from "../generated/LogicFunction";
import { columnKey, type LogicFields } from "./logicDraft";

export type ColumnEdit = [name: string, value: string];

// A column is keyed by its input order and output name, not by its visible
// index. Never expose two editable cells for the same key while renaming.
export function tableHeaderIssue(fields: LogicFields) {
  const seen = new Set<string>();
  for (const field of ["inputs", "outputs"] as const) {
    const max = field === "inputs" ? 10 : 8;
    const label = field === "inputs" ? "输入" : "输出";
    let count = 0;
    for (const match of fields[field].matchAll(/[^\s,，]+/gu)) {
      const name = match[0];
      const start = match.index;
      const end = start + name.length;
      count++;
      const message = seen.has(name)
        ? "名称「" + name + "」重复。每个输入和输出都需要不同的名称。"
        : count > max
          ? "最多支持 " + max + " 个" + label + "。"
          : "";
      if (message) return { field, start, end, message };
      seen.add(name);
    }
  }
}

function badCell(rows: number, row: number, name: string, address = row) {
  const bits =
    rows > 1
      ? "，输入 " + address.toString(2).padStart(Math.log2(rows), "0")
      : "";
  return new TableIssue(
    row + 1,
    "第 " + (row + 1) + " 行「" + name + "」" + bits + "，请填 0、1 或 x。",
  );
}

// Signal names and bit values cannot contain delimiters or line breaks.
// Accept quoted spreadsheet cells but never join malformed rows or formulas.
export function readCell(value: string) {
  const cell = value.trim();
  if (!cell.includes('"')) return cell;
  if (!/^"[^"]*"$/.test(cell)) throw new Error("请检查单元格的双引号。");
  return cell.slice(1, -1).trim();
}

export function pastedColumns(
  text: string,
  inputs: string[],
  outputs: string[],
  column: number,
): ColumnEdit[] {
  if (text.length > 65536) throw new Error("内容太长。请只复制输出列。");
  const names = [...inputs, ...outputs];
  if (new Set(names).size !== names.length)
    throw new Error("请先修改重复的输入或输出名称。");
  const rows = 2 ** inputs.length;
  const normalized = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n$/, "");
  // Preserve compact bit strings. A delimited row is never a column.
  if (!/[,\t\n]/.test(normalized)) {
    const bits = readCell(normalized).replace(/ /g, "").toLowerCase();
    if (bits.length !== rows)
      throw new Error(
        `「${outputs[column]}」需要 ${rows} 位，只能填写 0、1、x。`,
      );
    const bad = bits.search(/[^01x]/);
    if (bad !== -1) throw badCell(rows, bad, outputs[column]);
    return [[outputs[column], bits]];
  }

  const separator = normalized.includes("\t") ? "\t" : ",";
  const grid = normalized
    .split("\n")
    .map((line) => line.split(separator).map(readCell));
  const width = grid[0].length;
  const complete = inputs.length > 0 && width === names.length;
  if (width > 1 && (column !== 0 || (!complete && width !== outputs.length)))
    throw new Error(`请从「${outputs[0]}」开始，复制全部输出列或整张真值表。`);
  const expected = complete ? names : width === 1 ? [outputs[column]] : outputs;
  if (grid.length === rows + 1) {
    const header = grid.shift()!;
    if (!expected.every((name, i) => name === header[i]))
      throw new Error(`表头应依次为 ${expected.join("、")}。`);
  }
  return tableColumns(
    grid,
    complete ? inputs : [],
    complete ? outputs : expected,
    rows,
  );
}

export class TableIssue extends Error {
  constructor(
    readonly line: number,
    message: string,
  ) {
    super(message);
  }
}

export function tableColumns(
  grid: string[][],
  inputs: string[],
  outputs: string[],
  rows: number,
  firstLine = 1,
): ColumnEdit[] {
  const width = inputs.length + outputs.length;
  if (grid.length !== rows)
    throw new Error(`需要 ${rows} 行数据，收到 ${grid.length} 行。`);

  // An explicit input vector identifies its own row, even after sorting in
  // a spreadsheet. Validate the entire table before returning any edits.
  const values: string[][] = [];
  const offset = inputs.length;
  const seen = new Map<number, number>();
  for (const [index, row] of grid.entries()) {
    const line = index + firstLine;
    if (row.length !== width)
      throw new TableIssue(
        line,
        `第 ${line} 行应有 ${width} 个值，收到 ${row.length} 个。`,
      );
    let address = index;
    if (offset) {
      const bits = row.slice(0, offset);
      const invalid = bits.findIndex((bit) => !/^[01]$/.test(bit));
      if (invalid !== -1)
        throw new TableIssue(
          line,
          `第 ${line} 行「${inputs[invalid]}」的输入只能填 0 或 1。`,
        );
      const key = bits.join("");
      address = Number.parseInt(key, 2);
      if (seen.has(address))
        throw new TableIssue(
          line,
          `第 ${line} 行的输入 ${key} 与第 ${seen.get(address)} 行重复。`,
        );
      seen.set(address, line);
    }
    const data = row.slice(offset).map((value) => value.toLowerCase());
    const bad = data.findIndex((cell) => !/^[01x]$/.test(cell));
    if (bad !== -1) throw badCell(rows, line - 1, outputs[bad], address);
    values[address] = data;
  }
  return values[0].map((_, i) => [
    outputs[i],
    values.map((row) => row[i]).join(""),
  ]);
}

export function tableValues(
  fields: LogicFields,
  inputs: string[],
  edits: ColumnEdit[],
) {
  let columns = fields.columns;
  for (const [name, value] of edits) {
    const key = columnKey(inputs, name);
    if (
      columns[key] === value ||
      (columns[key] === undefined && /^x+$/.test(value))
    )
      continue;
    if (columns === fields.columns) columns = { ...columns };
    columns[key] = value;
  }
  return columns;
}

export function tableDiffers(
  grid: LogicDraft,
  inputs: string[],
  functions: LogicFunction[],
) {
  return (
    grid.inputs.join(" ") !== inputs.join(" ") ||
    grid.outputs.length !== functions.length ||
    functions.some(
      (item, i) =>
        item.name !== grid.outputs[i].name ||
        item.column !== grid.outputs[i].column,
    )
  );
}

export function coverage(draft: LogicDraft) {
  const total = draft.outputs.length * 2 ** Math.min(10, draft.inputs.length);
  const free = draft.outputs.reduce(
    (n, out) => n + (out.column?.match(/x/gi)?.length ?? 0),
    0,
  );
  return { total, free, specified: total - free };
}
