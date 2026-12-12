import type { LogicDraft } from "../generated/LogicDraft";
import type { LogicOutput } from "../generated/LogicOutput";

import type { GateOptions } from "../shared/settings";
export interface LogicFields extends GateOptions {
  mode: "expression" | "table";
  compare?: boolean;
  text: string;
  inputs: string;
  outputs: string;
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

// Only split assignments and collect variable names. The same upstream
// expression parser and synthesis limits apply to the editor and the tools.
export function expressionDraft({
  text,
  twoInputOnly,
  nandOnly,
}: LogicFields): LogicDraft {
  const inputs = new Set<string>(),
    outputs: LogicOutput[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^([^=＝]+)[=＝]([^=＝]+)$/u.exec(line);
    if (!match)
      throw new Error(
        `第 ${index + 1} 行请按“输出 = 表达式”填写，每行一个输出。`,
      );
    const name = match[1].trim(),
      expression = match[2].trim();
    for (const item of expression.matchAll(/\p{L}[\p{L}\p{N}_]*/gu))
      inputs.add(item[0]);
    outputs.push({ name, expression });
  }
  if (!outputs.length) throw new Error("请先填写一个输出表达式。");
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
