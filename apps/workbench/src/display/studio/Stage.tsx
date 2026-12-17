import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  DisplayDefinition,
  DisplayLayer,
  DisplayObject,
  DisplayValues,
} from "./definition";
import { displayFrame } from "./frame";
import { Screen, drawItem, type DisplayProps } from "./DisplaySurface";
import { cursor } from "./move";
import { findLayer, moveLayers } from "./layers";
import { ContextMenu } from "../../shared/ContextMenu";
import { canFrame, handles, resizeBox, type Handle } from "./resize";
import { rotateLayer } from "./rotation";
import { ResizeHandles } from "./ResizeHandles";
import { compile } from "./formula";

interface Drag {
  pointer: number;
  ids: string[];
  start: DOMPoint;
  transform: DOMMatrix;
  values: DisplayValues;
  original: DisplayDefinition;
  all: boolean;
  member?: string;
  rotation?: {
    knob: number;
    layer: DisplayObject;
    pivot: { x: number; y: number };
  };
  resize?: { box: ReturnType<typeof resizeBox>; handle: Handle };
}
function location(event: PointerEvent<SVGGElement>, transform: DOMMatrix) {
  return new DOMPoint(event.clientX, event.clientY).matrixTransform(transform);
}
export function Stage({
  definition,
  values = {},
  images,
  selected,
  select,
  translate,
  commit,
  children,
  objectMenu,
  paper,
  newTextId,
  editContent,
  designFrame,
}: DisplayProps & {
  objectMenu?: ReactNode;
  paper: RefObject<HTMLDivElement | null>;
  newTextId?: string;
  editContent: () => void;
  designFrame?: (
    d: DisplayDefinition,
    values: DisplayValues,
  ) => ReturnType<typeof displayFrame>;
  children: ReactNode;
  selected: string[];
  select: (ids: string[]) => void;
  translate: boolean;
  commit: (layers: DisplayLayer[], ids: string[]) => void;
}) {
  const click = useRef<
    | { time: number; x: number; y: number; id: string; group: string }
    | undefined
  >(undefined);
  const artwork = useRef<SVGGElement>(null);
  const [drag, setDrag] = useState<Drag>();
  const [preview, show] = useState<DisplayLayer[]>();
  const last = useRef(new Map<string, { x?: number; y?: number }>());
  const [w, h] = definition.size;
  const drawing = preview ? { ...definition, layers: preview } : definition;
  const frame = (designFrame ?? displayFrame)(drawing, drag?.values ?? values);
  const selectedIds = drag?.ids ?? selected;
  const item =
    selectedIds.length === 1
      ? frame.find((i) => i.layer.id === selectedIds[0])
      : undefined;
  const box =
    item && !item.hidden && item.x !== undefined && item.y !== undefined
      ? findLayer(drawing.layers, item.layer.id)
      : undefined;
  const framed = box && box.kind !== "group" ? box : undefined;
  // Revealing the inspector can move a group away from the pointer
  // between the two presses. Resolve the second press at the original hit.
  function repeat(event: PointerEvent<HTMLDivElement>) {
    const first = click.current;
    click.current = undefined;
    if (
      !first ||
      event.button !== 0 ||
      event.shiftKey ||
      event.timeStamp - first.time > 450 ||
      Math.hypot(event.clientX - first.x, event.clientY - first.y) > 4 ||
      selected.length !== 1 ||
      selected[0] !== first.group ||
      !frame.some((i) => i.layer.id === first.id && i.group?.id === first.group)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    select([first.id]);
  }
  function groupOrigin() {
    if (selectedIds.length !== 1) return;
    const group = (preview ?? definition.layers).find(
      (l) => l.id === selectedIds[0],
    );
    if (group?.kind !== "group") return;
    const read = (axis: "x" | "y") =>
      compile(group[axis], definition.inputs).evaluate(drag?.values ?? values);
    try {
      return (
        <circle
          pointerEvents="none"
          cx={read("x")}
          cy={read("y")}
          r={Math.max(w, h) / 180}
          fill="var(--accent)"
          stroke="white"
          vectorEffect="non-scaling-stroke"
        />
      );
    } catch {
      return null;
    }
  }
  function clear() {
    setDrag(undefined);
    show(undefined);
  }
  useEffect(() => {
    if (!drag) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        clear();
        select(selected);
      }
    };
    window.addEventListener("keydown", cancel, true);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      window.removeEventListener("blur", clear);
    };
  }, [drag]);
  useEffect(() => {
    const live = new Set(frame.map((item) => item.layer.id));
    for (const id of last.current.keys())
      if (!live.has(id)) last.current.delete(id);
    for (const { layer, x, y } of frame)
      if (x !== undefined && y !== undefined)
        last.current.set(layer.id, { x, y });
  }, [frame]);
  function moved(e: PointerEvent<SVGGElement>, d: Drag) {
    const p = location(e, d.transform);
    if (d.rotation) {
      return rotateLayer(
        d.original.layers,
        d.rotation.layer,
        d.rotation.pivot,
        d.start,
        p,
        e.shiftKey,
      );
    }
    if (d.resize) {
      return d.resize.box.drag(
        d.original.layers,
        d.resize.handle,
        p.x - d.start.x,
        p.y - d.start.y,
        e.shiftKey,
      );
    }
    return moveLayers(
      d.original.layers,
      d.ids,
      Math.round(p.x - d.start.x),
      Math.round(p.y - d.start.y),
      d.all,
    );
  }
  function layerAt(target: Element) {
    const id =
      target.getAttribute("data-drag-layer") ??
      target.closest("[data-layer]")?.getAttribute("data-layer");
    return frame.find((i) => i.layer.id === id);
  }
  function handleAt(target: Element) {
    const key = target.closest("[data-resize]")?.getAttribute("data-resize");
    return key && Object.hasOwn(handles, key)
      ? handles[key as keyof typeof handles]
      : undefined;
  }
  function hit(e: PointerEvent<SVGGElement>) {
    if (e.button !== 0 || drag || !e.isPrimary) return;
    e.currentTarget.focus({ preventScroll: true });
    const target = e.target as Element;
    const handle = handleAt(target);
    const transform = e.currentTarget.getScreenCTM()!.inverse();
    const rotating = target.closest("[data-rotate]");
    if (
      framed &&
      item?.x !== undefined &&
      item.y !== undefined &&
      (rotating || (handle && canFrame(framed)))
    ) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({
        pointer: e.pointerId,
        ids: selected,
        start: location(e, transform),
        transform,
        values,
        original: definition,
        all: false,
        rotation: rotating
          ? {
              knob: Number(rotating.getAttribute("data-rotate")),
              layer: framed,
              pivot: { x: item.x, y: item.y },
            }
          : undefined,
        resize:
          handle && canFrame(framed)
            ? { box: resizeBox(framed, item.angle), handle }
            : undefined,
      });
      return;
    }
    const hitItem = layerAt(target);
    if (!hitItem) {
      select([]);
      return;
    }
    const { group, layer } = hitItem;
    const inside =
      !e.shiftKey &&
      group &&
      (e.altKey || group.children.some((c) => selected.includes(c.id)));
    const id = group && !inside ? group.id : layer.id;
    if (e.shiftKey) {
      const roots = selected.filter((id) =>
        definition.layers.some((l) => l.id === id),
      );
      select(
        roots.includes(id) ? roots.filter((v) => v !== id) : [...roots, id],
      );
      return;
    }
    (target.closest("[data-layer]") ?? e.currentTarget).setPointerCapture(
      e.pointerId,
    );
    setDrag({
      pointer: e.pointerId,
      member: group && !inside ? layer.id : undefined,
      ids: selected.includes(id) ? selected : [id],
      start: location(e, transform),
      transform,
      values,
      original: definition,
      all: translate && selected.includes(id),
    });
  }
  return (
    <div className="ds-body" onPointerDownCapture={repeat}>
      <div className="ds-stage">
        <ContextMenu content={objectMenu} disabled={objectMenu === undefined}>
          <div
            ref={paper}
            className="ds-paper"
            onContextMenu={(e) => {
              if (drag || objectMenu === undefined) {
                e.preventDefault();
                return;
              }
              const target = e.target as Element;
              if (handleAt(target) || target.closest("[data-rotate]")) {
                e.preventDefault();
                return;
              }
              const hit = layerAt(target);
              if (!hit) {
                e.preventDefault();
                return;
              }
              const { group, layer } = hit;
              const inside =
                group?.children.some((c) => selected.includes(c.id)) ||
                e.altKey;
              const id = group && !inside ? group.id : layer.id;
              if (!selected.includes(id)) select([id]);
            }}
            style={{
              aspectRatio: w + "/" + h,
              width: "min(100cqw, " + (100 * w) / h + "cqh)",
            }}
          >
            <Screen definition={definition}>
              <g
                tabIndex={-1}
                onPointerDown={hit}
                onPointerMove={(e) => {
                  if (drag?.pointer === e.pointerId) show(moved(e, drag));
                }}
                onPointerUp={(e) => {
                  if (!drag || drag.pointer !== e.pointerId) return;
                  const next = moved(e, drag);
                  if (
                    JSON.stringify(drag.original) === JSON.stringify(definition)
                  ) {
                    if (next === drag.original.layers) {
                      if (drag.member && drag.ids.length === 1)
                        click.current = {
                          time: e.timeStamp,
                          x: e.clientX,
                          y: e.clientY,
                          id: drag.member,
                          group: drag.ids[0],
                        };
                      select(drag.ids);
                    } else commit(next, drag.ids);
                  }
                  clear();
                }}
                onLostPointerCapture={clear}
                onPointerCancel={clear}
              >
                <rect width={w} height={h} fill="transparent" />
                {frame.map((item) => {
                  const l = item.layer;
                  const prior = last.current.get(l.id);
                  const picture = drawItem(item, images);
                  const owner =
                    item.group && !selectedIds.includes(l.id) ? item.group : l;
                  const active = selectedIds.includes(owner.id);
                  return (
                    <g
                      key={l.id}
                      data-layer={l.id}
                      ref={framed?.id === l.id ? artwork : undefined}
                      data-selected={active}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        select([l.id]);
                        if (!item.group && l.kind !== "image") editContent();
                      }}
                      style={{
                        outline: framed?.id === l.id ? "none" : undefined,
                        cursor: translate && active ? "move" : cursor(owner),
                      }}
                    >
                      {newTextId === l.id &&
                        !item.text &&
                        item.y !== undefined && (
                          <line
                            x1={item.x}
                            x2={item.x}
                            y1={item.y - item.height / 2}
                            y2={item.y + item.height / 2}
                            stroke="var(--accent)"
                            pointerEvents="none"
                            vectorEffect="non-scaling-stroke"
                          />
                        )}
                      {picture ??
                        ((!item.hidden || item.issue) && (
                          <rect
                            className="ds-ghost"
                            x={
                              (item.x ?? prior?.x ?? w / 2) -
                              Math.max(item.width, 10) / 2
                            }
                            y={
                              (item.y ?? prior?.y ?? h / 2) -
                              Math.max(item.height, 10) / 2
                            }
                            width={Math.max(item.width, 10)}
                            height={Math.max(item.height, 10)}
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                    </g>
                  );
                })}
                {groupOrigin()}
                {framed && item && (
                  <ResizeHandles
                    item={item}
                    layer={framed}
                    width={w}
                    height={h}
                    artwork={artwork}
                    rotating={drag?.rotation?.knob}
                  />
                )}
              </g>
            </Screen>
          </div>
        </ContextMenu>
      </div>
      {children}
    </div>
  );
}
