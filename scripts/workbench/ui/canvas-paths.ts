import assert from "node:assert/strict";
import {
  paintFrame,
  program,
  type Frame,
} from "../../../apps/workbench/src/editor/paint";
import {
  CanvasRepaint,
  consistentRaster,
} from "../../../apps/workbench/src/editor/canvasRepaint";
import type { Op } from "../../../apps/workbench/src/editor/symbols";

// Observe the actual device-space path arguments, including curve controls.
// The DOM test environment has no rasterizer.
export function verifyCanvasPaths() {
  class Outline {
    points: number[][] = [];
    arc(...args: number[]) {
      this.points.push(args);
    }
    moveTo(...args: number[]) {
      this.points.push([0, ...args]);
    }
    lineTo(...args: number[]) {
      this.points.push([1, ...args]);
    }
    quadraticCurveTo(...args: number[]) {
      this.points.push([2, ...args]);
    }
    bezierCurveTo(...args: number[]) {
      this.points.push([3, ...args]);
    }
    closePath() {
      this.points.push([4]);
    }
  }

  const previous = Object.getOwnPropertyDescriptor(globalThis, "Path2D");
  Object.defineProperty(globalThis, "Path2D", {
    configurable: true,
    value: Outline,
  });
  try {
    const bounds = { x: 0, y: 0, width: 10, height: 10 };
    const read = (
      ops: Op[],
      scale: number,
      accelerateCanvas: boolean,
      live: Frame["live"] = null,
    ) => {
      const drawing = program({ bounds, ink: bounds, ports: [], ops });
      const strokes: Outline[] = [];
      const ctx = {
        clearRect() {},
        save() {},
        restore() {},
        setTransform() {},
        setLineDash() {},
        stroke(path: Outline) {
          strokes.push(path);
        },
      };
      const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
      const frame: Frame = {
        view: { x: 0, y: 0, scale },
        accelerateCanvas,
        width: 640,
        height: 480,
        hidden: new Set(),
        added: [],
        moved: null,
        live,
        scene: {
          parts: [],
          wires: [],
          dots: [],
          broken: [],
          ports: [],
          bounds: new Map(),
        },
        ghosts: Array.from({ length: 32 * 32 }, (_, i) => ({
          program: drawing,
          x: (i % 32) / 32 - 1,
          y: Math.floor(i / 32) / 32 - 1,
          alpha: 1,
        })),
      };
      paintFrame(canvas, frame, 1);
      if (!live) assert.equal(strokes.length, frame.ghosts.length * ops.length);
      assert(drawing.strokes.byOrigin.size <= 256);
      return strokes;
    };
    const ops: Op[] = [
      ["P", "M-2 3L-2.5 -4Q0 3 4 5C6.5 7 8 9 9.25 10ZQ1 2 5 6"],
      ["R", -3, 2, 5, 6],
    ];
    for (const scale of [1, 0.25, 1.25, 2, 1]) {
      const original = read(ops, scale, false);
      const reused = read(ops, scale, true);
      assert.deepEqual(reused, original);
      assert(new Set(reused).size < new Set(original).size);
    }
    // A full picture and a live update can encounter the same colored
    // wires in opposite orders. The same stroke must be on top.
    const crossing = new Map<
      string,
      readonly [number, number, number, number, string]
    >([
      ["a", [20, 100, 160, 100, "#00d200"]],
      ["b", [90, 40, 90, 180, "#006e00"]],
    ]);
    const live = { wires: crossing, dots: new Map(), components: new Map() };
    const paths = read([], 1, true, live);
    assert.equal(paths.length, 2);
    assert.deepEqual(
      read([], 1, true, { ...live, wires: new Map([...crossing].reverse()) }),
      paths,
    );
    verifyRasterGuard();
    verifyCanvasRepaint();
    // A large coordinate must not mask another endpoint crossing a pixel.
    const far: Op[] = [["L", 2 ** 54, 3, 0.25, 4]];
    assert.deepEqual(read(far, 1, true), read(far, 1, false));
  } finally {
    if (previous) Object.defineProperty(globalThis, "Path2D", previous);
    else Reflect.deleteProperty(globalThis, "Path2D");
  }
}

