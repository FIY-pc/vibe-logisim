import {
  invalidPlacement,
  validScreenId,
  validPlacement,
  type ScreenPlacement,
} from "../screenLayout.ts";
import { compileText } from "./text.ts";
import {
  compile,
  MissingInput,
  validInputName,
  type Scalar,
  type Input,
  type Values,
} from "./formula.ts";

export type DisplayValues = Values;
export type { Scalar, Input };
export type Anchor = "center" | "left" | "right" | "top" | "bottom";
interface Position {
  id: string;
  name?: string;
  x: Scalar;
  y: Scalar;
  visible?: Scalar;
}
interface ObjectLayout extends Position {
  anchor?: Anchor;
  angle?: Scalar;
  opacity?: Scalar;
}
export type Choice = { when: Scalar; yes: string; no: string };
export type Paint = string | Choice;
interface TextStyle {
  size: Scalar;
  color: Paint;
  content: string;
  bold?: boolean;
}
export interface TextLayer extends ObjectLayout, TextStyle {
  kind: "text";
}
export interface ShapeLayer extends ObjectLayout, Partial<TextStyle> {
  kind: "rect" | "ellipse" | "line";
  width: Scalar;
  height: Scalar;
  fill: Paint;
  radius?: Scalar;
  stroke?: string;
  thickness?: Scalar;
}
export interface ImageLayer extends ObjectLayout {
  kind: "image";
  width: Scalar;
  height: Scalar;
  source: string | { index: Scalar; frames: Record<string, string | null> };
  fit?: "contain" | "cover" | "stretch";
  flipX?: boolean;
  flipY?: boolean;
  pixelated?: boolean;
}
export interface GroupLayer extends Position {
  kind: "group";
  children: DisplayObject[];
}
export type DisplayObject = TextLayer | ShapeLayer | ImageLayer;
export type DisplayLayer = DisplayObject | GroupLayer;
export interface DisplayDefinition {
  version: 1;
  size: [number, number];
  screen?: ScreenPlacement;
  screenId?: string;
  inputs: Input[];
  update: "live" | { onChange: string };
  layers: DisplayLayer[];
  assets?: Record<string, string>;
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export function reason(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
function record(value: unknown) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}
function integer(n: number, max: number) {
  return Number.isInteger(n) && n >= 1 && n <= max;
}
function color(value: string) {
  return typeof value === "string" && /^(#[a-f0-9]{6}|none)$/i.test(value);
}
export function validateDisplay(
  value: unknown,
  editing: "definition" | "inputs" = "definition",
): asserts value is DisplayDefinition {
  const d = value as DisplayDefinition;
  check(record(d) && d.version === 1, "需要版本 1 的画面定义");
  check(
    !Object.hasOwn(d, "vram"),
    "请从「外设」放置显存屏，选中后可设置尺寸和格式。",
  );
  check(
    Array.isArray(d.size) &&
      d.size.length === 2 &&
      d.size.every((n) => integer(n, 65535)),
    "分辨率需要 1 至 65535 之间的两个整数",
  );
  check(d.screenId === undefined || validScreenId(d.screenId), "屏幕标识无效");
  check(d.screen === undefined || validPlacement(d.screen), invalidPlacement);
  check(
    Array.isArray(d.inputs) && d.inputs.length <= 64,
    "需要输入列表，最多 64 路",
  );
  const names = new Set<string>();
  for (const port of d.inputs) {
    check(
      record(port) &&
        typeof port.name === "string" &&
        port.name.length <= 64 &&
        validInputName(port.name),
      "输入名以字母或下划线开头，只能包含字母、数字和下划线",
    );
    check(!names.has(port.name), "输入名重复 · " + port.name);
    check(integer(port.width, 32), port.name + " 需要 1 至 32 位");
    names.add(port.name);
  }
  check(
    d.update === "live" || (record(d.update) && names.has(d.update.onChange)),
    "更新信号不在输入列表中",
  );
  if (d.assets !== undefined) {
    check(record(d.assets), "素材需按名称列出");
    for (const [key, path] of Object.entries(d.assets)) {
      check(
        key &&
          typeof path === "string" &&
          !/[:\\\x00-\x1f]/.test(path) &&
          !path.split("/").some((p) => !p || p === "." || p === ".."),
        "需要工程内相对路径 · " + key,
      );
    }
  }
  check(Array.isArray(d.layers), "缺少图层列表");
  // Input settings edit only the pins of an already valid drawing. The
  // source editor needs searchable IDs and positions in the raw definition.
  const identify =
    editing === "inputs" ? layerName : (layer: DisplayLayer) => layer?.id;
  const ids = new Set<string>();
  function validateField(key: string, parse: () => void) {
    try {
      parse();
    } catch (error) {
      if (editing === "inputs" && error instanceof MissingInput)
        throw new Error(key + "仍在使用输入 " + error.input);
      throw new Error(key + " · " + reason(error));
    }
  }
  function scalar(key: string, value: Scalar) {
    validateField(key, () => compile(value, d.inputs));
  }
  function paint(value: Paint) {
    if (typeof value === "string")
      check(color(value), "需要六位十六进制颜色或 none");
    else {
      check(
        record(value) && color(value.yes) && color(value.no),
        "两种状态都需要有效颜色",
      );
      scalar("变色条件", value.when);
    }
  }
  function asset(key: string) {
    check(
      typeof key === "string" && d.assets && Object.hasOwn(d.assets, key),
      "未声明素材 · " + key,
    );
  }
  function object(l: DisplayLayer, child = false) {
    check(
      record(l) && typeof l.id === "string" && l.id.trim() && !ids.has(l.id),
      "需要唯一的图层 id",
    );
    ids.add(l.id);
    check(l.name === undefined || typeof l.name === "string", "名称必须是文字");
    scalar("X", l.x);
    scalar("Y", l.y);
    if (l.visible !== undefined) scalar("显示条件", l.visible);
    if (l.kind === "group") {
      check(
        !child && Array.isArray(l.children) && l.children.length,
        "组内需要至少一件对象，不能嵌套组合",
      );
      for (const member of l.children) {
        try {
          object(member, true);
        } catch (error) {
          throw new Error("成员 " + identify(member) + " · " + reason(error));
        }
      }
      return;
    }
    check(
      l.anchor === undefined ||
        ["center", "left", "right", "top", "bottom"].includes(l.anchor),
      "定位点无效",
    );
    if (l.angle !== undefined) scalar("旋转", l.angle);
    if (l.opacity !== undefined) scalar("不透明度", l.opacity);
    if (l.kind !== "image") {
      const { kind, size, color, bold, content } = l;
      if (kind === "text")
        check(
          size !== undefined && color !== undefined && content !== undefined,
          "文字需要内容、字号和颜色",
        );
      if (size !== undefined) scalar("字号", size);
      if (color !== undefined) paint(color);
      check(bold === undefined || typeof bold === "boolean", "粗体值无效");
      if (content !== undefined)
        validateField("内容", () => compileText(content, d.inputs));
    }
    if (l.kind !== "text") {
      scalar("宽", l.width);
      scalar("高", l.height);
      if (l.kind === "image") {
        if (typeof l.source === "string") asset(l.source);
        else {
          check(record(l.source) && record(l.source.frames), "缺少图号列表");
          scalar("图号", l.source.index);
          for (const [n, key] of Object.entries(l.source.frames)) {
            check(
              /^(0|[1-9]\d*)$/.test(n) && Number.isSafeInteger(Number(n)),
              "图号需要非负整数",
            );
            if (key !== null) asset(key);
          }
        }
        check(
          l.fit === undefined ||
            ["contain", "cover", "stretch"].includes(l.fit),
          "图片适应方式无效",
        );
        for (const flag of [l.flipX, l.flipY, l.pixelated])
          check(
            flag === undefined || typeof flag === "boolean",
            "图片选项无效",
          );
        return;
      }
      check(["rect", "ellipse", "line"].includes(l.kind), "未知对象类型");
      paint(l.fill);
      check(l.stroke === undefined || color(l.stroke), "描边颜色无效");
      if (l.radius !== undefined) scalar("圆角", l.radius);
      if (l.thickness !== undefined) scalar("线宽", l.thickness);
    }
  }
  for (const [i, layer] of d.layers.entries()) {
    try {
      object(layer);
    } catch (error) {
      throw new Error(
        "图层 " + (identify(layer) || i + 1) + " · " + reason(error),
      );
    }
  }
}
export function parseDisplay(text: string): DisplayDefinition {
  const value: unknown = JSON.parse(text);
  validateDisplay(value);
  return value;
}
export function serializeDisplay(definition: DisplayDefinition) {
  validateDisplay(definition);
  return JSON.stringify(definition);
}

export function layerName(layer: DisplayLayer) {
  if (layer.name) return layer.name;
  switch (layer.kind) {
    case "image":
      return typeof layer.source === "string" ? layer.source : "图片";
    case "group":
      return "组合";
    case "text":
      return layer.content || "文字";
    case "rect":
      return "矩形";
    case "ellipse":
      return "椭圆";
    case "line":
      return "线段";
  }
}

export function referencedAssets(d: DisplayDefinition) {
  const keys = new Set<string>();
  for (const layer of d.layers) {
    for (const l of layer.kind === "group" ? layer.children : [layer]) {
      if (l.kind !== "image") continue;
      if (typeof l.source === "string") keys.add(l.source);
      else
        for (const k of Object.values(l.source.frames))
          if (k !== null) keys.add(k);
    }
  }
  return [...keys];
}
