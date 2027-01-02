import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Project } from "../node.ts";

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "circuit render "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("file, draft and circuit renders agree and preserve existing files", async (t) => {
  const dir = await folder(t);
  const svg = join(dir, "草稿.svg"),
    png = join(dir, "saved.PNG");
  using p = await Project.new();
  using d = await p.edit();
  const cell = await d.addCircuit("Cell");
  await cell.input("A", [40, 80]);
  const draft = await d.render(svg, { circuit: cell, scale: 1 });
  assert.equal(draft.revision, d.revision);
  assert.ok(!("data" in draft) && !("engine" in draft));
  assert.match(await readFile(svg, "utf8"), /<title>A<\/title>/);
  await p.apply(d);
  await assert.rejects(d.render(png), { code: "CLOSED" });
  const meta = await p.render(png, { circuit: "Cell" });
  const bytes = await readFile(png);
  assert.equal(meta.format, "png");
  assert.equal(meta.revision, p.revision);
  assert.equal(bytes.readUInt32BE(16), draft.width * 2);
  assert.equal(bytes.readUInt32BE(20), draft.height * 2);
  const current = p.circuit("Cell"),
    copy = join(dir, "copy.svg");
  await current.render(copy, { scale: 1 });
  assert.deepEqual(await readFile(copy), await readFile(svg));
  await assert.rejects(current.render(png), { code: "EEXIST" });
  assert.deepEqual(await readFile(png), bytes);
  using other = await Project.new();
  await assert.rejects(p.render(png, { circuit: other.main }), {
    code: "REFERENCE",
  });
  await assert.rejects(current.render(png, { scale: 1.5 }), RangeError);
  await assert.rejects(current.render(join(dir, "unsafe.circ")), TypeError);
});

test("Rust renders select a running instance at the queued tick on the launch revision", async (t) => {
  const dir = await folder(t);
  using p = await Project.new();
  using d = await p.edit();
  const cell = await d.addCircuit("Cell");
  await cell.connect(
    await cell.input("D", [60, 80]),
    await cell.output("Q", [240, 80]),
  );
  for (const [label, y] of [
    ["A", 100],
    ["B", 240],
  ] as const) {
    const input = await d.main.input(label, [40, y]);
    const chip = await d.main.place(cell, [280, y]);
    await d.main.connect(input, (await chip.inputs)[0]);
  }
  await d.main.place("Clock", [40, 320], { library: "#Wiring" });
  await p.apply(d);
  const [a, b] = p.main.find("Cell").map((part) => part.inside);
  await using run = await p.simulate({
    engine: "rust",
    observe: { a: a.pin("Q"), b: b.pin("Q") },
  });
  const sample = await run.set({ A: 0, B: 1 });
  const left = join(dir, "left.svg"),
    right = join(dir, "right.svg");
  const first = await run.render(left, { circuit: a });
  assert.equal(run.sample, sample);
  const [, second] = await Promise.all([
    run.tick(3),
    run.render(right, { circuit: b }),
  ]);
  assert.deepEqual([first.ticks, second.ticks, run.ticks], [0, 3, 3]);
  assert.deepEqual(first.instance, a.instance);
  assert.deepEqual(second.instance, b.instance);
  assert.deepEqual([sample.read("a"), sample.read("b")], [0, 1]);
  assert.match(await readFile(left, "utf8"), /<title>0<\/title>/);
  assert.match(await readFile(right, "utf8"), /<title>1<\/title>/);
  const root = join(dir, "root.png");
  await assert.rejects(run.render(root, { circuit: p.circuit("Cell") }), {
    code: "REFERENCE",
  });
  using edit = await p.edit();
  await edit.main.input("Added", [40, 420]);
  await p.apply(edit);
  assert.notEqual(p.revision, first.revision);
  await assert.rejects(run.render(root, { circuit: p.main }), {
    code: "STALE_REVISION",
  });
  assert.equal((await run.render(root)).revision, first.revision);
  await run.close();
  await assert.rejects(run.render(root), { code: "CLOSED" });
});

test("a mismatched frame or malformed payload cannot create an image", async (t) => {
  const dir = await folder(t);
  using p = await Project.open(
    join(import.meta.dirname, "../examples/inverter.circ"),
  );
  await using run = await p.simulate({ engine: "rust" });
  const raw = p.raw.bind(p);
  for (const invalid of [
    { run: "other" },
    { ticks: 1 },
    { engine: "compatibility" },
    { revision: "other" },
    { circuit: "other" },
    { instance: ["other"] },
    { data: "AAAA" },
    { format: "png" },
  ]) {
    const stub = t.mock.method(p, "raw", async (op: string, args: object) => {
      assert.equal(op, "renderRun");
      return { ...(await raw<object>("renderRun", args)), ...invalid };
    });
    try {
      await assert.rejects(run.render(join(dir, "bad.svg")), {
        code: "PROTOCOL",
      });
    } finally {
      stub.mock.restore();
    }
  }
  assert.deepEqual(await readdir(dir), []);
});
