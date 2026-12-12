/**
 * Behaviour checks in an isolated runtime: simulate_circuit (vectors through
 * a definition from fresh state) and trace_circuit (ticks with watched
 * ports). Neither touches the user's live simulation. The stimulus helpers
 * turn the model's clocks and events into the host's InputEvent list.
 */
import * as fs from "node:fs/promises";
import { CircuitToolError } from "./errors.mts";
import type { ToolContext } from "./context.mts";
import type { InputEvent } from "../generated/InputEvent.ts";
import type { ButtonEvent } from "../generated/ButtonEvent.ts";

interface InputClock {
  name: string;
  firstRiseTick?: number;
  cycles?: number;
  highTicks?: number;
  lowTicks?: number;
  firstTick?: number;
  lastTick?: number;
}

/** inputs + inputClocks + inputEvents → the host's per-tick input events, sorted by tick. */
export function stimulus(args: Record<string, any>): InputEvent[] {
  const ticks = args.ticks ?? 1;
  const events: InputEvent[] = [];
  const eventNames = new Set((args.inputEvents ?? []).map((e: any) => e.name));
  const seen = new Set<string>();
  for (const clock of (args.inputClocks ?? []) as InputClock[]) {
    const name = clock.name;
    if (seen.has(name) || eventNames.has(name))
      throw new CircuitToolError(
        "INVALID_ARGUMENT",
        "时钟与输入事件不能同时驱动同一个引脚：" + name,
      );
    seen.add(name);
    const high = clock.highTicks ?? 1;
    const low = clock.lowTicks ?? 1;
    const { firstRiseTick, cycles } = clock;
    if (firstRiseTick !== undefined || cycles !== undefined) {
      if (
        firstRiseTick === undefined ||
        cycles === undefined ||
        clock.firstTick !== undefined ||
        clock.lastTick !== undefined
      )
        throw new CircuitToolError(
          "INVALID_ARGUMENT",
          "请同时指定 firstRiseTick 和 cycles，且不要混用 firstTick 或 lastTick。",
        );
      if (args.inputs?.[name] !== 0)
        throw new CircuitToolError(
          "INVALID_ARGUMENT",
          "首个上升沿要求 inputs 中时钟初值为 0：" + name,
        );
      const lastFall = firstRiseTick + (cycles - 1) * (high + low) + high;
      if (
        ![firstRiseTick, cycles, high, low].every(
          (n) => Number.isSafeInteger(n) && n > 0,
        ) ||
        lastFall > ticks ||
        lastFall > 10000
      )
        throw new CircuitToolError(
          "INVALID_ARGUMENT",
          "时钟脉冲必须完整落在轨迹内：" + name,
          {
            hint: "延长 ticks 或减少 cycles，最后一次下降沿不能超过 ticks。",
            context: { lastFall, ticks },
          },
        );
      for (let i = 0; i < cycles; i++) {
        const tick = firstRiseTick + i * (high + low);
        events.push(
          { tick, input: name, value: 1 },
          { tick: tick + high, input: name, value: 0 },
        );
      }
      continue;
    }
    // Legacy windows start by repeating the initial level, even when low.
    // Preserve their phase and every assignment for existing callers.
    const first = clock.firstTick ?? 1;
    const last = clock.lastTick ?? ticks;
    if (first < 0)
      throw new CircuitToolError("INVALID_ARGUMENT", "firstTick 不能为负数。");
    let value = args.inputs?.[name] ?? 0;
    for (let tick = first; tick <= ticks; tick += 1) {
      if (tick > last) break;
      if (tick > first) {
        const phase = (tick - first) % (high + low);
        value = phase < high ? 1 : 0;
      }
      events.push({ tick, input: name, value });
    }
  }
  for (const e of args.inputEvents ?? [])
    events.push({ tick: e.tick, input: e.name, value: e.value });
  return events.sort((a, b) => a.tick - b.tick);
}

/** Summarize the actual input list sent to the host through the last sample.
 * This describes the stimulus, never the state of an internal clock net. */
function stimulusReceipt(
  args: Record<string, any>,
  events: InputEvent[],
  buttons: ButtonEvent[],
  throughTick: number,
  page: { tick: number }[],
) {
  const clocks = (args.inputClocks ?? []).map((clock: InputClock) => {
    let value = args.inputs?.[clock.name] ?? 0;
    let firstRiseTick: number | null = null,
      firstFallTick: number | null = null;
    let risingEdges = 0,
      fallingEdges = 0;
    for (const e of events) {
      if (e.tick > throughTick) break;
      if (e.input !== clock.name) continue;
      if (value === 0 && e.value === 1) {
        firstRiseTick ??= e.tick;
        risingEdges++;
      }
      if (value === 1 && e.value === 0) {
        firstFallTick ??= e.tick;
        fallingEdges++;
      }
      value = e.value;
    }
    return {
      name: clock.name,
      mode: clock.firstRiseTick === undefined ? "legacy" : "cycles",
      firstRiseTick,
      risingEdges,
      firstFallTick,
      fallingEdges,
    };
  });
  // Native traces propagate each input, then each button, before sampling.
  // A row alone cannot distinguish [data, clock] from [clock, data].
  const byTick = new Map<number, (InputEvent | ButtonEvent)[]>();
  for (const e of [...events, ...buttons]) {
    if (e.tick > throughTick) continue;
    const list = byTick.get(e.tick);
    if (list) list.push(e);
    else byTick.set(e.tick, [e]);
  }
  const sharedTicks = [...byTick]
    .filter(([, items]) => items.length > 1)
    .map(([tick]) => tick);
  return {
    throughTick,
    clocks,
    sameTickCount: sharedTicks.length,
    firstSameTick: sharedTicks.length ? Math.min(...sharedTicks) : null,
    sameTickEvents: page.flatMap(({ tick }) => {
      const items = byTick.get(tick);
      return items && items.length > 1 ? items : [];
    }),
  };
}

