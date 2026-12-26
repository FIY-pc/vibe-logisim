import { isDeepStrictEqual } from "node:util";
import type { Bit, Component, Drawing } from "./drawing.ts";
import type { Simulation } from "./simulation.ts";
import { SDKError } from "./pipe.ts";
import {
  fields,
  fits,
  label,
  parseData,
  tickBudget,
  uint,
  values,
  type Engine,
  type Values,
} from "./measurements.ts";

/** Observed port address with the ordered placement IDs from the simulation root. */
export type Probe = Readonly<{
  path: readonly string[];
  component: string;
  port: number;
}>;
type Assignment = readonly [tick: number, inputs: Values];
type Prefix = { item: Assignment; previous: Prefix | null };
interface Origin {
  document: string;
  revision: string;
  dependencies: string;
  circuit: string;
  engine: Engine;
  run: string;
  drives: Readonly<Record<string, string | readonly string[]>>;
  observe: Readonly<Record<string, Probe>>;
  initial: Values;
  responders: readonly string[];
  epoch: number;
}
type History = Omit<Origin, "observe" | "responders"> & {
  batches: readonly Assignment[];
};

/** @internal */
export function implicitProbe(part: Component) {
  return part.origin === "builtIn" && ["Pin", "Button"].includes(part.kind);
}

/** @internal */
export function readProbe(data: Probe): Probe {
  if (!Array.isArray(data.path)) throw new TypeError("请核对观察端口路径");
  return Object.freeze({
    path: Object.freeze(Array.from(data.path, label)),
    component: label(data.component),
    port: uint(data.port),
  });
}

/** @internal */
export function* readHistory(
  data: History,
  observe: Origin["observe"],
  nested = true,
  ticks = Number.MAX_SAFE_INTEGER,
) {
  if (
    !["rust", "compatibility"].includes(data.engine) ||
    !Array.isArray(data.batches)
  )
    throw new TypeError("记录格式或版本不受支持");
  fields(data.drives);
  const drives = Object.freeze(
    Object.fromEntries(
      Object.entries(data.drives).map(
        ([key, id]) =>
          [
            label(key),
            nested && Array.isArray(id) && id.length >= 2
              ? Object.freeze(Array.from(id, label))
              : label(id as string),
          ] as const,
      ),
    ),
  );
  function batch(inputs: Values) {
    const row = values(inputs);
    if (Object.keys(row).some((k) => !Object.hasOwn(drives, k)))
      throw new TypeError("记录包含未绑定输入");
    return row;
  }
  let source = new Source({
    document: label(data.document),
    revision: label(data.revision),
    dependencies: label(data.dependencies),
    circuit: label(data.circuit),
    engine: data.engine,
    run: label(data.run),
    epoch: uint(data.epoch),
    drives,
    observe,
    initial: batch(data.initial),
    responders: Object.freeze([]),
  });
  yield source;
  let previous = 0;
  for (const pair of data.batches) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      uint(pair[0], ticks) < previous
    )
      throw new TypeError("输入记录时间顺序有误");
    previous = pair[0];
    source = source.set(previous, batch(pair[1]));
    yield source;
  }
}
/**
 * Bound replay cost separately for built-in ticks and input batches (default 4096
 * batches).
 */
export type ReplayOptions = { limit: number; maxBatches?: number };

/**
 * Provenance and ordered drive history for a stable `Sample`. Retained after the
 * simulation closes.
 */
