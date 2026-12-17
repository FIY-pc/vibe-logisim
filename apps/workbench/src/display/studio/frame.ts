import { compile, type Scalar, UnavailableInput } from "./formula.ts";
import {
  reason,
  type DisplayDefinition,
  type DisplayObject,
  type DisplayValues,
  type Readout,
  type Input,
  type Paint,
  type GroupLayer,
} from "./definition.ts";

export function readText(
  part: Readout,
  inputs: Input[],
  values: DisplayValues,
) {
  const f = compile(part.read, inputs);
  let n = f.evaluate(values);
  if (part.signed) {
    const ref = f.refs[0];
    if (
      !ref ||
      f.refs.length !== 1 ||
      ref.start !== 0 ||
      ref.end !== String(part.read).length
    )
      throw new Error("有符号读数需要完整输入名或一个位段");
    const range = 2 ** (ref.high - ref.low + 1);
    if (n >= range / 2) n -= range;
  }
  return (
    (n < 0 ? "-" : "") +
    Math.abs(n)
      .toString(part.base ?? 10)
      .toUpperCase()
      .padStart(part.digits ?? 1, "0")
  );
}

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
  angle: number;
  opacity: number;
  thickness: number;
  radius: number;
  issue?: string;
  waiting?: boolean;
  hidden?: boolean;
};

export function displayFrame(
  d: DisplayDefinition,
  values: DisplayValues = {},
): DisplayItem[] {
  function number(value: Scalar) {
    return typeof value === "number"
      ? value
      : compile(value, d.inputs).evaluate(values);
  }
  function paint(value: Paint) {
    return typeof value === "string"
      ? value
      : number(value.when)
        ? value.yes
        : value.no;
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
        out.paint = paint(layer.color);
        out.text = layer.content
          .map((part) => {
            if (typeof part === "string") return part;
            try {
              if ("when" in part) return paint(part);
              return readText(part, d.inputs, values);
            } catch (e) {
              fail(e);
              return "—";
            }
          })
          .join("");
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
              : paint(layer.fill);
          out.thickness = number(layer.thickness ?? 1);
          if (layer.kind === "rect") out.radius = number(layer.radius ?? 0);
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
