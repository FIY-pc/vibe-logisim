import type { LogicDraft } from "../generated/LogicDraft";
import type { LogicOutput } from "../generated/LogicOutput";

import type { GateOptions } from "../shared/settings";
export interface LogicFields extends GateOptions {
  mode: "expression" | "table";
  compare?: boolean;
  newPage?: boolean;
  pageName?: string;
  text: string;
  inputs: string;
  outputs: string;
  // Keep spelling and row order only for a successfully parsed text draft.
  tableSource?: { text: string; header: boolean; count: number };
  // Columns belong to a particular input order, even when the number of
  // variables stays the same. Switching back restores that column.
  columns: Record<string, string>;
}

export const emptyLogic: LogicFields = {
  mode: "expression",
  text: "",
  inputs: "",
  outputs: "",
  columns: {},
  twoInputOnly: false,
  nandOnly: false,
};
export const halfAdder = "S = A ^ B\nC = A & B";

export function names(text: string) {
  return text
    .trim()
    .split(/[\s,，]+/u)
    .filter(Boolean);
}
export function toggleName(text: string, name: string) {
  const list = names(text);
  return (
    list.includes(name) ? list.filter((n) => n !== name) : [...list, name]
  ).join(" ");
}
export function columnKey(inputs: string[], name: string) {
  return JSON.stringify([inputs, name]);
}
export function hasTableDraft(fields: LogicFields) {
  return !!(
    fields.inputs.trim() ||
    fields.outputs.trim() ||
    Object.keys(fields.columns).length
  );
}
export function tableDraft(fields: LogicFields): LogicDraft {
  const inputs = names(fields.inputs);
  const outputs = names(fields.outputs).map((name) => ({
    name,
    column:
      fields.columns[columnKey(inputs, name)] ??
      "x".repeat(2 ** Math.min(inputs.length, 10)),
  }));
  return {
    inputs,
    outputs,
    twoInputOnly: fields.twoInputOnly,
    nandOnly: fields.nandOnly,
  };
}

/** Include the left side of unfinished equations when offering prior names. */
export function assignedNames(text: string) {
  const result = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const name = /^\s*([\p{L}][\p{L}\p{N}_]*)\s*[=＝]/u.exec(line)?.[1];
    if (name) result.add(name);
  }
  return result;
}

export class AssignmentError extends Error {
  start: number;
  constructor(message: string, start: number) {
    super(message);
    this.start = start;
  }
}

// A draft strips whitespace, skips blank lines and uses one expression
// per output. Preserve the editor offsets until validation has finished.
export function assignments(text: string) {
  const result: {
    name: string;
    expression: string;
    start: number;
    rhs: number;
  }[] = [];
  let offset = 0;
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    const start = offset + raw.length - raw.trimStart().length;
    offset += raw.length + 1;
    if (!line) continue;
    const match = /^([^=＝]+)[=＝]([^=＝]+)$/u.exec(line);
    if (!match) {
      const first = line.search(/[=＝]/u);
      const second = line.slice(first + 1).search(/[=＝]/u);
      const pos =
        first === 0 ? 0 : second >= 0 ? first + 1 + second : line.length;
      throw new AssignmentError(
        "第 " + (index + 1) + " 行请按“输出 = 表达式”填写，每行一个输出。",
        start + pos,
      );
    }
    const expression = match[2].trim();
    result.push({
      name: match[1].trim(),
      expression,
      start,
      rhs: start + line.length - expression.length,
    });
  }
  if (!result.length) throw new AssignmentError("请先填写一个输出表达式。", 0);
  return result;
}

export function operands(expression: string) {
  return expression.matchAll(/\p{L}[\p{L}\p{N}_]*/gu);
}

// Only split assignments and collect variable names. The same upstream
// expression parser and synthesis limits apply to the editor and the tools.
export function expressionDraft({
  text,
  twoInputOnly,
  nandOnly,
}: LogicFields): LogicDraft {
  const inputs = new Set<string>(),
    outputs: LogicOutput[] = [];
  for (const { name, expression } of assignments(text)) {
    for (const item of operands(expression)) inputs.add(item[0]);
    outputs.push({ name, expression });
  }
  // A name defined here is a local net, even in a forward reference.
  // Let the host diagnose cycles and ordering instead of inventing a pin.
  const local = new Set(outputs.map((o) => o.name));
  return {
    inputs: [...inputs].filter((name) => !local.has(name)),
    outputs,
    twoInputOnly,
    nandOnly,
  };
}
