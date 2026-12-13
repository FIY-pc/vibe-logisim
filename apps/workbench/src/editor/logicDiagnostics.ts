import { HostError } from "../shared/host-error";
import {
  AssignmentError,
  assignments,
  operands,
  type LogicFields,
} from "./logicDraft";

export interface LogicSelection {
  field: "inputs" | "outputs" | "text";
  start: number;
  end: number;
}

function text(start: number, length = 0): LogicSelection {
  return { field: "text", start, end: start + length };
}

// Translate a diagnostic for this exact submitted draft. The host knows
// Unicode scalar positions on the RHS. DOM selection uses UTF-16 offsets
// from the beginning of the original, possibly multi-line text.
export function diagnosticSelection(
  fields: LogicFields,
  error: unknown,
): LogicSelection | undefined {
  if (error instanceof AssignmentError) return text(error.start);
  if (!(error instanceof HostError) || error.code !== "INVALID_COMMAND") return;
  const context = error.context;
  if (!context || typeof context !== "object" || Array.isArray(context)) return;
  const data = context.logic;
  if (!data || typeof data !== "object" || Array.isArray(data)) return;
  const { input, output, character, length, operand } = data;
  if (fields.mode === "table") {
    const field = typeof input === "string" ? "inputs" : "outputs";
    const key = field === "inputs" ? input : output;
    for (const item of fields[field].matchAll(/[^\s,，]+/gu)) {
      if (item[0] === key)
        return { field, start: item.index, end: item.index + item[0].length };
    }
    return;
  }
  const equations = assignments(fields.text);
  const ref = input ?? operand;
  if (typeof ref === "string") {
    for (const eq of equations) {
      if (output !== undefined && eq.name !== output) continue;
      for (const m of operands(eq.expression)) {
        if (m[0] === ref) return text(eq.rhs + m.index, ref.length);
      }
    }
    return;
  }
  const matched = equations.filter((eq) => eq.name === output);
  const line = matched[1] ?? matched[0];
  if (!line) return;
  if (
    typeof character === "number" &&
    Number.isSafeInteger(character) &&
    character >= 1
  ) {
    const chars = Array.from(line.expression);
    const from = character - 1;
    if (from > chars.length) return;
    const size =
      typeof length === "number" && Number.isSafeInteger(length) && length >= 0
        ? length
        : 1;
    return text(
      line.rhs + chars.slice(0, from).join("").length,
      chars.slice(from, from + size).join("").length,
    );
  }
  return data.expression === true
    ? text(line.rhs, line.expression.length)
    : text(line.start, line.name.length);
}
