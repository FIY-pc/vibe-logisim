import { useLayoutEffect, useRef } from "react";
import { MousePointer2 } from "lucide-react";
import type { Peripheral } from "../../../../sdk/typescript/index.ts";
import type { Component } from "../shared/types";
import { Display } from "./Display";
import { pictureData } from "./picture";
import { mouseAxes, type MouseAxis, type MouseGroup } from "./mouse";
import { trackPointer, type PointerInput } from "./pointer";
import "./mouse.css";

export interface MouseControl {
  group: MouseGroup;
  toggle: () => void;
  disabled: boolean;
  active: boolean;
  input?: PointerInput;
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
    if (input && ref.current) return trackPointer(ref.current, input).dispose;
  }, [input]);
  const g = control.group;
  const [horizontal, vertical] = mouseAxes(g);
  const read = (p: Component, axis?: MouseAxis) => {
    const b = panel.pins[p.id]?.bits;
    if (!b || !/^[01]+$/.test(b)) return 0;
    const n = parseInt(b, 2);
    return axis && Math.min(axis.start, axis.end) < 0 && b[0] === "1"
      ? n - 2 ** axis.width
      : n;
  };
  const position = (value: number, { start, end }: MouseAxis) =>
    (end === start ? 50 : (100 * (value - start)) / (end - start)) + "%";
  const x = read(g.x, horizontal),
    y = read(g.y, vertical),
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
                left: position(x, horizontal),
                top: position(y, vertical),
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
