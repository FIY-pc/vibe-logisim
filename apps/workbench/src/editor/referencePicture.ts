import type { Bounds } from "../shared/types";
import type { Readings, ReferenceSource } from "./canvasReference";
import { deviceView, paintFrame, type Frame } from "./paint";

/** The bitmap is valid only until the next synchronous draw. Keep one
 * descriptor per pane. No raster copy or readback until the user copies. */
export interface Painted {
  canvas: HTMLCanvasElement;
  frame: Frame;
  dpr: number;
  source?: ReferenceSource;
  readings?: Readings;
}

function overlap(a: Bounds, b: Bounds) {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

function padded(bounds: Bounds, margin: number): Bounds {
  return {
    x: bounds.x - margin,
    y: bounds.y - margin,
    width: bounds.width + 2 * margin,
    height: bounds.height + 2 * margin,
  };
}

/** Clone only the visible device drawings, never the full HTML workspace.
 * Their values and embedded resources must stop changing before decoding. */
function devices(
  painted: Painted,
  crop: Bounds,
  width: number,
  height: number,
) {
  const { canvas, frame } = painted;
  const parent = canvas.parentElement?.querySelector(":scope > svg");
  if (!parent) return;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute(
    "viewBox",
    [crop.x, crop.y, crop.width, crop.height].join(" "),
  );
  svg.setAttribute("preserveAspectRatio", "none");
  svg.style.setProperty("--accent", "#2262bc");
  svg.style.setProperty("--selection-fill", "transparent");
  for (const el of parent.querySelectorAll<SVGGElement>(
    ":scope > [data-display],:scope > [data-picture-device],:scope > [data-keycap],:scope > [data-mouse]",
  )) {
    const { display, pictureDevice, keycap, mouse } = el.dataset;
    const id = display ?? pictureDevice ?? keycap ?? mouse;
    const bounds = id && frame.scene?.bounds.get(id);
    if (!bounds || !overlap(bounds, crop)) continue;
    // The display layer can update separately from the raster. If its
    // sample changed, do not present a composite as the recorded frame.
    if (display || pictureDevice) {
      const current = painted.source?.read(frame.live);
      if (current?.components[id] !== painted.readings?.components[id])
        throw new Error("显示器已更新");
    }
    svg.append(el.cloneNode(true));
  }
  if (!svg.childElementCount) return;
  // Strip the editor-only selection and handles on the detached copy.
  // Nested SVG artwork and the keycap's painted rim are part of the device.
  for (const node of svg.querySelectorAll(
    'foreignObject, [data-keycap] > g[stroke="var(--accent)"], [data-display] > .selection-outline, [data-display] > line[stroke="var(--accent)"], [data-mouse] > .selection-outline',
  ))
    node.remove();
  for (const dock of svg.querySelectorAll(
    '[data-display] > [data-display-dock][stroke="var(--accent)"]',
  )) {
    dock.setAttribute("stroke", "#43556b");
    dock.setAttribute("stroke-width", "1");
  }
  return new XMLSerializer().serializeToString(svg);
}

async function addDevices(ctx: CanvasRenderingContext2D, content: string) {
  const image = new Image();
  const url = URL.createObjectURL(
    new Blob([content], { type: "image/svg+xml" }),
  );
  try {
    image.src = url;
    await image.decode();
    ctx.drawImage(image, 0, 0);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Everything read from the editor, including the SVG overlay, is consumed
 * before the first await. Subsequent paints cannot affect this PNG. */
export async function referencePicture(
  painted: Painted,
  area: Bounds,
  boxes: Map<string, Bounds>,
): Promise<Blob | null> {
  try {
    const { frame, canvas, dpr } = painted;
    if (
      !frame.scene ||
      !canvas.isConnected ||
      canvas.getContext("2d")?.isContextLost?.()
    )
      return null;
    const region = !boxes.size;
    let left = area.x,
      top = area.y,
      right = left + area.width,
      bottom = top + area.height;
    // A symbol's ink can extend well past its hit box (notably pin labels).
    for (const { id, ink } of frame.scene.parts) {
      if (!boxes.has(id)) continue;
      left = Math.min(left, ink.x);
      top = Math.min(top, ink.y);
      right = Math.max(right, ink.x + ink.width);
      bottom = Math.max(bottom, ink.y + ink.height);
    }
    const crop = padded(
      { x: left, y: top, width: right - left, height: bottom - top },
      region ? 15 : 45,
    );
    const scale = Math.min(3, 1200 / Math.max(crop.width, crop.height));
    const copy = document.createElement("canvas");
    copy.width = Math.min(1200, Math.ceil(crop.width * scale));
    copy.height = Math.min(1200, Math.ceil(crop.height * scale));
    const ctx = copy.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, copy.width, copy.height);
    // Redraw just the crop for legibility at low zoom, but only while the
    // mutable paint dictionaries are still the exact ones last painted.
    if (!frame.live || painted.source?.read(frame.live)) {
      const layer = document.createElement("canvas");
      paintFrame(
        layer,
        {
          ...frame,
          width: copy.width,
          height: copy.height,
          view: { x: crop.x, y: crop.y, scale },
        },
        1,
      );
      ctx.drawImage(layer, 0, 0);
    } else {
      const { k, ox, oy } = deviceView(frame.view, dpr);
      const sx = crop.x * k + ox,
        sy = crop.y * k + oy;
      if (
        sx >= canvas.width ||
        sy >= canvas.height ||
        sx + crop.width * k <= 0 ||
        sy + crop.height * k <= 0
      )
        return null;
      ctx.drawImage(
        canvas,
        sx,
        sy,
        crop.width * k,
        crop.height * k,
        0,
        0,
        copy.width,
        copy.height,
      );
    }
    const overlay = devices(painted, crop, copy.width, copy.height);
    if (overlay) await addDevices(ctx, overlay);
    ctx.strokeStyle = "#2765c2";
    ctx.lineWidth = 2;
    if (region) ctx.setLineDash([6, 4]);
    for (const b of region ? [area] : boxes.values()) {
      const margin = region ? 0 : Math.max(3, 4 * scale);
      ctx.strokeRect(
        (b.x - crop.x) * scale - margin,
        (b.y - crop.y) * scale - margin,
        b.width * scale + 2 * margin,
        b.height * scale + 2 * margin,
      );
    }
    return new Promise((resolve) => copy.toBlob(resolve, "image/png"));
  } catch {
    // A missing raster, unsupported SVG decode or tainted bitmap must not
    // take away the location, the readings or the internal circuit copy.
    return null;
  }
}
