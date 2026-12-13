import type { Circuit, Document } from "../shared/types";
import { libraryDescriptor } from "./componentLabels";

// Pin identity stays tied to this revision, even when simulation and
// synthesis list the same pins in a different order.
export function suggestedPinNames(doc: Document, circuit: Circuit) {
  const pins = circuit.components.filter(
    (part) =>
      part.name === "Pin" &&
      libraryDescriptor(doc, part.library) === "#Wiring" &&
      !part.attributes.label?.trim(),
  );
  if (!pins.length) return undefined;

  // Reserve even visually similar labels. In particular a new tunnel
  // must never accidentally connect to an existing signal.
  const taken = new Set(
    circuit.components.map((part) =>
      part.attributes.label
        ?.replace(/\p{Default_Ignorable_Code_Point}/gu, "")
        .trim(),
    ),
  );
  pins.sort(
    (a, b) => a.location.y - b.location.y || a.location.x - b.location.x,
  );
  const inputs = "ABCDEFGHIJKLMNOPQRSTUVWX";
  let input = 0,
    output = 0;
  function next(isOutput: boolean) {
    for (;;) {
      const index = isOutput ? output++ : input++;
      const pool = isOutput ? "Y" : inputs;
      const suffix = Math.floor(index / pool.length) + 1;
      const name = pool[index % pool.length] + (suffix === 1 ? "" : suffix);
      if (!taken.has(name)) {
        taken.add(name);
        return name;
      }
    }
  }
  return Object.fromEntries(
    pins.map((pin) => [pin.id, next(pin.attributes.output === "true")]),
  ) as Record<string, string>;
}
