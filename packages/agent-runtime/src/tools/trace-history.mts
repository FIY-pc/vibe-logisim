/** Keep a compact point mask with a completed tool result. Recover the actual
 * request from the matching call in this conversation, never from model text,
 * another conversation, or the circuit's previous outputs. */
import { createHash, randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { compile } from "@earendil-works/pi-schema";
import { TOOL_SPECS } from "./schemas.mts";
import type { ObservedComponent } from "./observe.mts";
import { CircuitToolError } from "./errors.mts";

type Arguments = Record<string, any>;

// Pi normally coerces values (even null to 0 and fractions to integers).
// Never let a coerced request certify a check or differ from its saved call.
export const strictTrace = compile(TOOL_SPECS.trace_circuit.parameters);
export function prepareTrace(args: unknown) {
  if (
    args &&
    typeof args === "object" &&
    ("expected" in args ||
      "recheck" in args ||
      "traceFile" in args ||
      "listChecks" in args) &&
    !strictTrace.check(args)
  )
    throw new Error(
      "trace_circuit 的 expected、traceFile、listChecks 或 recheck 参数无效，检查数据类型、整数范围与必填字段。",
    );
  return args;
}

// Position-dependent inputs cannot safely be retargeted across revisions.
// Extra passive watches are for inspection only and need not be replayed.
function stimulusPlan(args: Arguments) {
  if (args.traceFile !== undefined) return { traceFile: args.traceFile };
  if (
    !args.expected ||
    !args.outputPins ||
    args.program ||
    args.resetButton ||
    args.buttonEvents?.length
  )
    return;
  const { ticks, inputs, inputClocks, inputEvents, outputPins, expected } =
    args;
  return { ticks, inputs, inputClocks, inputEvents, outputPins, expected };
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

interface Receipt {
  id: string;
  documentId: string;
  circuit: string;
  revision: string;
  checksum: string;
  pins: string;
  runtime: string;
  failed: string;
  summary?: { ticks: number; total: number; passed: number };
  fileSha256?: string;
}

export interface TraceBaseline {
  receipt: Receipt;
  plan: NonNullable<ReturnType<typeof stimulusPlan>>;
}

export function pinSignature(components: ObservedComponent[]) {
  const pins = components
    .filter((c) => c.factory === "Pin")
    .map((c) =>
      JSON.stringify([
        c.label,
        c.attributes.output === "true",
        c.ends[0]?.width,
      ]),
    )
    .sort();
  return digest(pins);
}

export function traceReceipt(
  args: Arguments,
  target: { documentId: string; circuit: string; revision: string },
  pins: string,
  runtime: string,
  failed: Buffer,
  summary: { total: number; passed: number },
  fileSha256?: string,
): Receipt | undefined {
  const plan = stimulusPlan(args);
  if (!plan || !runtime) return;
  const { documentId, circuit, revision } = target;
  const record = {
    id: randomUUID(),
    documentId,
    circuit,
    revision,
    pins,
    runtime,
    failed: failed.toString("base64"),
    summary: {
      ticks: args.ticks,
      total: summary.total,
      passed: summary.passed,
    },
    ...(fileSha256 ? { fileSha256 } : {}),
  };
  return { ...record, checksum: digest([plan, record]) };
}

/** The intact transcript already owns the call arguments. A rewind removes
 * their result too. A failed, orphaned or changed call is never a baseline. */
function* baselines(
  messages: AgentMessage[],
  include: (receipt: Receipt) => boolean,
): Generator<TraceBaseline> {
  const pending = new Map<string, Receipt>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const item = messages[i];
    if (item.role === "toolResult") {
      if (item.toolName !== "trace_circuit" || item.isError) continue;
      const receipt = (item.details as { traceCheck?: Receipt } | null)
        ?.traceCheck;
      if (receipt && include(receipt)) pending.set(item.toolCallId, receipt);
    }
    if (item.role !== "assistant" || !pending.size) continue;
    for (let j = item.content.length - 1; j >= 0; j--) {
      const call = item.content[j];
      if (call.type !== "toolCall") continue;
      const record = pending.get(call.id);
      if (!record) continue;
      pending.delete(call.id);
      if (
        call.name !== "trace_circuit" ||
        item.stopReason === "error" ||
        item.stopReason === "aborted" ||
        !strictTrace.check(call.arguments)
      )
        continue;
      const plan = stimulusPlan(call.arguments);
      const { checksum, ...fields } = record;
      if (plan && checksum === digest([plan, fields]))
        yield { receipt: record, plan };
    }
  }
}

export function findTraceBaseline(
  messages: AgentMessage[],
  id: string,
): TraceBaseline | undefined {
  for (const baseline of baselines(messages, (r) => r.id === id))
    return baseline;
}

/** Recover IDs omitted from a summary without copying the checks themselves
 * into every request. Only recheck validates the current circuit and file. */
export function listTraceChecks(
  messages: AgentMessage[],
  documentId: string,
  circuit: string,
  start: number,
  limit: number,
) {
  const previousChecks = [];
  const records = baselines(
    messages,
    (r) => r.documentId === documentId && r.circuit === circuit,
  );
  let index = 0;
  for (const { receipt, plan } of records) {
    if (index++ < start) continue;
    if (previousChecks.length === limit) return { previousChecks, more: true };
    const { id, revision, fileSha256, summary } = receipt;
    previousChecks.push({
      id,
      revision,
      ticks: summary?.ticks ?? plan.ticks,
      total: summary?.total,
      passed: summary?.passed,
      ...(fileSha256 ? { traceFile: plan.traceFile, fileSha256 } : {}),
    });
  }
  return { previousChecks, more: false };
}

export function recheckArgs(
  args: Arguments,
  baseline: TraceBaseline | undefined,
) {
  if (!baseline)
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "本会话中找不到这次完整检查。用 listChecks 查找原编号，或重新提供输入与预期。",
    );
  if (
    Object.keys(args).some(
      (k) =>
        !["recheck", "path", "circuit", "rowStart", "rowLimit"].includes(k),
    )
  )
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "recheck 只能另给 path、circuit 和分页参数，不能改动原检查。",
    );
  return {
    ...baseline.plan,
    path: args.path,
    circuit: args.circuit ?? baseline.receipt.circuit,
    rowStart: args.rowStart,
    rowLimit: args.rowLimit ?? 1,
  };
}
