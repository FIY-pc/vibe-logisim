import type { Display } from "./peripherals.ts";
import type { Operation } from "../generated/service.ts";
import { randomUUID } from "node:crypto";
import { Drawing } from "./documents.ts";
import { Circuit, Component, Port } from "./drawing.ts";
import { SDKError } from "./pipe.ts";
import { renderImage, type RenderedFrame } from "./render.ts";
import { Source, Sample, implicitProbe, type Probe } from "./evidence.ts";
import {
  fields,
  fits,
  identity,
  label,
  tickBudget,
  uint,
  values,
  type Values,
  type Assignments,
  type RunOptions,
  type Engine,
} from "./measurements.ts";
export {
  Source,
  Sample,
  BitReading,
  Failure,
  type Probe,
  type ReplayOptions,
} from "./evidence.ts";
export { Capture } from "./capture.ts";
export { Comparison } from "./measurements.ts";
export type {
  Values,
  Assignments,
  Engine,
  RunOptions,
  SaveOptions,
  Change,
} from "./measurements.ts";

/**
 * Map each local alias to a component or port chosen from the simulated root and its
 * instances.
 */
type Bindings = Readonly<Record<string, Component | Port>>;
/**
 * Bindings for an isolated run. Supplying a map replaces that side's defaults. Use
 * `{}` to disable auto-binding.
 */
export type SimulationOptions = RunOptions & {
  /**
   * Input aliases for root input pins, buttons or mouse outputs. Select nested devices through
   * `Component.inside`. Defaults to labeled input pins and buttons by key or label.
   */
  drives?: Bindings;
  /**
   * Read aliases for pins, buttons or specific ports chosen from the root instance
   * tree. Defaults to labeled output pins. Display ports show current wires. Use
   * `Simulation.vram()` for stored screen words or `Simulation.received()` for
   * accepted panel inputs.
   */
  observe?: Bindings;
  /**
   * Unsigned values for bound root input pins, applied together before the first
   * propagation. Use `Simulation.set()` for buttons.
   */
  initial?: Values;
};
/** @internal */
export type Frame = {
  run: string;
  engine: Engine;
  revision: string;
  ticks: number;
  clocked: boolean;
  signals: Record<string, string>;
  timeout?: boolean;
};
/**
 * Read the transition after merged responses. Async observers finish before the next
 * action.
 */
type Observer = (event: Transition) => unknown;
/**
 * Compute the next assignments from `before` and `after`. Every responder sees
 * `settled` as null and may return only its reserved inputs.
 */
type Responder = (
  event: Transition<null>,
) => Assignments | Promise<Assignments>;
/** Predicates keyed by event name, evaluated on the final transition before watchers. */
type Conditions = Readonly<Record<string, (event: Transition) => unknown>>;
/** Maximum additional clock ticks, or actions for `nextEvent()`. */
type Wait = { limit: number };
/**
 * Choose an action budget, optional external stimuli and at least one named stopping
 * test.
 */
type EventWait = Wait & {
  /**
   * Each assignment is one simultaneous input batch. Each `null` advances one
   * built-in clock tick. Omit to advance on every action.
   */
  steps?: Iterable<Assignments | null>;
  /**
   * Named tests run on each transition after any responses. Truthy results populate
   * `Transition.matches`.
   */
  conditions: Conditions;
};

