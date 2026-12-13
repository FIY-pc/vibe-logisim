import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { onImageLoad, paintFrame, type Frame } from "./paint";

// Keep a slow picture off the React commit path. Eight milliseconds is
// half of a 60 Hz frame, leaving time for layout and compositing.
const immediateBudget = 8;

/** Paint committed frames only. Let a light pan, zoom or simulation change
 * reach the canvas immediately. Coalesce bursts and expensive frames. */
export function CanvasPicture({ frame }: { frame: Frame }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(frame);
  const painted = useRef<Frame | null>(null);
  const scheduled = useRef<number | null>(null);
  const cost = useRef(0);
  const draw = useCallback(() => {
    if (!canvas.current || painted.current === latest.current) return;
    const start = performance.now();
    paintFrame(canvas.current, latest.current, window.devicePixelRatio || 1);
    cost.current = performance.now() - start;
    painted.current = latest.current;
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
      (frame.view !== previous.view || frame.live !== previous.live) &&
      Boolean(frame.live) === Boolean(previous.live) &&
      !frame.hidden.size &&
      !frame.added.length &&
      !frame.moved &&
      !frame.ghosts.length
    )
      draw();
    // The callback coalesces any more changes before the next refresh.
    // With no further changes it does no work.
    schedule();
  }, [frame, draw, schedule]);
  useEffect(() => {
    const repaint = () => {
      painted.current = null;
      schedule();
    };
    const stop = onImageLoad(repaint);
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
      media?.removeEventListener("change", changed);
      if (scheduled.current !== null) cancelAnimationFrame(scheduled.current);
      scheduled.current = null;
    };
  }, [schedule]);
  return <canvas ref={canvas} className="canvas-picture" aria-hidden="true" />;
}
