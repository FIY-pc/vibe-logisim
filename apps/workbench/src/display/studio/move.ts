import type { DisplayLayer, Scalar } from "./definition.ts";

// Only fold offsets we can prove wrap the entire expression. In particular,
// never change the trailing literal of the last branch of a conditional.
export function offset(value: Scalar, delta: number): Scalar {
  if (!delta) return value;
  if (typeof value === "number") return value + delta;
  const match = /^\(([\s\S]+)\) ([+-]) (\d+(?:\.\d+)?)$/.exec(value);
  if (match) {
    let depth = 0;
    const wrapped = [...match[1]].every((c) => {
      if (c === "(") depth++;
      if (c === ")") depth--;
      return depth >= 0;
    });
    if (wrapped && depth === 0) {
      value = match[1];
      delta += Number(match[2] + match[3]);
    }
  }
  if (!delta) return value;
  return "(" + value + ") " + (delta < 0 ? "-" : "+") + " " + Math.abs(delta);
}
export function move(
  layer: DisplayLayer,
  dx: number,
  dy: number,
  all = false,
): DisplayLayer {
  const x = all || typeof layer.x === "number" ? offset(layer.x, dx) : layer.x;
  const y = all || typeof layer.y === "number" ? offset(layer.y, dy) : layer.y;
  return x === layer.x && y === layer.y ? layer : { ...layer, x, y };
}
export function cursor(layer: DisplayLayer) {
  return typeof layer.x === "number"
    ? typeof layer.y === "number"
      ? "move"
      : "ew-resize"
    : typeof layer.y === "number"
      ? "ns-resize"
      : "pointer";
}