declare module "./drawing.ts" {
  interface Circuit {
    /**
     * Start a private `Simulation` at this definition. Bind nested ports through
     * `Component.inside`. Await `close()` when finished. The workbench clock and
     * project revision stay unchanged.
     */
    simulate(options?: SimulationOptions): Promise<Simulation>;
  }
}
declare module "./documents.ts" {
  interface Drawing {
    /**
     * Start an isolated `Simulation` on `main` or a chosen circuit definition. Use
     * `initial` to drive input pins before propagation. To read a running workbench
     * instead, use `AttachedProject.sample()`.
     */
    simulate(
      options?: SimulationOptions & { circuit?: Circuit | string },
    ): Promise<Simulation>;
  }
}
Drawing.prototype.simulate = async function (
  this: Drawing,
  { circuit = this.main, ...options } = {},
) {
  const c = typeof circuit === "string" ? this.circuit(circuit) : circuit;
  if (c.owner !== this)
    throw new SDKError("REFERENCE", "请选择本工程的入口电路");
  return c.simulate(options);
};
function autoBind(c: Circuit, inputs: boolean): Bindings {
  const items = new Map<string, Component>();
  for (const part of c.components) {
    if (part.origin !== "builtIn") continue;
    let name = "";
    if (part.kind === "Pin" && (part.attributes.output !== "true") === inputs)
      name = part.label;
    else if (inputs && part.kind === "Button") name = part.key || part.label;
    if (!name) continue;
    if (items.has(name))
      throw new SDKError("AMBIGUOUS", "名称重复，请明确指定绑定 " + name);
    items.set(name, part);
  }
  return Object.fromEntries(items);
}
Circuit.prototype.simulate = async function ({
  engine = "auto",
  drives,
  observe,
  initial = {},
} = {}) {
  this.check();
  if (this.instance.length)
    throw new SDKError("REFERENCE", "仿真入口必须是一张电路定义");
  const info = identity(this);
  if (drives !== undefined) fields(drives);
  if (observe !== undefined) fields(observe);
  const ins = Object.freeze(
    Object.fromEntries(
      Object.entries(drives ?? autoBind(this, true)).map(([k, obj]) => {
        if (!(obj instanceof Component || obj instanceof Port))
          throw new TypeError("输入需要元件或输入端口");
        obj.check();
        const p = obj instanceof Port ? obj.component : obj;
        // The engine validates the complete bank in this exact file and instance.
        const mouse = p.kind === "Constant" && !!p.attributes.vibeMouse;
        if (
          obj instanceof Port &&
          (obj.index !== 0 ||
            obj.direction !== "output" ||
            (p.kind !== "Pin" && !mouse) ||
            p.origin !== "builtIn")
        )
          throw new SDKError("REFERENCE", "输入端口应来自输入引脚或鼠标输入");
        if (p.circuit.instance.length) {
          if (
            p.circuit.owner !== this.owner ||
            p.circuit.root !== this.name ||
            (p.kind !== "Button" && !mouse) ||
            p.origin !== "builtIn"
          )
            throw new SDKError(
              "REFERENCE",
              "子电路中只能驱动从本次入口选取的按钮或鼠标输入",
            );
          return [
            label(k),
            Object.freeze([...p.circuit.instance, p.id]),
          ] as const;
        }
        this.require(obj);
        return [label(k), p.id] as const;
      }),
    ),
  );
  const outs: Record<string, Probe> = Object.fromEntries(
    Object.entries(observe ?? autoBind(this, false)).map(([k, obj]) => {
      if (!(obj instanceof Component || obj instanceof Port))
        throw new TypeError("观察对象需要元件或端口");
      if (obj instanceof Component && !implicitProbe(obj))
        throw new TypeError("请为观察元件选择一个具体端口");
      obj.check();
      if (obj.circuit.owner !== this.owner || obj.circuit.root !== this.name)
        throw new SDKError(
          "REFERENCE",
          "观察端口应从本次仿真入口沿实例路径选取",
        );
      const address =
        obj instanceof Port ? obj.address() : { component: obj.id, port: 0 };
      return [
        label(k),
        Object.freeze({
          ...address,
          path: Object.freeze([...obj.circuit.instance]),
        }),
      ];
    }),
  );
  initial = values(initial);
  if (Object.keys(initial).some((k) => !Object.hasOwn(ins, k)))
    throw new SDKError("REFERENCE", "初值只能指定已绑定的输入引脚");
  const frame = await this.owner.request<Frame>("start", {
    circuit: this.name,
    engine,
    drives: ins,
    observe: outs,
    initial,
  });
  const source = new Source({
    document: info.document,
    revision: info.revision,
    dependencies: info.dependencies,
    circuit: info.circuit,
    engine: frame.engine,
    run: randomUUID().replaceAll("-", ""),
    drives: ins,
    observe: Object.freeze(outs),
    initial,
    responders: Object.freeze([]),
    epoch: 0,
  });
  try {
    return new Simulation(this.owner, frame, source);
  } catch (e) {
    await this.owner.raw("stop", { run: frame.run }).catch(() => {});
    throw e;
  }
};

