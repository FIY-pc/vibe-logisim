import { uniqueParts } from "../peripherals/parts";
import type { Peripheral } from "../generated/Peripheral";
import type { RunInfo } from "../generated/RunInfo";
import type { LiveComponent } from "../generated/LiveComponent";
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
export function rootStimuli(doc: Document, run: RunInfo) {
  const known = pins(doc, run.rootCircuit);
  const values = new Map<string, string>();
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
