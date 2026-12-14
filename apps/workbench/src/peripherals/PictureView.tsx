import type { Component } from "../shared/types";
import type { Picture } from "./viewLayout";
import { caption } from "./binding";

// No new image can be created here. Keep the old data and its exact
// mappings visible, without guessing where circuit wires should go.
export function LegacyPicture({
  value,
  parts,
  locate,
}: {
  value: Picture;
  parts: Component[];
  locate: (id: string) => void;
}) {
  return (
    <details className="legacy-picture">
      <summary>旧版图片没有画布元件 · 查看来源</summary>
      <p>
        原图已保留。拖入「图片显示器」，在属性中沿用旧图，再按以下来源接线。
      </p>
      <img src={value.image} alt="旧版图片" />
      {(["x", "y"] as const).map((key) => {
        const a = value[key],
          target = parts.find((p) => p.id === a.signal);
        return (
          <div key={key}>
            {key.toUpperCase()} = {a.offset}
            {a.signal && (
              <>
                {" "}
                + {a.step} ×{" "}
                {target ? (
                  <button type="button" onClick={() => locate(target.id)}>
                    {caption(target)}
                  </button>
                ) : (
                  "信号已失效"
                )}
              </>
            )}
          </div>
        );
      })}
    </details>
  );
}