/**
 * The action or tick budget ran out. The last stable `Simulation.sample` remains
 * available.
 */
export class WaitTimeout extends SDKError {
  constructor(message: string) {
    super("TIMEOUT", message);
    this.name = "WaitTimeout";
  }
}
/**
 * One command and any merged response. Compare stable points to detect edges.
 * Propagation glitches between those points are invisible.
 */
export class Transition<Settled extends Sample | null = Sample> {
  /** Stable sample immediately before the triggering action. */
  readonly before: Sample;
  /** Stable result of the action, before any responder writes. */
  readonly after: Sample;
  /** Explicit input batch for a set action, or null on ticks and resets. */
  readonly inputs: Values | null;
  /** Null in respond(), final sample in watch() and stop conditions. */
  readonly settled: Settled;
  /**
   * All matching condition names, populated for watchers and the result of
   * `nextEvent()`.
   */
  readonly matches: readonly string[];
  /** @internal */
  constructor(
    before: Sample,
    after: Sample,
    inputs: Values | null,
    settled: Settled,
    matches: string[] = [],
  ) {
    this.before = before;
    this.after = after;
    this.inputs = inputs;
    this.settled = settled;
    this.matches = Object.freeze(matches);
    Object.freeze(this);
  }
  /** True across a reset. Edge tests ignore this transition. */
  get restarted() {
    return this.before.source.epoch !== this.after.source.epoch;
  }
  #beforeEdge(name: string, pair: string) {
    const a = this.before.bits(name),
      b = this.after.bits(name);
    if (a.length !== 1 || b.length !== 1)
      throw new RangeError("边沿只能用于单位信号");
    if (!this.restarted) {
      if (a + b === pair) return this.before;
      // An edge caused by a merged reply samples the preceding stable point.
      if (this.settled && b + this.settled.bits(name) === pair)
        return this.after;
    }
    return null;
  }
  /**
   * Detect a one-bit 0 to 1 change in before → after or, when available, after →
   * settled.
   */
  rising(name: string) {
    return this.#beforeEdge(name, "01") !== null;
  }
  /** Detect a one-bit 1 to 0 change, including a change caused by a merged response. */
  falling(name: string) {
    return this.#beforeEdge(name, "10") !== null;
  }
  /**
   * Test a rising clock edge with every named enable high immediately before that
   * edge. To confirm what was stored, inspect the receiving device with `memory()`,
   * `registers()` or `received()` on the run.
   */
  accepted(clock: string, ...signals: string[]) {
    if (
      !signals.length ||
      signals.some((s) => this.before.bits(s).length !== 1)
    )
      throw new RangeError("请选择一个或多个单位使能信号");
    const start = this.#beforeEdge(clock, "01");
    return start !== null && signals.every((s) => start.bits(s) === "1");
  }
}

/**
 * An isolated run from `Drawing.simulate()` or `Circuit.simulate()`. Await each
 * command before reading synchronous values. Device queries read the current stable
 * state and never advance the clock. Use `await using` or call `await close()`.
 */
