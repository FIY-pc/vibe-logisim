/**
 * Behaviour checks in an isolated runtime: simulate_circuit (vectors through
 * a definition from fresh state) and trace_circuit (ticks with watched
 * ports). Neither touches the user's live simulation. The stimulus helpers
 * turn the model's clocks and events into the host's InputEvent list.
 */
import * as fs from "node:fs/promises";
import { CircuitToolError } from "./errors.mts";
import {
  checkTrace,
  compareChecks,
  traceExpectations,
} from "./trace-checks.mts";
import { pinSignature, recheckArgs, traceReceipt } from "./trace-history.mts";
import { readTraceFile } from "./trace-file.mts";
import { TOOL_DETAILS } from "./output.mts";
import type { ToolContext } from "./context.mts";
import type { InputEvent as TraceEvent } from "../generated/InputEvent.ts";
import type { ButtonEvent } from "../generated/ButtonEvent.ts";
import type { TraceWatch } from "../generated/TraceWatch.ts";
import type { ObservedComponent } from "./observe.mts";

// The clock expander emits individual assignments, one propagation each.
type InputEvent = Extract<TraceEvent, { input: string }>;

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

// Re-resolve external signals at the revision being traced. A component ID
// from an earlier layout can now identify a different, perfectly valid port.
function bindOutputPins(
  labels: string[],
  components: ObservedComponent[],
  watches: TraceWatch[],
) {
  const names = new Set(watches.map((w) => w.name));
  return labels.map((label) => {
    if (!label.trim() || names.has(label))
      throw new CircuitToolError(
        "INVALID_ARGUMENT",
        "outputPins 需要非空标签，且不能与其他观察名称重复。",
      );
    names.add(label);
    const matches = components.filter(
      (c) =>
        c.factory === "Pin" &&
        c.attributes.output === "true" &&
        c.label === label,
    );
    if (matches.length !== 1)
      throw new CircuitToolError(
        "INVALID_ARGUMENT",
        `当前电路有 ${matches.length} 个标签为 ${label} 的输出引脚，需要恰好一个。`,
        {
          hint: "用 inspect_circuit 核对输出引脚，或用 watches 明确指定当前元件和端口。",
        },
      );
    const pin = matches[0];
    return {
      name: label,
      component: pin.componentId,
      port: 0,
      width: pin.ends[0]?.width ?? null,
    };
  });
}

export async function traceCircuit(
  context: ToolContext,
  args: Record<string, any>,
) {
  // Resolve first. A rejected check must not redirect later edits to its file.
  const prior = context.currentDocumentId;
  const select = (id: string) => {
    context.assertCurrent();
    if (context.folder && context.currentDocumentId === prior)
      context.currentDocumentId = id;
  };
  if (args.listChecks !== undefined) {
    const { rowStart = 0, rowLimit = 8 } = args;
    if (
      args.listChecks !== true ||
      !Number.isSafeInteger(rowStart) ||
      rowStart < 0 ||
      !Number.isSafeInteger(rowLimit) ||
      rowLimit < 1 ||
      rowLimit > 8 ||
      Object.keys(args).some(
        (k) =>
          !["listChecks", "path", "circuit", "rowStart", "rowLimit"].includes(
            k,
          ),
      )
    )
      throw new CircuitToolError(
        "INVALID_ARGUMENT",
        "listChecks 需为 true，只能另给 path、circuit、从 0 起的 rowStart 和 1–8 的 rowLimit。",
      );
    const { document, circuit } = await context.target(args, { select: false });
    const page = context.listTraces?.(document.id, circuit, rowStart, rowLimit);
    select(document.id);
    return {
      ...context.identity(document, circuit),
      rowStart,
      ...(page ?? { previousChecks: [], more: false }),
    };
  }
  const baseline =
    args.recheck === undefined ? undefined : context.findTrace?.(args.recheck);
  if (args.recheck !== undefined) args = recheckArgs(args, baseline);
  if (args.ticks === undefined && args.traceFile === undefined)
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "trace_circuit 需要指定 ticks、traceFile、recheck 或 listChecks。",
    );
  const { document, circuit } = await context.target(args, { select: false });
  if (
    baseline &&
    (baseline.receipt.documentId !== document.id ||
      baseline.receipt.circuit !== circuit)
  )
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "recheck 仅适用于原检查所在的同一文档与电路。",
    );
  let fileSha256;
  if (args.traceFile !== undefined) {
    const file = await readTraceFile(
      context,
      args,
      baseline?.receipt.fileSha256,
    );
    context.assertCurrent();
    fileSha256 = file.sha256;
    args = { ...args, ...file.plan, rowLimit: args.rowLimit ?? 1 };
  }
  const watches: TraceWatch[] = (args.watches ?? []).map((w: TraceWatch) => ({
    component: w.component,
    port: w.port,
    name: w.name ?? `${w.component}:${w.port}`,
  }));
  const labels: string[] = args.outputPins ?? [];
  const count = watches.length + labels.length;
  if (count < 1 || count > 24)
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "trace_circuit 的 outputPins 与 watches 合计需要 1–24 个观察点。",
      {
        hint: "用 outputPins 指定输出引脚标签，或用 watches 指定元件 id 和端口编号。",
      },
    );
  const events = stimulus(args);
  const buttons = args.buttonEvents ?? [];
  const components = labels.length
    ? (await context.observe(document, circuit)).view.circuit.components
    : [];
  const pins = args.expected ? pinSignature(components) : "";
  if (baseline && baseline.receipt.pins !== pins)
    throw new CircuitToolError(
      "INVALID_ARGUMENT",
      "引脚接口已改变，请重新指定输入与预期。",
    );
  const resolved = bindOutputPins(labels, components, watches);
  for (const { name, component, port } of resolved)
    watches.push({ name, component, port });
  const points =
    args.expected === undefined
      ? null
      : traceExpectations(args.expected, args.ticks ?? 1, resolved);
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
    watches,
  });
  const identity = context.identity(document, circuit);
  let checks, traceCheck;
  if (points) {
    const { failedMask, ...summary } = checkTrace(points, result);
    checks = summary;
    if (summary.status !== "incomplete") {
      const runtime = result.runtime?.runtimeJarSha256;
      if (baseline) {
        const comparison = compareChecks(
          baseline,
          runtime,
          points,
          failedMask,
          result,
        );
        checks = { ...summary, comparison };
      } else if (context.findTrace) {
        traceCheck = traceReceipt(
          args,
          identity,
          pins,
          runtime,
          failedMask,
          summary,
          fileSha256,
        );
        if (traceCheck) checks = { ...summary, id: traceCheck.id };
      }
    }
  }
  const page = boundedRows(result, args.rowStart ?? 0, args.rowLimit ?? 64);
  select(document.id);
  return {
    ...identity,
    ...(traceCheck ? { [TOOL_DETAILS]: { traceCheck } } : {}),
    ...(resolved.length ? { resolvedOutputPins: resolved } : {}),
    ...(checks
      ? { checks: fileSha256 ? { ...checks, fileSha256 } : checks }
      : {}),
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
