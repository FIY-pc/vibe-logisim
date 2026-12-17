import {
  check,
  type DisplayLayer,
  type DisplayObject,
  type GroupLayer,
} from "./definition.ts";
import { move } from "./move.ts";

export function findLayer(layers: DisplayLayer[], id?: string) {
  for (const l of layers) {
    if (l.id === id) return l;
    if (l.kind === "group") {
      const child = l.children.find((m) => m.id === id);
      if (child) return child;
    }
  }
}

export function parentOf(layers: DisplayLayer[], id?: string) {
  return layers.find(
    (l): l is GroupLayer =>
      l.kind === "group" && l.children.some((m) => m.id === id),
  );
}
export function changeLayers(
  layers: DisplayLayer[],
  id: string,
  fn: (siblings: DisplayLayer[], index: number) => DisplayLayer[],
): DisplayLayer[] {
  const parent = parentOf(layers, id);
  const siblings = parent?.children ?? layers;
  const index = siblings.findIndex((l) => l.id === id);
  check(index >= 0, "图层已变化，请重新选择");
  const next = fn(siblings, index);
  if (!parent) return next;
  if (!next.length) return layers.filter((l) => l !== parent);
  check(
    next.every((c): c is DisplayObject => c.kind !== "group"),
    "组合不能嵌套",
  );
  return layers.map((l) => (l === parent ? { ...parent, children: next } : l));
}
export function replaceLayer(layers: DisplayLayer[], next: DisplayLayer) {
  return changeLayers(layers, next.id, (list, index) =>
    list.map((l, i) => (i === index ? next : l)),
  );
}
export function newId() {
  return "layer-" + crypto.randomUUID();
}
export function duplicate(layer: DisplayLayer) {
  const copy = structuredClone(layer);
  copy.id = newId();
  if (copy.kind === "group")
    for (const child of copy.children) child.id = newId();
  return copy;
}

export function moveLayers(
  layers: DisplayLayer[],
  ids: string[],
  dx: number,
  dy: number,
  all = false,
) {
  let next = layers;
  for (const id of ids) {
    const l = findLayer(next, id);
    if (!l) continue;
    const shifted = move(l, dx, dy, all);
    if (shifted !== l) next = replaceLayer(next, shifted);
  }
  return next;
}

// After history navigation the same id can move into a group. Only
// individual objects may be targeted inside a group, never mixed selections.
export function activeSelection(layers: DisplayLayer[], ids: string[]) {
  if (ids.length === 1 && findLayer(layers, ids[0])) return ids;
  return ids.filter((id) => layers.some((l) => l.id === id));
}
