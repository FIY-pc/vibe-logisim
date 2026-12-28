import { uniqueParts } from "../peripherals/parts";
import type {
  Peripheral,
  RunInfo,
  SimulationRequest,
  MirrorFrame,
  LiveComponent,
} from "../../../../sdk/typescript/index.ts";
import { rootOf, simulationPath } from "../editor/circuitPages";
import type { CircuitPath } from "../editor/circuitPath";
import type { Document } from "../shared/types";
import { libraryDescriptor } from "../editor/componentLabels";

// An id is a location, not a permanent identity. Intersect the original
// definition with every edit, including removals during the debounce window.
function pins(doc: Document, root: string) {
  const result = new Map<string, string>();
  const circuit = doc.circuits.find((item) => item.name === root);
  for (const part of uniqueParts(
    circuit?.components.filter((p) => p.name === "Pin") ?? [],
  )) {
    const a = part.attributes;
    if (
      part.name === "Pin" &&
      a.output !== "true" &&
      libraryDescriptor(doc, part.library) === "#Wiring"
    )
      result.set(
        part.id,
        JSON.stringify([a.label ?? "", a.width ?? "1", a.tristate, a.pull]),
      );
  }
  return result;
}

/** Only values actually shown for this root survive an edit. A child can
 * have identical ids, but its input pins are driven by the parent. */
export function rootStimuli(
  doc: Document,
  run: Pick<RunInfo, "rootCircuit">,
  restored: Record<string, string> = {},
) {
  const known = pins(doc, run.rootCircuit);
  const values = new Map(
    Object.entries(restored).filter(([key]) => known.has(key)),
  );
  return {
    // An authorized live controller owns this input for the run. Never
    // replay a held gesture as an ordinary switch after a structural edit.
    transient(id: string) {
      known.delete(id);
      values.delete(id);
    },
    retain(next: Document) {
      if (!known.size) return;
      const current = pins(next, run.rootCircuit);
      for (const [id, identity] of known) {
        if (current.get(id) !== identity) {
          known.delete(id);
          values.delete(id);
        }
      }
    },
    clear: () => values.clear(),
    record(components: Record<string, LiveComponent>, full: boolean) {
      if (full) values.clear();
      for (const id of known.keys()) {
        if (!components[id]) continue;
        const { control, input } = components[id];
        if (control === "input" && input && /^[01x]+$/.test(input))
          values.set(id, input);
        else values.delete(id);
      }
    },
    // The panel always reports the root, including while viewing a child.
    // Unbound pins retain their last known root value. Never replay an
    // unconfirmed switch or a child component with the same location id.
    recordRootPins(pins: Peripheral["pins"]) {
      for (const [id, { input, bits }] of Object.entries(pins)) {
        if (!known.has(id) || !input) continue;
        if (bits && /^[01x]+$/.test(bits)) values.set(id, bits);
        else values.delete(id);
      }
    },
    snapshot: () => Object.fromEntries(values),
  };
}

type RestoredInputs = Pick<
  Extract<SimulationRequest, { op: "simulationRefresh" }>,
  "pins" | "independent"
>;

// Only a frame from a successfully joined root can make it a participant
// in the next refresh. Neither an unrelated sheet nor a refused pane can
// cause a fallback. Hidden roots are not restored after a structural edit.
export function visibleStimuli(
  source: Document,
  run: Pick<RunInfo, "rootCircuit">,
  restored?: RestoredInputs,
) {
  // A successful refresh already installed these switches. While a pane
  // shows a child or a different root, its frames cannot report them.
  const main = rootStimuli(source, run, restored?.pins);
  const roots = new Map([[run.rootCircuit, main]]);
  const removed = new Set<string>();
  for (const { circuit, pins } of restored?.independent ?? [])
    roots.set(circuit, rootStimuli(source, { rootCircuit: circuit }, pins));
  const record = (
    frame: Pick<
      MirrorFrame,
      "instancePath" | "circuit" | "components" | "full" | "rootCircuit"
    >,
  ) => {
    const root = frame.rootCircuit ?? run.rootCircuit;
    if (removed.has(root)) return;
    let inputs = roots.get(root);
    if (!inputs) {
      inputs = rootStimuli(source, { rootCircuit: root });
      roots.set(root, inputs);
    }
    if (!frame.instancePath.length && frame.circuit === root)
      inputs.record(frame.components, frame.full);
  };
  return {
    transient: main.transient,
    clear() {
      for (const inputs of roots.values()) inputs.clear();
    },
    retain(next: Document) {
      source = next;
      for (const [name, inputs] of roots) {
        inputs.retain(next);
        if (!next.circuits.some((c) => c.name === name)) {
          roots.delete(name);
          removed.add(name);
        }
      }
    },
    record,
    recordRootPins: main.recordRootPins,
    restore(doc: Document, focus: CircuitPath, second?: CircuitPath) {
      const independent = [];
      const seen = new Set([run.rootCircuit]);
      for (const [mirror, path] of [
        [false, focus],
        [true, second],
      ] as const) {
        const resolved = path && simulationPath(doc, run.rootCircuit, path);
        if (!resolved) continue;
        const circuit = rootOf(resolved);
        const inputs = roots.get(circuit);
        if (
          !inputs ||
          seen.has(circuit) ||
          !doc.circuits.some((c) => c.name === circuit)
        )
          continue;
        seen.add(circuit);
        independent.push({ circuit, mirror, pins: inputs.snapshot() });
      }
      return {
        pins: main.snapshot(),
        ...(independent.length ? { independent } : {}),
      };
    },
  };
}