// Run the real paint loop against a recording context. The domain of a
// repaint includes the old symbol, the new ink and overlapping neighbors.
function verifyCanvasRepaint() {
  const stroke: Op[] = [["L", 0, 0, 3, 10]];
  const symbol = program({
    ops: stroke,
    bounds: { x: 0, y: 0, width: 3, height: 10 },
    ink: { x: 0, y: 0, width: 3, height: 10 },
    ports: [],
  });
  const live: NonNullable<Frame["live"]> = {
    wires: new Map(),
    dots: new Map(),
    components: new Map(),
  };
  const parts = Array.from({ length: 160 }, (_, i) => {
    const x = 100 + 40 * (i % 20),
      y = 100 + 60 * Math.floor(i / 20),
      id = String(i);
    live.components.set(id, stroke);
    return {
      x,
      y,
      id,
      when: [],
      program: symbol,
      ink: { x, y, width: 3, height: 10 },
    };
  });
  live.components.set("1", [["T", "before", -35, 7]]);
  live.components.set("6", [["L", -145, 0, 0, 5]]);
  live.wires.set("w", [95, 100, 135, 100, "#000000"]);
  const frame: Frame = {
    view: { x: 0, y: 0, scale: 1 },
    width: 1000,
    height: 600,
    accelerateCanvas: true,
    live,
    hidden: new Set(),
    moved: null,
    added: [],
    ghosts: [],
    scene: {
      parts,
      wires: [],
      dots: [],
      broken: [],
      bounds: new Map(),
      ports: [],
      wireStarts: new Set(),
    },
  };
  let cleared: number[] = [];
  let copied: number[] = [];
  const strokes = new Set<number>();
  const ctx = {
    canvas: null as unknown as HTMLCanvasElement,
    clearRect(...rect: number[]) {
      cleared = rect;
    },
    save() {},
    restore() {},
    setLineDash() {},
    fillText() {},
    fill() {},
    translate() {},
    transform() {},
    setTransform(...m: number[]) {
      this.origin = m[4];
    },
    origin: 0,
    stroke() {
      strokes.add(this.origin);
    },
    drawImage(_src: HTMLCanvasElement, ...rect: number[]) {
      copied = rect;
    },
    measureText() {
      return {
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: 60,
        actualBoundingBoxAscent: 16,
        actualBoundingBoxDescent: 2,
      };
    },
  };
  const canvas = (ctx.canvas = {
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement);
  const staging = { ...ctx, clearRect() {} };
  const layer = (staging.canvas = {
    getContext: () => staging,
  } as unknown as HTMLCanvasElement);
  const state = new CanvasRepaint(layer);
  const draw = (full = true, overrides: Partial<Frame> = {}) => {
    cleared = [];
    copied = [];
    strokes.clear();
    paintFrame(canvas, { ...frame, live: { ...live }, ...overrides }, 1, state);
    assert.deepEqual(copied, full ? [] : [...cleared, ...cleared]);
    if (full) assert.deepEqual(cleared, [0, 0, 1000, 600]);
  };
  draw();
  // Several deltas accumulate on the same maps before one canvas draw.
  live.components.set("1", [["T", "after", 10, 7]]);
  live.components.set("2", [["L", 0, 0, 25, 0]]);
  live.wires.set("w", [95, 100, 135, 100, "#00d200"]);
  draw(false);
  const [x, y, w, h] = cleared;
  assert(x < 95 && x + w > 210 && y < 91 && y + h > 109);
  assert(strokes.has(100) && strokes.has(340) && !strokes.has(660));
  // Changing a junction, replacing the maps, moving and disabling the
  // option all repaint in full. A new history cannot reuse stale pixels.
  live.dots.set("d", [95, 100, "#000000"]);
  draw();
  live.dots.set("d", [95, 100, "#006e00"]);
  draw();
  draw(true, { live: { ...live, components: new Map(live.components) } });
  draw(true, { view: { ...frame.view, x: 3 } });
  draw();
  live.components.set("1", stroke);
  draw(true, { accelerateCanvas: false });
  assert.equal(layer.width, 0);
  draw();
  live.components.set("1", [["T", "turned", 0, 0, [0, 1, -1, 0]]]);
  draw();
  draw(true, { hidden: new Set(["1"]) });
  live.components.set("1", stroke);
  draw();
  live.components.set("1", [["L", 0, 0, 950, 500]]);
  draw();
  state.reset();
  live.components.set("1", stroke);
  draw();

  verifyDragBackgrounds(frame);
}

// A routed move can hide a different set of wires from the same drag
// before the route arrives. Only the stationary ink may be reused.
function verifyDragBackgrounds(frame: Frame) {
  const scene = frame.scene!;
  const history = new CanvasRepaint(null);
  const log: string[] = [];
  const layers: { width: number; lose: () => void }[] = [];
  const canvas = {
    ownerDocument: {
      createElement(name: string) {
        assert.equal(name, "canvas");
        const id = layers.length;
        const layer = {
          width: 0,
          lose: () => {},
          addEventListener(type: string, handler: () => void) {
            assert.equal(type, "contextlost");
            this.lose = handler;
          },
          getContext: () => ({
            canvas: layer,
            clearRect() {},
            drawImage() {
              log.push(`store${id}`);
            },
          }),
        };
        layers.push(layer);
        return layer;
      },
    },
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  const ctx = {
    canvas,
    x: 0,
    clearRect() {},
    save() {},
    restore() {},
    setLineDash() {},
    setTransform(...m: number[]) {
      this.x = m[4];
    },
    stroke() {
      log.push(String(this.x));
    },
    drawImage(layer: (typeof layers)[number]) {
      log.push(`show${layers.indexOf(layer)}`);
    },
  };
  const drag: Frame = {
    ...frame,
    live: null,
    moved: { delta: { x: 13, y: 0 }, parts: [scene.parts[0]], wires: [] },
  };
  const paint = (ids: string[], overrides: Partial<Frame> = {}, dpr = 1) => {
    log.length = 0;
    const next = { ...drag, hidden: new Set(ids), ...overrides };
    const expected = history.canRestore(next, dpr);
    paintFrame(canvas, next, dpr, history);
    assert.equal(log[0].startsWith("show"), !!expected);
    return [...log];
  };
  const a = ["0"],
    b = ["0", "1"];
  assert.equal(paint(a).length, 160);
  assert.equal(paint(b).length, 159);
  assert.equal(layers.length, 0);
  assert.deepEqual(paint(a).slice(-2), ["store0", "113"]);
  assert.deepEqual(paint(b).slice(-2), ["store1", "113"]);
  assert.deepEqual(paint(["1", "0"]), ["show1", "113"]);
  assert.equal(paint(["0", "2"]).length, 159);
  assert.deepEqual(
    paint(a, {
      moved: { ...drag.moved!, delta: { x: 17, y: 0 } },
      ghosts: [{ program: scene.parts[0].program, x: 41, y: 10, alpha: 1 }],
    }),
    ["show0", "117", "41"],
  );
  layers[0].lose();
  assert.deepEqual(paint(a).slice(-2), ["store0", "113"]);
  assert.deepEqual(paint(a), ["show0", "113"]);
  assert.equal(paint(a, { view: { ...frame.view, x: 1 } }).length, 160);
  assert(layers.every((l) => !l.width));
  for (const override of [
    { scene: { ...scene } },
    { live: { wires: new Map(), dots: new Map(), components: new Map() } },
    { moved: null },
    { accelerateCanvas: false },
  ]) {
    paint(a);
    paint(a);
    assert.equal(paint(a)[0].startsWith("show"), true);
    assert(paint(a, override).length > 100);
    assert(layers.every((l) => !l.width));
  }
  for (const ids of [a, b, a, b, a, b]) paint(ids, {}, 2.5);
  assert.equal(layers.filter((l) => l.width > 0).length, 1);
  for (let i = 0; i < 4; i++) assert.equal(paint(a, {}, 4).length, 160);
  assert(layers.every((l) => !l.width));
  history.reset();
}

function verifyRasterGuard() {
  function context(mode: "same" | "different" | "blank" | "blocked") {
    return () =>
      ({
        getContext: (
          _name: string,
          options?: CanvasRenderingContext2DSettings,
        ) => {
          const read = options?.willReadFrequently ?? false;
          return {
            beginPath() {},
            arc() {},
            fill() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            getContextAttributes: () => ({ willReadFrequently: read }),
            getImageData() {
              if (mode === "blocked") throw new Error("No readback");
              return {
                data: new Uint8ClampedArray([
                  0,
                  0,
                  0,
                  mode === "blank" ? 0 : mode === "different" && read ? 2 : 1,
                ]),
              };
            },
          };
        },
      }) as unknown as OffscreenCanvas;
  }
  assert(consistentRaster(context("same")));
  assert(!consistentRaster(context("different")));
  assert(!consistentRaster(context("blank")));
  assert(!consistentRaster(context("blocked")));
}