export class Source {
  readonly document: string;
  readonly revision: string;
  readonly dependencies: string;
  readonly circuit: string;
  readonly engine: Engine;
  readonly run: string;
  /** Reset count. Only the current epoch's input history is retained. */
  readonly epoch: number;
  /** Number of input batches through this sample, including merged responses. */
  readonly batch: number;
  readonly drives: Origin["drives"];
  readonly observe: Origin["observe"];
  readonly initial: Values;
  /**
   * Aliases controlled by external responders. Their internal state cannot be
   * reconstructed.
   */
  readonly responders: readonly string[];
  readonly #last: Prefix | null;
  /** @internal */
  constructor(info: Origin, last: Prefix | null = null, count = 0) {
    this.document = info.document;
    this.revision = info.revision;
    this.dependencies = info.dependencies;
    this.circuit = info.circuit;
    this.engine = info.engine;
    this.run = info.run;
    this.epoch = info.epoch;
    this.drives = info.drives;
    this.observe = info.observe;
    this.initial = info.initial;
    this.responders = info.responders;
    this.#last = last;
    this.batch = count;
    Object.freeze(this);
  }
  /** @internal */
  updated(change: Partial<Pick<Origin, "responders" | "observe">>) {
    return new Source({ ...this, ...change }, this.#last, this.batch);
  }
  /** @internal */
  set(ticks: number, inputs: Values) {
    return new Source(
      this,
      { item: Object.freeze([ticks, inputs]), previous: this.#last },
      this.batch + 1,
    );
  }
  /** @internal */
  reset(initial: Values) {
    return new Source({ ...this, initial, epoch: this.epoch + 1 });
  }
  /**
   * Ordered `[tick, inputs]` pairs since startup or the last reset. Equal ticks can
   * contain distinct actions.
   */
  get batches(): readonly Assignment[] {
    const list: Assignment[] = [];
    for (let link = this.#last; link; link = link.previous)
      list.push(link.item);
    return Object.freeze(list.reverse());
  }
  /** @internal */
  withResponders(names: readonly string[]) {
    if (
      !Array.isArray(names) ||
      Array.from(names).some((k) => !Object.hasOwn(this.drives, label(k)))
    )
      throw new TypeError("响应程序包含未绑定输入");
    return this.updated({ responders: Object.freeze([...names]) });
  }
  /** @internal */
  bindings() {
    const {
      document,
      revision,
      dependencies,
      circuit,
      engine,
      run,
      epoch,
      drives,
      initial,
      observe,
    } = this;
    return {
      document,
      revision,
      dependencies,
      circuit,
      engine,
      run,
      epoch,
      drives,
      initial,
      observe,
    };
  }
  /** @internal */
  checkHistory(points: readonly Sample[]) {
    const bindings = this.bindings(),
      batches = this.batches;
    // Each linked prefix is checked once, including independently loaded
    // copies of the same history. A shared tail must not be walked per point.
    const seen = new Set<Prefix>();
    let previous: Sample | undefined;
    for (const point of points) {
      const source = point.source,
        batch = source.batch;
      if (!isDeepStrictEqual(source.bindings(), bindings))
        throw new TypeError("同一次仿真的来源或观察目标不同");
      let link = source.#last,
        i = batch;
      while (link && !seen.has(link)) {
        if (!isDeepStrictEqual(link.item, batches[--i]))
          throw new TypeError("同一次仿真的输入记录不一致");
        seen.add(link);
        link = link.previous;
      }
      if (
        (!link && i !== 0) ||
        point.ticks < (batches[batch - 1]?.[0] ?? 0) ||
        point.ticks > (batches[batch]?.[0] ?? Number.MAX_SAFE_INTEGER)
      )
        throw new TypeError("取样时刻与输入批次不符");
      if (
        previous &&
        batch === previous.source.batch &&
        point.ticks === previous.ticks &&
        !point.equals(previous)
      )
        throw new TypeError("同一位置的读数不一致");
      previous = point;
    }
  }
  /** @internal */
  check(doc: Drawing) {
    if (doc.document !== this.document)
      throw new SDKError("REFERENCE", "记录来自另一份电路");
    if (doc.revision !== this.revision)
      throw new SDKError("STALE_REVISION", "记录的电路版本与当前版本不同");
    if (doc.dependencies !== this.dependencies)
      throw new SDKError("LIBRARIES", "记录的外部库与当前版本不同");
  }
  /**
   * Resolve a bound observation on the same document, revision and dependency set,
   * following its original instance path.
   */
  async port(doc: Drawing, name: string) {
    const [part, index] = this.#target(doc, name);
    return part.port(index);
  }
  #target(doc: Drawing, name: string) {
    this.check(doc);
    if (!Object.hasOwn(this.observe, name))
      throw new SDKError("NOT_FOUND", "未观察该信号");
    const p = this.observe[name];
    let c = doc.circuit(this.circuit);
    for (const id of p.path) c = c.component(id).inside;
    return [c.component(p.component), p.port] as const;
  }
  /** @internal */
  async replay(
    doc: Drawing,
    points: readonly Sample[],
    { limit, maxBatches = 4096 }: ReplayOptions,
  ): Promise<{ run: Simulation; samples: Sample[] }> {
    this.check(doc);
    const { ticks, signals } = points.at(-1)!;
    if (
      ticks > uint(limit, Number.MAX_SAFE_INTEGER) ||
      this.batch > uint(maxBatches)
    )
      throw new SDKError("REPLAY_LIMIT", "重放所需步数或输入批次数超过上限");
    const names = Object.keys(signals);
    if (!names.length || names.length !== Object.keys(this.observe).length)
      throw new SDKError("REPLAY_MISMATCH", "缺少可供核对的观察记录");
    const circuit = doc.circuit(this.circuit);
    const drives = Object.fromEntries(
      Object.entries(this.drives).map(([k, id]) => {
        if (typeof id === "string") return [k, circuit.component(id)] as const;
        let local = circuit;
        for (const placement of id.slice(0, -1))
          local = local.component(placement).inside;
        return [k, local.component(id[id.length - 1])] as const;
      }),
    );
    const observe = Object.fromEntries(
      await Promise.all(
        names.map(async (k) => {
          const [part, index] = this.#target(doc, k);
          // Match simulate() for single-port components. Resolving the drawing
          // is only needed for an explicit port or a later lookup by the caller.
          const probe = index === 0 && implicitProbe(part) ? part : await part.port(index);
          return [k, probe] as const;
        }),
      ),
    );
    this.check(doc);
    const run = await circuit.simulate({
      drives,
      observe,
      initial: this.initial,
      engine: this.engine,
    });
    async function advance(to: number) {
      if (to > ticks || to < run.ticks)
        throw new SDKError("REPLAY_MISMATCH", "输入记录时间顺序有误");
      while (run.ticks < to) {
        const delta = Math.min(to - run.ticks, tickBudget(doc)),
          next = run.ticks + delta;
        await run.tick(delta);
        if (run.ticks !== next)
          throw new SDKError("REPLAY_MISMATCH", "重放未停在指定时刻");
      }
    }
    try {
      if (run.engine !== this.engine || run.revision !== this.revision)
        throw new SDKError("REPLAY_MISMATCH", "原引擎或修订无法重放");
      const batches = this.batches,
        samples: Sample[] = [];
      let cursor = 0;
      for (const point of points) {
        const { batch, responders } = point.source;
        while (cursor < batch) {
          const [t, inputs] = batches[cursor++];
          await advance(t);
          await run.set(inputs);
        }
        await advance(point.ticks);
        const fresh = run.sample;
        if (!fresh.equals(point) || fresh.source.batch !== batch)
          throw new SDKError(
            "REPLAY_MISMATCH",
            `T${point.ticks} 第 ${batch} 批未能复现原记录的读数`,
          );
        // Replayed inputs reproduce readings, not the responder's private state.
        samples.push(
          responders.length
            ? new Sample(
                fresh.ticks,
                fresh.signals,
                fresh.source.updated({ responders }),
              )
            : fresh,
        );
      }
      return { run, samples };
    } catch (e) {
      await run.close().catch(() => {});
      throw e;
    }
  }
}

/**
 * Immutable stable readings from `Simulation` or a test. Only observed ports are
 * captured. Query `Simulation.received()` and other device methods during the run for
 * internal state.
 */
export class Sample {
  /** Built-in clock count. Use the sample's array index for a sequence step number. */
  readonly ticks: number;
  readonly signals: Readonly<Record<string, string>>;
  readonly source: Source;
  /** @internal */
  constructor(
    ticks: number,
    signals: Readonly<Record<string, string>>,
    source: Source,
  ) {
    this.ticks = ticks;
    this.signals = Object.freeze(signals);
    this.source = source;
    Object.freeze(this);
  }
  /** Stable values and ticks only. Use source for provenance. */
  equals(other: Sample) {
    return (
      this.ticks === other.ticks &&
      isDeepStrictEqual(this.signals, other.signals)
    );
  }
  /**
   * Return the observed bit string, preserving unknown `x` and error `e`. Missing
   * aliases raise `NOT_FOUND`.
   */
  bits(name: string) {
    if (!Object.hasOwn(this.signals, name))
      throw new SDKError("NOT_FOUND", "未观察信号 " + name);
    return this.signals[name];
  }
  /**
   * Read one original port bit offline. `sample.bit("W", 0).value` is the
   * rightmost character of `sample.bits("W")`, including `x` or `e`.
   */
  bit(name: string, index: number): BitReading {
    return new BitReading(this, name, index);
  }
  /**
   * Select bits offline, least significant bit (index 0) first by default.
   * `sample.selectBits("W", [2, 0, 2])` keeps that order and both copies
   * of bit 2. An empty selection still checks the signal name.
   */
  selectBits(name: string, indices?: Iterable<number>): readonly BitReading[] {
    const width = this.bits(label(name)).length;
    if (indices === undefined) indices = Array(width).keys();
    const readings: BitReading[] = [];
    for (const index of indices) readings.push(this.bit(name, index));
    return Object.freeze(readings);
  }
  /**
   * Convert observed port bits to an unsigned number. An `x` or `e` raises `UNKNOWN`.
   * Query `Simulation.received()` while running to check which inputs a display
   * accepted.
   */
  read(name: string) {
    const bits = this.bits(name);
    if (!/^[01]+$/.test(bits))
      throw new SDKError("UNKNOWN", "信号 " + name + " 含未知或错误位 " + bits);
    return Number.parseInt(bits, 2);
  }
  /**
   * Recover the original observed port in a matching drawing, including its instance
   * path.
   */
  port(doc: Drawing, name: string) {
    return this.source.port(doc, name);
  }
  /**
   * Replay the input history on the same revision and return a live, independent
   * `Simulation` after verifying all observed values. Close the new run when done.
   * External responders prevent forking.
   */
  async fork(doc: Drawing, options: ReplayOptions) {
    if (this.source.responders.length)
      throw new SDKError(
        "EXTERNAL_STATE",
        "记录未保存外部响应程序的内部状态，请重新运行原实验",
      );
    return (await this.source.replay(doc, [this], options)).run;
  }
  /**
   * Capture one mismatched signal as a replayable `Failure`. Throws if the expected
   * value matches or cannot fit.
   */
  failure(name: string, expected: number) {
    const actual = this.bits(name);
    const source = this.source.updated({
      observe: Object.freeze({ [name]: this.source.observe[name] }),
    });
    return new Failure(source, this.ticks, name, actual, expected);
  }
}

/**
 * One observation from `Sample.bit()` or `Sample.selectBits()`. Compare
 * `.value` for the recorded characters. Reordering keeps the original
 * sample, signal alias and port bit index on each reading.
 */
export class BitReading {
  readonly sample: Sample;
  readonly signal: string;
  /** Physical bit index on the observed port, starting at 0 for the LSB. */
  readonly index: number;
  readonly value: "0" | "1" | "x" | "e";
  /** @internal */
  constructor(sample: Sample, signal: string, index: number) {
    const bits = sample.bits(label(signal));
    if (!Number.isInteger(index) || index < 0 || index >= bits.length)
      throw new RangeError("位序号超出范围");
    const value = bits[bits.length - 1 - index];
    if (value !== "0" && value !== "1" && value !== "x" && value !== "e")
      throw new SDKError("PROTOCOL", "无法识别信号位读数");
    this.sample = sample;
    this.signal = signal;
    this.index = index;
    this.value = value;
    Object.freeze(this);
  }
  /**
   * Resolve the original bit for tracing on the same document, revision
   * and dependencies. Use `await (await reading.resolve(doc)).contacts`.
   */
  async resolve(doc: Drawing): Promise<Bit> {
    return (await this.sample.port(doc, this.signal)).bit(this.index);
  }
  /**
   * Reject direct serialization. Save the sample with `Capture` and keep
   * the signal alias and bit index in your project.
   */
  toJSON(): never {
    throw new TypeError("请用 Capture 保存样本，并在项目中记录信号名和位号");
  }
}

/**
 * A mismatch tied to a specific document, revision, dependency set and engine. Use
 * `CircuitTest.fromFailure()` on a report to test another revision.
 */
export class Failure {
  readonly source: Source;
  readonly ticks: number;
  readonly signal: string;
  readonly actual: string;
  readonly expected: number;
  /** @internal */
  constructor(
    source: Source,
    ticks: number,
    signal: string,
    actual: string,
    expected: number,
  ) {
    if (!/^[01xe]+$/.test(actual) || !fits(uint(expected), actual.length))
      throw new RangeError("请核对实际读数和预期值的位宽");
    if (/^[01]+$/.test(actual) && Number.parseInt(actual, 2) === expected)
      throw new RangeError("实际读数符合预期");
    this.source = source;
    this.ticks = ticks;
    this.signal = signal;
    this.actual = actual;
    this.expected = expected;
    Object.freeze(this);
  }
  /** Resolve the failing port on the matching drawing. */
  port(doc: Drawing) {
    return this.source.port(doc, this.signal);
  }
  /**
   * Replay the recorded batches, verify the original mismatch and return the
   * resulting single-signal sample. The temporary simulation closes automatically.
   */
  async replay(doc: Drawing, options: ReplayOptions) {
    const point = new Sample(
      this.ticks,
      { [this.signal]: this.actual },
      this.source,
    );
    const { run, samples } = await this.source.replay(doc, [point], options);
    await run.close();
    return samples[0];
  }
  /** Produce the versioned replay data used by `JSON.stringify()`. */
  toJSON() {
    const {
      document,
      revision,
      dependencies,
      circuit,
      engine,
      run,
      epoch,
      initial,
      drives,
      observe,
      batches,
      responders,
    } = this.source;
    const { ticks, signal, actual, expected } = this;
    return {
      ...(Object.values(drives).some(Array.isArray)
        ? { version: 3, initial }
        : Object.keys(initial).length
          ? { version: 2, initial }
          : { version: 1 }),
      document,
      revision,
      dependencies,
      circuit,
      engine,
      run,
      epoch,
      ticks,
      signal,
      ...observe[signal],
      actual,
      expected,
      drives,
      batches,
      ...(responders.length ? { responders } : {}),
    };
  }
  /** Serialize this mismatch to JSON text for `Failure.fromJson()`. */
  toJson() {
    return JSON.stringify(this);
  }
  /**
   * Validate a recorded JSON mismatch without replaying it. Call `replay()` with the
   * original drawing to reproduce the observation.
   */
  static fromJson(text: string) {
    const d = parseData(text);
    fields(
      d,
      [
        "version",
        "document",
        "revision",
        "dependencies",
        "circuit",
        "engine",
        "run",
        "epoch",
        "ticks",
        "signal",
        "path",
        "component",
        "port",
        "actual",
        "expected",
        "drives",
        "batches",
      ],
      ["initial", "responders"],
    );
    if (
      ![1, 2, 3].includes(d.version) ||
      Object.hasOwn(d, "initial") !== d.version >= 2 ||
      ("responders" in d && !Array.isArray(d.responders))
    )
      throw new TypeError("记录格式或版本不受支持");
    const signal = label(d.signal),
      ticks = uint(d.ticks, Number.MAX_SAFE_INTEGER);
    const observe = Object.freeze({ [signal]: readProbe(d) });
    const history = readHistory(
      d.version >= 2 ? d : { ...d, initial: {} },
      observe,
      d.version === 3,
      ticks,
    );
    let source = history.next().value!;
    for (const next of history) source = next;
    source = source.withResponders(d.responders ?? []);
    return new Failure(
      source,
      ticks,
      signal,
      label(d.actual),
      uint(d.expected),
    );
  }
}
