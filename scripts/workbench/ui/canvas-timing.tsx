import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CanvasPicture } from "../../../apps/workbench/src/editor/CanvasPicture";
import {
  gridStep,
  paintGrid,
  snap,
  type GridBitmap,
} from "../../../apps/workbench/src/editor/grid";
import type { Frame } from "../../../apps/workbench/src/editor/paint";

/** Drive browser refreshes independently of React commits. jsdom has no
 * rasterizer, so count entry into the painter on this particular canvas. */
export async function verifyCanvasTiming() {
  verifyGrid();
  const container = document.createElement("div");
  const root = createRoot(container);
  const request = globalThis.requestAnimationFrame;
  const cancel = globalThis.cancelAnimationFrame;
  const pending = new Map<number, FrameRequestCallback>();
  let token = 0;
  let paints = 0;
  let hidden = false;
  const refresh = () => {
    const callbacks = [...pending.values()];
    pending.clear();
    for (const callback of callbacks) callback(performance.now());
  };
  const scene: Frame["scene"] = {
    parts: [],
    wires: [],
    dots: [],
    broken: [],
    bounds: new Map(),
    ports: [],
  };
  const show = async (x: number, changes: Partial<Frame> = {}) => {
    const frame: Frame = {
      width: 640,
      height: 400,
      view: { x, y: 0, scale: 1 },
      scene,
      hidden: new Set(),
      moved: null,
      added: [],
      ghosts: [],
      live: null,
      accelerateCanvas: true,
      ...changes,
    };
    await act(async () => root.render(<CanvasPicture frame={frame} />));
  };
  try {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });
    globalThis.requestAnimationFrame = (fn) => {
      pending.set(++token, fn);
      return token;
    };
    globalThis.cancelAnimationFrame = (id) => void pending.delete(id);
    await show(0);
    const canvas = container.querySelector("canvas")!;
    Object.defineProperty(canvas, "getContext", {
      value: () => {
        paints++;
        return null;
      },
    });
    refresh();
    assert.equal(paints, 1);
    await show(1);
    assert.equal(paints, 2, "First pan should paint with the grid");
    refresh();
    assert.equal(paints, 2, "Already painted the committed frame");
    await show(2);
    await show(3);
    await show(4);
    assert.equal(paints, 3);
    assert.equal(pending.size, 1);
    refresh();
    assert.equal(paints, 4, "Catch up once after a burst of commits");
    hidden = true;
    await show(5);
    assert.equal(paints, 4);
    hidden = false;
    refresh();
    assert.equal(paints, 5);
    await show(6, { accelerateCanvas: false });
    await show(7, { accelerateCanvas: false });
    assert.equal(paints, 5);
    refresh();
    assert.equal(paints, 6);
    await show(8, {
      live: { wires: new Map(), dots: new Map(), components: new Map() },
    });
    assert.equal(paints, 6, "A live run keeps the regular refresh cadence");
    refresh();
    assert.equal(paints, 7);
    await show(9, { width: 800 });
    assert.equal(paints, 7);
  } finally {
    await act(async () => root.unmount());
    globalThis.requestAnimationFrame = request;
    globalThis.cancelAnimationFrame = cancel;
    Reflect.deleteProperty(document, "hidden");
  }
  assert.equal(pending.size, 0);
}

// Compare the raster dots after translation with the device-pixel centres
// of wire endpoints. A fractional repeat must not drift over long distances.
function verifyGrid() {
  const canvas = document.createElement("canvas");
  const dots = new Set<string>();
  let paints = 0;
  const context = {
    clearRect() {
      paints++;
      dots.clear();
    },
    fillRect(x: number, y: number, w: number, h: number) {
      dots.add([Math.floor(x + w / 2), Math.floor(y + h / 2)].join(","));
    },
  };
  Object.defineProperty(canvas, "getContext", { value: () => context });
  let cache: GridBitmap | null = null;
  const draw = (x: number, scale: number, dpr: number) => {
    const view = { x, y: -17.62, scale };
    cache = paintGrid(canvas, { view, width: 940, height: 260 }, dpr, cache);
    const [dx, dy] = canvas.style.transform
      .match(/[-.\d]+(?=px)/g)!
      .map(Number);
    const k = scale * dpr;
    const step = gridStep(scale);
    assert.equal(snap(step), step);
    for (let i = Math.ceil(x / step) * step; i < x + 940 / scale; i += step) {
      const px = Math.floor(i * k + Math.round(-x * k)) - Math.round(dx * dpr);
      const py =
        Math.floor(step * k + Math.round(-view.y * k)) - Math.round(dy * dpr);
      assert.ok(
        dots.has([px, py].join(",")),
        "Grid and wire endpoint diverged",
      );
    }
  };
  draw(-64, 2, 1);
  draw(2003.6, 2, 1);
  assert.equal(paints, 1, "Whole-pixel repeat only translates the grid");
  draw(-69.45, 1.37, 1.5);
  draw(-31, 1.37, 1.5);
  assert.equal(paints, 2, "Small fractional pans reuse the bitmap");
  draw(1020, 1.37, 1.5);
  draw(1020, 1.37, 2);
  draw(1030, 0.47, 2);
  assert.equal(
    paints,
    5,
    "Rebuild on a large fractional pan, DPI or zoom change",
  );
  assert.equal(gridStep(0.47), 20);
  assert.equal(snap(13), 10, "Zooming out changes dot density only");
}
