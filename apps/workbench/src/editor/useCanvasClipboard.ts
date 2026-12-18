import {
  displayCarrierOffset,
  displayDefinition,
  displaySource,
  isDisplay,
  placeDisplay,
} from "../display/device";
import { DISPLAY_DEFINITION_ATTRIBUTE } from "../generated/display";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { DocumentRevision } from "../shared/notices";
import { bindingLabel } from "../shared/shortcuts";
import type {
  Circuit,
  Component,
  Document,
  Edit,
  Point,
} from "../shared/types";
import { useClipboardMenu } from "../shared/useClipboardMenu";
import { buttonAttributes, buttonData } from "../peripherals/button";
import { mouseGroups } from "../peripherals/mouse";
import { isPictureDevice, pictureData } from "../peripherals/picture";
import type { Scene } from "./paint";

// Keep the selected values, not ids to resolve later. A revision can reuse a
// wire id for an unrelated segment. Canvas is keyed by document and circuit.
export function snapshot(
  doc: Document,
  circuit: Circuit,
  scene: Scene,
  selection: string[],
) {
  const ids = new Set(selection);
  const components = circuit.components.filter((c) => ids.has(c.id));
  const wires = circuit.wires.filter((w) => ids.has(w.id));
  const parts = scene.parts.filter((p) => ids.has(p.id));
  if (
    !ids.size ||
    components.length + wires.length !== ids.size ||
    parts.length !== components.length
  )
    return null;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const id of ids) {
    const b = scene.bounds.get(id)!;
    left = Math.min(left, b.x);
    top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.width);
    bottom = Math.max(bottom, b.y + b.height);
  }
  const anchor = {
    x: Math.round((left + right) / 20) * 10,
    y: Math.round((top + bottom) / 20) * 10,
  };
  const bounds = { x: left, y: top, width: right - left, height: bottom - top };
  const screenIds = new Map<string, number>();
  const displays = new Map<string, number>();
  for (const part of circuit.components) {
    const displayId = displayDefinition(part)?.screenId;
    if (displayId) displays.set(displayId, (displays.get(displayId) ?? 0) + 1);
    if (!isPictureDevice(doc, part)) continue;
    const id = pictureData(part)?.screenId;
    if (id) screenIds.set(id, (screenIds.get(id) ?? 0) + 1);
  }
  const count = ids.size - mouseGroups(doc, components).length * 3;
  return {
    name: circuit.name,
    components,
    wires,
    anchor,
    bounds,
    screenIds,
    displays,
    count,
  };
}

type Copy = NonNullable<ReturnType<typeof snapshot>>;

// In a vector run, input and output pins share one label namespace. Tunnels
// intentionally share labels. A circuit called Pin is still a subcircuit.
export function preparePaste(doc: Document, circuit: Circuit, copy: Copy) {
  const wiring = new Set(
    doc.libraries.filter((l) => l.descriptor === "#Wiring").map((l) => l.id),
  );
  const pin = (c: Component) =>
    c.name === "Pin" && c.library && wiring.has(c.library);
  const used = new Set(
    circuit.components.filter(pin).map((c) => c.attributes.label),
  );
  const signals = new Set<string>();
  const renamed: string[] = [];
  // Give each copy its own display. Only remap a pointer when its unique
  // display was copied with it. Never redirect existing pointers on the sheet.
  const screens = new Map<string, string>();
  const changed = new Map<string, Record<string, string>>();
  const copiedDisplays = new Map<string, string>();
  for (const part of copy.components) {
    const button = buttonData(doc, part);
    // A duplicated control must not steal or share the original shortcut.
    if (button?.key)
      changed.set(part.id, buttonAttributes({ ...button, key: undefined }));
    const drawing = displayDefinition(part);
    if (drawing?.screenId) {
      const screenId = crypto.randomUUID();
      if (copy.displays.get(drawing.screenId) === 1)
        copiedDisplays.set(drawing.screenId, screenId);
      changed.set(part.id, {
        [DISPLAY_DEFINITION_ATTRIBUTE]: displaySource({ ...drawing, screenId }),
      });
      continue;
    }
    if (!isPictureDevice(doc, part)) continue;
    const data = pictureData(part);
    if (!data?.screenId) continue;
    const screenId = crypto.randomUUID();
    if (copy.screenIds.get(data.screenId) === 1)
      screens.set(data.screenId, screenId);
    changed.set(part.id, {
      vibePicture: JSON.stringify({ ...data, screenId }),
    });
  }
  for (const { x, data } of mouseGroups(doc, copy.components)) {
    const target = data.target && screens.get(data.target);
    if (target || data.attachment) {
      const screenId =
        data.attachment && copiedDisplays.get(data.attachment.screenId);
      const attachment = screenId
        ? { ...data.attachment, screenId }
        : undefined;
      changed.set(x.id, {
        vibeMouse: JSON.stringify({
          ...data,
          target: target ?? data.target,
          attachment,
        }),
      });
    }
  }
  const components = copy.components.map((component) => {
    const patch = changed.get(component.id);
    const c = patch
      ? { ...component, attributes: { ...component.attributes, ...patch } }
      : component;
    const label = c.attributes.label;
    if (!label) return c;
    if (c.name === "Tunnel" && c.library && wiring.has(c.library))
      signals.add(label);
    if (!pin(c)) return c;
    const base = label.replace(/_\d+$/, "") || label;
    let next = label;
    for (let i = 2; used.has(next); i++) next = base + "_" + i;
    used.add(next);
    if (label === next) return c;
    renamed.push(next);
    return { ...c, attributes: { ...c.attributes, label: next } };
  });
  return { ...copy, components, names: [...signals], renamed };
}

