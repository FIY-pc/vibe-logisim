import assert from "node:assert/strict";
import {
  paintFrame,
  program,
  type Frame,
} from "../../../apps/workbench/src/editor/paint";
import type { Op } from "../../../apps/workbench/src/editor/symbols";

// Observe the actual device-space path arguments, including curve controls.
// The DOM test environment has no rasterizer.
export function verifyCanvasPaths() {
  class Outline {
    points: number[][] = [];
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
    const read = (ops: Op[], scale: number, accelerateCanvas: boolean) => {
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
        live: null,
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
      assert.equal(strokes.length, frame.ghosts.length * ops.length);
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
    // A large coordinate must not mask another endpoint crossing a pixel.
    const far: Op[] = [["L", 2 ** 54, 3, 0.25, 4]];
    assert.deepEqual(read(far, 1, true), read(far, 1, false));
  } finally {
    if (previous) Object.defineProperty(globalThis, "Path2D", previous);
    else Reflect.deleteProperty(globalThis, "Path2D");
  }
}
