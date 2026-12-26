import type { Bounds, Point } from "../shared/types";
import type { ScreenPlacement } from "../../../../sdk/typescript/index.ts";
export type { ScreenPlacement };
export type Corner = "nw" | "ne" | "sw" | "se";

const minExtent = 40;
const maxExtent = 65535;
// Even a maximum-size screen must be able to clear the connector on any side.
const maxOffset = 2 * maxExtent;
const clampOffset = (n: number) => Math.min(maxOffset, Math.max(-maxOffset, n));
const gap = 10;

export function validScreenId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(id);
}

export const invalidPlacement = `屏幕位置或大小无效。请使用 "screen": {"x": 70, "y": -160, "extent": 680}。x 和 y 是左上角相对第一脚的偏移量，范围为 -${maxOffset} 至 ${maxOffset}。extent 是屏幕长边，范围为 ${minExtent} 至 ${maxExtent}。三者均用电路坐标。`;

export function validPlacement(value: ScreenPlacement) {
  return (
    value != null &&
    Number.isFinite(value.x) &&
    Math.abs(value.x) <= maxOffset &&
    Number.isFinite(value.y) &&
    Math.abs(value.y) <= maxOffset &&
    Number.isFinite(value.extent) &&
    value.extent >= minExtent &&
    value.extent <= maxExtent
  );
}

// Keep the connector accessible, including when a new label makes it wider.
// The rest of the circuit is available for positioning the screen.
export function clearDock(screen: Bounds, dock: Bounds | null): Bounds {
  if (!dock) return screen;
  const { x, y, width, height } = screen;
  const right = dock.x + dock.width + gap - x;
  const left = x + width - dock.x + gap;
  const above = y + height - dock.y + gap;
  const below = dock.y + dock.height + gap - y;
  const shift = Math.min(left, right, above, below);
  if (shift <= 0) return screen;
  if (shift === right) return { ...screen, x: x + right };
  if (shift === left) return { ...screen, x: x - left };
  return { ...screen, y: y + (shift === above ? -above : below) };
}

export function screenLayout(
  [w, h]: [number, number],
  labels: { width: number }[],
  placement?: ScreenPlacement,
) {
  const dock = labels.length
    ? {
        x: 0,
        y: -10,
        width: Math.max(26, ...labels.map((l) => l.width + 15)),
        height: labels.length * 20,
      }
    : null;
  // Preserve room for the existing wiring and start inside the native symbol.
  const initialX = dock ? Math.ceil((dock.width + gap) / 10) * 10 : 0;
  const scale = Math.min(
    (220 - initialX) / w,
    Math.max(120, Math.min(180, labels.length * 20)) / h,
  );
  const extent = placement?.extent ?? scale * Math.max(w, h);
  const width = w >= h ? extent : (extent * w) / h;
  const height = h >= w ? extent : (extent * h) / w;
  const screen = clearDock(
    {
      x: placement?.x ?? initialX,
      y:
        placement?.y ??
        Math.round((Math.max(0, labels.length - 1) * 20 - height) / 2),
      width,
      height,
    },
    dock,
  );
  const { x, y } = screen;
  const top = dock ? Math.min(dock.y, y) : y;
  const left = dock ? Math.min(dock.x, x) : x;
  const bounds = dock
    ? {
        x: left,
        y: top,
        width: Math.max(x + width, dock.x + dock.width) - left,
        height: Math.max(y + height, dock.y + dock.height) - top,
      }
    : screen;
  return { dock, screen, bounds };
}

export function adjustScreen(
  box: Bounds,
  dock: Bounds | null,
  delta: Point,
  corner?: Corner,
): ScreenPlacement | undefined {
  if (!delta.x && !delta.y) return;
  const { x, y, width, height } = box;
  const extent = Math.max(width, height);
  if (!corner) {
    const moved = clearDock(
      { ...box, x: clampOffset(x + delta.x), y: clampOffset(y + delta.y) },
      dock,
    );
    if (moved.x === x && moved.y === y) return;
    return { x: moved.x, y: moved.y, extent };
  }

  // Project onto the aspect-ratio diagonal. The opposite corner stays still.
  const west = corner.endsWith("w");
  const north = corner.startsWith("n");
  const dw = west ? -delta.x : delta.x;
  const dh = north ? -delta.y : delta.y;
  const scale =
    1 + (dw * width + dh * height) / (width * width + height * height);
  // A moving edge can reach either offset limit, even when shrinking.
  let lower = minExtent;
  let upper = maxExtent;
  const bound = (start: number, length: number) => {
    lower = Math.max(lower, extent * (1 + (start - maxOffset) / length));
    upper = Math.min(upper, extent * (1 + (start + maxOffset) / length));
  };
  if (west) bound(x, width);
  if (north) bound(y, height);
  const desired = Math.max(lower, Math.min(upper, Math.round(extent * scale)));
  // Growth stops when both axes would overlap the connector. An edge
  // moving away from an already clear axis cannot reach the connector.
  let next = desired;
  if (dock && desired > extent) {
    const room = (
      start: number,
      length: number,
      reverse: boolean,
      low: number,
      high: number,
    ) => {
      const before = low - gap - start - length;
      const after = start - high - gap;
      if ((reverse ? before : after) >= 0) return Infinity;
      return (reverse ? after : before) / length;
    };
    const horizontal = room(x, width, west, dock.x, dock.x + dock.width);
    const vertical = room(y, height, north, dock.y, dock.y + dock.height);
    next = Math.min(desired, extent * (1 + Math.max(0, horizontal, vertical)));
  }
  if (Math.abs(next - extent) < 1e-6) return;
  return {
    x: west ? clampOffset(x + width * (1 - next / extent)) : x,
    y: north ? clampOffset(y + height * (1 - next / extent)) : y,
    extent: next,
  };
}
