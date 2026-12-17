import { compileText } from "./text.ts";
import type {
  DisplayDefinition,
  DisplayValues,
  ImageLayer,
} from "./definition.ts";
import { displayFrame, applyShapeText, type DisplayItem } from "./frame.ts";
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

// A layer's eye and picture belong to this editing session. Selecting an
// object, editing another one and changing the document history do not own them.
export type ViewChoice = { visible: boolean; number?: number };
export type LayerViews = ReadonlyMap<string, ViewChoice>;

function fixed(value: Scalar | undefined, definition: DisplayDefinition) {
  if (value === undefined || typeof value === "number") return value;
  try {
    return compile(value, definition.inputs).evaluate({});
  } catch {
    return undefined;
  }
}

function position(item: DisplayItem, d: DisplayDefinition) {
  function axis(key: "x" | "y") {
    const offset = fixed(item.group?.[key] ?? 0, d);
    const pos = fixed(item.layer[key], d);
    if (pos !== undefined && offset !== undefined) return pos + offset;
    if (!item.hidden) return item[key];
  }
  return { x: axis("x"), y: axis("y") };
}

// Pick a starting illustration once. Recomputing it from the number of
// visible objects on each edit made adding a readout erase the backdrop.
export function initialViews(
  d: DisplayDefinition,
  frame: DisplayItem[],
): LayerViews {
  const views = new Map<string, ViewChoice>();
  if (!frame.length || frame.some(drawn)) return views;
  const first =
    frame.find((i) => {
      const { x, y } = position(i, d);
      return x !== undefined && y !== undefined;
    }) ?? frame[0];
  for (const layer of first.group?.children ?? [first.layer])
    views.set(layer.id, { visible: true });
  return views;
}

function illustrationPositions(
  definition: DisplayDefinition,
  frame: DisplayItem[],
) {
  const [w, h] = definition.size;
  // Unknown coordinates get separate, stable places on the editing surface.
  // Reserve a place even when an eye is off, so toggling a sibling never
  // repositions other illustrations. Never write these coordinates to a layer.
  const slots = new Map<string, { x?: number; y?: number }>();

  const floating = frame
    .filter((i) => !drawn(i))
    .map((item) => ({ item, ...position(item, definition) }));
  for (const axis of ["x", "y", "both"] as const) {
    const objects = floating.filter(({ x, y }) =>
      axis === "both"
        ? x === undefined && y === undefined
        : axis === "x"
          ? x === undefined && y !== undefined
          : x !== undefined && y === undefined,
    );
    // Members with known local coordinates share their group's slot.
    const entries = objects.map(({ item, x, y }) => {
      const dx = x === undefined ? fixed(item.layer.x, definition) : 0;
      const dy = y === undefined ? fixed(item.layer.y, definition) : 0;
      const id = item.layer.id;
      if (item.group && dx !== undefined && dy !== undefined)
        return { id, x, y, origin: item.group.id, dx, dy };
      return { id, x, y, origin: id, dx: 0, dy: 0 };
    });
    const origins = new Map<string, number>();
    for (const { origin } of entries)
      if (!origins.has(origin)) origins.set(origin, origins.size);
    const n = origins.size;
    if (!n) continue;
    const cols =
      axis === "y"
        ? 1
        : axis === "x"
          ? n
          : Math.max(1, Math.min(n, Math.round(Math.sqrt((n * w) / h))));
    const rows = Math.ceil(n / cols);
    // New pictures and readouts start at centre. Leave that slot free
    // whenever a row or column would otherwise have an unused place.
    const cells = cols * rows;
    const middle = Math.floor(cells / 2);
    entries.forEach(({ id, origin, x, y, dx, dy }) => {
      const index = origins.get(origin)!;
      const i = cells > n && cells % 2 && index >= middle ? index + 1 : index;
      slots.set(id, {
        x: x ?? dx + Math.round((w * ((i % cols) + 0.5)) / cols),
        y: y ?? dy + Math.round((h * (Math.floor(i / cols) + 0.5)) / rows),
      });
    });
  }
  return slots;
}

export function editFrame(
  definition: DisplayDefinition,
  values: DisplayValues,
  views: LayerViews,
  frame = displayFrame(definition, values),
) {
  const [w, h] = definition.size;
  const known = (v: Scalar | undefined) => fixed(v, definition);
  const slots = views.size
    ? illustrationPositions(definition, frame)
    : undefined;
  const preview = (item: DisplayItem, asset?: string) => {
    const l = item.layer;
    const { x, y } = slots?.get(l.id) ?? position(item, definition);
    const size = Math.max(1, Math.round(Math.min(w, h) / 5));
    const result: DisplayItem = {
      ...item,
      hidden: false,
      x: x ?? w / 2,
      y: y ?? h / 2,
      width: l.kind === "text" ? 0 : (known(l.width) ?? (item.width || size)),
      height:
        known(l.kind === "text" ? l.size : l.height) ?? (item.height || size),
      angle: known(l.angle) ?? item.angle,
      opacity: 1,
    };
    if (l.kind === "image") {
      result.asset = asset ?? item.asset ?? pictures(l)[0];
    } else if (l.kind === "text") {
      result.text =
        item.text ?? compileText(l.content, definition.inputs).render(values);
      result.paint =
        item.paint ?? (typeof l.color === "string" ? l.color : l.color.no);
    } else {
      const fill = l.kind === "line" ? (l.stroke ?? l.fill) : l.fill;
      result.paint = item.paint ?? (typeof fill === "string" ? fill : fill.no);
      result.thickness = known(l.thickness) ?? 1;
      if (l.kind === "rect") result.radius = known(l.radius) ?? 0;
      applyShapeText(l, result, definition, values);
    }
    return result;
  };
  const stage = frame.map((item) => {
    const { layer } = item;
    const view = views.get(layer.id);
    if (view?.visible === false)
      return { ...item, hidden: true, issue: undefined };
    const number = view?.number;
    const asset =
      number !== undefined &&
      layer.kind === "image" &&
      typeof layer.source !== "string"
        ? layer.source.frames[number]
        : undefined;
    if (asset === null) return { ...item, hidden: true, issue: undefined };
    if (drawn(item))
      return asset ? { ...item, asset, imageNumber: number } : item;
    if (!view) return { ...item, hidden: true, issue: undefined };
    const illustration = preview(item, asset);
    if (layer.kind === "image" && typeof layer.source !== "string") {
      const { frames } = layer.source;
      const entry = Object.entries(frames).find(
        ([, key]) => key === illustration.asset,
      );
      illustration.imageNumber = asset ? number : entry && Number(entry[0]);
    }
    return illustration;
  });
  return {
    stage,
    placed: stage.some((i) => slots?.has(i.layer.id) && drawn(i)),
    showingSample: frame.some((i) => views.has(i.layer.id)),
  };
}