/** One page of trace rows; the whole result when it fits. */
export function boundedRows(result: any, rowStart: number, rowLimit: number) {
  const samples = result.samples || [];
  if (samples.length <= rowLimit && rowStart === 0) return result;
  const rows = samples.slice(rowStart, rowStart + rowLimit);
  return {
    ...result,
    samples: rows,
    rowCount: samples.length,
    rowStart,
    rowsTruncated: rowStart > 0 || rowStart + rows.length < samples.length,
  };
}

/** Bundles whose ports disagree on width: the usual cause of X outputs. */
export function widthConflicts(focus: any) {
  const bad = (focus?.wireBundles || []).filter((b: any) => b.valid === false);
  if (!bad.length) return null;
  const portsAt = new Map<string, any[]>();
  for (const c of focus.components || [])
    for (const end of c.ends || []) {
      const key = `${end.location.x},${end.location.y}`;
      const list = portsAt.get(key) ?? [];
      list.push({
        component: c.componentId,
        factory: c.factoryName,
        label: c.selector?.label ?? null,
        port: end.index,
        width: end.width,
      });
      portsAt.set(key, list);
    }
  return {
    count: bad.length,
    bundles: bad.slice(0, 6).map((b: any) => {
      const touching = (b.points || []).flatMap(
        (p: any) => portsAt.get(`${p.x},${p.y}`) ?? [],
      );
      return {
        bundleId: b.bundleId ?? b.id ?? null,
        portWidths: [...new Set(touching.map((p: any) => p.width))].sort(),
        ports: touching.slice(0, 12),
        points: (b.points || []).slice(0, 8),
      };
    }),
    hint: "同一线束接了不同位宽的端口，仿真会输出 X。检查列出的 Tunnel 标签是否被不同位宽的信号复用，或导线端点是否落在别的端口上。",
  };
}

export async function simulateCircuit(
  context: ToolContext,
  args: Record<string, any>,
) {
  const { document, circuit } = await context.target(args);
  let vectors = args.vectors;
  if (!vectors?.length && args.vectorsFile) {
    const file = context.absolute(args.vectorsFile);
    try {
      vectors = JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error: any) {
      throw new CircuitToolError(
        "INVALID_ARGUMENT",
        "测试向量文件无法读取：" + error.message,
        {
          hint: "文件应是 [{inputs:{…}, expected:{…}}] 形式的 JSON。",
        },
      );
    }
    if (Array.isArray(vectors?.vectors)) vectors = vectors.vectors;
  }
  if (!Array.isArray(vectors) || !vectors.length)
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "simulate_circuit 需要 vectors。",
      {
        hint: "给出 [{inputs:{…}, expected:{…}}] 形式的测试向量。",
      },
    );
  const result = await context.host.call<any>({
    op: "simulate",
    id: document.id,
    revision: document.revision,
    circuit,
    vectors: vectors.map((v: any) => ({
      inputs: v.inputs ?? {},
      expected: v.expected ?? {},
    })),
  });
  // Width conflicts explain X outputs; a run without failed or unchecked
  // rows has none to explain.
  const conflicts =
    result.failed || result.unchecked
      ? widthConflicts((await context.observe(document, circuit)).raw.focus)
      : null;
  return {
    ...context.identity(document, circuit),
    ...result,
    ...(conflicts ? { widthConflicts: conflicts } : {}),
  };
}

export async function traceCircuit(
  context: ToolContext,
  args: Record<string, any>,
) {
  const { document, circuit } = await context.target(args);
  if (!args.watches?.length)
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "trace_circuit 需要 watches。",
      {
        hint: "给出要观察的元件 id 和端口编号。",
      },
    );
  const events = stimulus(args);
  const buttons = args.buttonEvents ?? [];
  const result = await context.host.call<any>({
    op: "trace",
    id: document.id,
    revision: document.revision,
    circuit,
    ticks: args.ticks ?? 1,
    inputs: args.inputs ?? {},
    events,
    buttons,
    reset: args.resetButton ?? undefined,
    program: args.program ?? undefined,
    watches: args.watches.map((w: any) => ({
      component: w.component,
      port: w.port,
      name: w.name ?? `${w.component}:${w.port}`,
    })),
  });
  const page = boundedRows(result, args.rowStart ?? 0, args.rowLimit ?? 64);
  return {
    ...context.identity(document, circuit),
    stimulus: stimulusReceipt(
      args,
      events,
      buttons,
      result.samples.at(-1)?.tick ?? -1,
      page.samples,
    ),
    ...page,
  };
}
