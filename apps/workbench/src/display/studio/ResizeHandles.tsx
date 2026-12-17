import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { canFrame, handles, resizeBox, type Handle } from "./resize";
import type { DisplayObject } from "./definition";
import type { DisplayItem } from "./frame";
import { cursor as moveCursor } from "./move";

function cursor({ x, y }: Handle, angle: number) {
  const sector = Math.round((Math.atan2(y, x) * 4) / Math.PI + angle / 45);
  return ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"][
    ((sector % 4) + 4) % 4
  ];
}

export function ResizeHandles({
  item,
  layer,
  width,
  height,
  artwork,
  rotating,
}: {
  item: DisplayItem;
  layer: DisplayObject;
  height: number;
  artwork: RefObject<SVGGElement | null>;
  rotating?: number;
  width: number;
}) {
  const root = useRef<SVGGElement>(null);
  const [unit, setUnit] = useState(1);
  // Keep targets usable at any screen resolution or pane width.
  useLayoutEffect(() => {
    const svg = root.current!.ownerSVGElement!.ownerSVGElement!;
    const measure = () => {
      const rect = svg.getBoundingClientRect();
      if (rect.width) setUnit(width / rect.width);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    measure();
    return () => observer.disconnect();
  }, [width]);
  const { angle, x = 0, y = 0 } = item;
  const box = canFrame(layer) ? resizeBox(layer, angle) : undefined;
  // Measure text in the object's own axes. The SVG already knows the font
  // metrics, text anchor and the extents of labelled or signed lines.
  const [bounds, measure] = useState<DOMRect>();
  useLayoutEffect(() => {
    const node = artwork.current?.firstElementChild;
    if (canFrame(layer) || !(node instanceof SVGGElement)) return;
    const next = node.getBBox();
    measure((old) =>
      old &&
      old.x === next.x &&
      old.y === next.y &&
      old.width === next.width &&
      old.height === next.height
        ? old
        : next,
    );
  }, [artwork, layer, item.text, item.width, item.height, item.textSize]);
  const w = box ? item.width : (bounds?.width ?? 0);
  const h = box ? item.height : (bounds?.height ?? 0);
  const small = w < 32 * unit || h < 32 * unit;
  const left = box ? -box.ax * w : (bounds?.x ?? 0);
  const top = box ? -box.ay * h : (bounds?.y ?? 0);
  const centerX = left + w / 2,
    centerY = top + h / 2;
  const corners =
    box && Object.values(handles).some((p) => p.x && p.y && box.enabled(p));
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians),
    sin = Math.sin(radians);
  const fits = (cy: number) => {
    const px = x + centerX * cos - cy * sin,
      py = y + centerX * sin + cy * cos;
    const gap = 10 * unit;
    return px >= gap && px <= width - gap && py >= gap && py <= height - gap;
  };
  // A display often fills its entire viewport. Keep rotation reachable there.
  const distance = Math.max(h / 2, 13 * unit) + 24 * unit;
  const above = centerY - distance,
    below = centerY + distance;
  const knob =
    rotating ?? (fits(above) ? above : fits(below) ? below : top + 24 * unit);
  return (
    <g
      ref={root}
      transform={`translate(${x} ${y}) rotate(${angle})`}
      pointerEvents="none"
    >
      <rect
        x={left}
        y={top}
        width={w}
        height={h}
        stroke="var(--accent)"
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
      {(w < 12 * unit || h < 12 * unit) && (
        <rect
          data-drag-layer={layer.id}
          style={{ cursor: moveCursor(layer) }}
          pointerEvents="all"
          fill="transparent"
          x={centerX - 6 * unit}
          y={centerY - 6 * unit}
          width={12 * unit}
          height={12 * unit}
        />
      )}
      {box &&
        Object.entries(handles).map(([id, handle]) => {
          const { x, y } = handle;
          if (!box.enabled(handle) || (small && corners && (!x || !y)))
            return null;
          // Leave the centre free for moving even a one-pixel object.
          const cx = centerX + x * Math.max(w / 2, 13 * unit);
          const cy = centerY + y * Math.max(h / 2, 13 * unit);
          return (
            <g
              key={id}
              data-resize={id}
              pointerEvents="all"
              transform={`translate(${cx} ${cy}) scale(${unit})`}
              style={{ cursor: cursor(handle, angle) }}
            >
              <rect x={-7} y={-7} width={14} height={14} fill="transparent" />
              <rect
                x={-3.5}
                y={-3.5}
                width={7}
                height={7}
                rx={1}
                stroke="var(--accent)"
                fill="white"
              />
            </g>
          );
        })}
      {typeof layer.angle !== "string" && (
        <>
          <line
            x1={centerX}
            x2={centerX}
            y1={knob === below ? top + h : top}
            y2={knob}
            stroke="var(--accent)"
            vectorEffect="non-scaling-stroke"
          />
          <g
            data-rotate={knob}
            transform={`translate(${centerX} ${knob}) scale(${unit})`}
            pointerEvents="all"
            style={{ cursor: rotating !== undefined ? "grabbing" : "grab" }}
          >
            <title>旋转</title>
            <circle r={11} fill="transparent" />
            <circle
              r={5}
              stroke="var(--accent)"
              fill="white"
              strokeWidth={1.5}
            />
          </g>
          {rotating !== undefined && (
            <circle
              r={3 * unit}
              fill="var(--accent)"
              stroke="white"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </>
      )}
    </g>
  );
}
