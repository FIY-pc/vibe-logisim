import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BitReading, Capture, Project } from "../node.ts";

test("a capture alone supports indexing and reordering all four states", () => {
  const [sample] = Capture.fromJSON({
    kind: "capture",
    version: 1,
    runs: [
      {
        document: "doc",
        revision: "rev",
        dependencies: "deps",
        circuit: "main",
        engine: "rust",
        run: "one",
        epoch: 0,
        drives: {},
        initial: {},
        observe: { W: { path: [], component: "out", port: 0 } },
        batches: [],
      },
    ],
    samples: [[0, 0, 0, { W: "xe10" }]],
  }).samples;
  assert.equal(sample.bits("W"), "xe10");
  assert.throws(() => sample.read("W"), { code: "UNKNOWN" });
  const all = sample.selectBits("W");
  assert.deepEqual(
    all.map((b) => b.value),
    ["0", "1", "e", "x"],
  );
  assert.ok(Object.isFrozen(all));
  function* order() {
    yield* [2, 0, 2, 3];
  }
  const picked = sample.selectBits("W", order());
  assert.ok(
    picked.every((b) => b instanceof BitReading && b.sample === sample),
  );
  assert.deepEqual(
    picked.map((b) => [b.signal, b.index, b.value]),
    [
      ["W", 2, "e"],
      ["W", 0, "0"],
      ["W", 2, "e"],
      ["W", 3, "x"],
    ],
  );
  assert.equal(sample.bit("W", 2).value, "e");
  assert.ok(Object.isFrozen(picked[0]));
  assert.throws(() => JSON.stringify(picked[0]), /Capture/);
  assert.throws(() => JSON.stringify({ picked }), /Capture/);
  assert.deepEqual(sample.selectBits("W", []), []);
  assert.throws(() => sample.selectBits("w", []), { code: "NOT_FOUND" });
  assert.throws(() => sample.bit("toString", 0), { code: "NOT_FOUND" });
  for (const index of [-1, 4, 0.5, NaN, Infinity, true, "1"] as number[]) {
    assert.throws(() => sample.bit("W", index), RangeError);
    assert.throws(() => sample.selectBits("W", [0, index]), RangeError);
  }
});

test("equal observations at different batches trace back through a splitter after exchange", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bit-readings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "word.circ");
  using project = await Project.new();
  using draft = await project.edit();
  const c = draft.main;
  const a = await c.input("A", [100, 150], { width: 2 });
  const b = await c.input("B", [100, 160], { width: 2 });
  const w = await c.output("W", [420, 160], { width: 4 });
  const split = await c.place("Splitter", [300, 160], {
    library: "#Wiring",
    attributes: {
      appear: "center",
      facing: "west",
      fanout: 2,
      incoming: 4,
      bit0: 0,
      bit1: 1,
      bit2: 0,
      bit3: 1,
    },
  });
  await c.wire(a.location, (await split.branch(0)).location);
  await c.wire(b.location, (await split.branch(1)).location);
  await c.wire((await split.port("trunk")).location, w.location);
  await project.apply(draft);
  await project.save(path);
  await using run = await project.simulate({
    observe: { word: project.main.pin("W"), even: project.main.pin("A") },
  });
  const first = await run.set({ A: 3, B: 0 });
  const second = await run.set({ A: 3, B: 0 });
  await run.close();
  assert.equal(first.bits("word"), "0101");
  const packet = new Capture([second, first]).toJson();
  project.close();
  const [later, earlier] = Capture.fromJson(packet).samples;
  const selected = [
    ...later.selectBits("word", [2, 0]),
    ...earlier.selectBits("even"),
  ];
  assert.deepEqual(
    selected.map((r) => [r.sample.source.batch, r.signal, r.index, r.value]),
    [
      [2, "word", 2, "1"],
      [2, "word", 0, "1"],
      [1, "even", 0, "1"],
      [1, "even", 1, "1"],
    ],
  );
  using doc = await Project.open(path);
  const physical = await selected[0].resolve(doc);
  assert.equal(physical.port.component.label, "W");
  assert.equal(physical.index, 2);
  const contacts = await physical.contacts;
  assert.ok(contacts.includes(await selected[3].resolve(doc)));
  assert.ok(!contacts.includes(await selected[2].resolve(doc)));
  const copy = join(dir, "copy.circ");
  await copyFile(path, copy);
  using other = await Project.open(copy);
  assert.equal(doc.revision, other.revision);
  await assert.rejects(selected[0].resolve(other), { code: "REFERENCE" });
  using change = await doc.edit();
  await change.main.input("extra", [100, 250]);
  await doc.apply(change);
  await assert.rejects(selected[0].resolve(doc), { code: "STALE_REVISION" });
});