export type PastePreview = ReturnType<typeof preparePaste>;
const offset = (copy: Copy, at: Point) => ({
  x: at.x - copy.anchor.x,
  y: at.y - copy.anchor.y,
});

function aligned(copy: Copy, at: Point, lock: boolean): Point {
  if (!lock) return at;
  const { x, y } = offset(copy, at);
  return Math.abs(x) < Math.abs(y)
    ? { x: copy.anchor.x, y: at.y }
    : { x: at.x, y: copy.anchor.y };
}

function paste(copy: Copy, delta: Point): Edit {
  const shift = (p: Point) => ({ x: p.x + delta.x, y: p.y + delta.y });
  return {
    kind: "batch",
    edits: [
      ...copy.components.map((part): Edit => {
        const { name, library, location, attributes } = part;
        const definition = isDisplay(part) && displayDefinition(part);
        return definition
          ? placeDisplay(shift(location), definition)
          : {
              kind: "place",
              name,
              library,
              attributes,
              location: shift(location),
            };
      }),
      ...copy.wires.map(({ from, to }): Edit => ({
        kind: "wire",
        points: [shift(from), shift(to)],
      })),
    ],
  };
}

export function useCanvasClipboard({
  container,
  doc,
  circuit,
  scene,
  preview,
  setPreview,
  selection,
  cursor,
  enabled,
  duplicateRequest,
  edit,
  onError,
}: {
  container: RefObject<HTMLDivElement | null>;
  doc: Document;
  circuit: Circuit;
  scene: Scene;
  preview: PastePreview | null;
  setPreview: (preview: PastePreview | null) => void;
  selection: string[];
  cursor: Point | null;
  enabled: boolean;
  duplicateRequest?: number;
  edit: (edit: Edit) => Promise<void>;
  onError: (error: unknown, about?: DocumentRevision) => void;
}) {
  const buffer = useRef<Copy | null>(null);
  const [copied, setCopied] = useState<Copy | null>(null);
  const [lock, setLock] = useState(false);
  const [placing, setPlacing] = useState<Point | null>(null);
  const cancel = () => {
    setCopied(null);
    setPreview(null);
    setLock(false);
  };
  useEffect(() => {
    buffer.current = null;
  }, [doc.id, doc.paletteIdentity, circuit.name]);
  useEffect(() => {
    cancel();
    setPlacing(null);
  }, [doc.id, doc.revision, circuit.name, enabled]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const run = (action: "cut" | "copy" | "paste" | "duplicate") => {
    if (!enabled || placing || action === "cut") return false;
    if (action !== "paste") {
      if (!selection.length) return false;
      buffer.current = snapshot(doc, circuit, scene, selection);
      if (!buffer.current) {
        cancel();
        onError("部分选中对象尚未绘制，无法复制整组选区", doc);
        return true;
      }
    }
    if (!buffer.current) return false;
    setCopied(action === "copy" ? buffer.current : null);
    setPreview(
      action === "copy" ? null : preparePaste(doc, circuit, buffer.current),
    );
    return true;
  };
  const ownsFocus = () =>
    !!container.current &&
    document.activeElement === container.current &&
    !document.querySelector('dialog[open],[aria-modal="true"]');
  useClipboardMenu(ownsFocus, run, onError);
  const lastDuplicate = useRef(duplicateRequest);
  useEffect(() => {
    if (lastDuplicate.current === duplicateRequest) return;
    lastDuplicate.current = duplicateRequest;
    if (run("duplicate")) container.current?.focus();
  }, [duplicateRequest]);

  const drop = (point: Point, shift: boolean) => {
    if (!preview || placing) return;
    const at = aligned(preview, point, shift);
    const delta = offset(preview, at);
    if (
      preview.bounds.x + delta.x < 0 ||
      preview.bounds.y + delta.y < 0 ||
      preview.components.some(
        (c) =>
          isDisplay(c) && c.location.y + delta.y + displayCarrierOffset.y < 0,
      )
    ) {
      onError("请将整个副本放在非负坐标区域", doc);
      return;
    }
    setPlacing(at);
    edit(paste(preview, delta)).then(
      () => {
        setPlacing(null);
        setPreview(null);
      },
      (error) => {
        setPlacing(null);
        onError(error, doc);
      },
    );
  };
  const at =
    placing ?? (preview && cursor ? aligned(preview, cursor, lock) : null);
  const hint = preview
    ? placing
      ? "正在放置副本…"
      : "点击放置 · Shift 对齐 · Esc 取消"
    : copied
      ? `已复制 ${copied.count} 个对象 · ${bindingLabel("Mod+V")} 粘贴`
      : null;
  return {
    delta: preview && at ? offset(preview, at) : null,
    drop,
    setLock,
    hint,
    cancel,
    handle: (action: "copy" | "paste") => ownsFocus() && run(action),
  };
}
