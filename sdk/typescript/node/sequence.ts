import type { InputEvent } from "../index.ts";
import type { Circuit } from "./drawing.ts";
import { SDKError } from "./pipe.ts";
import {
  fields,
  label,
  loadData,
  saveData,
  uint,
  values,
  type Values,
  type Assignments,
  type SaveOptions,
  type RunOptions,
} from "./measurements.ts";
import { measure, TimingRecord, type TimingReport } from "./timing.ts";

/**
 * Observe an output pin by label, its unique driver by output label, or a specific
 * component ID and port index.
 */
export type WatchAddress =
  { pin: string } | { driver: string } | { component: string; port: number };
/**
 * A string names an output pin. Tuples `[componentId, index]` and `["driver",
 * pinLabel]` select a port and an output's driver respectively.
 */
export type WatchTarget =
  | string
  | WatchAddress
  | readonly [component: string, port: number]
  | readonly ["driver", string];
/** A recorded target with optional checks at the end of numbered steps. */
export type Watch = WatchAddress & {
  expected?: { tick: number; value: number }[];
};
/**
 * Portable sequence data. Use `Sequence.fromSteps()` to build a plan from ordered
 * batches.
 */
export type Plan = {
  ticks: number;
  inputs?: Values;
  events?: InputEvent[];
  watches: Watch[];
};
/**
 * One simultaneous assignment or an ordered list of batches for a single step. Use
 * `[]` for an idle step.
 */
export type Batches = Assignments | readonly Assignments[];
export type TickValues = Readonly<Record<number, number>>;
type Expectations<T> =
  Readonly<Partial<Record<string, T>>> | ReadonlyMap<WatchTarget, T>;
/** Step-based stimulus with at least one target in `observe` or `expected`. */
export type StepPlan = {
  /** Initial values for every input pin, keyed by label. */
  inputs: Values;
  /**
   * Steps after step zero. On clocked circuits each begins with one built-in tick,
   * followed by the listed batches.
   */
  steps: Iterable<Batches>;
  observe?: Iterable<WatchTarget>;
  /**
   * End-of-step values grouped by target and step number. Use a Map for non-string
   * targets.
   */
  expected?: Expectations<TickValues>;
  /** Optional batches after initial propagation and before sample zero. */
  atZero?: Batches;
};
/**
 * Set `actions` to retain readings around each tick and input batch in
 * `TimingRecord.actions()`.
 */
export type MeasureOptions = RunOptions & { actions?: boolean };
/**
 * Compute expectations from stimulus alone. Yield one mapping per step starting at
 * zero, including empty mappings for unchecked steps.
 */
export type ReferenceModel = (
  steps: IterableIterator<Step>,
) => Iterable<Expectations<number>>;

