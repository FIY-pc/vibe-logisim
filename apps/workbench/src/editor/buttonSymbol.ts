import {
  buttonBounds,
  buttonPin,
  type ButtonDefinition,
} from "../peripherals/button";
import type { SymbolEntry } from "./symbols";

// The key face is drawn in SVG. Keep its one-bit output in the wire scene.
export function buttonSymbol(d: ButtonDefinition): SymbolEntry {
  const bounds = buttonBounds(d);
  return {
    definition: null,
    error: "",
    picture: {
      fixed: true,
      bounds,
      ink: { ...bounds, width: bounds.width + buttonPin },
      ports: [{ x: 0, y: 0, index: 0, width: 1, direction: "output" }],
      ops: [],
    },
  };
}
