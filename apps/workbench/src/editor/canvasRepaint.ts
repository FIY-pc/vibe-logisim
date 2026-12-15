import type { Frame, Live, Part, Program } from "./paint";
import type { Op } from "./symbols";

// Some renderers batch strokes across the canvas. Replaying a subset
// there changes antialiasing even away from that subset. Compare a small,
// fixed drawing in two disposable contexts before enabling sparse replay.
// Never read the displayed canvas or store pixels.
export function consistentRaster(make: () => OffscreenCanvas) {
  function sample(read: boolean) {
    const test = make();
    const ctx = test.getContext(
      "2d",
      read ? { willReadFrequently: true } : undefined,
    );
    if (
      !ctx ||
      !("getContextAttributes" in ctx) ||
      typeof ctx.getContextAttributes !== "function" ||
      ctx.getContextAttributes()?.willReadFrequently !== read
    )
      return;
    ctx.beginPath();
    ctx.arc(7.5, 7.5, 5.25, 0, Math.PI * 2);
    ctx.fillStyle = "#008000";
    ctx.fill();
    ctx.lineWidth = 0.7;
    ctx.moveTo(0.5, 0.5);
    ctx.lineTo(14.5, 14.5);
    ctx.stroke();
    const pixels = ctx.getImageData(0, 0, 16, 16).data;
    test.width = 0;
    return pixels;
  }
  try {
    const normal = sample(false);
    const read = sample(true);
    return (
      !!normal &&
      !!read &&
      normal.some((v) => v !== 0) &&
      normal.every((v, i) => read[i] === v)
    );
  } catch {
    return false;
  }
}

export const minimumParts = 128;
const maxPixels = 6 * 1024 * 1024;

interface Background {
  kind: "background";
  hidden: Set<string>;
  context: CanvasRenderingContext2D;
  ready: boolean;
}

