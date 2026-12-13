import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import type { CatalogTool, Point } from "../shared/types";
import type { PlacementState } from "./usePlacement";

type Pointer = Pick<PointerEvent, "clientX" | "clientY" | "pointerId">;
export type PartDrag = RefObject<
  ((part: CatalogTool, event: Pointer) => void) | null
>;

/** Pointer capture routes events to the owner even over a panel or outside
 * the window. Only the surface actually under the pointer accepts a drop. */
export function overCanvas(canvas: HTMLElement, event: Pointer) {
  return canvas.contains(
    canvas.ownerDocument.elementFromPoint(event.clientX, event.clientY),
  );
}

/** Capture on the button first so fast movement out of its bounds still starts
 * the drag. The canvas takes capture once the pointer crosses the threshold. */
export function usePartButton(target?: PartDrag) {
  const origin = useRef<Pointer | null>(null);
  const dragged = useRef(false);
  return (part: CatalogTool, choose: () => void) => ({
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (e.button !== 0 || e.isPrimary === false) return;
      dragged.current = false;
      if (!target?.current) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      origin.current = e;
    },
    onPointerMove(e: PointerEvent<HTMLButtonElement>) {
      const start = origin.current;
      if (!start || e.pointerId !== start.pointerId || !(e.buttons & 1)) return;
      if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) <= 4)
        return;
      origin.current = null;
      dragged.current = true;
      target?.current?.(part, e);
    },
    onLostPointerCapture() {
      origin.current = null;
    },
    onClick(e: MouseEvent<HTMLButtonElement>) {
      // Some webviews still send the source a click after capture changes.
      if (!e.detail || !dragged.current) choose();
    },
  });
}

interface Drop {
  tool: CatalogTool;
  revision: string;
  point: Point;
}

/** Dragging from the library and choosing at a context-menu point are both
 * one-shot placements, including when the native template arrives late. */
export function usePartDrop({
  source,
  canvas,
  revision,
  ownRevision,
  placement,
  start,
  cancel,
  cursor,
  point,
  enqueue,
}: {
  source?: PartDrag;
  canvas: RefObject<HTMLDivElement | null>;
  revision: string;
  ownRevision: RefObject<string | null>;
  placement: PlacementState;
  start?: (tool: CatalogTool) => void;
  cancel: () => void;
  cursor: (point: Point | null) => void;
  point: (event: Pointer) => Point;
  enqueue: (point: Point, drop: boolean) => void;
}) {
  const drag = useRef<{
    tool: CatalogTool;
    pointerId: number;
    revision: string;
  } | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const inside = (e: Pointer) =>
    canvas.current && overCanvas(canvas.current, e) ? point(e) : null;
  const begin = (tool: CatalogTool) => {
    const part = { ...tool, quick: true };
    start?.(part);
    return part;
  };
  useImperativeHandle(source, () => (tool, event) => {
    if (!canvas.current || !start) return;
    canvas.current.setPointerCapture(event.pointerId);
    drag.current = { tool: begin(tool), pointerId: event.pointerId, revision };
    cursor(inside(event));
  });
  const abort = () => {
    if (!drag.current) return;
    drag.current = null;
    cursor(null);
    cancel();
  };
  useEffect(() => {
    window.addEventListener("blur", abort);
    return () => window.removeEventListener("blur", abort);
  }, []);
  useLayoutEffect(() => {
    const gesture = drag.current;
    if (gesture && gesture.tool !== placement.tool) drag.current = null;
    if (gesture && gesture.revision !== revision) {
      if (revision === ownRevision.current) gesture.revision = revision;
      else abort();
    }
    if (!drop) return;
    if (drop.tool !== placement.tool) {
      setDrop(null);
      return;
    }
    if (drop.revision !== revision && revision !== ownRevision.current) {
      cancel();
      setDrop(null);
      return;
    }
    setDrop(null);
    enqueue(drop.point, true);
    cancel();
    cursor(null);
  });
  return {
    insert(tool: CatalogTool, location: Point) {
      cursor(location);
      setDrop({ tool: begin(tool), point: location, revision });
    },
    move(e: Pointer) {
      if (!drag.current || e.pointerId !== drag.current.pointerId) return false;
      cursor(inside(e));
      return true;
    },
    release(e: Pointer) {
      const gesture = drag.current;
      if (!gesture || e.pointerId !== gesture.pointerId) return false;
      const location = inside(e);
      if (!location) abort();
      else {
        drag.current = null;
        cursor(location);
        setDrop({ ...gesture, point: location });
      }
      return true;
    },
    lost(e: Pointer) {
      if (drag.current?.pointerId === e.pointerId) abort();
    },
  };
}
