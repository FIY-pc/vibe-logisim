import type { Circuit, Component } from "./drawing.ts";
import type { Sample } from "./evidence.ts";
import { SDKError } from "./pipe.ts";
import { pinInfo } from "./timing.ts";
import {
  compare,
  fields,
  fits,
  identity,
  key,
  loadData,
  sameRevision,
  saveData,
  values,
  type Values,
  type Identity,
  type Engine,
  type RunOptions,
  type SaveOptions,
} from "./measurements.ts";

/**
 * One complete input combination and at least one expected output, keyed by pin
 * label.
 */
export type Vector = { inputs: Values; expected: Values };
/**
 * One independent power-on check. If no measurement was possible, `sample` is null
 * and `error` explains why.
 */
export class VectorRow {
  readonly inputs: Values;
  readonly expected: Values;
  readonly sample: Sample | null;
  readonly error: string | null;
  /** @internal */
  constructor(row: Vector, sample: Sample | null, error: string | null) {
    this.inputs = row.inputs;
    this.expected = row.expected;
    this.sample = sample;
    this.error = error;
    Object.freeze(this);
  }
  /** Raw bits for the expected outputs, or an empty object when unmeasured. */
  get actual(): Readonly<Record<string, string>> {
    const sample = this.sample;
    return Object.freeze(
      sample
        ? Object.fromEntries(
            Object.keys(this.expected).map((k) => [k, sample.bits(k)]),
          )
        : {},
    );
  }
  /**
   * Output names whose measured bits disagree with the expectation, including unknown
   * or error bits.
   */
  get failedOutputs() {
    return Object.entries(this.actual)
      .filter(
        ([k, b]) => b !== this.expected[k].toString(2).padStart(b.length, "0"),
      )
      .map(([k]) => k);
  }
  /** Distinguish measured mismatches from unavailable rows. */
  get status() {
    return this.sample
      ? this.failedOutputs.length
        ? "failed"
        : "passed"
      : "unavailable";
  }
  /** Format the row with raw bits and verdict, omitting the live sample's provenance. */
  toJSON() {
    const { inputs, expected, actual, status, error } = this;
    return { inputs, expected, actual, status, error };
  }
  /** Return a detached copy of the serialized row. */
  toDict() {
    return structuredClone(this.toJSON());
  }
}
/**
 * Independent input checks in request order. A report may contain both measured
 * failures and unavailable rows.
 */
export class VectorReport {
  readonly document: string;
  readonly revision: string;
  readonly dependencies: string;
  readonly origin: string;
  readonly dirty: boolean;
  readonly circuit: string;
  readonly engine: Engine | null;
  readonly widths: Values;
  readonly rows: readonly VectorRow[];
  readonly targets: readonly Readonly<{
    pin: string;
    component: string;
    port: number;
  }>[];
  /** @internal */
  constructor(
    info: Identity,
    engine: Engine | null,
    widths: Values,
    rows: VectorRow[],
    targets: { pin: string; component: string; port: number }[],
  ) {
    this.document = info.document;
    this.revision = info.revision;
    this.dependencies = info.dependencies;
    this.origin = info.origin;
    this.dirty = info.dirty;
    this.circuit = info.circuit;
    this.engine = engine;
    this.widths = Object.freeze(widths);
    this.rows = Object.freeze(rows);
    this.targets = Object.freeze(targets.map((t) => Object.freeze(t)));
    Object.freeze(this);
  }
  /** True if every row was measured, regardless of mismatches. */
  get completed() {
    return !this.unavailable.length;
  }
  /** Number of input combinations requested. */
  get total() {
    return this.rows.length;
  }
  /** Number of measured rows satisfying every expectation. */
  get passed() {
    return this.rows.filter((r) => r.status === "passed").length;
  }
  /** Measured rows with one or more incorrect outputs. */
  get failed() {
    return this.rows.filter((r) => r.status === "failed");
  }
  /** Rows that could not be measured. Inspect each row's error. */
  get unavailable() {
    return this.rows.filter((r) => r.status === "unavailable");
  }
  /**
   * Any unavailable row makes the report `incomplete`, even when measured failures
   * exist too.
   */
  get status() {
    return !this.completed
      ? "incomplete"
      : this.failed.length
        ? "failed"
        : "passed";
  }
  /** Throw `UNAVAILABLE` or `MISMATCH` on the first row that did not pass. */
  assertPassed() {
    for (const [i, row] of this.rows.entries()) {
      if (!row.sample)
        throw new SDKError(
          "UNAVAILABLE",
          "第 " + (i + 1) + " 行未实测 (" + row.error + ")",
        );
      if (row.failedOutputs.length)
        throw new SDKError(
          "MISMATCH",
          "第 " + (i + 1) + " 行不符合预期 " + JSON.stringify(row.toJSON()),
        );
    }
  }
  /** Format run provenance, widths, targets and row results for serialization. */
  toJSON() {
    const {
      document,
      revision,
      dependencies,
      circuit,
      engine,
      widths,
      origin,
      dirty,
      completed,
      targets,
      passed,
      total,
    } = this;
    return {
      document,
      revision,
      dependencies,
      circuit,
      engine,
      widths,
      origin,
      dirty,
      completed,
      targets,
      passed,
      total,
      rows: this.rows.map((r) => r.toJSON()),
    };
  }
  /** Return the same plain report data as `toJSON()`. */
  toDict() {
    return this.toJSON();
  }
  /**
   * Compare this baseline to a later report by input combination. Check output-level
   * fixes and regressions even on rows that still fail.
   */
  compare(other: VectorReport) {
    return compare(
      this.rows,
      other.rows,
      (r) => key(r.inputs),
      (r) => key(r.expected),
      (a) => {
        if (
          [...Object.keys(a.inputs), ...Object.keys(a.expected)].some(
            (k) => this.widths[k] !== other.widths[k],
          )
        )
          return "WIDTH";
        if (this.dependencies !== other.dependencies) return "LIBRARIES";
        if (this.engine !== other.engine) return "ENGINE";
        return null;
      },
      (change) => {
        const { before, after, reason } = change;
        const old = new Set(before?.failedOutputs),
          next = new Set(after?.failedOutputs);
        return {
          ...change,
          inputs: (before ?? after)!.inputs,
          fixedOutputs: reason
            ? []
            : [...old].filter((k) => !next.has(k)).sort(),
          regressedOutputs: reason
            ? []
            : [...next].filter((k) => !old.has(k)).sort(),
        };
      },
    );
  }
}

