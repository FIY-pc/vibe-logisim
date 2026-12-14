import { useLayoutEffect, useRef, useState } from "react";
import { trackPointer, type WritePointer } from "./pointer";
import { Button, TextField } from "../design/ui";
import { inputBits, inputDisplay } from "../simulation/simulationInputs";
import type { Component } from "../shared/types";
import type { Peripheral } from "../generated/Peripheral";
import { caption } from "./binding";
import { layers, type Profile } from "./profile";

export function Switches({
  pins,
  panel,
  drive,
  pulse,
  disabled,
}: {
  pins: Component[];
  panel: Peripheral;
  pulse: (id: string) => void;
  drive: (v: Record<string, string>) => void;
  disabled: boolean;
}) {
  const [edits, set] = useState<Record<string, string>>({});
  const [error, report] = useState("");
  const inputs = pins.filter((p) => panel.pins[p.id]?.input);
  return (
    <form
      className="panel-inputs"
      onSubmit={(e) => {
        e.preventDefault();
        const values: Record<string, string> = {};
        try {
          for (const p of inputs)
            if (Object.hasOwn(edits, p.id))
              values[p.id] = inputBits(
                edits[p.id],
                Number(p.attributes.width || 1),
                p.attributes.tristate !== "false",
              );
          if (Object.keys(values).length) {
            drive(values);
            set({});
            report("");
          }
        } catch (e) {
          report(String(e));
        }
      }}
    >
      <strong>输入</strong>
      {inputs.map((p) => {
        const value = panel.pins[p.id].bits;
        const label = p.attributes.label || caption(p);
        return (
          <div key={p.id} className="panel-row">
            <span data-tip={caption(p)}>{label}</span>
            {Number(p.attributes.width || 1) === 1 ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  color="gray"
                  aria-label={label + "按一下"}
                  data-tip={
                    value === "0" ? "按下再松开，时钟不动" : "先将开关拨到 0"
                  }
                  disabled={disabled || value !== "0"}
                  onClick={() => pulse(p.id)}
                >
                  按一下
                </Button>
                <Button
                  variant={value === "1" ? "solid" : "soft"}
                  disabled={disabled}
                  aria-label={label}
                  aria-pressed={value === "1"}
                  onClick={() => drive({ [p.id]: "!" })}
                  type="button"
                >
                  {value ?? "—"}
                </Button>
              </>
            ) : (
              <TextField.Root
                aria-label={label}
                disabled={disabled}
                value={edits[p.id] ?? inputDisplay(value ?? undefined)}
                placeholder="0x… / 0b…"
                onChange={(e) => set({ ...edits, [p.id]: e.target.value })}
              />
            )}
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
      {Object.keys(edits).length > 0 && (
        <div className="panel-row">
          <Button disabled={disabled} type="submit">
            写入输入
          </Button>
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              set({});
              report("");
            }}
          >
            取消
          </Button>
        </div>
      )}
    </form>
  );
}

export function Readouts({ entries }: { entries: [string, string | null][] }) {
  if (!entries.length) return null;
  return (
    <dl className="panel-readouts">
      {entries.map(([name, bits], i) => (
        <div key={i}>
          <dt>{name}</dt>
          <dd data-tip={bits ?? ""}>
            {bits?.length === 1 && <i data-bit={bits} />}{" "}
            {inputDisplay(bits ?? undefined) || "—"}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Screen({
  paused,
  pointer,
  screen,
  panel,
}: {
  paused: boolean;
  pointer?: { write: WritePointer; focusKeys: () => void };
  screen: NonNullable<Profile["screen"]>;
  panel: Peripheral;
}) {
  const target = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (pointer && target.current)
      return trackPointer(target.current, pointer.write, pointer.focusKeys);
  }, [pointer]);
  const frame = layers(screen, panel);
  return (
    <div
      ref={target}
      className="panel-screen"
      data-pointing={pointer ? "" : undefined}
      role="img"
      aria-label="显示器画面"
      style={{ aspectRatio: screen.width + "/" + screen.height }}
    >
      {frame ? (
        <>
          <img alt="" className="panel-background" src={frame.background} />
          {frame.tiles.map((tile) => (
            <img
              alt={tile.name + " (" + tile.x + ", " + tile.y + ")"}
              key={tile.name}
              src={tile.src}
              style={{
                left: (tile.left / screen.width) * 100 + "%",
                top: (tile.top / screen.height) * 100 + "%",
                width: (screen.size / screen.width) * 100 + "%",
              }}
            />
          ))}
        </>
      ) : (
        <span>
          {paused ? "点击「运行时钟」显示画面" : "等待电路送出完整画面"}
        </span>
      )}
    </div>
  );
}
