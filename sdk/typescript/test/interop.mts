import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Project, Sequence } from "../node.ts";

const python = (action: string, path: string) =>
  promisify(execFile)(process.platform === "win32" ? "python" : "python3", [
    "-IBS",
    join(import.meta.dirname, "interop", "branch.py"),
    action,
    path,
  ]);

async function build(path: string) {
  using project = await Project.new();
  const draft = await project.edit();
  const c = draft.main;
  const a = await c.input("A", [60, 100], { width: 2 });
  const splitter = await c.place("Splitter", [200, 100], {
    library: "#Wiring",
    attributes: {
      appear: "center",
      fanout: 2,
      incoming: 2,
      facing: "east",
      bit0: 1,
      bit1: 0,
    },
  });
  const source = await splitter.branch(0);
  const y = await c.output("Y", [370, source.location.y]);
  await c.wire(a.location, (await splitter.port("trunk")).location);
  await c.wire(source.location, y.location);
  await project.apply(draft);
  await project.save(path);
}

async function branch(path: string) {
  using project = await Project.open(path);
  const draft = await project.edit();
  const c = draft.main,
    source = await c.signal("Y");
  assert.equal(source.component.kind, "Splitter");
  const copy = await c.output("Copy", [370, 220]);
  const old = draft.revision;
  await assert.rejects(c.connect(source, copy, { tapX: 500 }), {
    code: "NOT_FOUND",
  });
  assert.equal(draft.revision, old);
  await c.connect(source, copy, { tapX: 300 });
  await project.apply(draft);
  await project.save();
}

async function check(path: string) {
  using project = await Project.open(path);
  const spec = Sequence.fromSteps({
    inputs: { A: 0 },
    steps: [1, 2, 3].map((A) => ({ A })),
    observe: ["Y", "Copy"],
  });
  const record = await spec.run(project.main, { actions: true });
  const signal = await project.main.signal("Y");
  for (const target of [
    "Y",
    { component: signal.component.id, port: signal.index },
  ]) {
    const bad = await Sequence.fromSteps({
      inputs: { A: 0 },
      steps: [{ A: 1 }],
      observe: [target],
    })
      .withExpected(target, { 1: 2 })
      .check(project.main);
    assert.equal(bad.status, "incomplete");
    assert.equal(bad.error, "WIDTH");
    assert.equal(bad.record, null);
  }
  project.close();
  for (const label of ["Y", "Copy"]) {
    assert.deepEqual(record.trace(label), [0, 0, 1, 1]);
    assert.equal(
      record.check(spec.withExpected(label, { 1: 0, 2: 1 })).status,
      "passed",
    );
    assert.equal(
      record.check(spec.withExpected(label, { 1: 1 })).status,
      "failed",
    );
  }
}

test(
  "a high-bit output survives edits in both Python and Node and passes independent offline checks",
  { timeout: 90000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "sdk-branch-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const a = join(dir, "first.circ"),
      b = join(dir, "second.circ");
    await python("build", a);
    await branch(a);
    await python("check", a);
    await check(a);
    await build(b);
    await python("branch", b);
    await check(b);
    await python("check", b);
  },
);