export function address(target: WatchTarget): WatchAddress {
  if (typeof target === "string") return { pin: label(target) };
  if (Array.isArray(target)) {
    if (target.length !== 2) throw new TypeError("请指定输出端口或驱动端");
    return target[0] === "driver" && typeof target[1] === "string"
      ? { driver: label(target[1]) }
      : { component: label(target[0]), port: uint(target[1], 255) };
  }
  if ("pin" in target) return { pin: label(target.pin) };
  if ("driver" in target) return { driver: label(target.driver) };
  if ("component" in target)
    return { component: label(target.component), port: uint(target.port, 255) };
  throw new TypeError("请选择输出引脚、驱动端或元件端口");
}
export function targetKey(t: WatchTarget) {
  return JSON.stringify(address(t));
}
export function assignments(event: InputEvent): Values {
  return "values" in event ? event.values : { [event.input]: event.value };
}
function size(ticks: number, count: number) {
  uint(ticks, 2048);
  if (!count || count > 128 || (ticks + 1) * count > 8192)
    throw new RangeError(
      "需要 0–2048 步、1–128 个端口，含第 0 步最多 8192 个采样值",
    );
}
function initialValues(input: Values) {
  const inputs = values(input);
  const names = Object.keys(inputs);
  if (names.length > 128 || names.some((k) => Buffer.byteLength(k) > 128))
    throw new RangeError("输入及其名称过多或过长");
  return inputs;
}
function checkChangeCount(count: number) {
  if (count > 4096) throw new RangeError("至多 4096 次输入变化");
}
function checkPlan(plan: Plan) {
  fields(plan, ["ticks", "watches"], ["events", "inputs"]);
  if (
    !Array.isArray(plan.watches) ||
    ("events" in plan && !Array.isArray(plan.events))
  )
    throw new TypeError("请用列表指定观察端口和事件");
  size(plan.ticks, plan.watches.length);
  const inputs = initialValues("inputs" in plan ? plan.inputs! : {});
  const changes = new Set<string>(),
    ports = new Set<string>();
  for (const e of plan.events ?? []) {
    fields(e, "values" in e ? ["tick", "values"] : ["tick", "input", "value"]);
    uint(e.tick, plan.ticks);
    if ("input" in e) label(e.input);
    const names = Object.keys(values(assignments(e)));
    if (!names.length) throw new TypeError("每批至少需要一个输入");
    for (const k of names) {
      const id = e.tick + ":" + k;
      if (!Object.hasOwn(inputs, k) || changes.has(id))
        throw new TypeError("要改变的输入必须有初值，每步每个输入只能改变一次");
      changes.add(id);
      checkChangeCount(changes.size);
    }
  }
  for (const w of plan.watches) {
    fields(w, Object.keys(address(w)), ["expected"]);
    if (
      ("pin" in w && Buffer.byteLength(w.pin) > 128) ||
      ("driver" in w && Buffer.byteLength(w.driver) > 128)
    )
      throw new RangeError("输出引脚名称过长");
    const k = targetKey(w);
    if (ports.has(k)) throw new TypeError("观察端口不可重复");
    ports.add(k);
    if ("expected" in w && !Array.isArray(w.expected))
      throw new TypeError("预期应为列表");
    const seen = new Set<number>();
    for (const e of w.expected ?? []) {
      fields(e, ["tick", "value"]);
      uint(e.tick, plan.ticks);
      uint(e.value);
      if (seen.has(e.tick)) throw new TypeError("同一端口每步只能有一个预期");
      seen.add(e.tick);
    }
  }
  return inputs;
}
function entries<T>(m: Expectations<T>): Iterable<[WatchTarget, T]> {
  if (m instanceof Map || m instanceof ExpectedValues) return m.entries();
  fields(m);
  return Object.entries(m as Record<string, T>);
}
function addChecks(
  plan: Plan,
  watches: Map<string, Watch>,
  tick: number,
  items: Iterable<[WatchTarget, number]>,
) {
  for (const [target, value] of items) {
    const k = targetKey(target);
    let watch = watches.get(k);
    if (!watch) {
      // The first row can introduce a target before the first clock advance.
      size(plan.ticks, watches.size + 1);
      watch = address(target);
      watches.set(k, watch);
      plan.watches.push(watch);
    }
    (watch.expected ??= []).push({ tick, value: uint(value) });
  }
}
function addTargets(plan: Plan, targets: Iterable<WatchTarget>) {
  if (typeof targets === "string") throw new TypeError("请用列表指定观察目标");
  const existing = new Set(plan.watches.map(targetKey));
  for (const t of targets) {
    const k = targetKey(t);
    if (!existing.has(k)) {
      existing.add(k);
      plan.watches.push(address(t));
      size(plan.ticks, plan.watches.length);
    }
  }
}
function update(watch: Watch, changes: TickValues) {
  fields(changes);
  const current = new Map((watch.expected ?? []).map((e) => [e.tick, e.value]));
  for (const [t, v] of Object.entries(changes)) {
    if (String(Number(t)) !== t) throw new RangeError("请用步号指定预期");
    current.set(uint(Number(t)), uint(v));
  }
  watch.expected = Array.from(current, ([tick, value]) => ({ tick, value }));
}
function addStep(plan: Plan, tick: number, batches: Batches) {
  uint(tick, 2048);
  for (const batch of Array.isArray(batches) ? batches : [batches]) {
    const row = values(batch),
      items = Object.entries(row);
    const event: InputEvent =
      items.length === 1
        ? { tick, input: items[0][0], value: items[0][1] }
        : { tick, values: { ...row } };
    (plan.events ??= []).push(event);
  }
  plan.ticks = tick;
}
// Structural queries must work even when the caller builds a fresh tuple
// or object. A plain Map would compare those keys by object identity.
class ExpectedValues<T> implements ReadonlyMap<WatchTarget, T> {
  readonly #rows: ReadonlyMap<WatchTarget, T>;
  readonly #lookup: ReadonlyMap<string, T>;
  constructor(rows: ReadonlyMap<WatchTarget, T>) {
    this.#rows = rows;
    this.#lookup = new Map(
      Array.from(rows, ([target, v]) => [targetKey(target), v]),
    );
    Object.freeze(this);
  }
  get size() {
    return this.#rows.size;
  }
  get(target: WatchTarget) {
    return this.#lookup.get(targetKey(target));
  }
  has(target: WatchTarget) {
    return this.#lookup.has(targetKey(target));
  }
  entries() {
    return this.#rows.entries();
  }
  keys() {
    return this.#rows.keys();
  }
  values() {
    return this.#rows.values();
  }
  [Symbol.iterator]() {
    return this.entries();
  }
  forEach(
    callback: (v: T, k: WatchTarget, map: ReadonlyMap<WatchTarget, T>) => void,
    thisArg?: unknown,
  ) {
    for (const [k, v] of this.#rows) callback.call(thisArg, v, k, this);
  }
}
function edge(
  name: string,
  before: Values,
  after: Values,
  from: number,
  to: number,
) {
  if (!Object.hasOwn(before, name))
    throw new SDKError("NOT_FOUND", "用例没有此输入 " + name);
  return before[name] === from && after[name] === to;
}
/**
 * One scheduled action. `before` and `after` describe external inputs.
 * `TimingRecord.actions()` adds the measured signals around the same action.
 */
