import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { paintGrid, type GridBitmap } from "./grid";
import { CanvasRepaint, minimumParts } from "./canvasRepaint";
import { deviceView, onImageLoad, paintFrame, type Frame } from "./paint";

// Keep a slow picture off the React commit path. Eight milliseconds is
// half of a 60 Hz frame, leaving time for layout and compositing.
const immediateBudget = 8;

/** Paint committed frames only. Let a light drag, pan, zoom or simulation change
 * reach the canvas immediately. Coalesce bursts and expensive frames. */
export function CanvasPicture({
  frame,
  onDraw,
}: {
  frame: Frame;
  onDraw?: (canvas: HTMLCanvasElement, frame: Frame, dpr: number) => void;
}) {
  const report = useRef(onDraw);
  useLayoutEffect(() => {
    report.current = onDraw;
  });
  const canvas = useRef<HTMLCanvasElement>(null);
  const staging = useRef<HTMLCanvasElement>(null);
  const grid = useRef<HTMLCanvasElement>(null);
  const bitmap = useRef<GridBitmap | null>(null);
  const latest = useRef(frame);
  const painted = useRef<Frame | null>(null);
  const scheduled = useRef<number | null>(null);
  const cost = useRef(0);
  const history = useRef<CanvasRepaint | null>(null);
  const large =
    frame.accelerateCanvas && (frame.scene?.parts.length ?? 0) >= minimumParts;
  useEffect(() => {
    const layer = staging.current;
    if (
      !large ||
      !layer ||
      typeof OffscreenCanvas === "undefined" ||
      typeof Worker === "undefined"
    )
      return;
    let worker: Worker;
    try {
      worker = new Worker(new URL("./liveRaster.worker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      return;
    }
    const stop = () => {
      window.clearTimeout(timer);
      worker.terminate();
    };
    const timer = window.setTimeout(stop, 2000);
    worker.onmessage = ({ data }) => {
      stop();
      if (data === true) history.current = new CanvasRepaint(layer);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      stop();
    };
    return () => {
      stop();
      history.current?.reset();
      history.current = null;
    };
  }, [large]);
  const draw = useCallback(() => {
    if (!canvas.current || painted.current === latest.current) return;
    const start = performance.now();
    const dpr = window.devicePixelRatio || 1;
    const frame = latest.current;
    const previous = painted.current;
    if (!grid.current) bitmap.current = null;
    else if (
      previous?.view !== frame.view ||
      previous.width !== frame.width ||
      previous.height !== frame.height ||
      bitmap.current?.canvas !== grid.current ||
      bitmap.current.dpr !== dpr
    ) {
      bitmap.current = paintGrid(grid.current, frame, dpr, bitmap.current);
    }
    paintFrame(canvas.current, frame, dpr, history.current ?? undefined);
    cost.current = performance.now() - start;
    painted.current = frame;
    report.current?.(canvas.current, frame, dpr);
  }, []);
  const schedule = useCallback(() => {
    if (scheduled.current !== null) return;
    scheduled.current = requestAnimationFrame(() => {
      scheduled.current = null;
      draw();
    });
  }, [draw]);
  useLayoutEffect(() => {
    latest.current = frame;
    const previous = painted.current;
    if (previous === frame) return;
    if (
      frame.accelerateCanvas &&
      !document.hidden &&
      scheduled.current === null &&
      cost.current <= immediateBudget &&
      frame.scene &&
      frame.scene === previous?.scene &&
      frame.width === previous.width &&
      frame.height === previous.height &&
      (history.current?.canRestore(frame, window.devicePixelRatio || 1) ||
        ((frame.view !== previous.view || frame.live !== previous.live) &&
          Boolean(frame.live) === Boolean(previous.live) &&
          !frame.hidden.size &&
          !frame.added.length &&
          !frame.moved &&
          !frame.ghosts.length))
    )
      draw();
    // The callback coalesces any more changes before the next refresh.
    // With no further changes it does no work.
    schedule();
  }, [frame, draw, schedule]);
  useEffect(() => {
    const repaint = () => {
      history.current?.reset();
      painted.current = null;
      schedule();
    };
    const stop = onImageLoad(repaint);
    const surface = canvas.current;
    const restored = () => {
      repaint();
      history.current = null;
    };
    surface?.addEventListener("contextrestored", restored);
    document.fonts?.addEventListener("loadingdone", repaint);
    let media: MediaQueryList | null = null;
    const watch = () => {
      media?.removeEventListener("change", changed);
      media =
        window.matchMedia?.(
          `(resolution: ${window.devicePixelRatio || 1}dppx)`,
        ) ?? null;
      media?.addEventListener("change", changed);
    };
    const changed = () => {
      watch();
      repaint();
    };
    watch();
    return () => {
      stop();
      surface?.removeEventListener("contextrestored", restored);
      document.fonts?.removeEventListener("loadingdone", repaint);
      media?.removeEventListener("change", changed);
      if (scheduled.current !== null) cancelAnimationFrame(scheduled.current);
      scheduled.current = null;
    };
  }, [schedule]);
  // The grid bitmap repeats. Keep the two origin guides fixed to world zero.
  const dpr = window.devicePixelRatio || 1;
  const { ox, oy } = deviceView(frame.view, dpr);
  return (
    <>
      {ox >= 0 && ox < frame.width * dpr && (
        <div
          className="canvas-axis vertical"
          aria-hidden="true"
          style={{ left: ox / dpr }}
        />
      )}
      {oy >= 0 && oy < frame.height * dpr && (
        <div
          className="canvas-axis horizontal"
          aria-hidden="true"
          style={{ top: oy / dpr }}
        />
      )}
      {frame.showGrid && (
        <canvas ref={grid} className="canvas-grid" aria-hidden="true" />
      )}
      <canvas ref={canvas} className="canvas-picture" aria-hidden="true" />
      <canvas
        ref={staging}
        width={0}
        height={0}
        aria-hidden="true"
        style={{ display: "none" }}
      />
    </>
  );
}
