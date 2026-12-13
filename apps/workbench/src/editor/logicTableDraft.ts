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

function badCell(rows: number, row: number, name: string) {
  const bits =
    rows > 1 ? "，输入 " + row.toString(2).padStart(Math.log2(rows), "0") : "";
  return new Error(
    "第 " + (row + 1) + " 行「" + name + "」" + bits + "，请填 0、1 或 x。",
  );
}

export function pastedColumns(
  text: string,
  rows: number,
  outputs: string[],
  column: number,
): ColumnEdit[] {
  if (text.length > 65536) throw new Error("内容太长。请只复制输出列。");
  if (new Set(outputs).size !== outputs.length)
    throw new Error("请先修改重复的输出名称。");
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  // A single run such as "0 1 1 0" is a column. Never flatten spreadsheet
  // rows: the first half of two adjacent columns can look like one full one.
  if (!/[\t\n]/.test(normalized)) {
    const bits = normalized.replace(/ /g, "").toLowerCase();
    if (bits.length === rows) {
      const bad = bits.search(/[^01x]/);
      if (bad !== -1) throw badCell(rows, bad, outputs[column]);
      return [[outputs[column], bits]];
    }
    throw new Error(
      `「${outputs[column]}」需要 ${rows} 位，只能填写 0、1、x。`,
    );
  }
  const grid = normalized
    .split("\n")
    .map((line) => line.split("\t").map((cell) => cell.trim().toLowerCase()));
  const width = grid[0].length;
  if (grid.length !== rows)
    throw new Error(
      `需要 ${rows} 行输出值，收到 ${grid.length} 行。请勿包含标题。`,
    );
  if (width > 1 && (column !== 0 || width !== outputs.length))
    throw new Error(
      `多列请从「${outputs[0]}」开始，按表中顺序复制全部 ${outputs.length} 个输出列。`,
    );
  for (const [index, row] of grid.entries()) {
    if (row.length !== width)
      throw new Error(
        "第 " +
          (index + 1) +
          " 行应有 " +
          width +
          " 个值，收到 " +
          row.length +
          " 个。",
      );
    const bad = row.findIndex((cell) => !/^[01x]$/.test(cell));
    if (bad !== -1) throw badCell(rows, index, outputs[column + bad]);
  }
  return grid[0].map((_, i) => [
    outputs[column + i],
    grid.map((row) => row[i]).join(""),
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
