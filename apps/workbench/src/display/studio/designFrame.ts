import type {
  DisplayDefinition,
  DisplayValues,
  ImageLayer,
} from "./definition.ts";
import { displayFrame, type DisplayItem } from "./frame.ts";
import { compile, type Scalar } from "./formula.ts";

export function drawn(item: DisplayItem) {
  return (
    !item.hidden &&
    item.x !== undefined &&
    item.y !== undefined &&
    item.opacity > 0 &&
    (item.layer.kind === "line"
      ? !!(item.width || item.height)
      : item.height > 0 &&
        (item.layer.kind === "text" ? !!item.text : item.width > 0))
  );
}

export function pictures(layer: ImageLayer) {
  const { source } = layer;
  return typeof source === "string"
    ? [source]
    : [
        ...new Set(
          Object.values(source.frames).filter((v): v is string => v !== null),
        ),
      ];
}

// Only the editor can reveal a hidden object. Never send these positions,
// images or colours to the receiver, or substitute values for unknown pins.
export function editFrame(
  definition: DisplayDefinition,
  values: DisplayValues,
  selected: string[],
  sample?: { id: string; key: string | null },
  frame = displayFrame(definition, values),
) {
  const [w, h] = definition.size;
  const empty = frame.length > 0 && !frame.some(drawn);
  const active = (item: DisplayItem) =>
    selected.includes(item.layer.id) ||
    (!!item.group && selected.includes(item.group.id));

  function fixed(value: Scalar | undefined) {
    if (value === undefined || typeof value === "number") return value;
    try {
      return compile(value, definition.inputs).evaluate({});
    } catch {
      return undefined;
    }
  }
  const preview = (item: DisplayItem) => {
    const l = item.layer;
    // A hidden object's off state can be (0,0), off-screen or undefined.
    // Keep every known layout axis. Centre only undetermined axes.
    const axis = (key: "x" | "y") => {
      const offset = fixed(item.group?.[key] ?? 0);
      const pos = fixed(l[key]);
      if (pos !== undefined && offset !== undefined) return pos + offset;
      if (!item.hidden) return item[key];
    };
    const x = axis("x"),
      y = axis("y");
    const size = Math.max(1, Math.round(Math.min(w, h) / 5));
    const result: DisplayItem = {
      ...item,
      hidden: false,
      x: x ?? w / 2,
      y: y ?? h / 2,
      width: l.kind === "text" ? 0 : (fixed(l.width) ?? (item.width || size)),
      height:
        fixed(l.kind === "text" ? l.size : l.height) ?? (item.height || size),
      angle: fixed(l.angle) ?? item.angle,
      opacity: 1,
    };
    if (l.kind === "image") {
      result.asset =
        sample?.id === l.id && sample.key
          ? sample.key
          : (item.asset ?? pictures(l)[0]);
    } else if (l.kind === "text") {
      result.text =
        item.text ||
        l.content.map((p) => (typeof p === "string" ? p : "—")).join("");
      result.paint =
        item.paint ?? (typeof l.color === "string" ? l.color : l.color.no);
    } else {
      result.paint =
        item.paint ?? (typeof l.fill === "string" ? l.fill : l.fill.no);
      result.thickness = fixed(l.thickness) ?? 1;
      if (l.kind === "rect") result.radius = fixed(l.radius) ?? 0;
    }
    return result;
  };
  // Show fixed artwork first. When every position depends on the circuit,
  // show one object at a time instead of overlapping all of them at centre.
  const background =
    empty &&
    frame.find(
      ({ layer, group }) =>
        !group && fixed(layer.x) !== undefined && fixed(layer.y) !== undefined,
    );
  const first =
    background || (empty && !selected.length ? frame[0] : undefined);
  const stage = frame.map((item) => {
    if (sample?.id === item.layer.id && item.layer.kind === "image") {
      if (sample.key === null)
        return { ...item, hidden: true, issue: undefined };
      if (drawn(item)) return { ...item, asset: sample.key };
    }
    if (drawn(item)) return item;
    if (item === first || active(item)) return preview(item);
    return { ...item, hidden: true, issue: undefined };
  });
  return {
    stage,
    empty,
    showingSample:
      !!sample || stage.some((i, index) => i !== frame[index] && !i.hidden),
  };
}