/** Check independent input combinations from power-on, keeping unavailable rows. */
export class Vectors {
  readonly #rows: readonly Vector[];
  /**
   * Copy unique input combinations with matching input names. Each row needs at least
   * one distinct expected output.
   */
  constructor(rows: Iterable<Vector>) {
    const seen = new Set<string>(),
      cases: Vector[] = [];
    let names: string | undefined;
    for (const row of rows) {
      fields(row, ["inputs", "expected"]);
      const inputs = values(row.inputs),
        expected = values(row.expected);
      if (
        !Object.keys(expected).length ||
        Object.keys(expected).some((k) => Object.hasOwn(inputs, k))
      )
        throw new TypeError("请指定至少一个与输入不同的预期输出");
      const shape = JSON.stringify(Object.keys(inputs).sort());
      if (names !== undefined && shape !== names)
        throw new TypeError("每行应提供同一组输入");
      names = shape;
      const k = key(inputs);
      if (seen.has(k)) throw new TypeError("输入向量重复");
      seen.add(k);
      cases.push({ inputs, expected });
    }
    if (!cases.length) throw new RangeError("至少需要一组输入与预期");
    this.#rows = cases;
    Object.freeze(this);
  }
  /** Read a JSON array of input and expectation pairs. */
  static async load(path: string) {
    return new Vectors(await loadData(path));
  }
  /** Save the vectors as JSON, refusing to overwrite by default. */
  save(path: string, options?: SaveOptions) {
    return saveData(path, this.#rows, options);
  }
  /** Copy the requested input and expectation pairs in order. */
  toJSON() {
    return this.#rows.map((r) => ({
      inputs: { ...r.inputs },
      expected: { ...r.expected },
    }));
  }
  /** Return the same detached array as `toJSON()`. */
  toList() {
    return this.toJSON();
  }
  /**
   * Check each valid row from its own initial state. Supply every input pin by label.
   * Missing targets and invalid widths can leave individual rows unavailable. For a
   * continuous run, use `Sequence`.
   */
  async check(c: Circuit, { engine = "auto" }: RunOptions = {}) {
    const info = identity(c);
    const names = Object.keys(this.#rows[0].inputs);
    const outputs = new Set(this.#rows.flatMap((r) => Object.keys(r.expected)));
    const drives: Record<string, Component> = Object.create(null),
      observe: Record<string, Component> = Object.create(null);
    const widths: Record<string, number> = Object.create(null),
      duplicates = new Set<string>();
    for (const p of c.components) {
      if (p.kind !== "Pin" || p.origin !== "builtIn") continue;
      if (Object.hasOwn(widths, p.label)) {
        duplicates.add(p.label);
        continue;
      }
      const { output, width } = await pinInfo(p);
      widths[p.label] = width;
      if (!output) drives[p.label] = p;
      else if (outputs.has(p.label)) observe[p.label] = p;
    }
    const targets = Object.entries(observe)
      .filter(([k]) => !duplicates.has(k))
      .map(([pin, p]) => ({ pin, component: p.id, port: 0 }));
    function issue({ inputs, expected }: Vector) {
      if (
        names.length !== Object.keys(drives).length ||
        names.some((k) => !Object.hasOwn(drives, k))
      )
        return "INPUTS";
      for (const k of [...names, ...Object.keys(expected)].sort()) {
        if (duplicates.has(k)) return "AMBIGUOUS";
        const isOutput = Object.hasOwn(expected, k);
        if (isOutput && !Object.hasOwn(observe, k)) return "NOT_FOUND";
        if (!fits((isOutput ? expected : inputs)[k], widths[k])) return "WIDTH";
      }
      return null;
    }
    const rows = this.#rows.map((row) => new VectorRow(row, null, issue(row)));
    const ready = rows
      .map((row, i) => (row.error ? null : i))
      .filter((i) => i !== null);
    let actual: Engine | null = null;
    sameRevision(c, info);
    if (ready.length) {
      const sim = await c.simulate({
        drives,
        observe,
        engine,
        initial: rows[ready[0]].inputs,
      });
      try {
        actual = sim.engine;
        for (const [pos, i] of ready.entries()) {
          const row = rows[i],
            sample = pos
              ? await sim.reset({ initial: row.inputs })
              : sim.sample;
          rows[i] = new VectorRow(row, sample, null);
        }
      } finally {
        await sim.close();
      }
    }
    return new VectorReport(info, actual, widths, rows, targets);
  }
}
