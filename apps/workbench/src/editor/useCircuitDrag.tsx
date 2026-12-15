import {
  createContext,
  useContext,
  useLayoutEffect,
  type ReactNode,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { flushSync } from "react-dom";
import { CircuitBoard } from "lucide-react";
import { useWorkbench } from "../app/provider";
import type { View } from "../app/view";
import { instanceLevels, type CircuitPath } from "./circuitPath";
import {
  locatePage,
  type CircuitPages,
  type PagePlacement,
} from "./circuitPages";

type Target = {
  placement: PagePlacement;
  hint: string;
  bounds: { left: number; top: number; width: number; height: number };
};

function targetAt(
  { clientX: x, clientY: y, currentTarget }: PointerEvent<HTMLButtonElement>,
  pages: CircuitPages,
  path: CircuitPath,
): Target | undefined {
  const hit = currentTarget.ownerDocument.elementFromPoint(x, y);
  const pane = hit?.closest<HTMLElement>(".circuit-pane");
  const side = pane?.dataset.side;
  if (
    !hit ||
    !pane ||
    (side !== "left" && side !== "right") ||
    pane.closest("[hidden],[inert]")
  )
    return;
  const found = locatePage(pages, path);
  const strip = hit.closest(".circuit-tabs");
  if (strip) {
    if (hit.closest('button:not([role="tab"])')) return;
    const { left, right, top, height } = strip.getBoundingClientRect();
    let gap = left,
      index = 0;
    // Files can appear on either side of this group. Only circuit tabs
    // count towards the insertion index within the group.
    for (const tab of strip.querySelectorAll(":scope > .circuit-tab")) {
      const rect = tab.getBoundingClientRect();
      if (!index) gap = rect.left;
      if (x < rect.left + rect.width / 2) break;
      gap = rect.right;
      index++;
    }
    if (found?.side === side) {
      const old = found.group.tabs.indexOf(found.page);
      if (index === old || index === old + 1) return;
    }
    return {
      placement: { side, index },
      hint: found ? "移动标签页" : "新建标签页",
      bounds: {
        left: Math.min(right - 3, Math.max(left, gap - 1)),
        top,
        height,
        width: 3,
      },
    };
  }
  const canvas = hit.closest(".canvas");
  if (!canvas) return;
  const { left, top, width, height } = canvas.getBoundingClientRect();
  const fraction = (x - left) / width;
  if (!pages.right && (fraction < 0.2 || fraction > 0.8)) {
    if (found && found.group.tabs.length === 1) return;
    const split = fraction < 0.5 ? "left" : "right";
    return {
      placement: { split },
      hint: split === "left" ? "在左侧打开" : "在右侧打开",
      bounds: {
        left: split === "left" ? left : left + width / 2,
        top,
        width: width / 2,
        height,
      },
    };
  }
  if (found?.side === side && found.page === found.group.shown) return;
  if (found && found.side !== side && found.group.tabs.length === 1) {
    const group = pane.closest(".circuit-panes")!.getBoundingClientRect();
    return {
      placement: { side },
      hint: "合并标签页",
      bounds: { left: group.left, top, width: group.width, height },
    };
  }
  return {
    placement: { side },
    hint: !found
      ? "新建标签页"
      : found.side === side
        ? "切换标签页"
        : "移动标签页",
    bounds: { left, top, width, height },
  };
}

type Drag = {
  id: number;
  x: number;
  y: number;
  path: CircuitPath;
  label: string;
  moved: boolean;
};
type Preview = { label: string; x: number; y: number; target?: Target };

const PreviewContext = createContext<(next: Preview | null) => void>(() => {});

/** Keep pointer motion out of the circuit list and canvas render paths. */
export function CircuitDragLayer({ children }: { children: ReactNode }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  return (
    <PreviewContext value={setPreview}>
      {children}
      {preview && (
        <div className="circuit-drag" aria-hidden>
          {preview.target && (
            <div
              className="circuit-drop-region"
              style={preview.target.bounds}
            />
          )}
          <div
            className="circuit-drag-label"
            style={{
              left: preview.x + 12,
              top: Math.min(preview.y + 14, window.innerHeight - 44),
              transform:
                preview.x > window.innerWidth - 340
                  ? "translateX(calc(-100% - 24px))"
                  : undefined,
            }}
          >
            <CircuitBoard size={16} />
            <span>{preview.label}</span>
            {preview.target && <strong>{preview.target.hint}</strong>}
          </div>
        </div>
      )}
    </PreviewContext>
  );
}

/** Let the original button own the pointer through release. Nothing under it
 * receives a drawing gesture, and an inactive tab stays inactive in transit. */
export function useCircuitDrag(view: View, pages: CircuitPages) {
  const { actions, stores } = useWorkbench();
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const setPreview = useContext(PreviewContext);
  const cancel = () => {
    if (!drag.current) return;
    drag.current = null;
    suppressClick.current = true;
    setPreview(null);
  };
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!drag.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      } else if (!["Control", "Shift", "Alt", "Meta"].includes(e.key)) cancel();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [pages, view.doc?.id, view.doc?.revision]);
  return (source: string | CircuitPath, choose: () => void, label?: string) => {
    const name = typeof source === "string" ? source : source.circuitName;
    if (
      !pages.right &&
      pages.left.tabs.length === 1 &&
      name === pages.left.shown.circuitName
    )
      return { onClick: choose };
    return {
      "data-circuit-drag": "",
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (e.button !== 0 || !e.isPrimary || !view.doc) return;
        // Suppress the compatibility mousedown: Radix selects tabs on press.
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        suppressClick.current = false;
        const path =
          typeof source === "string"
            ? actions.navigation.circuitPath(view, source)
            : source;
        drag.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          path,
          label: label ?? instanceLevels(view.doc, path).at(-1)!.text,
          moved: false,
        };
      },
      onPointerMove(e: PointerEvent<HTMLButtonElement>) {
        const start = drag.current;
        if (!start || start.id !== e.pointerId || !(e.buttons & 1)) return;
        const { clientX: x, clientY: y } = e;
        if (!start.moved) {
          if (Math.hypot(x - start.x, y - start.y) <= 4) return;
          start.moved = true;
          // The editor behind a narrow drawer is inert until it closes.
          const shell = stores.shell.getState();
          if (shell.drawer) flushSync(shell.closeDrawers);
        }
        setPreview({
          x,
          y,
          label: start.label,
          target: targetAt(e, pages, start.path),
        });
      },
      onPointerUp(e: PointerEvent<HTMLButtonElement>) {
        const start = drag.current;
        if (!start || start.id !== e.pointerId) return;
        drag.current = null;
        if (!start.moved) return;
        suppressClick.current = true;
        setPreview(null);
        const target = targetAt(e, pages, start.path);
        const docs = stores.documents.getState();
        if (
          !target ||
          stores.editor.getState().pages !== pages ||
          !view.doc ||
          docs.active !== view.doc.id ||
          !docs.docs.some(
            (d) => d.id === docs.active && d.revision === view.doc?.revision,
          )
        )
          return;
        flushSync(() =>
          actions.navigation.placeCircuit(view, start.path, target.placement),
        );
        actions.editor.focusCanvas();
      },
      onLostPointerCapture: cancel,
      onPointerCancel: cancel,
      onClick(e: MouseEvent<HTMLButtonElement>) {
        if (e.detail && suppressClick.current) return;
        if (typeof source !== "string")
          e.currentTarget.focus({ preventScroll: true });
        choose();
      },
    };
  };
}
