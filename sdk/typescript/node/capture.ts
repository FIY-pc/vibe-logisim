import type { Drawing } from "./drawing.ts";
import {
  readHistory,
  readProbe,
  Sample,
  Source,
  type ReplayOptions,
} from "./evidence.ts";
import {
  fields,
  label,
  loadData,
  parseData,
  saveData,
  uint,
  type SaveOptions,
} from "./measurements.ts";
import { SDKError } from "./pipe.ts";

type Row = [
  runIndex: number,
  ticks: number,
  batch: number,
  signals: Record<string, string>,
  responders?: string[],
];
type Group = { indices: number[]; points: Sample[] };

function key(source: Source) {
  return JSON.stringify([source.run, source.epoch]);
}

function select(sample: Sample, names?: readonly string[]) {
  if (!(sample instanceof Sample) || !(sample.source instanceof Source))
    throw new TypeError("请选择已测得的 Sample");
  uint(sample.ticks, Number.MAX_SAFE_INTEGER);
  if (names) {
    const observe = Object.freeze(
      Object.fromEntries(names.map((k) => [k, sample.source.observe[k]])),
    );
    sample = new Sample(
      sample.ticks,
      Object.fromEntries(names.map((k) => [k, sample.bits(k)])),
      sample.source.updated({ observe }),
    );
  }
  const { signals, source } = sample;
  const aliases = Object.keys(signals);
  if (
    !aliases.length ||
    aliases.length !== Object.keys(source.observe).length ||
    aliases.some(
      (k) =>
        !Object.hasOwn(source.observe, k) ||
        typeof signals[k] !== "string" ||
        !/^[01xe]+$/.test(signals[k]),
    )
  )
    throw new TypeError("读数应包含所有观察信号的原始位串");
  return sample;
}

function group(samples: readonly Sample[]): Group[] {
  const groups = new Map<string, number[]>();
  samples.forEach(({ source }, index) => {
    const id = key(source);
    const indices = groups.get(id);
    if (indices) indices.push(index);
    else groups.set(id, [index]);
  });
  return Array.from(groups.values(), (indices) => {
    indices.sort(
      (a, b) =>
        samples[a].source.batch - samples[b].source.batch ||
        samples[a].ticks - samples[b].ticks,
    );
    const points = indices.map((i) => samples[i]);
    points.at(-1)!.source.checkHistory(points);
    return { indices, points };
  });
}

/**
 * Selected stable port readings with the input history needed to reproduce them.
 * Each run and reset epoch has its own history. A capture records observations,
 * leaving expectations and comparisons to the caller.
 */
export class Capture {
  /** Readings in selection order, including duplicates. */
  readonly samples: readonly Sample[];
  readonly #groups: Group[];
  /**
   * Keep all observed aliases or select a nonempty subset present in every sample.
   * All drive bindings, initial inputs and intervening input batches are retained.
   */
  constructor(
    samples: Iterable<Sample>,
    options: { signals?: readonly string[] } = {},
  ) {
    // A misspelled projection must not silently include every observed signal.
    fields(options, [], ["signals"]);
    let { signals } = options;
    if (signals !== undefined) {
      if (
        !Array.isArray(signals) ||
        !signals.length ||
        new Set(signals).size !== signals.length
      )
        throw new TypeError("请选择不重复的信号");
      signals = Array.from(signals, label);
    }
    this.samples = Object.freeze(
      Array.from(samples, (s) => select(s, signals)),
    );
    if (!this.samples.length) throw new TypeError("请至少选择一个样本");
    this.#groups = group(this.samples);
    Object.freeze(this);
  }

