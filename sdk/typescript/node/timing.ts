import type { Component, Circuit, Port } from "./drawing.ts";
import { SDKError } from "./pipe.ts";
import { Sample } from "./evidence.ts";
import {
  identity,
  sameRevision,
  compare,
  key,
  fits,
  type Identity,
  type Engine,
  type Values,
} from "./measurements.ts";
import {
  address,
  targetKey,
  Drive,
  Sequence,
  type MeasureOptions,
  type Step,
  type WatchAddress,
  type WatchTarget,
  type TickValues,
} from "./sequence.ts";

type Resolved = WatchAddress & { component: string; port: number };
type Bound = {
  target: Resolved;
  signal: string;
  width: number | null;
  signature: string;
  anchors: string | null;
};
type Context = Identity & {
  engine: Engine | null;
  clocked: boolean | null;
  inputs: string;
  ports: Pick<ReadonlyMap<string, Bound>, "get">;
};
type Interval = {
  context: Context;
  sequence: Sequence;
  samples: readonly Sample[];
};
type Action = { drive: Drive; before: Sample; after: Sample };
function lookup(ports: Context["ports"], target: WatchTarget) {
  const found = ports.get(targetKey(target));
  if (!found) throw new SDKError("NOT_FOUND", "此次没有观察该目标");
  return found;
}
function value(bits: string | null) {
  return bits && /^[01]+$/.test(bits) ? Number.parseInt(bits, 2) : null;
}
// An offline report can use only a subset of the original measurement.
// Null retains a requested target even if binding failed before sampling.
type Signals = ReadonlyMap<string, string | null>;
function signalFor(signals: Signals, target: WatchTarget) {
  const signal = signals.get(targetKey(target));
  if (signal === undefined)
    throw new SDKError("NOT_FOUND", "此次没有观察该目标");
  return signal;
}
// Compare batches once per pair of recordings, not once per assertion.
function firstDifference(a: Sequence, b: Sequence) {
  if (key(a.initial) !== key(b.initial)) return 0;
  const aa = a.actions(),
    bb = b.actions();
  while (true) {
    const x = aa.next().value as Drive | undefined,
      y = bb.next().value as Drive | undefined;
    if (!x && !y) return Infinity;
    if (!x || !y || x.tick !== y.tick || key(x.values!) !== key(y.values!))
      return Math.min(x?.tick ?? Infinity, y?.tick ?? Infinity);
  }
}
function readings(s: Sample, ports: Context["ports"]) {
  return Object.freeze({
    sample: s,
    read: (t: WatchTarget) => s.read(lookup(ports, t).signal),
    bits: (t: WatchTarget) => s.bits(lookup(ports, t).signal),
  });
}
class Trace {
  readonly document: string;
  readonly revision: string;
  readonly dependencies: string;
  readonly circuit: string;
  readonly origin: string;
  readonly dirty: boolean;
  readonly engine: Engine | null;
  readonly clocked: boolean | null;
  /**
   * Stable readings indexed by plan step, starting at zero. An external input batch
   * can change readings without increasing `Sample.ticks`.
   */
  readonly samples: readonly Sample[];
  /** Requested step count excluding step zero. */
  readonly ticks: number;
  /** Requested targets, with addresses where resolution succeeded. */
  readonly targets: readonly WatchAddress[];
  /** Reason measurement could not complete, or null after successful measurement. */
  readonly error: string | null;
  protected readonly context: Context;
  protected readonly plan: Sequence;
  readonly #signals: Signals;
  constructor({ context, sequence, samples }: Interval, error: string | null) {
    this.context = Object.freeze(context);
    this.plan = sequence;
    this.document = context.document;
    this.revision = context.revision;
    this.dependencies = context.dependencies;
    this.origin = context.origin;
    this.dirty = context.dirty;
    this.circuit = context.circuit;
    this.engine = context.engine;
    this.clocked = context.clocked;
    this.ticks = sequence.ticks;
    this.samples = Object.freeze(samples);
    const signals = new Map<string, string | null>();
    this.targets = Object.freeze(
      sequence.toJSON().watches.map((w) => {
        const k = targetKey(w);
        const bound = context.ports.get(k);
        signals.set(k, bound?.signal ?? null);
        return bound?.target ?? Object.freeze(address(w));
      }),
    );
    this.#signals = signals;
    this.error = error;
  }
  /**
   * True when all steps were measured. Check the report status separately for
   * mismatches.
   */
  get completed() {
    return !this.error && this.samples.length === this.ticks + 1;
  }
  /**
   * Return one result per planned step from zero, including repeated inputs
   * and unreached steps. A record has readings only. A report groups its
   * own checks beside the same samples, restricted to its plan.
   */
  byStep(): readonly StepResult[] {
    const checks = Array.from(
      { length: this.ticks + 1 },
      (): TimingCheck[] => [],
    );
    if (this instanceof TimingReport)
      for (const check of this.rows) checks[check.tick].push(check);
    return Object.freeze(
      Array.from(
        this.plan.steps(),
        (step) =>
          new StepResult(
            step,
            this.samples[step.tick] ?? null,
            checks[step.tick],
            this.#signals,
          ),
      ),
    );
  }
  /**
   * Return one unsigned reading per step including zero. Unknown or erroneous
   * readings appear as null. Requires a complete measurement.
   */
  trace(
    target: WatchTarget,
    options?: { bits?: false },
  ): readonly (number | null)[];
  /**
   * Get raw end-of-step bit strings including `x` and `e`. Use
   * `TimingRecord.actions()` for changes within a step.
   */
  trace(target: WatchTarget, options: { bits: true }): readonly string[];
  trace(target: WatchTarget, { bits = false } = {}) {
    if (!this.completed) throw new SDKError("UNAVAILABLE", "时序检查未完成");
    const signal = signalFor(this.#signals, target);
    if (signal === null) throw new SDKError("UNAVAILABLE", "该目标没有采样");
    const rows = this.samples.map((s) => s.bits(signal));
    return Object.freeze(bits ? rows : rows.map(value));
  }
}

/**
 * Reusable observations from `Sequence.run()` or a completed `TimingReport`. Remains
 * usable after the project closes.
 */
export class TimingRecord extends Trace {
  readonly #actions: readonly Action[] | null;
  /** @internal */
  constructor(interval: Interval, actions: Action[] | null) {
    super(interval, null);
    this.#actions = actions && Object.freeze(actions);
    Object.freeze(this);
  }
  /**
   * Full stimulus and targets with all expectations removed. To retain checks
   * from a particular verdict, start from `report.sequence`.
   */
  get sequence() {
    return this.plan;
  }
  /**
   * Iterate measured actions including built-in ticks at index zero and input batches
   * starting at one. Compare `before.read(target)` and `after.read(target)` to check
   * a transfer hidden by later batches. Requires `{ actions: true }` at measurement
   * time.
   */
  *actions() {
    if (!this.#actions)
      throw new SDKError(
        "NOT_RECORDED",
        "此次只记录了步末，请在运行时指定 actions: true",
      );
    let previous: ReturnType<typeof readings> | undefined;
    for (const { drive, before, after } of this.#actions) {
      const current = readings(after, this.context.ports);
      yield Object.freeze({
        drive,
        before: previous ?? readings(before, this.context.ports),
        after: current,
      });
      previous = current;
    }
  }
  /**
   * Check new expectations offline against the recorded stimulus or a matching
   * prefix. Initial values, batch boundaries and ordering must match. Targets must
   * have been observed. An out-of-range expectation throws `WIDTH`.
   */
  check(plan: Sequence): TimingReport {
    if (plan.ticks > this.ticks)
      throw new SDKError("DURATION", "新要求超出了记录的长度");
    if (firstDifference(this.plan, plan) <= plan.ticks)
      throw new SDKError("INPUTS", "初值、输入批次或先后顺序与记录不符");
    for (const w of plan.toJSON().watches) {
      const port = this.context.ports.get(targetKey(w));
      if (!port) throw new SDKError("NOT_OBSERVED", "本次没有观察这个目标");
      if (
        w.expected?.some(
          (e) =>
            !fits(
              e.value,
              port.width ?? this.samples[e.tick].bits(port.signal).length,
            ),
        )
      )
        throw new SDKError("WIDTH", "预期超出观察端口位宽");
    }
    return new TimingReport(
      {
        context: this.context,
        sequence: plan,
        samples: this.samples.slice(0, plan.ticks + 1),
      },
      null,
      this,
    );
  }
}
/** One required value and its measured result at the end of a step. */
export class TimingCheck {
  readonly target: WatchAddress;
  /** Zero-based plan step, independent of built-in clock ticks. */
  readonly tick: number;
  readonly expected: number;
  readonly sample: Sample | null;
  readonly error: string | null;
  readonly component: string | null;
  readonly port: number;
  readonly pin?: string;
  readonly driver?: string;
  /** Resolved alias for reading this target on `sample`. */
  readonly signal: string;
  /** @internal */
  constructor(
    target: WatchAddress,
    bound: Bound | undefined,
    tick: number,
    expected: number,
    sample: Sample | null,
    error: string | null,
  ) {
    this.target = Object.freeze(target);
    this.tick = tick;
    this.expected = expected;
    this.sample = sample;
    this.error = error;
    this.component =
      bound?.target.component ??
      ("component" in target ? target.component : null);
    this.port = bound?.target.port ?? ("port" in target ? target.port : 0);
    if ("pin" in target) this.pin = target.pin;
    if ("driver" in target) this.driver = target.driver;
    this.signal =
      bound?.signal ??
      (this.component
        ? this.component + ":" + this.port
        : this.pin
          ? "pin:" + this.pin
          : "driver:" + this.driver);
    Object.freeze(this);
  }
  /** Raw signal bits, or null if the step was never measured. */
  get bits() {
    return this.sample?.bits(this.signal) ?? null;
  }
  /** Unsigned reading, or null for missing samples, unknown bits or errors. */
  get value() {
    return value(this.bits);
  }
  /** Unknown and error bits fail an expectation. Missing samples are `unreached`. */
  get status() {
    return this.sample
      ? this.value === this.expected
        ? "passed"
        : "failed"
      : "unreached";
  }
  /**
   * Capture this measured mismatch as a replayable `Failure` on the original
   * revision.
   */
  failure() {
    if (!this.sample) throw new SDKError("UNAVAILABLE", "这一步没有采样");
    return this.sample.failure(this.signal, this.expected);
  }
  /** Format one result for serialization, including the requested target. */
  toJSON() {
    const { component, port, tick, expected, bits, value, status, error } =
      this;
    return {
      component,
      port,
      tick,
      expected,
      bits,
      value,
      status,
      ...this.target,
      ...(error ? { error } : {}),
    };
  }
  /** Return a plain object with the same fields as `toJSON()`. */
  toDict() {
    return this.toJSON();
  }
}
/** Planned inputs, end-of-step readings and checks at one position in `byStep()`. */
export class StepResult {
  /** Zero-based step in this plan, independent of built-in clock ticks. */
  readonly tick: number;
  /** Planned input levels after the last batch, even for an unreached step. */
  readonly inputs: Values;
  /** Original measurement, or null if unreached. Use `read()` for this plan's targets. */
  readonly sample: Sample | null;
  /** The original checks from this report at this step. Empty on a record. */
  readonly checks: readonly TimingCheck[];
  readonly #byTarget: ReadonlyMap<string, TimingCheck>;
  readonly #signals: Signals;
  /** @internal */
  constructor(
    step: Step,
    sample: Sample | null,
    checks: TimingCheck[],
    signals: Signals,
  ) {
    this.tick = step.tick;
    this.inputs = step.inputs;
    this.sample = sample;
    this.checks = Object.freeze(checks);
    this.#byTarget = new Map(checks.map((c) => [targetKey(c.target), c]));
    this.#signals = signals;
    Object.freeze(this);
  }
  /** Get the check for this target or throw NOT_FOUND if no value was required. */
  check(target: WatchTarget) {
    const check = this.#byTarget.get(targetKey(target));
    if (!check) throw new SDKError("NOT_FOUND", "这一步没有为该目标指定预期");
    return check;
  }
  #reading(target: WatchTarget) {
    const signal = signalFor(this.#signals, target);
    if (signal === null || !this.sample)
      throw new SDKError("UNAVAILABLE", "这一步没有采样");
    return [this.sample, signal] as const;
  }
  /**
   * Get raw bits including x and e. Unobserved targets throw NOT_FOUND and
   * missing samples throw UNAVAILABLE.
   */
  bits(target: WatchTarget) {
    const [sample, signal] = this.#reading(target);
    return sample.bits(signal);
  }
  /** Like `bits()`, converted to an unsigned number. An x or e throws UNKNOWN. */
  read(target: WatchTarget) {
    const [sample, signal] = this.#reading(target);
    return sample.read(signal);
  }
}
/**
 * Timing verdict from `Sequence.check()` or `TimingRecord.check()`. A complete trace
 * with no expectations is `unchecked`.
 */
export class TimingReport extends Trace {
  /** All requested checks ordered by step, including any that were never reached. */
  readonly rows: readonly TimingCheck[];
  /** Measurement available for offline checks, or null if measurement was incomplete. */
  readonly record: TimingRecord | null;
  /** @internal */
  constructor(
    interval: Interval,
    error: string | null,
    record: TimingRecord | null,
  ) {
    super(interval, error);
    this.record = record;
    this.rows = Object.freeze(
      this.plan
        .toJSON()
        .watches.flatMap((w) =>
          (w.expected ?? []).map(
            (e) =>
              new TimingCheck(
                address(w),
                this.context.ports.get(targetKey(w)),
                e.tick,
                e.value,
                this.samples[e.tick] ?? null,
                error,
              ),
          ),
        )
        .sort((a, b) => a.tick - b.tick),
    );
    Object.freeze(this);
  }
  /**
   * The input steps, observations and expectations of this verdict. A prefix
   * stays a prefix. Use `sequence.save(path)` to share the plan including inputs.
   * An incomplete report still describes the requested plan, not proof it ran.
   */
  get sequence() {
    return this.plan;
  }
  /**
   * Return a new verdict on the same samples, setting just these expectations.
   * All other checks stay in place. For example, `report.withExpected("Q", {2: 5})`.
   * An incomplete measurement throws UNAVAILABLE. To check a changed circuit,
   * run the revised `report.sequence` on it.
   */
  withExpected(target: WatchTarget, changes: TickValues): TimingReport {
    if (!this.record)
      throw new SDKError("UNAVAILABLE", "没有完整测量，无法用原读数复判");
    return this.record.check(this.sequence.withExpected(target, changes));
  }
  /** Count of expectations across all targets and steps. */
  get total() {
    return this.rows.length;
  }
  /** Count of expectations that matched measured values. */
  get passed() {
    return this.rows.filter((r) => r.status === "passed").length;
  }
  /** Measured mismatches. See `unavailable` for missing readings. */
  get failed() {
    return this.rows.filter((r) => r.status === "failed");
  }
  /** Expectations with no sample to compare. */
  get unavailable() {
    return this.rows.filter((r) => r.status === "unreached");
  }
  /**
   * Incomplete measurements take precedence. A completed run with no assertions is
   * `unchecked`.
   */
  get status() {
    return !this.completed
      ? "incomplete"
      : !this.total
        ? "unchecked"
        : this.failed.length
          ? "failed"
          : "passed";
  }
  /**
   * Serialize verdict and step samples without the input history. Export
   * `report.sequence` separately for the input batches and requirements.
   * Intermediate samples are available through `record.actions()`.
   */
  toJSON() {
    const {
      document,
      revision,
      dependencies,
      circuit,
      engine,
      clocked,
      error,
      origin,
      dirty,
      targets,
      completed,
      status,
      passed,
    } = this;
    const names = targets.map(
      (w) => this.context.ports.get(targetKey(w))?.signal,
    );
    const samples = this.samples.map((s, tick) => ({
      tick,
      oscillating: false,
      signals: Object.fromEntries(
        names.map((name) => {
          const bits = s.bits(name!);
          return [name!, { bits, value: value(bits) }] satisfies [
            string,
            { bits: string; value: number | null },
          ];
        }),
      ),
    }));
    return {
      document,
      revision,
      dependencies,
      circuit,
      engine,
      clocked,
      error,
      origin,
      dirty,
      targets,
      isolated: true,
      completed,
      oscillating: false,
      status,
      requestedTicks: this.ticks,
      throughTick: samples.length ? samples.length - 1 : null,
      passed,
      failed: this.failed.length,
      unreached: this.unavailable.length,
      checks: this.rows.map((r) => r.toJSON()),
      samples,
    };
  }
  /** Return the same plain report data as `toJSON()`. */
  toDict() {
    return this.toJSON();
  }
  /**
   * Compare this baseline with a later report by target and step. Changes in
   * stimulus, engine or libraries may prevent comparison. `byAddress` relaxes the
   * named-net safeguard for raw addresses across revisions.
   */
  compare(other: TimingReport, { byAddress = false } = {}) {
    const changedAt = firstDifference(this.plan, other.plan);
    return compare(
      this.rows,
      other.rows,
      (r) => r.tick + ":" + targetKey(r.target),
      (r) => r.expected,
      (a, b) => {
        if (this.circuit !== other.circuit) return "CIRCUIT";
        const l = lookup(this.context.ports, a.target),
          r = lookup(other.context.ports, b.target);
        if (l.signature !== r.signature || a.bits!.length !== b.bits!.length)
          return "PORT";
        if (
          !byAddress &&
          "component" in a.target &&
          this.revision !== other.revision &&
          (!l.anchors || l.anchors !== r.anchors)
        )
          return "ADDRESS";
        if (this.context.inputs !== other.context.inputs || changedAt <= a.tick)
          return "INPUTS";
        if (this.dependencies !== other.dependencies) return "LIBRARIES";
        if (this.engine !== other.engine) return "ENGINE";
        return null;
      },
      (change) => change,
    );
  }
}

export async function pinInfo(pin: Component) {
  const { width, output } = pin.attributes;
  let wiring = false;
  try {
    wiring =
      pin.library !== null &&
      pin.circuit.owner.libraries[pin.library] === "#Wiring";
  } catch (e) {
    if (!(e instanceof SDKError && e.code === "READ_ONLY")) throw e;
  }
  if (
    wiring &&
    ["true", "false"].includes(output) &&
    /^(?:[1-9]|[12]\d|3[0-2])$/.test(width)
  )
    return { output: output === "true", width: Number(width) };
  const p = await pin.port(0);
  if (!p.width) throw new SDKError("UNRESOLVED", "无法判断引脚位宽");
  return { output: p.direction === "input", width: p.width };
}
// Address-based checks across edits need a stable, uniquely named bus as
// a second witness. Build this index only when a raw address is requested.
async function netKey(port: Port) {
  try {
    return JSON.stringify(await port.netIds);
  } catch (e) {
    if (e instanceof SDKError && e.code === "UNRESOLVED") return null;
    throw e;
  }
}
async function namedNets(pins: Component[]) {
  const counts = new Map<string, number>();
  for (const p of pins) counts.set(p.label, (counts.get(p.label) ?? 0) + 1);
  const nets = new Map<string, string[]>();
  for (const p of pins) {
    if (!p.label || counts.get(p.label) !== 1) continue;
    const pin = await p.port(0),
      id = await netKey(pin);
    if (id === null) continue;
    const names = nets.get(id) ?? [];
    names.push(JSON.stringify([p.label, pin.direction]));
    nets.set(id, names);
  }
  return new Map(
    Array.from(nets, ([id, names]) => [id, JSON.stringify(names.sort())]),
  );
}
/** @internal */
export async function measure(
  plan: Sequence,
  c: Circuit,
  { engine = "auto", actions = false }: MeasureOptions,
) {
  const info = identity(c);
  const { watches, events = [] } = plan.toJSON();
  let nets: Map<string, string> | undefined;
  const ports = new Map<string, Bound>(),
    observe: Record<string, Component | Port> = Object.create(null);
  const drives: Record<string, Component> = Object.create(null),
    widths: Record<string, number> = Object.create(null);
  function incomplete(error: string) {
    return new TimingReport(
      {
        context: {
          ...info,
          engine: null,
          clocked: null,
          inputs: "",
          ports: Object.freeze({ get: ports.get.bind(ports) }),
        },
        sequence: plan,
        samples: [],
      },
      error,
      null,
    );
  }
  const pins = c.components.filter(
    (p) => p.kind === "Pin" && p.origin === "builtIn",
  );
  try {
    for (const p of pins) {
      const { output, width } = await pinInfo(p);
      if (output) continue;
      if (Object.hasOwn(drives, p.label)) return incomplete("AMBIGUOUS");
      drives[p.label] = p;
      widths[p.label] = width;
    }
    if (
      Object.keys(drives).length !== Object.keys(plan.initial).length ||
      Object.keys(drives).some((k) => !Object.hasOwn(plan.initial, k))
    )
      return incomplete("INPUTS");
    if (
      Object.entries(plan.initial).some(([k, v]) => !fits(v, widths[k])) ||
      events.some((e) =>
        "values" in e
          ? Object.entries(e.values).some(([k, v]) => !fits(v, widths[k]))
          : !fits(e.value, widths[e.input]),
      )
    )
      return incomplete("WIDTH");
    for (const watch of watches) {
      let part: Component,
        probe: Port | Component,
        width: number | null,
        signature: string,
        anchor: string | null = null;
      if ("component" in watch) {
        part = c.component(watch.component);
        probe = await part.port(watch.port);
        width = probe.width;
        signature = JSON.stringify([
          part.origin,
          part.kind,
          part.location,
          probe.location,
          probe.direction,
          probe.role,
          part.attributes.label ?? "",
        ]);
        nets ??= await namedNets(pins);
        anchor = nets.get((await netKey(probe)) ?? "") ?? null;
      } else {
        part = c.pin("pin" in watch ? watch.pin : watch.driver);
        const spec = await pinInfo(part);
        if (!spec.output) return incomplete("NOT_OUTPUT");
        if ("driver" in watch) {
          probe = await (await part.port(0)).source;
          part = probe.component;
          width = probe.width;
        } else {
          probe = part;
          width = spec.width;
        }
        signature = targetKey(watch);
      }
      const port = "index" in probe ? probe.index : 0;
      const target = Object.freeze({
        ...address(watch),
        component: part.id,
        port,
      });
      const signal = part.id + ":" + port;
      ports.set(
        targetKey(watch),
        Object.freeze({ target, signal, width, signature, anchors: anchor }),
      );
      if (width !== null && watch.expected?.some((e) => !fits(e.value, width)))
        return incomplete("WIDTH");
      if (Object.hasOwn(observe, signal)) return incomplete("DUPLICATE_PORT");
      observe[signal] = probe;
    }
  } catch (e) {
    if (
      e instanceof SDKError &&
      ["NOT_FOUND", "AMBIGUOUS", "UNRESOLVED"].includes(e.code)
    )
      return incomplete(e.code);
    throw e;
  }
  sameRevision(c, info);
  const run = await c.simulate({
    drives,
    observe,
    initial: plan.initial,
    engine,
  });
  const samples: Sample[] = [],
    frames: Action[] | null = actions ? [] : null;
  try {
    for (const step of plan.steps()) {
      if (step.tick && run.clocked) {
        const before = run.sample,
          after = await run.tick();
        frames?.push({
          drive: new Drive(step.tick, 0, step.before, null),
          before,
          after,
        });
      }
      for (const drive of step.actions()) {
        const before = run.sample,
          after = await run.set(drive.values!);
        frames?.push({ drive, before, after });
      }
      samples.push(run.sample);
    }
  } finally {
    await run.close();
  }
  for (const watch of watches) {
    const bound = lookup(ports, watch);
    if (bound.width === null) {
      if (samples.some((s) => !/^[01xe]+$/.test(s.bits(bound.signal))))
        return incomplete("UNRESOLVED");
      if (
        watch.expected?.some(
          (e) => !fits(e.value, samples[e.tick].bits(bound.signal).length),
        )
      )
        return incomplete("WIDTH");
    }
  }
  const context = {
    ...info,
    engine: run.engine,
    clocked: run.clocked,
    ports: Object.freeze({ get: ports.get.bind(ports) }),
    inputs: key(widths),
  };
  return new TimingRecord(
    { context, sequence: plan.withoutExpectations(), samples },
    frames,
  );
}