export class Simulation {
  /** Engine actually selected for this run, including when `engine` was `auto`. */
  readonly engine: Engine;
  readonly revision: string;
  /** Whether this run has a built-in clock. Drive external clock pins with `set()`. */
  readonly clocked: boolean;
  readonly #owner: Drawing;
  readonly #run: string;
  readonly #initial: Values;
  #source: Source;
  #sample: Sample | null = null;
  #closed = false;
  #incomplete = false;
  #dispatching = false;
  #queue: Promise<void> = Promise.resolve();
  #observers: Observer[] = [];
  #writers: { names: Set<string>; callback: Responder }[] = [];
  #reserved = new Set<string>();
  /** @internal */
  constructor(owner: Drawing, frame: Frame, source: Source) {
    this.#owner = owner;
    this.#run = frame.run;
    this.#source = source;
    this.#initial = source.initial;
    this.engine = frame.engine;
    this.revision = source.revision;
    this.clocked = frame.clocked;
    this.#update(frame);
  }
  #update(frame: Frame) {
    if (frame.revision !== this.revision)
      throw new SDKError("STALE_REVISION", "启动实验的修订与请求不符");
    if (
      typeof frame.run !== "string" ||
      !frame.run ||
      frame.run !== this.#run ||
      !["rust", "compatibility"].includes(frame.engine) ||
      frame.engine !== this.engine ||
      typeof frame.clocked !== "boolean" ||
      frame.clocked !== this.clocked ||
      !Number.isSafeInteger(frame.ticks) ||
      frame.ticks < 0 ||
      !frame.signals ||
      Array.isArray(frame.signals) ||
      Object.keys(frame.signals).length !==
        Object.keys(this.#source.observe).length ||
      Object.keys(this.#source.observe).some(
        (k) =>
          !Object.hasOwn(frame.signals, k) ||
          typeof frame.signals[k] !== "string",
      )
    )
      throw new SDKError("PROTOCOL", "无法确认实验的信号和时刻");
    this.#sample = new Sample(frame.ticks, frame.signals, this.#source);
    return this.#sample;
  }
  #open() {
    if (this.#closed) throw new SDKError("CLOSED", "仿真已关闭");
    if (this.#incomplete)
      throw new SDKError("RESPONSE_FAILED", "本轮响应未完成，请重新启动实验");
  }
  #owned() {
    if (this.#dispatching)
      throw new SDKError("RUN_OWNER", "回调不能控制正在派发的实验");
  }
  #schedule<T>(fn: () => Promise<T>, closing = false) {
    this.#owned();
    const pending = this.#queue.then(() => {
      if (!closing) this.#open();
      return fn();
    });
    this.#queue = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }
  /**
   * Stop the private run after queued work. Previously captured `Sample` objects
   * remain usable.
   */
  close() {
    return this.#schedule(async () => {
      if (this.#closed) return;
      this.#closed = true;
      try {
        await this.#owner.raw("stop", { run: this.#run });
      } catch (e) {
        if (!(e instanceof SDKError && e.code === "CLOSED")) throw e;
      }
    }, true);
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
  /**
   * Last stable port readings. Await any outstanding command first. Capture device
   * state separately with `vram()`, `received()`, `memory()`, `matrix()` or `registers()`
   * before the next action.
   */
  get sample() {
    if (this.#incomplete || !this.#sample) this.#open();
    if (!this.#sample)
      throw new SDKError("UNAVAILABLE", "没有当前稳定读数，请重置或重新读取");
    return this.#sample;
  }
  /**
   * Built-in clock ticks since start or reset. Several input batches can share a
   * tick.
   */
  get ticks() {
    return this.sample.ticks;
  }
  /**
   * Return the observed signal's raw bits, including unknown `x` and error `e`. For
   * display refresh behavior, compare with `received()`.
   */
  bits(name: string) {
    return this.sample.bits(name);
  }
  /**
   * Read the unsigned value on a bound port in the latest sample. Use `bits()` if the
   * value may contain unknown or error bits. A display input wire can change while
   * `await sim.received(display)` still holds the previous frame.
   */
  read(name: string) {
    return this.sample.read(name);
  }
  /**
   * Write the current settled Rust frame to a new PNG or SVG without
   * advancing time. Defaults to the simulation root at scale 2.
   * Select a running subcircuit with `{ circuit: chip.inside }`.
   */
  render(
    path: string,
    { circuit, scale }: { circuit?: Circuit; scale?: number } = {},
  ): Promise<RenderedFrame> {
    return this.#schedule(async () => {
      if (this.engine !== "rust")
        throw new SDKError(
          "UNSUPPORTED_DEVICE",
          "State rendering requires the Rust engine.",
        );
      if (circuit !== undefined) {
        if (
          !(circuit instanceof Circuit) ||
          circuit.root !== this.#source.circuit
        )
          throw new SDKError(
            "REFERENCE",
            "Select the simulation root or use chip.inside.",
          );
        circuit.check();
        this.#source.check(circuit.owner);
      }
      return renderImage(this.#owner, path, scale, {
        circuit: circuit?.name ?? this.#source.circuit,
        revision: this.revision,
        run: this.#run,
        engine: this.engine,
        ticks: this.ticks,
        instance: circuit?.instance ?? [],
      });
    });
  }
  #device<T>(
    component: Component,
    kind: "memory" | "registers" | "matrix" | "display" | "vram",
    options?: { offset: number; count: number },
  ) {
    return this.#schedule(async () => {
      component.check();
      const circuit = component.circuit;
      if (
        circuit.owner.document !== this.#source.document ||
        circuit.root !== this.#source.circuit
      )
        throw new SDKError("REFERENCE", "请从本次仿真入口沿实例路径选取设备");
      if (circuit.owner.revision !== this.revision)
        throw new SDKError("STALE_REVISION", "设备与仿真的修订不同");
      if (circuit.owner.dependencies !== this.#source.dependencies)
        throw new SDKError("LIBRARIES", "设备与仿真的外部库不同");
      const target = {
        component: component.id,
        path: circuit.instance,
        kind,
        ...options,
      };
      const frame = await this.#owner.raw<
        Pick<Frame, "run" | "engine" | "revision" | "ticks"> & {
          supported: boolean;
          values: T;
        }
      >("device", { run: this.#run, target });
      if (
        frame.run !== this.#run ||
        frame.engine !== this.engine ||
        frame.revision !== this.revision ||
        frame.ticks !== this.ticks
      )
        throw new SDKError("PROTOCOL", "设备值与当前仿真不一致");
      if (!frame.supported)
        throw new SDKError(
          "UNSUPPORTED_DEVICE",
          this.engine + " 无法读取该元件的 " + kind,
        );
      return frame.values;
    });
  }
  /**
   * Read 1–128 unsigned RAM or ROM words from a zero-based word offset. Pick the
   * exact instance through `Component.inside`. An out-of-range request fails as a
   * whole.
   */
  async memory(component: Component, offset = 0, count = 1) {
    return this.#device<number[]>(component, "memory", {
      offset: uint(offset),
      count: uint(count),
    });
  }
  /**
   * Read all unsigned pixel or character words from this instance without
   * advancing time. Address zero is the top left. Cell (x, y) is at index
   * `y * width + x`. The initial image and cleared cells contain zero.
   * Use `await display.signals` to observe the bus.
   */
  async vram(display: Display): Promise<number[]> {
    const spec = display.vram;
    if (!spec)
      throw new SDKError(
        "UNSUPPORTED_DEVICE",
        "普通面板请用 received() 读取输入",
      );
    const raw = await this.#device<string>(display.component, "vram");
    const digits = Math.ceil(spec.bits / 4);
    if (
      typeof raw !== "string" ||
      raw.length !== spec.width * spec.height * digits ||
      (spec.bits === 1 ? /[^01]/ : /[^0-9a-f]/).test(raw)
    )
      throw new SDKError("PROTOCOL", "显存数据与屏幕格式不符");
    return Array.from({ length: spec.width * spec.height }, (_, i) =>
      parseInt(raw.slice(i * digits, (i + 1) * digits), 16),
    );
  }
  /**
   * Read the input bits last accepted by this display, keyed by input name. A held
   * refresh trigger can leave these values behind the wires read by `read()`. The
   * whole result is null without a frame. A disconnected input has a null entry. Zero
   * bits mean an accepted zero. Check rendered pixels separately.
   * Select the display from the simulated instance's `peripherals.displays` and await
   * the result before driving the next action. For a pixel or character screen use
   * `await sim.vram(display)`.
   */
  async received(display: Display) {
    const drawing = display.drawing;
    if (Object.hasOwn(drawing, "vram"))
      throw new SDKError(
        "UNSUPPORTED_DEVICE",
        "显存屏请用 vram() 读取已写入的内容",
      );
    const inputs = drawing.inputs;
    const data = await this.#device<(string | null)[] | null>(
      display.component,
      "display",
    );
    if (data === null) return null;
    if (inputs.length !== data.length)
      throw new SDKError("PROTOCOL", "显示器输入数量不符");
    return Object.fromEntries(
      inputs.map(({ name }, index) => [name, data[index]]),
    );
  }
  /**
   * Read bit strings in register index order from a supported Rust register bank.
   * Unsupported devices raise `UNSUPPORTED_DEVICE`.
   */
  registers(component: Component) {
    return this.#device<string[]>(component, "registers");
  }
  /**
   * Read LED matrix rows top to bottom with the left column first. Requires a
   * supported column-input matrix without persistence.
   */
  matrix(component: Component) {
    return this.#device<string[]>(component, "matrix");
  }
  /**
   * Fetch another stable port sample without driving inputs or advancing time. This
   * does not trigger display refresh.
   */
  refresh() {
    return this.#schedule(() => this.#command("read"));
  }
  async #command(
    op: Operation,
    args: {
      initial?: Values;
      values?: Values;
      signal?: string;
      value?: number;
      count?: number;
      limit?: number;
    } = {},
  ) {
    this.#sample = null;
    let frame: Frame;
    try {
      frame = await this.#owner.raw<Frame>(op, { run: this.#run, ...args });
    } catch (error) {
      // Validation errors may leave the run intact. Re-read the last
      // stable frame, never retry an action or show pre-failure values.
      if (
        error instanceof SDKError &&
        error.code === "SIMULATION" &&
        op !== "read"
      ) {
        await this.#command("read").catch(() => {});
      }
      throw error;
    }
    if (op === "set")
      this.#source = this.#source.set(frame.ticks, args.values!);
    else if (op === "reset")
      this.#source = this.#source.reset(args.initial ?? this.#initial);
    const sample = this.#update(frame);
    if (frame.timeout)
      throw new WaitTimeout(
        "等待 " + args.signal + " 超时，已到 T" + sample.ticks,
      );
    return sample;
  }
  /**
   * Observe every set, reset and individual clock tick. The callback runs after
   * responses and stop conditions, with `event.settled` available. Callbacks cannot
   * issue commands on this run.
   */
  watch(callback: Observer) {
    this.#owned();
    this.#open();
    if (typeof callback !== "function") throw new TypeError("请提供观察函数");
    this.#observers.push(callback);
  }
  #free(names: Iterable<string>) {
    for (const name of names)
      if (this.#reserved.has(name))
        throw new SDKError("DRIVE_CONFLICT", "输入已由响应程序驱动 " + name);
  }
  /**
   * Reserve input aliases and return assignments in response to each action.
   * Responders see the same `before` and `after`, with `settled` null. Their replies
   * form one batch before conditions and watchers run. Return `{}` to hold all
   * reserved inputs. A failed response requires a new run.
   */
  respond(
    callback: Responder,
    { drives }: { drives: string | readonly string[] },
  ) {
    this.#owned();
    this.#open();
    if (typeof callback !== "function") throw new TypeError("请提供响应函数");
    const names = new Set(typeof drives === "string" ? [drives] : drives);
    if (
      !names.size ||
      [...names].some((k) => !Object.hasOwn(this.#source.drives, k))
    )
      throw new SDKError("REFERENCE", "响应程序需要绑定到已有输入");
    this.#free(names);
    for (const name of names) this.#reserved.add(name);
    this.#writers.push({ names, callback });
    this.#source = this.#source.updated({
      responders: Object.freeze([...this.#reserved].sort()),
    });
    if (this.#sample)
      this.#sample = new Sample(this.ticks, this.#sample.signals, this.#source);
  }
  get #observing() {
    return !!(this.#observers.length || this.#writers.length);
  }
  async #action(
    op: "set" | "tick" | "reset",
    args: { values?: Values; count?: number; initial?: Values },
    conditions: Conditions = {},
  ) {
    this.#free(Object.keys(args.values ?? args.initial ?? {}));
    const before = this.#sample ?? (await this.#command("read"));
    const after = await this.#command(op, args);
    const inputs = args.values ?? null;
    this.#dispatching = true;
    try {
      if (this.#writers.length) {
        const event = new Transition(before, after, inputs, null);
        const merged: Record<string, number> = Object.create(null);
        try {
          for (const { names, callback } of this.#writers) {
            const updates = values(await callback(event));
            if (Object.keys(updates).some((k) => !names.has(k)))
              throw new SDKError(
                "DRIVE_CONFLICT",
                "响应程序写入了未绑定的输入",
              );
            Object.assign(merged, updates);
          }
          if (Object.keys(merged).length)
            await this.#command("set", {
              values: Object.freeze({ ...merged }),
            });
        } catch (e) {
          this.#incomplete = true;
          throw e;
        }
      }
      let event = new Transition(before, after, inputs, this.sample);
      const matches: string[] = [];
      for (const [name, test] of Object.entries(conditions))
        if (await test(event)) matches.push(name);
      if (matches.length)
        event = new Transition(before, after, inputs, this.sample, matches);
      for (const observer of this.#observers) await observer(event);
      return event;
    } finally {
      this.#dispatching = false;
    }
  }
  /**
   * Apply one simultaneous input batch and return the settled sample after any
   * responses. To establish data before a clock edge, await two separate calls. This
   * leaves the built-in tick count unchanged.
   */
  set(inputs: Values) {
    const args = { values: values(inputs) };
    return this.#schedule(async () =>
      this.#observing
        ? (await this.#action("set", args)).settled
        : this.#command("set", args),
    );
  }
  /**
   * Restart this run at tick zero. `initial` overrides the startup inputs for this
   * reset only. Responders and watchers remain registered.
   */
  reset({ initial }: { initial?: Values } = {}) {
    const args = initial === undefined ? {} : { initial: values(initial) };
    if (
      Object.keys(args.initial ?? {}).some(
        (k) => !Object.hasOwn(this.#source.drives, k),
      )
    )
      throw new SDKError("REFERENCE", "初值只能指定已绑定的输入引脚");
    return this.#schedule(async () =>
      this.#observing
        ? (await this.#action("reset", args)).settled
        : this.#command("reset", args),
    );
  }
  #budget(count: number) {
    if (uint(count) > tickBudget(this.#owner))
      throw new SDKError("LIMIT", "超过单次推进上限");
  }
  /**
   * Advance the built-in clock by `count` ticks (default one) and return the last
   * settled sample. Responders and watchers run on each tick.
   * See [setting inputs before a tick](simulation.md#先设置再推进).
   */
  tick(count = 1) {
    this.#budget(count);
    return this.#schedule(async () => {
      if (!this.#observing) return this.#command("tick", { count });
      for (let i = 0; i < count; i++) await this.#action("tick", { count: 1 });
      return this.sample;
    });
  }
  /**
   * Check the current value, then advance up to `limit` ticks until the settled
   * signal equals `value`. Throws `WaitTimeout` on exhaustion.
   */
  until(signal: string, value: number, { limit }: Wait) {
    return this.#wait(signal, uint(limit), uint(value));
  }
  /**
   * Advance until the settled bits first differ from their starting value, or throw
   * `WaitTimeout` after `limit` ticks.
   */
  untilChange(signal: string, { limit }: Wait) {
    return this.#wait(signal, uint(limit));
  }
  #wait(signal: string, limit: number, value?: number) {
    this.#budget(limit);
    return this.#schedule(async () => {
      if (!this.#observing)
        return this.#command("until", { signal, value, limit });
      const initial = this.bits(signal);
      if (value !== undefined && !fits(value, initial.length))
        throw new RangeError("等待的数值超出信号位宽");
      const target = value?.toString(2).padStart(initial.length, "0");
      if (initial === target) return this.sample;
      for (let i = 0; i < limit; i++) {
        const event = await this.#action("tick", { count: 1 });
        const bits = event.settled.bits(signal);
        if (target === undefined ? bits !== initial : bits === target)
          return event.settled;
      }
      throw new WaitTimeout("等待 " + signal + " 超时，已到 T" + this.ticks);
    });
  }
  /**
   * Return the first transition matching any named condition after responses. `limit`
   * counts actions. Supply `steps` for input batches or null ticks, otherwise each
   * action ticks once. An exhausted iterable raises `NO_STIMULUS`, an exhausted
   * budget raises `WaitTimeout`.
   */
  nextEvent({ limit, steps, conditions }: EventWait) {
    this.#budget(limit);
    fields(conditions);
    if (
      !Object.keys(conditions).length ||
      Object.values(conditions).some((test) => typeof test !== "function")
    )
      throw new TypeError("请提供至少一个事件条件");
    return this.#schedule(async () => {
      let iterator: Iterator<Assignments | null> | undefined;
      this.#dispatching = true;
      try {
        iterator = steps?.[Symbol.iterator]();
      } finally {
        this.#dispatching = false;
      }
      for (let i = 0; i < limit; i++) {
        let action: Assignments | null = null;
        if (iterator) {
          this.#dispatching = true;
          try {
            const next = iterator.next();
            if (next.done) throw new SDKError("NO_STIMULUS", "输入序列已结束");
            action = next.value;
          } finally {
            this.#dispatching = false;
          }
        }
        const event =
          action === null
            ? await this.#action("tick", { count: 1 }, conditions)
            : await this.#action("set", { values: values(action) }, conditions);
        if (event.matches.length) return event;
      }
      throw new WaitTimeout("等待事件超时，已到 T" + this.ticks);
    });
  }
  /**
   * Advance up to `limit` ticks to the next one-bit edge (rising by default).
   * `matches` lists every matching name. Use `nextEvent()` with `steps` to drive an
   * external clock.
   */
  nextEdge(
    signals: string | readonly string[],
    { limit, edge = "rising" }: Wait & { edge?: "rising" | "falling" },
  ) {
    const names = typeof signals === "string" ? [signals] : signals;
    if (
      !names.length ||
      new Set(names).size !== names.length ||
      !["rising", "falling"].includes(edge) ||
      names.some((n) => this.bits(n).length !== 1)
    )
      throw new RangeError("请指定不同的单位信号和有效边沿");
    return this.nextEvent({
      limit,
      conditions: Object.fromEntries(
        names.map((name) => [name, (event: Transition) => event[edge](name)]),
      ),
    });
  }
}

export {
  Sequence,
  Step,
  Drive,
  type WatchAddress,
  type WatchTarget,
  type Watch,
  type Plan,
  type Batches,
  type StepPlan,
  type MeasureOptions,
  type ReferenceModel,
} from "./sequence.ts";
export {
  TimingRecord as Record,
  TimingRecord,
  TimingReport,
  TimingCheck,
  StepResult,
} from "./timing.ts";
export * from "./vectors.ts";
export * from "./cases.ts";
