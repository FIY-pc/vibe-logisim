import { useMemo } from "react";
import {
  pixelColor,
  textCell,
  vga,
  vramCells,
  vramScreens,
  vramSize,
  type Vram,
} from "../vram";
import type { Bounds } from "../../shared/types";

const palette = vga.map((color) => "#" + color.toString(16).padStart(6, "0"));

// Keep the scene as a single SVG image. This also lets circuit screenshots
// capture the exact same frame without thousands of per-cell DOM elements.
export function vramImage(screen: Vram, frame?: string) {
  const cells = vramCells(screen, frame);
  if (!cells || !cells.some(Boolean)) return;
  const { kind, width, height, bits } = screen;
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] =
    kind === "pixel" ? [width, height] : vramSize(screen);
  const context = canvas.getContext("2d");
  if (!context) return;
  if (kind === "pixel") {
    const image = context.createImageData(width, height);
    for (let i = 0, offset = 0; i < cells.length; i++, offset += 4) {
      const color = pixelColor(cells[i], bits);
      image.data[offset] = color >> 16;
      image.data[offset + 1] = (color >> 8) & 255;
      image.data[offset + 2] = color & 255;
      image.data[offset + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  } else {
    context.fillStyle = palette[0];
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.font = "13px monospace";
    context.textAlign = "center";
    context.textBaseline = "middle";
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i]) continue;
      const { char, foreground, background } = textCell(cells[i], bits);
      const x = (i % width) * 8,
        y = Math.floor(i / width) * 16;
      if (background) {
        context.fillStyle = palette[background];
        context.fillRect(x, y, 8, 16);
      }
      if (char !== " ") {
        context.fillStyle = palette[foreground];
        context.fillText(char, x + 4, y + 8, 8);
      }
    }
  }
  return canvas.toDataURL("image/png");
}

export function VramSurface({
  screen,
  frame,
  area,
}: {
  screen: Vram;
  frame?: string;
  area?: Bounds;
}) {
  const [w, h] = vramSize(screen);
  const source = useMemo(() => vramImage(screen, frame), [screen, frame]);
  return (
    <svg
      width="100%"
      height="100%"
      {...area}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={vramScreens[screen.kind].label}
      data-vram={screen.kind}
      pointerEvents="none"
    >
      <rect width={w} height={h} fill="#000" />
      {source && (
        <image
          href={source}
          width={w}
          height={h}
          preserveAspectRatio="none"
          style={{
            // Circuit scans use multiply. A memory image owns its background.
            mixBlendMode: "normal",
            imageRendering: screen.kind === "pixel" ? "pixelated" : "auto",
          }}
        />
      )}
    </svg>
  );
}