function sameHidden(a: Set<string>, b: Set<string>) {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
function empty(): Box {
  return { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
}
function include(b: Box, x: number, y: number, pad = 0) {
  b.left = Math.min(b.left, x - pad);
  b.top = Math.min(b.top, y - pad);
  b.right = Math.max(b.right, x + pad);
  b.bottom = Math.max(b.bottom, y + pad);
}

/** Bounds of a running symbol, local to its origin. Live text and shapes
 * can extend past the static ink. Keep entire curves inside by including
 * the control points, and allow for the longest permitted stroke join. */
function extent(ctx: CanvasRenderingContext2D, program: Program): Box | null {
  const b = empty();
  for (const step of program.steps) {
    switch (step.kind) {
      case "stroke": {
        const { width, join, miter } = step.style;
        if (!(width > 0)) return null;
        const radius = width * (join === "miter" ? Math.max(1, miter) : 1);
        const s = step.segments;
        for (let i = 0; i < s.length;) {
          const code = s[i++];
          // M, L, Q, C, Z as recorded by Java's PathIterator.
          const pairs = [1, 1, 2, 3, 0][code];
          if (pairs === undefined) return null;
          for (let j = 0; j < pairs; j++) include(b, s[i++], s[i++], radius);
        }
        break;
      }
      case "fill":
        if (!step.points) return null;
        for (let i = 0; i + 1 < step.points.length; i += 2)
          include(b, step.points[i], step.points[i + 1]);
        break;
      case "text": {
        if (step.matrix) return null;
        ctx.font = step.style.font;
        const t = ctx.measureText(step.text);
        include(
          b,
          step.x - t.actualBoundingBoxLeft,
          step.y - t.actualBoundingBoxAscent,
        );
        include(
          b,
          step.x + t.actualBoundingBoxRight,
          step.y + t.actualBoundingBoxDescent,
        );
        break;
      }
      case "clip":
        break;
      default:
        return null;
    }
  }
  return [b.left, b.top, b.right, b.bottom].every(Number.isFinite) ? b : null;
}

interface Saved {
  frame: Frame;
  dpr: number;
  live: Live;
}

/** The last picture actually sent to this canvas. Live maps are updated
 * in place between paints, possibly more than once before the next rAF.
 * Their values are immutable arrays, so retain just their references. */
export class CanvasRepaint {
  constructor(private readonly staging: HTMLCanvasElement | null) {}
  private readonly backgrounds: Background[] = [];
  private readonly candidates: Set<string>[] = [];
  private viewport: { frame: Frame; dpr: number } | null = null;
  private previous: Saved | null = null;
  private ink = new WeakMap<Op[], Box | null>();

  private release() {
    if (this.staging?.width) this.staging.width = 0;
  }

  private discardBackgrounds() {
    for (const layer of this.backgrounds) layer.context.canvas.width = 0;
    this.backgrounds.length = 0;
    this.candidates.length = 0;
    this.viewport = null;
  }

  private sameViewport(frame: Frame, dpr: number) {
    const previous = this.viewport;
    return (
      previous?.dpr === dpr &&
      previous.frame.scene === frame.scene &&
      previous.frame.view === frame.view &&
      previous.frame.width === frame.width &&
      previous.frame.height === frame.height
    );
  }

  // Only a known small repaint belongs on the immediate commit path.
  canRestore(frame: Frame, dpr: number) {
    return (
      frame.accelerateCanvas &&
      !!frame.moved &&
      !frame.live &&
      this.sameViewport(frame, dpr) &&
      this.backgrounds.some(
        (b) =>
          b.ready &&
          sameHidden(b.hidden, frame.hidden) &&
          !b.context.isContextLost?.(),
      )
    );
  }

  // Moving an object can alternate between just hiding the selection
  // and also hiding the wires the current route would replace. Keep
  // up to two exact backgrounds for one viewport during the gesture.
  private background(canvas: HTMLCanvasElement, frame: Frame, dpr: number) {
    const layers = this.backgrounds;
    if (!this.sameViewport(frame, dpr)) {
      this.discardBackgrounds();
      this.viewport = { frame, dpr };
    }
    const index = layers.findIndex((b) => sameHidden(b.hidden, frame.hidden));
    if (index >= 0) {
      const [hit] = layers.splice(index, 1);
      layers.unshift(hit);
      return hit.context.isContextLost?.() ? undefined : hit;
    }

    // Copying a freshly rendered canvas can force a synchronous flush.
    // Avoid it on the first movement and on one-off routing variants.
    const seen = this.candidates.findIndex((s) => sameHidden(s, frame.hidden));
    if (seen < 0) {
      this.candidates.unshift(new Set(frame.hidden));
      if (this.candidates.length > 2) this.candidates.pop();
      return;
    }
    const [hidden] = this.candidates.splice(seen, 1);
    const reuse =
      layers.length === 2 ||
      (layers.length + 1) * canvas.width * canvas.height > maxPixels;
    let entry = reuse ? layers.pop() : undefined;
    if (!entry) {
      const copy = canvas.ownerDocument.createElement("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      const context = copy.getContext("2d");
      if (!context) return;
      const layer: Background = {
        kind: "background",
        hidden,
        context,
        ready: false,
      };
      copy.addEventListener("contextlost", () => {
        layer.ready = false;
      });
      entry = layer;
    }
    entry.hidden = hidden;
    entry.ready = false;
    layers.unshift(entry);
    return entry.context.isContextLost?.() ? undefined : entry;
  }

  reset() {
    this.discardBackgrounds();
    this.release();
    this.previous = null;
    this.ink = new WeakMap();
  }

  next(
    ctx: CanvasRenderingContext2D,
    frame: Frame,
    dpr: number,
    { k, ox, oy }: { k: number; ox: number; oy: number },
    compile: (ops: Op[]) => Program,
  ) {
    const { live, scene } = frame;
    const prior = this.previous;
    this.previous = null;
    const eligible =
      frame.accelerateCanvas &&
      scene &&
      scene.parts.length >= minimumParts &&
      ctx.canvas.width * ctx.canvas.height <= maxPixels &&
      !ctx.isContextLost?.();
    if (eligible && frame.moved && !live) {
      this.release();
      return this.background(ctx.canvas, frame, dpr);
    }
    this.discardBackgrounds();
    if (
      !this.staging ||
      !eligible ||
      !live ||
      frame.moved ||
      frame.hidden.size ||
      frame.added.length ||
      frame.ghosts.length
    ) {
      this.release();
      return;
    }
    this.previous = {
      frame,
      dpr,
      live: {
        wires: new Map(live.wires),
        dots: new Map(live.dots),
        components: new Map(live.components),
      },
    };
    if (
      !prior ||
      prior.dpr !== dpr ||
      prior.frame.scene !== scene ||
      prior.frame.width !== frame.width ||
      prior.frame.height !== frame.height ||
      prior.frame.view !== frame.view ||
      prior.frame.live?.components !== live.components ||
      prior.frame.live.wires !== live.wires ||
      prior.frame.live.dots !== live.dots ||
      prior.live.components.size !== live.components.size ||
      prior.live.wires.size !== live.wires.size ||
      prior.live.dots.size !== live.dots.size
    )
      return;

    const b = empty();
    for (const [key, w] of live.wires) {
      const before = prior.live.wires.get(key);
      if (!before) return;
      if (w !== before) {
        include(b, w[0], w[1], 2);
        include(b, w[2], w[3], 2);
      }
    }
    // The order of the junction color batches can also change.
    for (const [key, d] of live.dots)
      if (prior.live.dots.get(key) !== d) return;

    const local = (ops: Op[]) => {
      let ink = this.ink.get(ops);
      if (ink === undefined) {
        ink = extent(ctx, compile(ops));
        this.ink.set(ops, ink);
      }
      return ink;
    };
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    try {
      for (const part of scene.parts) {
        const current = live.components.get(part.id);
        const before = prior.live.components.get(part.id);
        if (current === before) continue;
        if (!current || !before) return;
        for (const ops of [before, current]) {
          const ink = local(ops);
          if (!ink) return;
          include(b, part.x + ink.left, part.y + ink.top);
          include(b, part.x + ink.right, part.y + ink.bottom);
        }
      }
      // Clear and paint at exactly the original integer device origin.
      // Leave room for snapped strokes, hinting and antialiasing on both sides.
      const pad = 3 + Math.ceil(k);
      const x = Math.max(0, Math.floor(b.left * k + ox) - pad);
      const y = Math.max(0, Math.floor(b.top * k + oy) - pad);
      const w =
        Math.min(ctx.canvas.width, Math.ceil(b.right * k + ox) + pad) - x;
      const h =
        Math.min(ctx.canvas.height, Math.ceil(b.bottom * k + oy) + pad) - y;
      if (!(
        w > 0 &&
        h > 0 &&
        w * h < ctx.canvas.width * ctx.canvas.height * 0.4
      ))
        return;
      const parts = new Set<Part>();
      for (const part of scene.parts) {
        const ops = live.components.get(part.id);
        const ink = ops && local(ops);
        if (
          !ink ||
          ((part.x + ink.left) * k + ox <= x + w + pad &&
            (part.x + ink.right) * k + ox >= x - pad &&
            (part.y + ink.top) * k + oy <= y + h + pad &&
            (part.y + ink.bottom) * k + oy >= y - pad)
        )
          parts.add(part);
      }
      // Even a padded clip can change antialiasing on a curve that
      // crosses its edge. Replay the overlapping symbols without clipping
      // on a surface with the same origin, then copy integer pixels.
      const layer = this.staging;
      if (layer.width !== ctx.canvas.width) layer.width = ctx.canvas.width;
      if (layer.height !== ctx.canvas.height) layer.height = ctx.canvas.height;
      const context = layer.getContext("2d");
      if (!context || context.isContextLost?.()) return;
      return { kind: "region" as const, x, y, w, h, parts, context };
    } finally {
      ctx.restore();
    }
  }
}
