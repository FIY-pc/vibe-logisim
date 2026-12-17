import { useLayoutEffect, useRef, useState } from "react";
import { handles, resizeBox, type Box, type Handle } from "./resize";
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
}: {
  item: DisplayItem;
  layer: Box;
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
  const { width: w, height: h, angle, x, y } = item;
  const { ax, ay, enabled } = resizeBox(layer, angle);
  const small = w < 32 * unit || h < 32 * unit;
  const centerX = (0.5 - ax) * w,
    centerY = (0.5 - ay) * h;
  const corners = Object.values(handles).some((p) => p.x && p.y && enabled(p));
  return (
    <g
      ref={root}
      transform={`translate(${x} ${y}) rotate(${angle})`}
      pointerEvents="none"
    >
      <rect
        x={-ax * w}
        y={-ay * h}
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
      {Object.entries(handles).map(([id, handle]) => {
        const { x, y } = handle;
        if (!enabled(handle) || (small && corners && (!x || !y))) return null;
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
    </g>
  );
}
