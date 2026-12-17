import assert from "node:assert/strict";
import test from "node:test";
import { groupLayers, ungroup, planFollow } from "./arrange.ts";
import { compile, type Scalar } from "./formula.ts";
import type { ShapeLayer } from "./definition.ts";

const inputs = [{ name: "Q", width: 8 }];
const frame = (q: number) => ({ Q: q.toString(2).padStart(8, "0") });
const read = (value: Scalar, q: number) =>
  compile(value, inputs).evaluate(frame(q));
const rect = (id: string, x: Scalar, y: Scalar = 28): ShapeLayer => ({
  id,
  x,
  y,
  kind: "rect",
  width: 12,
  height: 8,
  fill: "#000000",
});

test("the fixed layout determines each axis once, including hidden layers and dynamic sizes", () => {
  const objects = [
    { ...rect("a", 30, "Q"), anchor: "left" as const, visible: 0 },
    { ...rect("b", "10 * 2", 20), width: "Q", anchor: "bottom" as const },
    rect("c", "Q[0] ? 100 : 0", 77),
  ];
  const saved = structuredClone(objects);
  const group = groupLayers(objects, "g", inputs);
  assert.equal(group.x, 31); // 20 .. 42
  assert.equal(group.y, 47); // 12 .. 81
  assert.deepEqual(ungroup(group), saved);
  assert.deepEqual(objects, saved);
  assert.equal(groupLayers(objects.slice().reverse(), "g", inputs).x, 31);
  const moving = groupLayers(
    [rect("a", "Q[0]"), rect("b", "Q[1]")],
    "g",
    inputs,
  );
  assert.equal(moving.x, 0);
  assert.equal(moving.y, 28);
  assert.equal(moving.children[0].x, "Q[0]");
  const line = {
    ...rect("line", 10),
    kind: "line" as const,
    anchor: "left" as const,
    width: -12,
  };
  assert.equal(groupLayers([line, rect("other", "Q")], "g", inputs).x, 4);
});

test("ungroup expands position and visibility for every frame, with conditional precedence intact", () => {
  const layers = [
    { ...rect("a", "Q[3:0] * 3", 10), visible: "Q[1] || Q[2]" },
    rect("b", 15, "Q[4] ? -8 : 4"),
  ];
  const group = groupLayers(layers, "g", inputs);
  const entered = structuredClone(group);
  const result = ungroup({
    ...group,
    x: "Q[7:4] * 2",
    y: "Q[0] ? 7 : 13",
    visible: "Q[0] ? 0 : 1",
  });
  for (let q = 0; q < 256; q++) {
    const x = (q >> 4) * 2,
      y = q & 1 ? 7 : 13;
    assert.equal(read(result[0].x, q), x + (q & 15) * 3 - 15);
    assert.equal(read(result[0].y, q), y);
    assert.equal(read(result[1].x, q), x);
    assert.equal(read(result[1].y, q), y + (q & 16 ? -8 : 4) - 10);
    assert.equal(read(result[0].visible!, q), Number(!(q & 1) && !!(q & 6)));
    assert.equal(read(result[1].visible!, q), Number(!(q & 1)));
  }
  assert.deepEqual(group, entered);
});

const route = "Q[3:0] * 9 + 5";
test("adopting a member works before wiring and preserves independent local motion", () => {
  const layers = [
    rect("base", route, 20),
    rect("label", "(9 * Q[3:0]) - 2", "Q[7:4]"),
    rect("level", "Q[3:0] * 9 + 5 - Q[7:4] * 6 / 2", 30),
  ];
  const group = groupLayers(layers, "g", inputs);
  const moved = { ...group, x: 5 };
  const next = planFollow(moved, "base", "x", inputs, {}).apply();
  assert.deepEqual(
    next.children.map((c) => c.y),
    moved.children.map((c) => c.y),
  );
  assert.equal(next.children[0].x, 0);
  assert.equal(next.children[1].x, -7);
  assert.equal(read(next.x, 6), 64);
  const [base, label, level] = ungroup({ ...next, x: "Q[3:0]*11 + 10" });
  for (let q = 0; q < 256; q++) {
    const x = (q & 15) * 11 + 10;
    assert.equal(read(base.x, q), x);
    assert.equal(read(label.x, q), x - 7);
    assert.equal(read(level.x, q), x - 3 * (q >> 4));
    assert.equal(read(label.y, q), q >> 4);
  }
});

