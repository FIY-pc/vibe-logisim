import { isPicture } from "./picture";
import type { Component, Point } from "../shared/types";
import { images } from "./profile";
import { canPress } from "./parts";

// The horizontal axis is relative to the available width. One hundred
// units spans the full track. Vertical positions are CSS pixels.
export interface Axis {
  signal: string;
  offset: number;
  step: number;
}
export interface Picture {
  image: string;
  background?: string;
  x: Axis;
  y: Axis;
  size: number;
  below: boolean;
}
export interface Layout {
  hidden?: string[];
  widths?: Record<string, number>;
  /** Legacy view-only artwork is preserved until the owner moves it. */
  picture?: Picture;
  positions: Record<string, Point>;
}

export const itemWidth = (p: Component, layout?: Layout) =>
  p.attributes.vibeMouse
    ? 100
    : isPicture(p)
      ? (layout?.widths?.[p.id] ?? 100)
      : 48;
export const itemHeight = (p: Component, layout?: Layout) =>
  p.attributes.vibeMouse
    ? 218
    : isPicture(p)
      ? Math.round(itemWidth(p, layout) * 1.8 + 46)
      : 94;
export function arrange(parts: Component[], previous?: Layout): Layout {
  const positions: Layout["positions"] = {};
  const items = parts
    .slice()
    .sort(
      (a, b) =>
        Number(isPicture(b)) - Number(isPicture(a)) ||
        Number(canPress(a)) - Number(canPress(b)) ||
        a.location.y - b.location.y ||
        a.location.x - b.location.x,
    );
  const placed: { left: number; right: number; top: number; bottom: number }[] =
    [];
  for (const p of [
    ...items.filter((p) => previous?.positions[p.id]),
    ...items.filter((p) => !previous?.positions[p.id]),
  ]) {
    const width = itemWidth(p, previous),
      height = itemHeight(p, previous);
    const rect = ({ x, y }: Point) => {
      const left = (x * (100 - width)) / 100;
      return { left, top: y, right: left + width, bottom: y + height };
    };
    let at = previous?.positions[p.id];
    if (!at) {
      const candidates = [0, ...placed.map((b) => b.bottom + 10)].sort(
        (a, b) => a - b,
      );
      for (const y of candidates) {
        for (const x of width > 48 ? [0] : [0, 100]) {
          const b = rect({ x, y });
          if (
            !placed.some(
              (a) =>
                b.left < a.right + 2 &&
                a.left < b.right + 2 &&
                b.top < a.bottom + 8 &&
                a.top < b.bottom + 8,
            )
          ) {
            at = { x, y };
            break;
          }
        }
        if (at) break;
      }
    }
    positions[p.id] = at ?? { x: 0, y: 0 };
    placed.push(rect(positions[p.id]));
  }
  return { ...previous, positions };
}

export function movedLayout(layout: Layout, ids: Map<string, string>): Layout {
  return {
    ...layout,
    hidden: layout.hidden?.map((id) => ids.get(id) ?? id),
    widths:
      layout.widths &&
      Object.fromEntries(
        Object.entries(layout.widths).map(([id, w]) => [ids.get(id) ?? id, w]),
      ),
    picture: layout.picture && {
      ...layout.picture,
      x: {
        ...layout.picture.x,
        signal: ids.get(layout.picture.x.signal) ?? layout.picture.x.signal,
      },
      y: {
        ...layout.picture.y,
        signal: ids.get(layout.picture.y.signal) ?? layout.picture.y.signal,
      },
    },
    positions: Object.fromEntries(
      Object.entries(layout.positions).map(([id, p]) => [ids.get(id) ?? id, p]),
    ),
  };
}

export function numberText(c: Component, bits?: string | null) {
  if (!bits || !/^[01]+$/.test(bits)) return "—";
  const radix = c.name === "Hex Digit Display" ? "16" : c.attributes.radix;
  const n = BigInt("0b" + bits);
  if (radix === "10signed") return BigInt.asIntN(bits.length, n).toString();
  if (radix === "2" || (!radix && c.name === "Probe")) return bits;
  return n.toString(radix === "16" ? 16 : radix === "8" ? 8 : 10).toUpperCase();
}

// Only the data the view actually consumes may travel with a project.
export function cleanLayout(raw: Layout, ids: string[]): Layout {
  const positions: Record<string, Point> = {};
  const valid = (n: number, min: number, max: number) =>
    Number.isInteger(n) && n >= min && n <= max;
  for (const [id, { x, y }] of Object.entries(raw.positions)) {
    if (!ids.includes(id)) continue;
    if (!valid(x, 0, 100) || !valid(y, 0, 4096))
      throw Error("作品布局超出范围。");
    positions[id] = { x, y };
  }
  const display: Layout = { positions };
  if (raw.hidden?.length)
    display.hidden = [...new Set(raw.hidden.filter((id) => ids.includes(id)))];
  if (raw.widths) {
    const widths: Record<string, number> = {};
    for (const [id, n] of Object.entries(raw.widths)) {
      if (!ids.includes(id)) continue;
      if (!valid(n, 48, 100)) throw Error("作品显示比例无效。");
      widths[id] = n;
    }
    if (Object.keys(widths).length) display.widths = widths;
  }
  const picture = raw.picture;
  if (!picture) return display;
  const axis = ({ signal, offset, step }: Axis) => {
    if (
      typeof signal !== "string" ||
      (signal && !ids.includes(signal)) ||
      !valid(offset, -4096, 4096) ||
      !valid(step, -320, 320)
    )
      throw Error("请重新选择图片的坐标信号。");
    return { signal, offset, step };
  };
  const { image, background, x, y, size, below } = picture;
  if (
    !images({
      0: image,
      ...(background !== undefined ? { 1: background } : {}),
    }) ||
    !valid(size, 4, 96) ||
    typeof below !== "boolean"
  )
    throw Error("图片无效。");
  return {
    ...display,
    picture: {
      image,
      ...(background ? { background } : {}),
      x: axis(x),
      y: axis(y),
      size,
      below,
    },
  };
}
