import { compileText } from "./text.ts";
import { compile, type Scalar, UnavailableInput } from "./formula.ts";
import {
  reason,
  type DisplayDefinition,
  type DisplayObject,
  type DisplayValues,
  type Paint,
  type GroupLayer,
  type ShapeLayer,
} from "./definition.ts";

export type DisplayItem = {
  layer: DisplayObject;
  group?: GroupLayer;
  asset?: string;
  imageNumber?: number;
  paint?: string;
  x?: number;
  y?: number;
  width: number;
  height: number;
  text?: string;
  textSize?: number;
  textColor?: string;
  angle: number;
  opacity: number;
  thickness: number;
  radius: number;
  issue?: string;
  waiting?: boolean;
  hidden?: boolean;
};

export function shapeTextSize(
  width: number,
  height: number,
  line = width <= 0 || height <= 0,
  text = "",
) {
  // A line's height is a displacement. Small changes in slope should not
  // collapse its label into a single pixel.
  const span = line ? Math.hypot(width, height) : width;
  const size = line ? span / 5 : Math.min(width / 3, height / 2);
  // Keep the same estimate in the editor, the circuit and headless frames.
  // Leave room at the edges of ellipses, including for long decimal values.
  let em = 0;
  for (const char of text) em += /[0-9 ]/.test(char) ? 0.65 : 1;
  const limit = em ? Math.floor((span * 0.8) / em) : Infinity;
  return Math.max(1, Math.min(Math.round(size), limit));
}

export function shapeTextColor(fill?: string) {
  if (!fill?.startsWith("#")) return "#000000";
  const linear = (start: number) => {
    const c = parseInt(fill.slice(start, start + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  // Pick whichever of black and white has higher contrast at this luminance.
  const light = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  return light > 0.179 ? "#000000" : "#ffffff";
}

function paint(value: Paint, read: (v: Scalar) => number) {
  return typeof value === "string"
    ? value
    : read(value.when)
      ? value.yes
      : value.no;
}

export function applyShapeText(
  layer: ShapeLayer,
  item: DisplayItem,
  d: DisplayDefinition,
  values: DisplayValues,
  fail?: (e: unknown) => void,
) {
  if (!layer.content) return;
  const { width, height } = item;
  if (layer.kind === "line" ? !width && !height : !width || !height) return;
  const text = compileText(layer.content, d.inputs).render(values, fail);
  if (!text) return;
  const read = (v: Scalar) => compile(v, d.inputs).evaluate(values);
  try {
    const size =
      layer.size === undefined
        ? shapeTextSize(width, height, layer.kind === "line", text)
        : read(layer.size);
    if (size < 0) throw new Error("字号不能为负数");
    const color =
      layer.color ??
      shapeTextColor(layer.kind === "line" ? undefined : item.paint);
    item.textColor = paint(color, read);
    item.textSize = size;
    item.text = text;
  } catch (error) {
    // An unavailable label style should not erase the underlying shape.
    fail?.(error);
  }
}

export function displayFrame(
  d: DisplayDefinition,
  values: DisplayValues = {},
): DisplayItem[] {
  function number(value: Scalar) {
    return typeof value === "number"
      ? value
      : compile(value, d.inputs).evaluate(values);
  }
  function item(layer: DisplayObject, group?: GroupLayer) {
    const out: DisplayItem = {
      layer,
      group,
      width: 0,
      height: 0,
      angle: 0,
      opacity: 1,
      thickness: 1,
      radius: 0,
    };
    const fail = (e: unknown) => {
      if (out.issue && !out.waiting) return;
      out.issue = reason(e);
      out.waiting = e instanceof UnavailableInput;
    };
    try {
      if (
        (group?.visible !== undefined && !number(group.visible)) ||
        (layer.visible !== undefined && !number(layer.visible))
      ) {
        out.hidden = true;
        return out;
      }
      try {
        out.x = number(layer.x) + number(group?.x ?? 0);
      } catch (e) {
        fail(e);
      }
      try {
        out.y = number(layer.y) + number(group?.y ?? 0);
      } catch (e) {
        fail(e);
      }
      out.angle = number(layer.angle ?? 0);
      out.opacity = number(layer.opacity ?? 1);
      if (layer.kind === "text") {
        out.height = number(layer.size);
        out.paint = paint(layer.color, number);
        out.text = compileText(layer.content, d.inputs).render(values, fail);
      } else {
        out.width = number(layer.width);
        out.height = number(layer.height);
        if (layer.kind === "image") {
          if (typeof layer.source === "string") out.asset = layer.source;
          else {
            const { frames, index } = layer.source;
            const key = number(index);
            out.imageNumber = key;
            if (!Object.hasOwn(frames, key))
              fail("图号 " + key + " 没有对应图片");
            else if (frames[key] === null) out.hidden = true;
            else out.asset = frames[key];
          }
        } else {
          out.paint =
            layer.kind === "line" && layer.stroke !== undefined
              ? layer.stroke
              : paint(layer.fill, number);
          out.thickness = number(layer.thickness ?? 1);
          if (layer.kind === "rect") out.radius = number(layer.radius ?? 0);
          applyShapeText(layer, out, d, values, fail);
        }
      }
      if (
        (layer.kind !== "line" && (out.width < 0 || out.height < 0)) ||
        out.radius < 0 ||
        out.thickness < 0
      )
        throw new Error("尺寸不能为负数");
      if (out.opacity < 0 || out.opacity > 1)
        throw new Error("不透明度应在 0 至 1 之间");
    } catch (e) {
      fail(e);
      out.hidden = true;
    }
    return out;
  }
  return d.layers.flatMap((l) =>
    l.kind === "group" ? l.children.map((c) => item(c, l)) : [item(l)],
  );
}
