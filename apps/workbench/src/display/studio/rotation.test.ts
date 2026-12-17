import test from "node:test";
import assert from "node:assert/strict";
import { rotateLayer } from "./rotation.ts";
import type { GroupLayer, ShapeLayer } from "./definition.ts";

const shape: ShapeLayer = {
  id: "a",
  kind: "ellipse",
  width: 18,
  height: 30,
  anchor: "left",
  x: "Q",
  y: 5,
  fill: "#008080",
  content: "{Q}",
};
const pivot = { x: 40, y: 20 },
  top = { x: 42, y: 10 },
  right = { x: 50, y: 22 };

test("rotation follows the grabbed point about a member's resolved anchor", () => {
  const group: GroupLayer = {
    id: "g",
    kind: "group",
    x: 30,
    y: 15,
    children: [shape],
  };
  const rotated = rotateLayer([group], shape, pivot, top, right, false);
  assert.deepEqual(rotated, [
    { ...group, children: [{ ...shape, angle: 90 }] },
  ]);
  assert.equal(shape.angle, undefined);
});

test("rotation leaves formulas, clicks and the exact pivot alone", () => {
  const layer = { ...shape, angle: "Q * 90" };
  const original = [layer, shape];
  assert.equal(
    rotateLayer(original, layer, pivot, top, right, false),
    original,
  );
  assert.equal(rotateLayer(original, shape, pivot, top, top, true), original);
  assert.equal(
    rotateLayer(original, shape, pivot, top, pivot, false),
    original,
  );
});

test("rotation snaps the resulting angle and crosses the negative horizontal axis smoothly", () => {
  const layer = { ...shape, angle: 16 };
  const start = { x: 30, y: 21 },
    end = { x: 30, y: 19 };
  for (const [snap, angle] of [
    [true, 30],
    [false, 27],
  ] as const) {
    assert.deepEqual(rotateLayer([layer], layer, pivot, start, end, snap), [
      { ...shape, angle },
    ]);
  }
});
