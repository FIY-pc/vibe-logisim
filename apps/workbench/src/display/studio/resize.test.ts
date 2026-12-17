import assert from "node:assert/strict";
import test from "node:test";
import type { GroupLayer, ImageLayer, ShapeLayer } from "./definition.ts";
import { handles, resizeBox } from "./resize.ts";

const shape: ShapeLayer = {
  id: "shape",
  kind: "rect",
  fill: "#456789",
  x: 60,
  y: 30,
  width: 80,
  height: 40,
};
const image: ImageLayer = {
  id: "image",
  kind: "image",
  source: "asset",
  x: 60,
  y: 30,
  width: 80,
  height: 40,
  flipX: true,
};

test("static sides preserve the opposite edge, including at a rotated anchor", () => {
  for (const [anchor, x] of [
    ["left", 60],
    ["center", 65],
    ["right", 70],
  ] as const) {
    const layer = { ...shape, anchor };
    assert.deepEqual(
      resizeBox(layer, 0).drag([layer], handles.e, 10, 12, false),
      [{ ...layer, x, width: 90 }],
    );
  }
  const turned = { ...shape, angle: 90 };
  assert.deepEqual(
    resizeBox(turned, 90).drag([turned], handles.nw, 10, -20, false),
    [{ ...turned, width: 100, height: 50, x: 65, y: 20 }],
  );
});

test("formula axes remain expressions and their anchor is fixed", () => {
  const layer = {
    ...shape,
    kind: "ellipse" as const,
    x: "Q * 4",
    height: "Q + 10",
  };
  const box = resizeBox(layer, 0);
  assert.equal(box.enabled(handles.s), false);
  assert.equal(box.enabled(handles.ne), false);
  assert.equal(box.enabled(handles.w), true);
  const original = [layer];
  assert.equal(box.drag(original, handles.se, 10, 10, false), original);
  assert.equal(box.drag(original, handles.w, 0, 0, false), original);
  assert.deepEqual(box.drag(original, handles.w, -20, 10, false), [
    { ...layer, width: 120 },
  ]);
  const aligned = { ...layer, anchor: "left" as const };
  assert.equal(resizeBox(aligned, 0).enabled(handles.w), false);
  assert.deepEqual(
    resizeBox(aligned, 0).drag([aligned], handles.e, 10, 12, false),
    [{ ...aligned, width: 90 }],
  );
});

test("corner drags preserve image proportions and flips, including inside groups", () => {
  const layer = { ...image, x: "Q[2:0]", y: "Q[5:3]" };
  const group: GroupLayer = {
    id: "all",
    kind: "group",
    x: "Q * 5",
    y: 85,
    children: [shape, layer],
  };
  const box = resizeBox(layer, 0);
  assert.deepEqual(box.drag([group], handles.se, 20, 10, false), [
    { ...group, children: [shape, { ...layer, width: 120, height: 60 }] },
  ]);
  assert.deepEqual(box.drag([group], handles.se, 20, 0, true), [
    { ...group, children: [shape, { ...layer, width: 120 }] },
  ]);
  assert.deepEqual(box.drag([group], handles.s, 0, -50, false), [
    { ...group, children: [shape, { ...layer, height: 1 }] },
  ]);
});

test("shrinking past the opposite corner stops at the proportional minimum", () => {
  assert.deepEqual(
    resizeBox(image, 0).drag([image], handles.se, -100, -100, false),
    [{ ...image, width: 2, height: 1, x: 21, y: 10.5 }],
  );
});
