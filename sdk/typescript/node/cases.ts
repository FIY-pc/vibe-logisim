import type { Drawing } from "./documents.ts";
import {
  fields,
  label,
  loadData,
  saveData,
  type RunOptions,
  type SaveOptions,
} from "./measurements.ts";
import { Sequence, type Plan } from "./sequence.ts";
import { TimingReport } from "./timing.ts";
import { VectorReport, Vectors } from "./vectors.ts";

/** A named, portable requirement, independent of the original circuit version. */
export class CircuitTest {
  readonly circuit: string;
  readonly cases: Sequence | Vectors;
  /**
   * Bind cases to a circuit name. Timing cases must have at least one expectation per
   * observed target.
   */
  constructor(circuit: string, cases: Sequence | Vectors) {
    this.circuit = label(circuit);
    if (cases instanceof Sequence) {
      if (cases.toJSON().watches.some((w) => !w.expected?.length))
        throw new TypeError("请为每个采样端口指定预期值");
    } else if (!(cases instanceof Vectors))
      throw new TypeError("请提供 Vectors 或 Sequence");
    this.cases = cases;
    Object.freeze(this);
  }
  /** Read the named test and its sequence or vector data from JSON. */
  static async load(path: string) {
    const data = await loadData(path);
    fields(data, ["circuit", "cases"]);
    return new CircuitTest(
      data.circuit,
      Array.isArray(data.cases)
        ? new Vectors(data.cases)
        : new Sequence(data.cases),
    );
  }
  /**
   * Extract the first measured failure as a reusable test. A timing case keeps the
   * input prefix through the failing step. Use `TimingCheck.failure()` to capture the
   * exact original reading for replay.
   */
  static fromFailure(report: TimingReport | VectorReport) {
    if (!report.failed.length) throw new RangeError("没有可复现的失败项");
    if (report instanceof VectorReport) {
      const { inputs, expected } = report.failed[0];
      return new CircuitTest(
        report.circuit,
        new Vectors([{ inputs, expected }]),
      );
    }
    const { tick, target, expected } = report.failed[0];
    const stimulus = report.record!.sequence.toJSON();
    const plan: Plan = {
      ticks: tick,
      inputs: stimulus.inputs ?? {},
      events: (stimulus.events ?? []).filter((e) => e.tick <= tick),
      watches: [{ ...target, expected: [{ tick, value: expected }] }],
    };
    return new CircuitTest(report.circuit, new Sequence(plan));
  }
  /** Copy the circuit name and requested checks without measured values. */
  toJSON() {
    return { circuit: this.circuit, cases: this.cases.toJSON() };
  }
  /** Return the same portable test data as `toJSON()`. */
  toDict() {
    return this.toJSON();
  }
  /** Write a named JSON test, refusing to overwrite by default. */
  save(path: string, options?: SaveOptions) {
    return saveData(path, this, options);
  }
  /**
   * Resolve the circuit in this drawing and rerun the saved checks on its current
   * revision.
   */
  async check(doc: Drawing, options?: RunOptions) {
    return this.cases.check(doc.circuit(this.circuit), options);
  }
}
