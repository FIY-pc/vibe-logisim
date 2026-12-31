import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Project } from "../node.ts";

const example = join(
  import.meta.dirname,
  "../../python/examples/inverter.circ",
);

test("managing definitions follows references and invalidates removed handles", async () => {
  using p = await Project.new();
  const d = await p.edit();
  const old = await d.addCircuit("Cell");
  await old.input("A", [100, 100]);
  await d.main.place(old, [100, 100]);
  await d.setMain(old);
  const stage = await d.renameCircuit(old, "Stage");
  assert.equal(d.main, stage);
  d.circuit("main").one("Stage");
  const before = d.revision;
  await assert.rejects(d.deleteCircuit(stage));
  assert.equal(d.revision, before);
  const next = await d.addCircuit("Cell");
  await assert.rejects(d.setMain(old), { code: "STALE_REVISION" });
  await d.deleteCircuit(next);
  await p.apply(d);
  assert.equal(p.main.name, "Stage");
  await p.undo();
  assert.equal(p.circuits.length, 1);
  await p.redo();
  p.circuit("main").one("Stage");
});

test("enable missing libraries only with successful placements", async () => {
  using p = await Project.open(example);
  const d = await p.edit();
  const before = await d.source();
  await assert.rejects(
    d.main.place("Unknown", [600, 100], { library: "#Memory" }),
  );
  assert.equal(await d.source(), before);
  await d.main.place("RAM", [600, 100], { library: "#Memory" });
  assert.equal(await d.addLibrary("#Arithmetic"), "#Arithmetic");
  assert.ok(Object.values(d.libraries).includes("#Memory"));
  await p.apply(d);
  await p.undo();
  assert.ok(!Object.values(p.libraries).includes("#Memory"));
});

test("project links remember the selected dependency across undo and redo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linked-"));
  try {
    const library = join(dir, "lib.circ"),
      root = join(dir, "top.circ");
    const text = (await readFile(example, "utf8")).replaceAll(
      '"main"',
      '"Inverter"',
    );
    await writeFile(library, text);
    using p = await Project.new();
    await p.save(root);
    const d = await p.edit();
    const before = d.revision;
    await assert.rejects(d.linkLibrary("lib.circ"));
    assert.equal(d.revision, before);
    const descriptor = await d.linkLibrary(library, { trustLibraries: true });
    assert.equal(descriptor, "file#lib.circ");
    await d.main.place("Inverter", [200, 100], { library: descriptor });
    await p.apply(d);
    const bound = p.dependencies;
    await p.undo();
    assert.notEqual(p.dependencies, bound);
    await p.redo();
    assert.equal(p.dependencies, bound);
    await p.save();
    await p.undo();
    const base = p.revision;
    await writeFile(library, text.replace("NOT Gate", "Buffer"));
    await assert.rejects(p.redo(), { code: "LIBRARIES" });
    assert.equal(p.revision, base);
    assert.ok(!Object.values(p.libraries).includes(descriptor));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("linking a JAR requires consent before inspecting its contents", async () => {
  const dir = await mkdtemp(join(tmpdir(), "component-"));
  try {
    using p = await Project.new();
    await p.save(join(dir, "main.circ"));
    const d = await p.edit();
    const start = await d.source();
    await writeFile(join(dir, "unreadable.jar"), "invalid");
    await assert.rejects(d.addJarLibrary("unreadable.jar"), /确认来源可信/);
    await assert.rejects(
      d.addJarLibrary("unreadable.jar", { trustLibrary: true }),
      /无法读取 JAR/,
    );
    assert.equal(await d.source(), start);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
