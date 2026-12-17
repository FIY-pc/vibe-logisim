import {
  useEffect,
  useRef,
  useState,
  type DOMAttributes,
  type PointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Popover, Theme } from "@radix-ui/themes";
import {
  ChevronDown,
  Ellipse,
  RectangleHorizontal,
  Slash,
  Type,
} from "lucide-react";
import { Button, IconButton } from "../../design/ui";
import { keepKeys, usePortalContainer } from "../../shared/layer";
import type { ShapeLayer } from "./definition";
import "./placement.css";

type Shape = ShapeLayer["kind"];
type Tool = "text" | Shape;
type Point = { x: number; y: number };
type DragHandlers = (
  kind: Tool,
) => DOMAttributes<HTMLButtonElement> & { className: string };
const shapes: Shape[] = ["rect", "ellipse", "line"];
const icons = {
  text: Type,
  rect: RectangleHorizontal,
  ellipse: Ellipse,
  line: Slash,
};
const names = { rect: "矩形", ellipse: "椭圆", line: "线段" };

export function paperPoint(
  paper: HTMLDivElement | null,
  x: number,
  y: number,
): Point | undefined {
  const svg = paper?.querySelector<SVGSVGElement>(":scope > svg");
  // A hidden SVG may still report an identity screen transform.
  if (!svg?.getClientRects().length) return;
  const transform = svg.getScreenCTM();
  if (!transform) return;
  const p = new DOMPoint(x, y).matrixTransform(transform.inverse());
  const { width, height } = svg.viewBox.baseVal;
  if (!(p.x >= 0 && p.x < width && p.y >= 0 && p.y < height)) return;
  return {
    x: Math.min(width - 1, Math.round(p.x)),
    y: Math.min(height - 1, Math.round(p.y)),
  };
}

function ShapeChoices({
  value,
  onChange,
  drag,
}: {
  value: Shape;
  onChange: (kind: Shape) => void;
  drag: DragHandlers;
}) {
  return (
    <div className="ds-shape-choices" role="group" aria-label="形状">
      {shapes.map((kind, index) => {
        const Icon = icons[kind];
        return (
          <IconButton
            key={kind}
            type="button"
            aria-label={names[kind]}
            title={names[kind]}
            aria-pressed={value === kind}
            onClick={() => onChange(kind)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              e.stopPropagation();
              const step = e.key === "ArrowLeft" ? -1 : 1;
              const buttons =
                e.currentTarget.parentElement!.querySelectorAll("button");
              buttons[(index + step + buttons.length) % buttons.length].focus();
            }}
            {...drag(kind)}
          >
            <Icon />
          </IconButton>
        );
      })}
    </div>
  );
}

export function PlacementTools({
  onPlace,
  paper,
}: {
  onPlace: (kind: Tool, at?: Point) => void;
  paper: RefObject<HTMLDivElement | null>;
}) {
  const [trigger, container] = usePortalContainer<HTMLButtonElement>();
  const [shape, setShape] = useState<Shape>("rect");
  const [open, setOpen] = useState(false);
  const [ghost, show] = useState<Point & { kind: Tool; inside: boolean }>();
  const start = useRef<(Point & { pointer: number }) | null>(null);
  const suppressClick = useRef(false);

  function place(kind: Tool, at?: Point) {
    if (kind !== "text") setShape(kind);
    setOpen(false);
    onPlace(kind, at);
  }
  function stopDrag() {
    if (!start.current) return;
    start.current = null;
    suppressClick.current = true;
    setOpen(false);
    show(undefined);
  }
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (start.current && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        stopDrag();
      }
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", stopDrag);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", stopDrag);
    };
  }, []);

  const drag: DragHandlers = (kind) => {
    function track(e: PointerEvent<HTMLButtonElement>) {
      const from = start.current;
      if (!from || from.pointer !== e.pointerId) return;
      const { clientX: x, clientY: y } = e;
      if (!suppressClick.current && Math.hypot(x - from.x, y - from.y) <= 4) {
        if (e.type === "pointerup") start.current = null;
        return;
      }
      suppressClick.current = true;
      const at = paperPoint(paper.current, x, y);
      if (e.type === "pointermove") show({ kind, x, y, inside: !!at });
      else {
        stopDrag();
        if (at) place(kind, at);
      }
    }
    return {
      className: "ds-placement-tool",
      onPointerDown(e) {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, y: e.clientY, pointer: e.pointerId };
        suppressClick.current = false;
      },
      onPointerMove: track,
      onPointerUp: track,
      onPointerCancel: stopDrag,
      onLostPointerCapture: stopDrag,
      // A captured release may also click the button, including Radix's trigger.
      onClickCapture(e) {
        if (start.current || (e.detail && suppressClick.current)) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
    };
  };
  const ShapeIcon = icons[shape];
  const GhostIcon = ghost && icons[ghost.kind];
  return (
    <>
      <Button
        variant="ghost"
        color="gray"
        title="添加文字，或拖到画面中"
        onClick={() => place("text")}
        {...drag("text")}
      >
        <Type />
        文字
      </Button>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger>
          <Button
            ref={trigger}
            variant="ghost"
            color="gray"
            title={"选择形状，或拖放" + names[shape]}
            {...drag(shape)}
          >
            <ShapeIcon />
            形状
            <ChevronDown />
          </Button>
        </Popover.Trigger>
        <Popover.Content
          container={container}
          className="ds-shape-picker"
          aria-label="添加形状"
          data-dragging={!!ghost}
          align="center"
          sideOffset={4}
          onKeyDown={keepKeys}
        >
          <ShapeChoices value={shape} onChange={place} drag={drag} />
        </Popover.Content>
      </Popover.Root>
      {ghost &&
        GhostIcon &&
        container &&
        createPortal(
          <Theme asChild>
            <span
              className="ds-placement-ghost"
              aria-hidden
              data-inside={ghost.inside}
              style={{
                left: ghost.x + (ghost.x + 48 > window.innerWidth ? -44 : 12),
                top: ghost.y + (ghost.y + 48 > window.innerHeight ? -44 : 12),
              }}
            >
              <GhostIcon size={18} />
            </span>
          </Theme>,
          container,
        )}
    </>
  );
}
