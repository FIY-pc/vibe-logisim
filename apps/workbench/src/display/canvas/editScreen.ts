import type { View } from "../../app/view";
import type { Component, Edit } from "../../shared/types";
import { mouseGroups, mouseEdit } from "../../peripherals/mouse";
import { straightJoin } from "../../editor/geometry";
import { validVram, vramDefinition, type Vram } from "../vram";
import {
  displayDefinition,
  displaySymbol,
  editDisplay,
  type DisplayDefinition,
} from "../device";

export function configureVram(view: View, part: Component, spec: Vram): Edit {
  const before = displayDefinition(part);
  if (!view.circuit || !before?.vram || before.vram.kind !== spec.kind)
    throw new Error("显存屏已更改，请重新选择。");
  const next = { ...before, ...vramDefinition(spec) };
  if (!validVram(next)) throw new Error("不支持此尺寸或格式。");
  const { ports } = displaySymbol(before);
  for (const { x, y, width, index } of ports) {
    const port = next.inputs[index];
    if (width === port.width) continue;
    const at = { x: part.location.x + x, y: part.location.y + y };
    if (
      view.circuit.wires.some(
        ({ from, to }) =>
          (from.x === at.x && from.y === at.y) ||
          (to.x === at.x && to.y === at.y) ||
          straightJoin(from, at, to),
      )
    )
      throw new Error(
        `${port.name} 已接线。要从 ${width} 位改为 ${port.width} 位，请先断开这一路。`,
      );
  }
  return editScreen(view, part, next);
}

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
