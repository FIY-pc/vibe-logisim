import { displayCarrierOffset, isDisplay } from "../display/device";
import { buttonData } from "../peripherals/button";
import type { EditResult } from "../../../../sdk/typescript/index.ts";
import type { Circuit, Document, Edit, Point } from "../shared/types";
import type { Symbols } from "./symbols";
import type { PlacementTemplate } from "./usePlacement";

// Only a local drawing gesture can introduce a warning. Checking the whole
// drawing on open, undo or a fresh simulation would warn about unrelated work.
const drawings = new WeakMap<Circuit, EditResult["selection"]>();

function changesGeometry(edit: Edit): boolean {
  if (edit.kind === "batch") return edit.edits.some(changesGeometry);
  if (edit.kind === "attributes") return "facing" in edit.values;
  return (
    edit.kind === "move" ||
    edit.kind === "wire" ||
    edit.kind === "place" ||
    edit.kind === "placeBuiltin"
  );
}

export function recordDrawing(result: EditResult, edit: Edit) {
  if (result.noop || !changesGeometry(edit)) return;
  const { components, wires } = result.selection;
  if (!components.length && !wires.length) return;
  const sheet = result.change.circuits.find((c) => c.name === result.circuit);
  if (sheet) drawings.set(sheet, result.selection);
}

const negative = (p: Point) => p.x < 0 || p.y < 0;
const crosses = (p: Point, offset?: Point) =>
  negative(p) || (!!offset && (p.x + offset.x < 0 || p.y + offset.y < 0));

// Stock Logisim draws a 20 x 20 east-facing Button at its right terminal.
// The wider keycap and the display's detached screen exist only in this editor.
const stockButton = { x: -20, y: -10 };

export function negativeDrop(at: Point, template: PlacementTemplate | null) {
  if (template?.button) return crosses(at, stockButton);
  if (template?.display) return crosses(at, displayCarrierOffset);
  const b = template?.children.find((n) => n.tag === "bounds")?.attributes;
  return crosses(at, b && { x: Number(b.x), y: Number(b.y) });
}

export function outsideOriginalCanvas(
  doc: Document,
  circuit: Circuit,
  symbols: Symbols,
) {
  const selection = drawings.get(circuit);
  if (!selection) return false;
  const wires = new Set(selection.wires);
  if (
    wires.size &&
    circuit.wires.some(
      (w) => wires.has(w.id) && (negative(w.from) || negative(w.to)),
    )
  )
    return true;
  const parts = new Set(selection.components);
  return (
    parts.size > 0 &&
    circuit.components.some((c) => {
      if (!parts.has(c.id)) return false;
      const offset = isDisplay(c)
        ? displayCarrierOffset
        : buttonData(doc, c)
          ? stockButton
          : symbols.get(c)?.picture?.bounds;
      return crosses(c.location, offset);
    })
  );
}