  /** Return detached data for embedding in a JSON document. */
  toJSON() {
    const samples: Row[] = [];
    const runs = this.#groups.map(({ indices, points }, i) => {
      points.forEach(({ ticks, signals, source }, j) => {
        const row: Row = [i, ticks, source.batch, { ...signals }];
        if (source.responders.length) row.push([...source.responders]);
        samples[indices[j]] = row;
      });
      const source = points.at(-1)!.source;
      return structuredClone({ ...source.bindings(), batches: source.batches });
    });
    return { kind: "capture" as const, version: 1 as const, runs, samples };
  }
  /** Serialize the shared histories and ordered readings as JSON text. */
  toJson() {
    return JSON.stringify(this);
  }
  /** Validate and restore data without opening a drawing or running a simulation. */
  static fromJSON(data: unknown): Capture {
    const d = data as ReturnType<Capture["toJSON"]>;
    fields(d, ["kind", "version", "runs", "samples"]);
    if (
      d.kind !== "capture" ||
      d.version !== 1 ||
      !Array.isArray(d.runs) ||
      !Array.isArray(d.samples)
    )
      throw new TypeError("记录格式或版本不受支持");
    const keys = new Set<string>();
    const groups = Array.from(d.runs, (run) => {
      fields(run, [
        "document",
        "revision",
        "dependencies",
        "circuit",
        "engine",
        "run",
        "epoch",
        "drives",
        "initial",
        "observe",
        "batches",
      ]);
      fields(run.observe);
      const observe = Object.freeze(
        Object.fromEntries(
          Object.entries(run.observe).map(([alias, p]) => {
            fields(p, ["path", "component", "port"]);
            return [label(alias), readProbe(p)] as const;
          }),
        ),
      );
      const history = Array.from(readHistory(run, observe));
      const id = key(history[0]);
      if (keys.has(id)) throw new TypeError("同一次仿真出现重复记录");
      keys.add(id);
      return { history, last: -1 };
    });
    const samples = Array.from(d.samples, (row) => {
      if (!Array.isArray(row) || (row.length !== 4 && row.length !== 5))
        throw new TypeError("请核对样本的字段");
      const [index, ticks, batch, signals, responders] = row;
      const group = groups[uint(index, groups.length - 1)];
      let source = group.history[uint(batch, group.history.length - 1)];
      group.last = Math.max(group.last, batch);
      if (row.length === 5) {
        if (
          !Array.isArray(responders) ||
          !responders.length ||
          new Set(responders).size !== responders.length
        )
          throw new TypeError("响应程序的输入应非空且不重复");
        source = source.withResponders(responders);
      }
      fields(signals);
      return new Sample(ticks, { ...signals }, source);
    });
    if (groups.some(({ history, last }) => last !== history.length - 1))
      throw new TypeError("输入记录包含未使用的仿真或多余的批次");
    return new Capture(samples);
  }
  /** Parse JSON text, rejecting duplicate keys. */
  static fromJson(text: string) {
    return Capture.fromJSON(parseData(text));
  }
  /** Write JSON, creating a new file unless overwrite is explicitly requested. */
  save(path: string, options?: SaveOptions) {
    return saveData(path, this, options);
  }
  /** Load and validate a saved capture without starting a simulation. */
  static async load(path: string) {
    return Capture.fromJSON(await loadData(path));
  }

  /**
   * Check every selected bit on the matching drawing. Each run and reset epoch
   * starts a fresh simulation. The tick and batch budgets cover their combined
   * cost. Temporary runs close automatically. The returned samples retain any
   * restrictions on forking after external responses.
   */
  async replay(
    doc: Drawing,
    { limit, maxBatches = 4096 }: ReplayOptions,
  ): Promise<Capture> {
    let ticks = 0,
      batches = 0;
    for (const { points } of this.#groups) {
      const last = points.at(-1)!;
      last.source.check(doc);
      ticks += last.ticks;
      batches += last.source.batch;
    }
    if (
      ticks > uint(limit, Number.MAX_SAFE_INTEGER) ||
      batches > uint(maxBatches)
    )
      throw new SDKError("REPLAY_LIMIT", "重放所需步数或输入批次数超过上限");
    const result: Sample[] = [];
    for (const { indices, points } of this.#groups) {
      const { run, samples } = await points
        .at(-1)!
        .source.replay(doc, points, { limit, maxBatches });
      await run.close();
      indices.forEach((index, i) => {
        result[index] = samples[i];
      });
    }
    return new Capture(result);
  }
}
