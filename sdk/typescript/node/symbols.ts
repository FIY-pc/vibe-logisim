import {
  type Circuit,
  Component,
  Port,
  type Position,
  point,
} from "./drawing.ts";
import type { Point } from "../index.ts";
import { SDKError } from "./pipe.ts";

type Shape = {
  tag: string;
  text?: string;
  [key: string]: string | number | undefined;
};
type Placement = readonly [string | Component | Port, Position];
/** Geometry of a shared subcircuit symbol as seen by parent circuits. */
export type SymbolOptions = {
  /**
   * Map each pin label to a symbol position or supply pairs of pin objects and
   * positions.
   */
  ports: Readonly<Record<string, Position>> | Iterable<Placement>;
  /** Native shape attributes. Use `tag: "text"` for text labels. */
  shapes: readonly Shape[];
  /**
   * Symbol attachment point in the same coordinate space as its ports, default `[0,
   * 0]`.
   */
  anchor?: Position;
};
interface Outline {
  default: boolean;
  anchor: Point & { width: number; height: number; facing?: string };
  ports: (Point & { internalX: number; internalY: number })[];
  shapes: { tag: string; attrs: Record<string, string>; text?: string }[];
}
export async function symbol(c: Circuit) {
  c.check();
  void c.owner.libraries;
  const v = c.version;
  const data = await c.owner.request<Outline>("symbol", { circuit: c.name });
  if (c.version !== v) throw new SDKError("STALE_REVISION", "封装已改变");
  const a = data.anchor;
  return {
    default: data.default,
    anchor: {
      x: Number(a.x) + Math.floor(Number(a.width) / 2),
      y: Number(a.y) + Math.floor(Number(a.height) / 2),
    },
    facing: a.facing ?? "east",
    ports: data.ports.map(
      (p) =>
        [
          c.one("Pin", { at: [p.internalX, p.internalY] }),
          { x: p.x, y: p.y },
        ] as const,
    ),
    shapes: data.shapes.map((s) => ({
      ...s.attrs,
      tag: s.tag,
      ...(s.tag === "text" ? { text: s.text ?? "" } : {}),
    })),
  };
}

export async function setSymbol(
  c: Circuit,
  { ports, shapes, anchor = [0, 0] }: SymbolOptions,
) {
  c.assertDefinition();
  const positions: Record<string, Point> = {};
  const places: Iterable<Placement> =
    Symbol.iterator in ports ? ports : Object.entries(ports);
  for (const [item, at] of places) {
    const target = typeof item === "string" ? c.pin(item) : item;
    c.require(target);
    const pin = target instanceof Port ? target.component : target;
    if (
      !(pin instanceof Component) ||
      pin.kind !== "Pin" ||
      pin.library === null ||
      c.owner.libraries[pin.library] !== "#Wiring"
    )
      throw new SDKError("REFERENCE", "请选择内建引脚");
    const { x, y } = pin.location,
      key = x + "," + y;
    if (Object.hasOwn(positions, key))
      throw new TypeError("同一引脚只能出现一次");
    positions[key] = point(at);
  }
  const items = shapes.map(({ tag, text = "", ...rest }, i) => {
    if (
      typeof tag !== "string" ||
      typeof text !== "string" ||
      (text && tag !== "text")
    )
      throw new TypeError("请提供图形类型，并使用 text 图形绘制文字");
    return {
      id: "shape-" + i,
      tag,
      editable: true,
      text,
      attrs: Object.fromEntries(
        Object.entries(rest).map(([k, v]) => [k, String(v)]),
      ),
    };
  });
  await c.owner.change("setSymbol", {
    circuit: c.name,
    symbol: { ports: positions, anchor: point(anchor), shapes: items },
  });
}