export class Drive {
  /** Plan step number, independent of built-in clock ticks. */
  readonly tick: number;
  /**
   * One-based batch number within this step. Zero identifies the built-in clock
   * advance.
   */
  readonly index: number;
  readonly before: Values;
  /** Assignments in this batch or null for a built-in tick. */
  readonly values: Values | null;
  readonly after: Values;
  /** @internal */
  constructor(
    tick: number,
    index: number,
    before: Values,
    inputs: Values | null,
  ) {
    this.tick = tick;
    this.index = index;
    this.before = before;
    this.values = inputs;
    this.after = inputs ? Object.freeze({ ...before, ...inputs }) : before;
    Object.freeze(this);
  }
  /** Test for a 0 to 1 transition on a driven input in this batch. */
  rising(name: string) {
    return edge(name, this.before, this.after, 0, 1);
  }
  /** Test for a 1 to 0 transition on a driven input in this batch. */
  falling(name: string) {
    return edge(name, this.before, this.after, 1, 0);
  }
}
/**
 * One planned step, including step zero. Use `actions()` to reason about data at an
 * edge when later batches change inputs.
 */
export class Step {
  readonly tick: number;
  readonly before: Values;
  /** Ordered simultaneous assignments after the optional built-in tick. */
  readonly batches: readonly Values[];
  /** Input state after all batches in this step. */
  readonly inputs: Values;
  /**
   * Required end-of-step values by target. Lookups accept equivalent tuples and
   * objects.
   */
  readonly expected: ReadonlyMap<WatchTarget, number>;
  /** @internal */
  constructor(
    tick: number,
    before: Values,
    batches: Values[],
    expected: ReadonlyMap<WatchTarget, number>,
  ) {
    this.tick = tick;
    this.before = before;
    this.batches = Object.freeze(batches);
    this.expected = new ExpectedValues(expected);
    this.inputs = batches.length
      ? Object.freeze(
          batches.reduce((state, v) => ({ ...state, ...v }), before),
        )
      : before;
    Object.freeze(this);
  }
  /**
   * Yield each explicit input batch in order. For measured clock and input actions,
   * enable `actions` when running the sequence.
   */
  *actions() {
    let state = this.before;
    for (const [i, row] of this.batches.entries()) {
      const d = new Drive(this.tick, i + 1, state, row);
      yield d;
      state = d.after;
    }
  }
  /**
   * Return all input levels immediately before this input's assignment. Throws if the
   * step never assigns it.
   */
  beforeChange(name: string) {
    for (const d of this.actions())
      if (Object.hasOwn(d.values!, name)) return d.before;
    throw new RangeError("这一步没有给该信号赋值");
  }
  /** Test whether an external input goes from zero at step start to one at step end. */
  rising(name: string) {
    return edge(name, this.before, this.inputs, 0, 1);
  }
  /** Test whether an external input goes from one at step start to zero at step end. */
  falling(name: string) {
    return edge(name, this.before, this.inputs, 1, 0);
  }
}

