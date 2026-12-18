import type { View } from "../../app/view";
import type { Component, Edit } from "../../shared/types";
import { mouseGroups, mouseEdit } from "../../peripherals/mouse";
import {
  displayDefinition,
  editDisplay,
  type DisplayDefinition,
} from "../device";

/** A change of resolution keeps a full-screen pad full. Crops stay in the
 * drawing's pixel space like the artwork itself. Never change output pins. */
export function editScreen(
  view: View,
  part: Component,
  next: DisplayDefinition,
): Edit {
  const before = displayDefinition(part);
  const screenId = before?.screenId;
  const drawing = editDisplay(part, screenId ? { ...next, screenId } : next);
  if (
    !view.doc ||
    !view.circuit ||
    !before ||
    !screenId ||
    before.size.every((v, i) => v === next.size[i])
  )
    return drawing;
  const parts = view.circuit.components;
  if (
    parts.filter((p) => displayDefinition(p)?.screenId === screenId).length !==
    1
  )
    return drawing;
  const edits = [drawing];
  for (const group of mouseGroups(view.doc, parts)) {
    const a = group.data.attachment;
    if (a?.screenId !== screenId) continue;
    const [w, h] = next.size;
    const x = Math.min(w - 1, a.x),
      y = Math.min(h - 1, a.y);
    const width =
      a.x === 0 && a.width === before.size[0] ? w : Math.min(a.width, w - x);
    const height =
      a.y === 0 && a.height === before.size[1] ? h : Math.min(a.height, h - y);
    if (x === a.x && y === a.y && width === a.width && height === a.height)
      continue;
    edits.push(
      mouseEdit(group, {
        ...group.data,
        attachment: { screenId, x, y, width, height },
      }),
    );
  }
  return edits.length === 1 ? drawing : { kind: "batch", edits };
}
