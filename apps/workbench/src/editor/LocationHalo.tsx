import type { View } from "./geometry";
import type { LocationItem } from "./location";

/** Keep the reader's current scale and position if all the marks fit.
 * On a newly opened sheet a whole-drawing fit can make a port invisible. */
export function revealLocation(
  items: LocationItem[],
  view: View,
  { width, height }: { width: number; height: number },
  opening: boolean,
): View {
  const left = Math.min(...items.map((i) => i.x));
  const top = Math.min(...items.map((i) => i.y));
  const right = Math.max(...items.map((i) => i.x + i.width));
  const bottom = Math.max(...items.map((i) => i.y + i.height));
  // A whole CPU at 10% obscures even a correctly marked port. Try to
  // show enough detail, while keeping distant targets together.
  const preferred = Math.max(opening ? 1 : 0.5, view.scale);
  if (
    preferred === view.scale &&
    (left - view.x) * view.scale >= 14 &&
    (top - view.y) * view.scale >= 14 &&
    (right - view.x) * view.scale <= width - 14 &&
    (bottom - view.y) * view.scale <= height - 14
  )
    return view;

  const scale = Math.min(
    preferred,
    (width - 2 * Math.min(48, width / 5)) / Math.max(1, right - left),
    (height - 2 * Math.min(48, height / 5)) / Math.max(1, bottom - top),
  );
  return {
    x: (left + right - width / scale) / 2,
    y: (top + bottom - height / scale) / 2,
    scale,
  };
}

/** In the drawing's own coordinate space, outside its selection and hit
 * testing. Group wire strokes so a bend doesn't look like a junction. */
export function LocationHalo({
  items,
  scale,
}: {
  items: LocationItem[];
  scale: number;
}) {
  const unit = 1 / scale;
  const gap = Math.max(4.5, 3 * unit);
  return (
    <g
      className="circuit-location"
      pointerEvents="none"
      aria-hidden="true"
      style={{ mixBlendMode: "multiply" }}
      fill="none"
      stroke="#cb4b09"
      strokeLinecap="round"
      strokeWidth={2.4 * unit}
    >
      {[false, true].map((mark) => (
        <g
          key={String(mark)}
          opacity={mark ? 0.78 : 0.48}
          stroke="#ec710d"
          strokeWidth={Math.max(9 * unit, 11)}
        >
          {items.map(
            ({ kind, x, y, width, height, mark: marked, id }) =>
              kind === "wire" &&
              !!marked === mark && (
                <line key={id} x1={x} y1={y} x2={x + width} y2={y + height} />
              ),
          )}
        </g>
      ))}
      {items.map(({ kind, x, y, width, height, mark, id, port }) => {
        if (kind === "wire") return null;
        return kind === "port" ? (
          <circle
            key={id + ":" + port}
            cx={x}
            cy={y}
            r={Math.max(7, 8 * unit)}
            strokeWidth={(mark ? 3 : 2) * unit}
            opacity={mark ? 1 : 0.8}
          />
        ) : (
          <rect
            key={id}
            x={x - gap}
            y={y - gap}
            width={width + gap * 2}
            height={height + gap * 2}
            rx={gap}
            opacity={mark ? 1 : 0.76}
          />
        );
      })}
    </g>
  );
}
