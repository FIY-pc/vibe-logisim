import { useId } from "react";
import { ScreenSelection } from "../display/canvas/ScreenSelection";
import { mouseBounds } from "../peripherals/mouse";
import { translated, type MouseArea } from "../peripherals/mouseArea";
import type { Bounds, Point } from "../shared/types";

const blue = "var(--accent)";
const fill = "#f9fbfe";

function Icon() {
  return (
    <g
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
    >
      <rect x={-8} y={-11} width={16} height={22} rx={8} />
      <path d="M0-6v4" />
    </g>
  );
}

function Grip() {
  return (
    <g pointerEvents="none">
      {[-13, -9].map((x) => (
        <g key={x} fill="currentColor">
          {[-4, 0, 4].map((y) => (
            <circle key={y} cx={x} cy={y} r={1.05} />
          ))}
        </g>
      ))}
      <g transform="translate(7 0) scale(.82)">
        <Icon />
      </g>
    </g>
  );
}

/** A newly placed mouse and an existing standalone mouse share a pad. */
export function PadFace({
  bounds,
  active,
  edit,
}: {
  bounds: Bounds;
  active?: boolean;
  edit?: boolean;
}) {
  const id = useId();
  const { x, y, width, height } = bounds;
  return (
    <g transform={`translate(${x} ${y})`} pointerEvents="none">
      <defs>
        <pattern id={id} width={16} height={16} patternUnits="userSpaceOnUse">
          <circle cx={8} cy={8} r={1} fill="#d2d9e5" />
        </pattern>
      </defs>
      <rect width={width} height={height} rx={3} fill={fill} stroke="#adbcd0" />
      <rect
        data-mouse-pad=""
        width={width}
        height={height}
        fill={`url(#${id})`}
        pointerEvents={edit ? "all" : "none"}
        cursor="move"
      />
      <g
        transform={`translate(${width / 2} ${height / 2})`}
        color={active ? blue : "#62738a"}
      >
        <rect x={-20} y={-16} width={40} height={32} rx={9} fill={fill} />
        <Grip />
      </g>
    </g>
  );
}

export function MouseHint({
  bounds,
  scale,
}: {
  bounds: Bounds;
  scale: number;
}) {
  return (
    <g data-mouse-hint="" pointerEvents="none" color={blue}>
      <rect
        {...bounds}
        fill="currentColor"
        fillOpacity={0.025}
        stroke="currentColor"
        strokeWidth={1 / scale}
        strokeDasharray={5 / scale}
        opacity={0.72}
      />
      <g
        transform={`translate(${bounds.x + bounds.width / 2} ${bounds.y - 18 / scale}) scale(${0.82 / scale})`}
      >
        <Icon />
      </g>
    </g>
  );
}

function cord(dock: Bounds, area: Bounds, badge: Point | null, unit: number) {
  const u = dock.x + dock.width / 2;
  const v = dock.y + dock.height / 2;
  if (badge) {
    const { x, y } = badge;
    const q = Math.min(dock.y - 24 * unit, y);
    const turn = Math.sign(x - u) * Math.min(20 * unit, Math.abs(x - u) / 2);
    return `M${u} ${dock.y} Q${u} ${q} ${u + turn} ${q} H${x - turn} L${x} ${y}`;
  }
  const a = Math.max(
    dock.x,
    Math.min(dock.x + dock.width, area.x + area.width / 2),
  );
  const b = Math.max(
    dock.y,
    Math.min(dock.y + dock.height, area.y + area.height / 2),
  );
  const l = Math.max(area.x, Math.min(area.x + area.width, u));
  const t = Math.max(area.y, Math.min(area.y + area.height, v));
  return `M${a} ${b} L${l} ${t}`;
}

/** The cord runs behind the display. Only the pad and its grip are
 * drawn above the image, preserving the screen and socket hit targets. */
export function drawMouse({
  id,
  at,
  area,
  scale,
  edit,
  selected,
  resize,
  hover,
  screenSelected,
  visible,
  snap,
}: {
  id: string;
  at: Point;
  area: MouseArea;
  scale: number;
  edit: boolean;
  selected: boolean;
  resize: boolean;
  hover: boolean;
  screenSelected: boolean;
  visible: Bounds;
  snap?: boolean;
}) {
  const { bounds, screen } = area;
  const dock = translated(mouseBounds, at);
  dock.width -= 10;
  const unit = 1 / scale;
  const active = selected || hover;
  const intersectsView =
    bounds.x < visible.x + visible.width &&
    bounds.x + bounds.width > visible.x &&
    bounds.y < visible.y + visible.height &&
    bounds.y + bounds.height > visible.y;
  // At low zoom the top edge can be less than a grip from the viewport.
  const badge = screen
    ? {
        x: bounds.x + bounds.width / 2,
        y: Math.max(
          bounds.y - 18 * unit,
          intersectsView ? visible.y + 15 * unit : -Infinity,
        ),
      }
    : null;
  const socket = (
    <g key={id} pointerEvents="none" color={blue}>
      {selected && (
        <>
          <path
            d={cord(dock, bounds, badge, unit)}
            stroke={blue}
            strokeWidth={unit}
            strokeDasharray={4 * unit}
            opacity={0.68}
            fill="none"
          />
          <rect
            {...dock}
            rx={5}
            fill={blue}
            fillOpacity={0.04}
            stroke={blue}
            strokeWidth={Math.max(1.8, 1.5 * unit)}
          />
        </>
      )}
      {active && (
        <g transform={`translate(${at.x - 91} ${at.y + 45})`}>
          <rect
            x={-11}
            y={-14}
            width={22}
            height={28}
            fill={selected ? "#ebf0fa" : "#f3f6fa"}
          />
          <Icon />
        </g>
      )}
    </g>
  );
  const pad = (
    <g key={id} data-mouse={id} pointerEvents="none" color={blue}>
      {!screen && <PadFace bounds={bounds} active={active} edit={edit} />}
      {snap && (
        <rect data-mouse-snap="" {...bounds} fill={blue} fillOpacity={0.08} />
      )}
      {selected && (
        <ScreenSelection area={bounds} scale={scale} resize={resize} mouse />
      )}
      {badge && edit && (active || screenSelected) && (
        <>
          {!selected && !screenSelected && (
            <rect
              {...bounds}
              fill="none"
              stroke={blue}
              strokeWidth={unit}
              strokeDasharray={4 * unit}
              opacity={0.56}
            />
          )}
          <g
            transform={`translate(${badge.x} ${badge.y}) scale(${unit})`}
            color={selected ? "white" : blue}
          >
            {/* Bridge the small gap above the screen so the grip stays
                revealed while the pointer travels to it. */}
            <rect
              data-mouse-badge=""
              x={-27}
              y={-17}
              width={54}
              height={35}
              fill="transparent"
              pointerEvents="all"
              cursor="grab"
            />
            <rect
              x={-23}
              y={-14}
              width={46}
              height={28}
              rx={6}
              fill={selected ? blue : "white"}
              stroke={selected ? blue : "#a7b7d0"}
            />
            <Grip />
          </g>
        </>
      )}
    </g>
  );
  return { socket, pad };
}
