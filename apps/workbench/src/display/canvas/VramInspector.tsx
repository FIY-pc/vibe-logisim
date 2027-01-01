import { useState } from "react";
import { useShell, useView } from "../../app/hooks";
import { useWorkbench } from "../../app/provider";
import { Select } from "../../shared/Select";
import type { Component } from "../../shared/types";
import { vramScreens, type Vram } from "../vram";
import { configureVram } from "./editScreen";

export function VramInspector({
  part,
  screen,
}: {
  part: Component;
  screen: Vram;
}) {
  const view = useView();
  const { actions } = useWorkbench();
  const busy = useShell((s) => !!s.pending);
  const [error, report] = useState("");
  const { kind, width, height, bits } = screen;
  const { sizes, formats } = vramScreens[kind];
  const pixels = kind === "pixel";
  const address = width * height - 1;
  const apply = async (change: Partial<Vram>) => {
    report("");
    try {
      await actions.editor.edit(
        view,
        configureVram(view, part, { ...screen, ...change }),
      );
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <div className="display-input-setting">
        <span>{pixels ? "像素" : "网格"}</span>
        <Select
          label={pixels ? "像素分辨率" : "字符网格"}
          value={width + "x" + height}
          options={sizes.map(([w, h]) => ({
            value: w + "x" + h,
            label: w + " × " + h,
          }))}
          disabled={busy}
          onChange={(value) => {
            const [width, height] = value.split("x").map(Number);
            void apply({ width, height });
          }}
        />
      </div>
      <div className="display-input-setting">
        <span>格式</span>
        <Select
          label={pixels ? "像素格式" : "字符格式"}
          value={String(bits)}
          options={formats.map(([n, name]) => ({
            value: String(n),
            label: n + " 位 · " + name,
          }))}
          disabled={busy}
          onChange={(value) => void apply({ bits: Number(value) })}
        />
      </div>
      {error && (
        <div role="alert" className="property-error">
          {error}
        </div>
      )}
      <div className="vram-help">
        <span>从左上角逐行编号，地址 0 至 {address}。</span>
        <span>WE 为 1 时，Clk 上升沿写入。Clr 为 1 时优先清屏。</span>
        {!pixels && (
          <span>
            {bits === 8
              ? "显示可打印 ASCII 字符。"
              : "低 8 位为 ASCII，位 8–11 为字色，位 12–15 为底色。颜色采用 VGA 16 色。"}
          </span>
        )}
        {pixels && bits >= 8 && <span>从高位到低位依次为红、绿、蓝。</span>}
      </div>
    </>
  );
}
