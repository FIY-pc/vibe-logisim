import type {
  FallbackTarget,
  HostError,
} from "../../../../sdk/typescript/index.ts";
import type { Document } from "../shared/types";
import { instancesIn } from "../editor/circuitPages";
import type { CompatibilityIssue } from "../workspace/documents";
import type { UnavailableRoot } from "./store";

export function originalRequired(issue: CompatibilityIssue) {
  if (issue === "incomplete")
    return "兼容包不完整或版本不匹配，请重新安装后重启。";
  if (issue === "missing")
    return "如需原版 Logisim，便携版可加装同版本兼容包，也可直接使用完整版。";
  return "需要原版 Logisim 的电路，请使用完整版打开。";
}

function isTarget(value: unknown): value is FallbackTarget {
  if (!value || typeof value !== "object") return false;
  const target = value as Record<string, unknown>;
  return [
    "documentId",
    "revision",
    "rootCircuit",
    "circuit",
    "componentId",
    "reason",
  ].every((key) => typeof target[key] === "string" && target[key]);
}

/** The stable rejection code also covers older hosts with text alone. */
export function unavailableRoot(error: HostError): UnavailableRoot {
  const context = error.context;
  const target =
    context &&
    typeof context === "object" &&
    "fallbackTarget" in context &&
    context.fallbackTarget;
  return {
    reason: error.message,
    target: isTarget(target) ? target : undefined,
  };
}

/** IDs are local to a definition. Never infer an id from a coordinate or
 * pick the first of several equally valid occurrences of that definition. */
export function resolveFallback(doc: Document | null, target: FallbackTarget) {
  if (
    !isTarget(target) ||
    !doc ||
    doc.id !== target.documentId ||
    doc.revision !== target.revision
  )
    return;
  const sheets = doc.circuits.filter((c) => c.name === target.circuit);
  if (sheets.length !== 1) return;
  const matches = sheets[0].components.filter(
    (c) => c.id === target.componentId,
  );
  if (matches.length !== 1) return;
  const paths = instancesIn(doc, target.rootCircuit, target.circuit, 2);
  if (!paths.length) return;
  return {
    doc,
    part: matches[0],
    path: paths.length === 1 ? paths[0] : undefined,
  };
}