test("only an explicit distance can overwrite unproven motion or replace missing data", () => {
  const group = groupLayers(
    [rect("a", route), rect("b", "Q[7:4] * 9 + 5"), rect("c", 23)],
    "g",
    inputs,
  );
  const saved = structuredClone(group);
  const start = frame(0x22),
    later = frame(0x25);
  assert.deepEqual(
    planFollow(group, "a", "x", inputs, start).issues.map((i) => [
      i.member.id,
      i.distance,
    ]),
    [["b", 0]],
  );
  assert.throws(
    () => planFollow(group, "a", "x", inputs, start).apply(),
    /相对位置/,
  );
  assert.deepEqual(
    planFollow(group, "a", "x", inputs, later).issues.map((i) => i.distance),
    [-27],
  );
  const changed = planFollow(group, "a", "x", inputs, later).apply([0]);
  assert.deepEqual(
    changed.children.map((c) => c.x),
    [0, 0, -27],
  );
  assert.equal(changed.x, route);
  assert.throws(
    () => planFollow(group, "a", "x", inputs, { Q: "000xE111" }).apply([0]),
    /相对位置/,
  );
  const offline = planFollow(group, "a", "x", inputs, {}).apply([-6, 7]);
  assert.deepEqual(
    offline.children.map((c) => c.x),
    [0, -6, 7],
  );
  assert.deepEqual(group, saved);
  for (const formula of [
    route + " + Q[3]",
    route + " - Q[7:4]/3",
    route + " + Q[4]*Q[5]",
    "Q[0] ? 1 : 2",
  ]) {
    const ambiguous = groupLayers(
      [rect("a", route), rect("b", formula)],
      "g",
      inputs,
    );
    assert.throws(
      () => planFollow(ambiguous, "a", "x", inputs, start).apply(),
      /相对位置/,
    );
  }
});

test("a single member can locate both axes without flattening an independent width", () => {
  const layers = [
    rect("base", route, "Q[7:4] * 3 + 48"),
    {
      ...rect("bar", route + " - Q[7:4]*4/2", "Q[7:4]*3 + 20"),
      anchor: "left" as const,
      width: "Q[7:4]*4",
    },
  ];
  const group = groupLayers(layers, "g", inputs);
  const result = planFollow(group, "base", "xy", inputs, {}).apply();
  assert.deepEqual([result.x, result.y], [layers[0].x, layers[0].y]);
  assert.deepEqual(
    result.children.map((m) => [m.x, m.y]),
    [
      [0, 0],
      ["Q[7:4] * -2", -28],
    ],
  );
  for (let q = 0; q < 256; q++) {
    const [base, bar] = ungroup({ ...result, x: "Q[3:0] * 11 + 5" });
    assert.equal(read(bar.x, q) + 2 * (q >> 4), read(base.x, q));
    assert.equal(read(bar.y, q) + 28, read(base.y, q));
  }
});

test("conflicting coordinates use one input snapshot and apply together", () => {
  const group = groupLayers(
    [
      rect("base", route, "Q[7:4]"),
      rect("badge", "Q[7:4]", "Q[3:0]"),
      rect("static", 48, 10),
    ],
    "g",
    inputs,
  );
  const saved = structuredClone(group);
  const batch = frame(0x72);
  const plan = planFollow(group, "base", "xy", inputs, batch);
  batch.Q = frame(0x12).Q;
  assert.deepEqual(
    plan.issues.map((i) => [i.axis, i.distance]),
    [
      ["x", -16],
      ["y", -5],
    ],
  );
  assert.throws(() => plan.apply([-16]), /Y 相对位置/);
  assert.throws(() => plan.apply([-16, Infinity]), /Y 相对位置/);
  const result = plan.apply([-17, -5]);
  assert.deepEqual(
    result.children.map((m) => [m.x, m.y]),
    [
      [0, 0],
      [-17, -5],
      [25, 3],
    ],
  );
  assert.deepEqual(group, saved);
});
