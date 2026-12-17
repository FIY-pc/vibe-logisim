import type { DisplayLayer, DisplayObject } from "./definition.ts";
import { replaceLayer } from "./layers.ts";

type Point = { x: number; y: number };

// The pointer can grab any part of the handle. Measure the change from that
// exact point about the resolved anchor, including the parent translation.
export function rotateLayer(
  layers: DisplayLayer[],
  layer: DisplayObject,
  pivot: Point,
  start: Point,
  end: Point,
  snap: boolean,
) {
  if (typeof layer.angle === "string") return layers;
  const ax = start.x - pivot.x,
    ay = start.y - pivot.y;
  const bx = end.x - pivot.x,
    by = end.y - pivot.y;
  if ((!ax && !ay) || (!bx && !by)) return layers;
  const delta =
    (Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180) / Math.PI;
  if (Math.abs(delta) < 0.5) return layers;
  const initial = layer.angle ?? 0;
  const step = snap ? 15 : 1;
  const angle = Math.round((initial + delta) / step) * step;
  return angle === initial ? layers : replaceLayer(layers, { ...layer, angle });
}
