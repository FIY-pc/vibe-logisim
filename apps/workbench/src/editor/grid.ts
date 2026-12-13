import { centre, deviceView, type Frame } from "./paint";

const step = 10;
export const snap = (v: number) => Math.round(v / step) * step;

/** Suppress crowded dots, never introduce a non-snapping intersection. */
export const gridStep = (scale: number) =>
  step * 2 ** Math.max(0, Math.ceil(Math.log2(7 / (step * scale))));

export interface GridBitmap {
  canvas: HTMLCanvasElement;
  dpr: number;
  k: number;
  ox: number;
  oy: number;
}

/** WebKit can repaint an entire SVG pattern even when only a gate moves.
 * Keep dots on a separate bitmap, with room to translate it while panning. */
export function paintGrid(
  canvas: HTMLCanvasElement,
  { width, height, view }: Pick<Frame, "width" | "height" | "view">,
  dpr: number,
  cached: GridBitmap | null,
) {
  const { k, ox: x0, oy: y0 } = deviceView(view, dpr);
  const stride = gridStep(view.scale);
  const period = stride * k;
  // Whole-pixel spacing repeats indefinitely. At fractional zoom keep
  // the actual origin, never accumulate rounding error across the sheet.
  const repeat = Number.isInteger(period);
  const phase = (v: number) => (repeat ? ((v % period) + period) % period : v);
  const ox = phase(x0),
    oy = phase(y0);
  const pad = repeat ? period : Math.ceil(96 * dpr);
  const w = Math.round(width * dpr) + pad * 2;
  const h = Math.round(height * dpr) + pad * 2;
  if (
    cached?.canvas !== canvas ||
    cached.dpr !== dpr ||
    cached.k !== k ||
    canvas.width !== w ||
    canvas.height !== h ||
    Math.abs(ox - cached.ox) > pad ||
    Math.abs(oy - cached.oy) > pad
  ) {
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvas.style.width = w / dpr + "px";
    canvas.style.height = h / dpr + "px";
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = getComputedStyle(canvas).getPropertyValue("--grid");
    const firstX = Math.floor((-pad - ox) / period) * stride;
    const firstY = Math.floor((-pad - oy) / period) * stride;
    const r = dpr * 0.8;
    for (let x = firstX; x * k + ox + pad < w + r; x += stride) {
      const px = centre(x * k + ox) + pad - r;
      for (let y = firstY; y * k + oy + pad < h + r; y += stride) {
        ctx.fillRect(px, centre(y * k + oy) + pad - r, r * 2, r * 2);
      }
    }
    cached = { canvas, dpr, k, ox, oy };
  }
  const dx = (ox - cached.ox - pad) / dpr;
  const dy = (oy - cached.oy - pad) / dpr;
  canvas.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
  return cached;
}
