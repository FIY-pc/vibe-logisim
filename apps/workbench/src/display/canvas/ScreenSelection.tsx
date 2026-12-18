import type { Bounds } from "../../shared/types";
import type { Corner } from "../screenLayout";

/** The selection follows the two visible pieces, leaving the gap clear. */
export function ScreenSelection({
  area,
  scale,
  resize,
  mouse,
}: {
  area: Bounds;
  scale: number;
  resize: boolean;
  mouse?: boolean;
}) {
  const unit = 1 / scale;
  const { x, y, width, height } = area;
  const corners: Corner[] = ["nw", "ne", "sw", "se"];
  return (
    <g
      className="selection-outline"
      stroke="var(--accent)"
      strokeWidth={1.4 * unit}
      fill="none"
    >
      <rect {...area} />
      {resize &&
        corners.map((corner) => {
          const right = corner.endsWith("e");
          const bottom = corner.startsWith("s");
          // At small zoom keep one usable handle instead of four overlapping ones.
          if ((!right && width < 20 * unit) || (!bottom && height < 20 * unit))
            return null;
          return (
            <g
              key={corner}
              transform={`translate(${x + (right ? width : 0)} ${y + (bottom ? height : 0)}) scale(${unit})`}
            >
              <rect
                x={-3.5}
                y={-3.5}
                width={7}
                height={7}
                rx={1}
                fill="white"
                strokeWidth={1.4}
              />
              <rect
                data-display-resize={mouse ? undefined : corner}
                data-mouse-resize={mouse ? corner : undefined}
                x={-8}
                y={-8}
                width={16}
                height={16}
                stroke="none"
                pointerEvents="all"
                cursor={right === bottom ? "nwse-resize" : "nesw-resize"}
              />
            </g>
          );
        })}
    </g>
  );
}