/** A reusable, data-only stimulus and optional checks. Every run starts fresh. */
export class Sequence {
  readonly #plan: Plan;
  readonly initial: Values;
  /**
   * Number of planned steps after step zero. The record includes the initial sample
   * too.
   */
  readonly ticks: number;
  /**
   * Copy and validate a plan of 0–2048 steps and 1–128 targets, with up to 8192
   * readings including step zero.
   */
  constructor(plan: Plan) {
    this.initial = checkPlan(plan);
    this.ticks = plan.ticks;
    this.#plan = structuredClone(plan);
    Object.freeze(this);
  }
  /**
   * Read 1–2049 rows once, each a complete input object or `[inputs, expected]`.
   * Supply expectations by output label or use a Map for other targets. Omit
   * unchecked values. `observe` adds readings even without expectations.
   *
   * Row zero initializes the circuit. Each later row advances the built-in
   * clock if present, then applies all changed inputs together. Repeated rows
   * still take one step. Use `fromSteps()` for ordered batches within a step.
   * Compare [both clock orders](simulation.md) on the same register.
   */
  static fromRows(
    rows: Iterable<
      Values | readonly [inputs: Values, expected: Expectations<number>]
    >,
    { observe = [] }: { observe?: Iterable<WatchTarget> } = {},
  ) {
    const plan: Plan = { ticks: 0, events: [], watches: [] };
    const watches = new Map<string, Watch>();
    let previous: Values | undefined;
    let changeCount = 0;
    for (const row of rows) {
      // Even a row with no checks samples every target seen so far.
      if (previous && watches.size) size(plan.ticks + 1, watches.size);
      if (Array.isArray(row) && row.length !== 2)
        throw new TypeError("每行请指定完整输入或 [完整输入, 该步预期]");
      const [input, expected] = Array.isArray(row) ? row : [row, {}];
      if (!previous) {
        plan.inputs = previous = initialValues(input);
      } else {
        const before = previous;
        const inputs = values(input);
        const names = Object.keys(inputs);
        if (
          names.length !== Object.keys(before).length ||
          names.some((k) => !Object.hasOwn(before, k))
        )
          throw new TypeError(
            `第 ${plan.ticks + 1} 步的输入名称必须与初态完全一致`,
          );
        const changed = Object.entries(inputs).filter(
          ([k, v]) => before[k] !== v,
        );
        changeCount += changed.length;
        checkChangeCount(changeCount);
        addStep(
          plan,
          plan.ticks + 1,
          changed.length ? Object.fromEntries(changed) : [],
        );
        previous = inputs;
      }
      addChecks(plan, watches, plan.ticks, entries(expected));
    }
    if (!previous) throw new RangeError("请至少提供一行初始输入");
    addTargets(plan, observe);
    return new Sequence(plan);
  }
  /**
   * Build an immutable sequence from ordered input batches. Step zero applies
   * `atZero`. Each later step ticks once if clocked, then applies its batches. Assign
   * each input at most once per step. Expectations check the final stable state of
   * each step.
   */
  static fromSteps({
    inputs,
    steps,
    observe = [],
    expected = {},
    atZero = [],
  }: StepPlan) {
    const plan: Plan = { ticks: 0, inputs, events: [], watches: [] };
    addStep(plan, 0, atZero);
    for (const step of steps) addStep(plan, plan.ticks + 1, step);
    for (const [target, checks] of entries(expected)) {
      const w: Watch = address(target);
      update(w, checks);
      plan.watches.push(w);
    }
    addTargets(plan, observe);
    return new Sequence(plan);
  }
  /** Read and validate a JSON plan previously written by `save()`. */
  static async load(path: string) {
    return new Sequence(await loadData(path));
  }
  /**
   * Write the stimulus and expectations as JSON. Existing files require explicit
   * `overwrite`.
   */
  save(path: string, options?: SaveOptions) {
    return saveData(path, this.#plan, options);
  }
  /** Copy the portable plan including event order and expectations. */
  toJSON() {
    return structuredClone(this.#plan);
  }
  /** Return the same detached plan as `toJSON()`. */
  toDict() {
    return this.toJSON();
  }
  /** Iterate from step zero through the final step without running a simulation. */
  *steps(): IterableIterator<Step> {
    const checks = Array.from(
      { length: this.ticks + 1 },
      () => new Map<WatchTarget, number>(),
    );
    for (const w of this.#plan.watches) {
      const key = "pin" in w ? w.pin : Object.freeze(address(w));
      for (const { tick, value } of w.expected ?? [])
        checks[tick].set(key, value);
    }
    const batches = Array.from({ length: this.ticks + 1 }, (): Values[] => []);
    for (const e of this.#plan.events ?? [])
      batches[e.tick].push(values(assignments(e)));
    let state = this.initial;
    for (let i = 0; i <= this.ticks; i++) {
      const step = new Step(i, state, batches[i], checks[i]);
      yield step;
      state = step.inputs;
    }
  }
  /**
   * Yield planned input batches only. Use `TimingRecord.actions()` for observations
   * around each batch or built-in tick.
   */
  *actions() {
    for (const step of this.steps()) yield* step.actions();
  }
  /** Return a copy with updated initial inputs. Existing expectations stay in place. */
  withInitial(updates: Values) {
    return new Sequence({
      ...this.#plan,
      inputs: { ...this.initial, ...values(updates) },
    });
  }
  /** Return a copy that also observes these targets, keeping existing checks. */
  withObserved(...targets: WatchTarget[]) {
    const p = this.toJSON();
    addTargets(p, targets);
    return new Sequence(p);
  }
  /**
   * Return a copy replacing expectations at selected steps for an already observed
   * target.
   */
  withExpected(target: WatchTarget, changes: TickValues) {
    const p = this.toJSON(),
      w = p.watches.find((w) => targetKey(w) === targetKey(target));
    if (!w) throw new RangeError("用例未观察此目标");
    update(w, changes);
    return new Sequence(p);
  }
  /** @internal */
  withoutExpectations() {
    return new Sequence({
      ...this.#plan,
      watches: this.#plan.watches.map(address),
    });
  }
  /**
   * Recompute all expectations from a model given steps without previous answers.
   * Only its data is saved. Use `replaceAfter()` to preserve earlier checks.
   */
  withReference(model: ReferenceModel) {
    return this.#reference(model, 0);
  }
  #reference(model: ReferenceModel, start: number) {
    const stimulus = this.withoutExpectations();
    const p = (start ? this : stimulus).toJSON();
    const watches = new Map(p.watches.map((w) => [targetKey(w), w]));
    let tick = 0;
    for (const row of model(stimulus.steps())) {
      if (tick > this.ticks) throw new RangeError("参考程序的预期超出步数");
      const items = entries(row);
      if (tick >= start) addChecks(p, watches, tick, items);
      tick++;
    }
    if (tick !== this.ticks + 1) throw new RangeError("参考程序缺少预期");
    return new Sequence(p);
  }
  /**
   * Copy the sequence through the given step inclusive. Use zero for the initial
   * sample alone, including any batches at zero.
   */
  prefix(tick: number) {
    return this.replaceAfter(tick, { steps: [] });
  }
  /**
   * Keep checks and inputs through `tick`, then append the supplied steps. An
   * optional reference model runs from zero to rebuild state and supplies checks only
   * for the new suffix.
   */
  replaceAfter(
    tick: number,
    {
      steps,
      reference,
    }: { steps: Iterable<Batches>; reference?: ReferenceModel },
  ) {
    uint(tick, this.ticks);
    const p = this.toJSON();
    p.ticks = tick;
    if (p.events) p.events = p.events.filter((e) => e.tick <= tick);
    for (const w of p.watches)
      if (w.expected) w.expected = w.expected.filter((e) => e.tick <= tick);
    for (const batch of steps) {
      size(p.ticks + 1, p.watches.length);
      addStep(p, p.ticks + 1, batch);
    }
    const next = new Sequence(p);
    return reference ? next.#reference(reference, tick + 1) : next;
  }
  /**
   * Return a copy with one additional step and optional checks on existing targets.
   * Defaults to an idle step.
   */
  append(step: Batches = [], expected: Expectations<number> = {}) {
    let next = this.replaceAfter(this.ticks, { steps: [step] });
    for (const [t, v] of entries(expected))
      next = next.withExpected(t, { [next.ticks]: v });
    return next;
  }
  /**
   * Run a fresh experiment ignoring expectations. The returned `TimingRecord`
   * supports multiple offline checks. Enable `actions` to keep observations between
   * step boundaries. Binding failures throw.
   */
  async run(
    circuit: Circuit,
    options: MeasureOptions = {},
  ): Promise<TimingRecord> {
    const result = await measure(this.withoutExpectations(), circuit, options);
    if (!(result instanceof TimingRecord))
      throw new SDKError(result.error!, "无法开始时序测量");
    return result;
  }
  /**
   * Measure and check in a new experiment. Inspect `status` for `incomplete` or
   * `unchecked` alongside pass and fail. Use `report.withExpected()` to revise individual
   * checks or `report.record?.check(plan)` for another plan. Both reuse existing
   * samples after the project closes.
   */
  async check(
    circuit: Circuit,
    options: MeasureOptions = {},
  ): Promise<TimingReport> {
    const result = await measure(this, circuit, options);
    return result instanceof TimingRecord ? result.check(this) : result;
  }
}
