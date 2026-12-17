import test from "node:test";
import assert from "node:assert/strict";
import { displayFrame } from "./frame.ts";
import { editFrame, initialViews } from "./designFrame.ts";
import type { DisplayDefinition } from "./definition.ts";

const d: DisplayDefinition = {
  version: 1,
  size: [240, 100],
  inputs: [{ name: "A", width: 4 }],
  update: "live",
  assets: { card: "card.png", dot: "dot.png" },
  layers: [
    {
      kind: "image",
      id: "fixed",
      x: 120,
      y: 50,
      width: 240,
      height: 100,
      source: { index: "A", frames: { 0: null, 1: "card" } },
    },
    {
      kind: "image",
      id: "moving",
      x: "A * 15",
      y: 31,
      width: 18,
      height: 18,
      source: { index: "A", frames: { 0: null, 1: "dot" } },
    },
  ],
};
test("An unstarted display and a legitimate all-hidden frame both expose editable artwork", () => {
  const original = JSON.stringify(d);
  for (const A of [null, "0000"]) {
    assert(displayFrame(d, { A }).every((i) => i.hidden));
    const views = new Map(initialViews(d, displayFrame(d, { A })));
    const preview = editFrame(d, { A }, views);
    assert.equal(preview.stage[0].asset, "card");
    assert.equal(preview.showingSample, true);
    views.set("moving", { visible: true });
    const { stage } = editFrame(d, { A }, views);
    assert.deepEqual(
      [stage[1].x, stage[1].y, stage[1].asset],
      [120, 31, "dot"],
    );
    assert(displayFrame(d, { A }).every((i) => i.hidden));
  }
  assert.equal(JSON.stringify(d), original);
});
test("A real input replaces design samples, including deliberate hiding and errors", () => {
  const values = { A: "0001" };
  const frame = displayFrame(d, values);
  const shown = editFrame(d, values, initialViews(d, frame));
  assert.equal(shown.stage[1].x, 15);
  assert.equal(shown.showingSample, false);
  assert.deepEqual(shown.stage, frame);
  const view = new Map([["moving", { visible: true, number: 0 }]]);
  assert(editFrame(d, values, view).stage[1].hidden);
  assert.equal(displayFrame(d, values)[1].asset, "dot");
  assert(displayFrame(d, { A: "xxxx" })[1].issue);
});
test("A new readout does not evict the background or reset a chosen picture", () => {
  const values = { A: "0000" };
  const view = new Map(initialViews(d, displayFrame(d, values)));
  const added = structuredClone(d);
  added.layers.push({
    kind: "text",
    id: "readout",
    x: 120,
    y: 41,
    color: "#000000",
    size: 24,
    content: "{A}",
  });
  const obj = added.layers[1];
  assert(obj.kind === "image" && typeof obj.source !== "string");
  obj.source.frames[2] = "card";
  view.set("moving", { visible: true, number: 2 });
  const { stage } = editFrame(added, values, view);
  assert.equal(stage[0].asset, "card");
  assert.equal(stage[1].asset, "card");
  assert.equal(stage[2].text, "0");
  view.set("fixed", { visible: false });
  assert(editFrame(added, values, view).stage[0].hidden);
  assert.equal(editFrame(added, values, view).stage[1].asset, "card");
  assert(editFrame(added, values, new Map()).stage[1].hidden);
});
test("Hidden sprites with no known coordinates occupy separate illustration slots", () => {
  const board = structuredClone(d);
  const item = board.layers[1];
  assert(item.kind === "image");
  item.y = "A";
  for (let i = 0; i < 4; i++) board.layers.push({ ...item, id: "item" + i });
  const view = new Map(board.layers.map((l) => [l.id, { visible: true }]));
  const before = JSON.stringify(board);
  const stage = editFrame(board, { A: "0000" }, view).stage;
  assert.equal(new Set(stage.slice(1).map((i) => i.x + "," + i.y)).size, 5);
  view.set("moving", { visible: false });
  const after = editFrame(board, { A: "0000" }, view).stage;
  assert.deepEqual(after.slice(2), stage.slice(2));
  assert.equal(JSON.stringify(board), before);
  assert(displayFrame(board, { A: "0000" }).every((i) => i.hidden));
});
test("An illustration preserves fixed local offsets when its group has no position yet", () => {
  const base = d.layers[0];
  assert(base.kind === "image");
  const definition: DisplayDefinition = {
    ...d,
    layers: [
      {
        kind: "group",
        id: "pair",
        x: "A",
        y: "A",
        children: [
          { ...base, id: "left", x: -10, y: 3 },
          { ...base, id: "right", x: 10, y: 5 },
        ],
      },
    ],
  };
  const frame = displayFrame(definition, { A: null });
  const preview = editFrame(
    definition,
    { A: null },
    initialViews(definition, frame),
  );
  assert.deepEqual(
    preview.stage.map((i) => [i.x, i.y]),
    [
      [110, 53],
      [130, 55],
    ],
  );
  assert(preview.placed);
});

test("the editor can reveal a hidden shape with its own centered readout", () => {
  const board: DisplayDefinition = {
    ...d,
    layers: [
      {
        kind: "ellipse",
        id: "lamp",
        visible: 0,
        x: 50,
        y: 20,
        width: 80,
        height: 40,
        fill: "#223344",
        content: "A {A}",
        size: "10+A",
      },
    ],
  };
  const values = { A: "0010" };
  const frame = displayFrame(board, values);
  const [lamp] = editFrame(board, values, initialViews(board, frame)).stage;
  assert.deepEqual(
    [lamp.text, lamp.textSize, lamp.textColor],
    ["A 2", 12, "#ffffff"],
  );
  assert(frame[0].hidden);
  assert.equal(frame[0].text, undefined);
});
