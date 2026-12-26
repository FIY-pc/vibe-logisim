import type { View } from "../app/view";
import type { Selected } from "./store";
import type { Component, Wire } from "../shared/types";

function samePart(a: Component, b: Component) {
  return (
    a.name === b.name &&
    a.library === b.library &&
    a.location.x === b.location.x &&
    a.location.y === b.location.y &&
    Object.keys(a.attributes).length === Object.keys(b.attributes).length &&
    Object.keys(a.attributes).every(
      (key) => a.attributes[key] === b.attributes[key],
    )
  );
}

function segment({ from, to }: Wire) {
  return [from.x + "," + from.y, to.x + "," + to.y].sort().join(" ");
}

/** A broadcast has no mapping from old objects to new ones. Keep a
 * selection only if the same objects can still be identified in this
 * instance. Component IDs can be reused at the same point, and a line
 * inserted above another can renumber all the remaining wires. */
export function retainedSelection(
  before: View,
  after: View,
  selected: Selected,
): Selected | undefined {
  const old = before.circuit;
  const next = after.circuit;
  if (
    !old ||
    !next ||
    !before.doc ||
    !after.doc ||
    before.doc.id !== after.doc.id ||
    before.doc.path !== after.doc.path ||
    old.name !== next.name ||
    before.ancestors !== after.ancestors ||
    selected.scope !== before.scope ||
    !selected.ids.length
  )
    return;

  const ids = selected.ids;
  if (old === next && before.doc.libraries === after.doc.libraries)
    return { scope: after.scope, ids };
  const components = new Map(next.components.map((part) => [part.id, part]));
  const previous = new Map(old.components.map((part) => [part.id, part]));
  const wires = new Map(old.wires.map((wire) => [wire.id, wire]));
  const segments = new Map<string, string | null>();
  for (const wire of next.wires) {
    const key = segment(wire);
    segments.set(key, segments.has(key) ? null : wire.id);
  }
  const kept: string[] = [];
  for (const id of ids) {
    const part = previous.get(id);
    if (part) {
      const now = components.get(id);
      if (!now || !samePart(part, now)) return;
      if (
        part.library &&
        before.doc.libraries.find((lib) => lib.id === part.library)
          ?.descriptor !==
          after.doc.libraries.find((lib) => lib.id === part.library)?.descriptor
      )
        return;
      kept.push(id);
    } else {
      const line = wires.get(id);
      const now = line && segments.get(segment(line));
      if (!now) return;
      kept.push(now);
    }
  }
  return { scope: after.scope, ids: kept };
}
