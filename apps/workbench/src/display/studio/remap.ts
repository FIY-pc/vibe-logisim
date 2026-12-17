import { check, layerName, type DisplayLayer } from "./definition.ts";
import { compile, type Input, type InputRef, type Scalar } from "./formula.ts";

function slice(name: string, high: number, low: number) {
  return name + "[" + high + (high === low ? "" : ":" + low) + "]";
}

function endpoint(text: string, inputs: Input[]) {
  const { refs } = compile(text, inputs);
  check(
    refs.length === 1 && refs[0].start === 0 && refs[0].end === text.length,
    "请填写输入名、单个位或一段连续的位",
  );
  return refs[0];
}

function intersects(a: InputRef, b: InputRef) {
  return a.name === b.name && a.high >= b.low && a.low <= b.high;
}

// The same walk powers the scope picker and the edit. Text, resource keys
// and the two literal outcomes of a choice are never parsed as expressions.
function fields(layer: DisplayLayer, inputs: Input[]) {
  const list: {
    value: string;
    label: string;
    source: string;
    refs: InputRef[];
    set: (next: string) => void;
  }[] = [];
  const layers = layer.kind === "group" ? [layer, ...layer.children] : [layer];
  for (const [i, l] of layers.entries()) {
    function add(
      key: string,
      label: string,
      source: Scalar | undefined,
      set: (next: string) => void,
    ) {
      if (typeof source !== "string") return;
      const { refs } = compile(source, inputs);
      if (!refs.length) return;
      const prefix =
        layer.kind !== "group"
          ? ""
          : (i ? i + " · " : "") + layerName(l) + " · ";
      list.push({
        value: l.id + "/" + key,
        label: prefix + label,
        source,
        refs,
        set,
      });
    }
    add("x", "X", l.x, (s) => (l.x = s));
    add("y", "Y", l.y, (s) => (l.y = s));
    add("visible", "显示条件", l.visible, (s) => (l.visible = s));
    if (l.kind === "group") continue;
    add("angle", "旋转", l.angle, (s) => (l.angle = s));
    add("opacity", "不透明度", l.opacity, (s) => (l.opacity = s));
    if (l.kind === "text") {
      add("size", "字号", l.size, (s) => (l.size = s));
      const color = l.color;
      if (typeof color !== "string")
        add(
          "color",
          "文字颜色",
          color.when,
          (s) => (l.color = { ...color, when: s }),
        );
      l.content.forEach((part, n) => {
        if (typeof part === "string") return;
        const key = "content." + n;
        if ("when" in part)
          add(
            key,
            "文字条件 " + (n + 1),
            part.when,
            (s) => (l.content[n] = { ...part, when: s }),
          );
        else
          add(
            key,
            "读数 " + (n + 1),
            part.read,
            (s) => (l.content[n] = { ...part, read: s }),
          );
      });
      continue;
    }
    add("width", "宽", l.width, (s) => (l.width = s));
    add("height", "高", l.height, (s) => (l.height = s));
    if (l.kind === "image") {
      const source = l.source;
      if (typeof source !== "string")
        add(
          "index",
          "图号",
          source.index,
          (s) => (l.source = { ...source, index: s }),
        );
      continue;
    }
    const fill = l.fill;
    if (typeof fill !== "string")
      add("fill", "填色", fill.when, (s) => (l.fill = { ...fill, when: s }));
    add("radius", "圆角", l.radius, (s) => (l.radius = s));
    add("thickness", "线宽", l.thickness, (s) => (l.thickness = s));
  }
  return list;
}

function names(list: ReturnType<typeof fields>) {
  const ports = new Set<string>(),
    parts = new Set<string>();
  for (const { refs } of list)
    for (const r of refs) {
      ports.add(r.name);
      if (r.end - r.start > r.name.length)
        parts.add(slice(r.name, r.high, r.low));
    }
  return [...ports, ...parts];
}

export function sources(layer: DisplayLayer, inputs: Input[], field?: string) {
  return names(
    fields(layer, inputs).filter((f) => !field || f.value === field),
  );
}

export function sourceFields(layer: DisplayLayer, inputs: Input[]) {
  return fields(layer, inputs).map((f) => ({
    value: f.value,
    label: f.label,
    sources: names([f]),
  }));
}

export function remap(
  layer: DisplayLayer,
  inputs: Input[],
  from: string,
  to: string,
  field?: string,
): DisplayLayer {
  from = from.trim();
  to = to.trim();
  const a = endpoint(from, inputs),
    b = endpoint(to, inputs);
  check(a.high - a.low === b.high - b.low, "两个来源的位宽必须相同");
  check(!intersects(a, b), "新旧来源的位段不能重叠");
  const copy = structuredClone(layer);
  let changed = false;
  for (const f of fields(copy, inputs)) {
    if (field && f.value !== field) continue;
    let text = f.source;
    // Rewrite from the right so every offset still addresses the original.
    for (let i = f.refs.length - 1; i >= 0; i--) {
      const r = f.refs[i];
      if (!intersects(r, a)) continue;
      const original = text.slice(r.start, r.end);
      check(
        r.low >= a.low && r.high <= a.high,
        f.label + " 中的 " + original + " 跨出了 " + from + " 的范围",
      );
      const shift = b.low - a.low;
      const next =
        from === a.name && to === b.name
          ? b.name + original.slice(a.name.length)
          : r.low === a.low && r.high === a.high
            ? to
            : slice(b.name, r.high + shift, r.low + shift);
      text = text.slice(0, r.start) + next + text.slice(r.end);
    }
    if (text !== f.source) {
      compile(text, inputs);
      f.set(text);
      changed = true;
    }
  }
  check(changed, "所选范围没有读取 " + from);
  return copy;
}
