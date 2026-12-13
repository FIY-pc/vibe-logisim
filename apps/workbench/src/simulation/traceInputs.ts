import type { InputEvent } from "../generated/InputEvent";
import type { TraceDelta } from "../generated/TraceDelta";
import type { Pin } from "./VectorCheck";

export interface TraceResult {
  engine: "rust" | "compatibility";
  runtime: { runtimeVersion: string };
  fallbackReason?: string;
  completed: boolean;
  samples: {
    tick: number;
    oscillating: boolean;
    signals: Record<string, { bits: string }>;
  }[];
}

export function sequence(
  pins: Pin[],
  rows: string[][],
  clock: string,
  ticks: number,
) {
  if (!Number.isInteger(ticks) || ticks < 1 || ticks > 10000)
    return "结束 tick 应为 1 到 10000 的整数。";
  if (rows.length > ticks + 1) return "结束 tick 不能早于最后一行。";
  const events: InputEvent[] = [];
  const values: Record<string, number>[] = [];
  for (const [tick, row] of rows.entries()) {
    const parsed = Object.fromEntries(
      pins.map(({ name }, i) => [name, parseInt(row[i], 16)]),
    );
    let edge: InputEvent | undefined;
    for (const [i, pin] of pins.entries()) {
      const value = parsed[pin.name];
      if (!/^(?:0x)?[a-f\d]+$/i.test(row[i]) || value >= 2 ** pin.width)
        return `第 ${tick} 步的 ${pin.name} 需要 ${pin.width} 位以内的十六进制数。`;
      if (tick === 0 || values[tick - 1][pin.name] === value) continue;
      const event = { input: pin.name, value, tick };
      if (pin.id === clock) edge = event;
      else events.push(event);
    }
    // Only the selected external clock is moved behind the other
    // changes. The host applies each same-tick event in the given order.
    if (edge) events.push(edge);
    values.push(parsed);
  }
  if (events.length > 6000) return "每次最多改变输入 6000 次。";
  return { ticks, events, values, inputs: values[0] };
}

export const windowSize = 96;

export function wave(
  result: TraceResult,
  values: Record<string, number>[],
  inputs: Pin[],
  outputs: Pin[],
  page: number,
): TraceDelta {
  const pins = [...outputs, ...inputs];
  return {
    id: `check-${page}`,
    recording: false,
    full: true,
    total: result.samples.length,
    dropped: 0,
    signals: pins.map((p) => ({
      id: p.id + ":0",
      componentId: p.id,
      port: 0,
      width: p.width,
    })),
    samples: result.samples
      .slice(page * windowSize, (page + 1) * windowSize)
      .map(({ tick, signals }) => ({
        tick,
        sample: tick,
        cause: "tick",
        values: [
          ...outputs.map(({ name }) => signals[name].bits),
          ...inputs.map(({ name, width }) =>
            values[Math.min(tick, values.length - 1)][name]
              .toString(2)
              .padStart(width, "0"),
          ),
        ],
      })),
  };
}
