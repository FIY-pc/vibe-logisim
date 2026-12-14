/** Compare only the caller's explicit expectations against the full native
 * trace. A page is for inspection and must never define the scope of a check. */
import { CircuitToolError } from "./errors.mts";
import type { TraceBaseline } from "./trace-history.mts";

interface ExpectedRow {
  tick: number;
  values: Record<string, number>;
}

interface TraceResult {
  completed: boolean;
  samples: {
    tick: number;
    oscillating: boolean;
    signals: Record<string, { bits: string; value: number | null }>;
  }[];
}

export function traceExpectations(
  rows: ExpectedRow[],
  ticks: number,
  pins: { name: string; width: number | null }[],
) {
  if (!Array.isArray(rows) || !rows.length || rows.length > ticks + 1)
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "expected 需要至少一行，同一拍的预期请放在同一行。",
    );
  const widths = new Map(pins.map(({ name, width }) => [name, width]));
  const seen = new Set<number>();
  const points = [];
  for (const { tick, values } of rows) {
    if (!Number.isInteger(tick) || tick < 0 || tick > ticks || seen.has(tick))
      throw new CircuitToolError(
        "INVALID_ARGUMENT",
        "expected 中的 tick 应在 0 到 ticks 之间，不得重复。",
      );
    seen.add(tick);
    const labels = Object.keys(values);
    if (!labels.length)
      throw new CircuitToolError(
        "INVALID_ARGUMENT",
        "expected 的 values 不能为空。",
      );
    for (const name of labels.sort()) {
      const width = widths.get(name);
      if (!width || width < 1 || width > 32)
        throw new CircuitToolError(
          "INVALID_ARGUMENT",
          "expected 只能检查 outputPins 中位宽明确的输出引脚：" + name,
        );
      const expected = values[name];
      if (!Number.isInteger(expected) || expected < 0 || expected >= 2 ** width)
        throw new CircuitToolError(
          "INVALID_ARGUMENT",
          `expected 中 ${name} 的值必须是 ${width} 位无符号整数。`,
        );
      points.push({ tick, name, expected, width });
    }
  }
  return points.sort((a, b) => a.tick - b.tick);
}

export function checkTrace(
  points: ReturnType<typeof traceExpectations>,
  result: TraceResult,
) {
  const failedMask = Buffer.alloc(Math.ceil(points.length / 8));
  let passed = 0,
    failed = 0,
    unreached = 0;
  const issues = [];
  for (const [i, { width, ...point }] of points.entries()) {
    const row = result.samples[point.tick];
    const signal =
      row?.tick === point.tick && Object.hasOwn(row.signals, point.name)
        ? row.signals[point.name]
        : undefined;
    const binary = signal?.bits?.replaceAll(" ", "") ?? "";
    let reason: string;
    if (!signal) {
      unreached++;
      reason = "unreached";
    } else if (row.oscillating) {
      failed++;
      reason = "oscillating";
    } else if (
      signal.value == null ||
      binary.length !== width ||
      !/^[01]+$/.test(binary) ||
      Number.parseInt(binary, 2) !== signal.value
    ) {
      failed++;
      reason = "unknown";
    } else if (signal.value !== point.expected) {
      failed++;
      reason = "mismatch";
    } else {
      passed++;
      continue;
    }
    failedMask[i >> 3] |= 1 << (i & 7);
    if (issues.length < 8)
      issues.push({
        ...point,
        reason,
        actual: signal?.value ?? null,
        bits: signal?.bits ?? null,
      });
  }
  const status =
    !result.completed || unreached
      ? "incomplete"
      : failed
        ? "failed"
        : "passed";
  return {
    status,
    total: points.length,
    passed,
    failed,
    unreached,
    issues,
    failedMask,
  };
}

export function compareChecks(
  baseline: TraceBaseline,
  runtime: string,
  points: ReturnType<typeof traceExpectations>,
  current: Buffer,
  result: TraceResult,
) {
  const receipt = baseline.receipt;
  const previous = Buffer.from(receipt.failed, "base64");
  if (receipt.runtime !== runtime || previous.length !== current.length)
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "原生运行时或检查点已改变，请重新指定输入与预期。",
    );
  let retained = 0,
    fixed = 0,
    regressed = 0,
    stillFailing = 0;
  let firstFixed, firstRegression;
  for (const [i, point] of points.entries()) {
    const bit = 1 << (i & 7);
    const wasWrong = previous[i >> 3] & bit;
    const wrong = current[i >> 3] & bit;
    if (wasWrong && wrong) stillFailing++;
    else if (wasWrong) {
      fixed++;
      firstFixed ??= {
        tick: point.tick,
        name: point.name,
        expected: point.expected,
      };
    } else if (wrong) {
      regressed++;
      const { value, bits } = result.samples[point.tick].signals[point.name];
      firstRegression ??= {
        tick: point.tick,
        name: point.name,
        expected: point.expected,
        actual: value,
        bits,
      };
    } else retained++;
  }
  return {
    id: receipt.id,
    revision: receipt.revision,
    retained,
    fixed,
    regressed,
    stillFailing,
    firstFixed,
    firstRegression,
  };
}
