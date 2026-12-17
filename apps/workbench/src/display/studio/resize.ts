import type { DisplayLayer, ImageLayer, ShapeLayer } from "./definition.ts";
import { replaceLayer } from "./layers.ts";

export type Box = ImageLayer | ShapeLayer;
export const canFrame = (l?: DisplayLayer): l is Box =>
  l?.kind === "image" || l?.kind === "rect" || l?.kind === "ellipse";

export type Side = -1 | 0 | 1;
export type Handle = { x: Side; y: Side };
export const handles = {
  nw: { x: -1, y: -1 },
  n: { x: 0, y: -1 },
  ne: { x: 1, y: -1 },
  e: { x: 1, y: 0 },
  se: { x: 1, y: 1 },
  s: { x: 0, y: 1 },
  sw: { x: -1, y: 1 },
  w: { x: -1, y: 0 },
} as const;

export function resizeBox(layer: Box, angle: number) {
  const cos = Math.cos((angle * Math.PI) / 180);
  const sin = Math.sin((angle * Math.PI) / 180);
  const ax = layer.anchor === "left" ? 0 : layer.anchor === "right" ? 1 : 0.5;
  const ay = layer.anchor === "top" ? 0 : layer.anchor === "bottom" ? 1 : 0.5;
  // Moving a local edge on a rotated object can change both coordinates.
  // If that would edit a formula, keep the anchor on that axis instead.
  function pinned(x: number, y: number) {
    return (
      typeof layer.angle === "string" ||
      (typeof layer.x === "string" && Math.abs(x) > 1e-9) ||
      (typeof layer.y === "string" && Math.abs(y) > 1e-9)
    );
  }
  const pinX = pinned(cos, sin),
    pinY = pinned(-sin, cos);
  function leverage(side: Side, anchor: number, pin: boolean) {
    if (!side) return 0;
    return pin ? (side + 1) / 2 - anchor : side;
  }
  function enabled({ x, y }: Handle) {
    return (
      (!x ||
        (typeof layer.width === "number" && leverage(x, ax, pinX) !== 0)) &&
      (!y || (typeof layer.height === "number" && leverage(y, ay, pinY) !== 0))
    );
  }

  function drag(
    layers: DisplayLayer[],
    handle: Handle,
    dx: number,
    dy: number,
    shift: boolean,
  ) {
    if (!enabled(handle) || (!dx && !dy)) return layers;
    const u = leverage(handle.x, ax, pinX);
    const v = leverage(handle.y, ay, pinY);
    const localX = dx * cos + dy * sin;
    const localY = -dx * sin + dy * cos;
    const { width: w, height: h } = layer;
    let dw = u ? Math.round(localX / u) : 0;
    let dh = v ? Math.round(localY / v) : 0;
    if (
      u &&
      v &&
      (layer.kind === "image") !== shift &&
      typeof w === "number" &&
      typeof h === "number" &&
      w > 0 &&
      h > 0
    ) {
      // Project onto the diagonal traced by this handle, allowing for
      // unequal travel when one coordinate is driven by a signal.
      const minimum = Math.min(0, 1 / Math.min(w, h) - 1);
      const scale = Math.max(
        minimum,
        (localX * u * w + localY * v * h) / ((u * w) ** 2 + (v * h) ** 2),
      );
      dw = Math.round(scale * w);
      dh = Math.round(scale * h);
    }
    if (typeof w === "number" && dw) dw = Math.max(1 - w, dw);
    if (typeof h === "number" && dh) dh = Math.max(1 - h, dh);
    if (!dw && !dh) return layers;

    // Translate the local anchor to keep the opposite edge stationary.
    const tx = pinX ? 0 : dw * (ax - (1 - handle.x) / 2);
    const ty = pinY ? 0 : dh * (ay - (1 - handle.y) / 2);
    const rounded = (n: number) => Math.round(n * 1e6) / 1e6;
    return replaceLayer(layers, {
      ...layer,
      x:
        typeof layer.x === "number"
          ? layer.x + rounded(tx * cos - ty * sin)
          : layer.x,
      y:
        typeof layer.y === "number"
          ? layer.y + rounded(tx * sin + ty * cos)
          : layer.y,
      width: typeof w === "number" ? w + dw : w,
      height: typeof h === "number" ? h + dh : h,
    });
  }
  return { ax, ay, enabled, drag };
}
