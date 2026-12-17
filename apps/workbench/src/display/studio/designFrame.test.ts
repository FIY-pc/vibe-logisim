import test from "node:test";
import assert from "node:assert/strict";
import { displayFrame } from "./frame.ts";
import { editFrame } from "./designFrame.ts";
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
    const preview = editFrame(d, { A }, []);
    assert.equal(preview.stage[0].asset, "card");
    assert.equal(preview.empty, true);
    const { stage } = editFrame(d, { A }, ["moving"]);
    assert.deepEqual(
      [stage[1].x, stage[1].y, stage[1].asset],
      [120, 31, "dot"],
    );
    assert(displayFrame(d, { A }).every((i) => i.hidden));
  }
  assert.equal(JSON.stringify(d), original);
});
test("A real input replaces design samples, including deliberate hiding and errors", () => {
  const shown = editFrame(d, { A: "0001" }, ["moving"]);
  assert.equal(shown.stage[1].x, 15);
  assert.equal(shown.empty, false);
  assert.deepEqual(shown.stage, displayFrame(d, { A: "0001" }));
  const changed = editFrame(d, { A: "0001" }, ["moving"], {
    id: "moving",
    key: "card",
  });
  assert.equal(changed.stage[1].asset, "card");
  assert.equal(displayFrame(d, { A: "0001" })[1].asset, "dot");
  assert(
    editFrame(d, { A: "0001" }, ["moving"], { id: "moving", key: null })
      .stage[1].hidden,
  );
  assert(displayFrame(d, { A: "xxxx" })[1].issue);
});
