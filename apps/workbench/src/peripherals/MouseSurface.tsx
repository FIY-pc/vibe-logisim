import { useLayoutEffect, useRef } from "react";
import { MousePointer2 } from "lucide-react";
import type { Peripheral } from "../generated/Peripheral";
import type { Component } from "../shared/types";
import { Display } from "./Display";
import { pictureData } from "./picture";
import type { MouseGroup } from "./mouse";
import { trackPointer, type WritePointer } from "./pointer";
import "./mouse.css";

export interface MouseControl {
  group: MouseGroup;
  toggle: () => void;
  disabled: boolean;
  active: boolean;
  input?: { write: WritePointer; focusKeys: () => void };
}

export function MouseSurface({
  control,
  panel,
  image,
  editing,
}: {
  control: MouseControl;
  panel: Peripheral;
  image?: Component;
  editing: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const input = editing ? undefined : control.input;
  useLayoutEffect(() => {
    if (input && ref.current)
      return trackPointer(ref.current, input.write, input.focusKeys);
  }, [input]);
  const g = control.group;
  const read = (p: Component) => {
    const b = panel.pins[p.id]?.bits;
    return b && /^[01]+$/.test(b) ? parseInt(b, 2) : 0;
  };
  const x = read(g.x),
    y = read(g.y),
    buttons = read(g.buttons);
  const valid = !!input && read(g.valid) === 1;
  return (
    <div className="mouse-viewport">
      <div
        ref={ref}
        className={image ? "mouse-image" : "mouse-pad"}
        data-pointing={input ? "" : undefined}
        role="group"
        aria-label={g.data.label || "鼠标输入"}
      >
        {image ? (
          <Display
            data={pictureData(image)}
            axes={panel.pins[image.id]?.axes}
          />
        ) : valid ? (
          <>
            <div
              className="mouse-cross"
              data-held={buttons !== 0 || undefined}
              style={{
                left: (100 * x) / (g.data.maxX ?? 255) + "%",
                top: (100 * y) / (g.data.maxY ?? 255) + "%",
              }}
            />
            <output>
              X {x}　Y {y}
            </output>
            <span className="mouse-buttons">
              {["左", "中", "右", "4", "5"].map((v, i) => (
                <b key={i} data-down={!!(buttons & (1 << i)) || undefined}>
                  {v}
                </b>
              ))}
            </span>
          </>
        ) : (
          <MousePointer2 size={24} strokeWidth={1.6} />
        )}
      </div>
    </div>
  );
}
