import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type KeyboardEvent,
  type FocusEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { isComposing } from "../shared/shortcuts";
import type { CatalogTool, Point } from "../shared/types";
import type { PlacementState } from "./usePlacement";

type Pointer = Pick<PointerEvent, "clientX" | "clientY" | "pointerId">;
export type PartDrag = RefObject<
  ((part: CatalogTool, event: Pointer, released?: boolean) => void) | null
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
  const origin = useRef<(Pointer & { source: HTMLButtonElement }) | null>(null);
  const suppressClick = useRef(false);
  const abort = (source: HTMLButtonElement) => {
    if (origin.current?.source !== source) return;
    origin.current = null;
    suppressClick.current = true;
  };
  return (part: CatalogTool, choose: () => void) => ({
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (e.button !== 0 || e.isPrimary === false) return;
      suppressClick.current = false;
      if (!target?.current) return;
      const source = e.currentTarget;
      source.focus({ preventScroll: true });
      source.setPointerCapture(e.pointerId);
      origin.current = {
        source,
        clientX: e.clientX,
        clientY: e.clientY,
        pointerId: e.pointerId,
      };
    },
    onPointerMove(e: PointerEvent<HTMLButtonElement>) {
      const start = origin.current;
      if (!start || e.pointerId !== start.pointerId || !(e.buttons & 1)) return;
      if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) <= 4)
        return;
      origin.current = null;
      suppressClick.current = true;
      target?.current?.(part, e);
    },
    onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
      if (e.key === "Escape" && !isComposing(e.nativeEvent))
        abort(e.currentTarget);
    },
    onBlur(e: FocusEvent<HTMLButtonElement>) {
      abort(e.currentTarget);
    },
    onPointerUp(e: PointerEvent<HTMLButtonElement>) {
      if (origin.current?.pointerId === e.pointerId) origin.current = null;
    },
    onLostPointerCapture(e: PointerEvent<HTMLButtonElement>) {
      if (origin.current?.pointerId === e.pointerId) abort(e.currentTarget);
    },
    onClick(e: MouseEvent<HTMLButtonElement>) {
      // Some webviews still send the source a click after capture changes.
      if (!e.detail || !suppressClick.current) choose();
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
  deferDrop,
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
  deferDrop: boolean;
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
  useImperativeHandle(source, () => (tool, event, released = false) => {
    if (!canvas.current || !start) return;
    if (released) {
      const spot = inside(event);
      if (spot) {
        cursor(spot);
        setDrop({ tool: begin(tool), point: spot, revision });
      } else cancel();
      return;
    }
    canvas.current.setPointerCapture(event.pointerId);
    drag.current = { tool: begin(tool), pointerId: event.pointerId, revision };
    cursor(inside(event));
  });
  // Pointer capture remains with the starting canvas even across the
  // splitter. Hand off only a palette gesture, never a moving selection.
  const routeToOtherPane = (e: Pointer, released = false) => {
    const current = canvas.current;
    const gesture = drag.current;
    if (!current || !gesture || !source) return false;
    const target = current.ownerDocument
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>(".canvas[data-background]");
    if (!target || !current.closest(".circuit-panes")?.contains(target))
      return false;
    drag.current = null;
    cursor(null);
    // The receiving pane installs its own placement queue synchronously
    // on focus, using its own camera, circuit and template.
    target.focus({ preventScroll: true });
    if (!source.current || target.hasAttribute("data-background")) cancel();
    else source.current(gesture.tool, e, released);
    return true;
  };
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
    // Keep the spot and revision while the first-use notice is open.
    if (deferDrop) return;
    setDrop(null);
    enqueue(drop.point, true);
    cancel();
    cursor(null);
  });
  return {
    abort,
    pendingDrop: drop?.point,
    insert(tool: CatalogTool, location: Point) {
      cursor(location);
      setDrop({ tool: begin(tool), point: location, revision });
    },
    move(e: Pointer) {
      if (!drag.current || e.pointerId !== drag.current.pointerId) return false;
      const spot = inside(e);
      if (!spot && routeToOtherPane(e)) return true;
      cursor(spot);
      return true;
    },
    release(e: Pointer) {
      const gesture = drag.current;
      if (!gesture || e.pointerId !== gesture.pointerId) return false;
      const location = inside(e);
      if (!location && routeToOtherPane(e, true)) return true;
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
