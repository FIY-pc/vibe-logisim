import type { Document, Point } from "../shared/types";
import {
  buttonBounds,
  buttonPin,
  radiusTravel,
  type ButtonDefinition,
  type ButtonGrip,
} from "../peripherals/button";
import { ButtonFace, ButtonLabelEditor } from "../peripherals/ButtonFace";

export function CanvasButton({
  doc,
  at,
  definition,
  id,
  pressed = false,
  selected = false,
  resize = false,
  scale = 1,
  finish,
  drop,
}: {
  doc: Document;
  at: Point;
  definition: ButtonDefinition;
  id?: string;
  pressed?: boolean;
  selected?: boolean;
  resize?: boolean;
  scale?: number;
  finish?: (label?: string) => void;
  drop?: boolean;
}) {
  const { x, y, width: w, height: h } = buttonBounds(definition);
  const pixel = Math.min(1 / scale, w / 48, h / 32);
  const gap = 4 * pixel;
  const size = 8 * pixel;
  const handles: [ButtonGrip, number, number, string][] = [
    ["nw", -gap, -gap, "nwse"],
    ["w", -gap, h / 2, "ew"],
    ["sw", -gap, h + gap, "nesw"],
    ["n", w / 2, -gap, "ns"],
    ["s", w / 2, h + gap, "ns"],
  ];
  return (
    <g
      transform={`translate(${at.x + x} ${at.y + y})`}
      data-keycap={id}
      data-down={pressed || undefined}
      pointerEvents={id ? undefined : "none"}
    >
      <g fill={pressed ? "#08a036" : "#21354b"} pointerEvents="none">
        <path
          d={`M${w} ${h / 2}h${buttonPin}`}
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <circle cx={w + buttonPin} cy={h / 2} r={2.5} />
      </g>
      <ButtonFace doc={doc} definition={definition} pressed={pressed} />
      {(selected || drop) && !finish && (
        <g stroke="var(--accent)" strokeWidth={1.5 * pixel} fill="white">
          <rect
            x={-gap}
            y={-gap}
            width={w + 2 * gap}
            height={h + 2 * gap}
            fill={drop ? "var(--selection-fill)" : "none"}
            pointerEvents="none"
          />
          {resize && (
            <>
              {handles.map(([grip, x, y, cursor]) => (
                <rect
                  key={grip}
                  data-button-grip={grip}
                  style={{ cursor: cursor + "-resize" }}
                  x={x - size / 2}
                  y={y - size / 2}
                  width={size}
                  height={size}
                  rx={pixel}
                />
              ))}
              <circle
                data-button-grip="radius"
                style={{ cursor: "ew-resize" }}
                cx={
                  Math.min(w * 0.22, 9) +
                  definition.radius * radiusTravel(definition)
                }
                cy={0}
                r={5 * pixel}
              >
                <title>圆角</title>
              </circle>
            </>
          )}
        </g>
      )}
      {finish && (
        <ButtonLabelEditor
          definition={definition}
          scale={scale}
          onFinish={finish}
        />
      )}
    </g>
  );
}
