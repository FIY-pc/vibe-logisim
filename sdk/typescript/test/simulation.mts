import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  Project,
  SDKError,
  Sequence,
  StepResult,
  type WatchTarget,
  Failure,
  WaitTimeout,
  Vectors,
  CircuitTest,
} from "../node.ts";

const inverter = resolve(
  import.meta.dirname,
  "../../python/examples/inverter.circ",
);
function pin(
  x: number,
  y: number,
  label: string,
  width: number,
  output = false,
) {
  return `<comp lib="0" loc="(${x},${y})" name="Pin">
 <a name="label" val="${label}"/><a name="width" val="${width}"/>
 <a name="tristate" val="false"/><a name="output" val="${output}"/>
 <a name="facing" val="${output ? "west" : "east"}"/></comp>`;
}
const interleave = `<project source="2.16.2.2.jar" version="1.0">
 <lib desc="#Wiring" name="0"/><main name="main"/><circuit name="main">
 ${pin(100, 150, "A", 2)}${pin(100, 160, "B", 2)}${pin(420, 160, "W", 4, true)}
 <comp name="Splitter" lib="0" loc="(300,160)">
  <a name="appear" val="center"/><a name="facing" val="west"/>
  <a name="fanout" val="2"/><a name="incoming" val="4"/>
  <a name="bit0" val="0"/><a name="bit1" val="1"/>
  <a name="bit2" val="0"/><a name="bit3" val="1"/>
 </comp>
 <wire from="(100,150)" to="(280,150)"/>
 <wire from="(100,160)" to="(280,160)"/>
 <wire from="(300,160)" to="(420,160)"/>
 </circuit></project>`;
test("one isolated run drives both splitter branches for every input pair", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "node-split-"));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const path = join(folder, "word.circ");
  await writeFile(path, interleave);
  const p = await Project.open(path);
  try {
    const run = await p.main.simulate();
    try {
      const initial = p.revision;
      for (let A = 0; A < 4; A++)
        for (let B = 0; B < 4; B++) {
          const sample = await run.set({ A, B });
          assert.equal(
            sample.read("W"),
            (A & 1) | ((B & 1) << 1) | ((A & 2) << 1) | ((B & 2) << 2),
          );
        }
      assert.equal(run.ticks, 0);
      assert.equal(run.sample.source.batch, 16);
      assert.equal(p.revision, initial);
    } finally {
      await run.close();
    }
  } finally {
    p.close();
  }
});
test("timeout, resets and replay preserve stable samples between ticks", async () => {
  const p = await Project.open(inverter);
  try {
    const sim = await p.simulate({ initial: { A: 1 } });
    const first = sim.sample;
    try {
      await assert.rejects(sim.until("Y", 1, { limit: 0 }), WaitTimeout);
      assert.equal(sim.read("Y"), 0);
      const [one, two] = await Promise.all([
        sim.set({ A: 0 }),
        sim.set({ A: 1 }),
      ]);
      assert.deepEqual([one.read("Y"), two.read("Y")], [1, 0]);
      const f = Failure.fromJson(one.failure("Y", 0).toJson());
      assert.equal((await f.replay(p, { limit: 0 })).read("Y"), 1);
      assert.equal((await sim.reset()).source.epoch, 1);
      assert.equal(sim.sample.source.batch, 0);
      assert.equal(first.source.batch, 0);
    } finally {
      await sim.close();
    }
    await assert.rejects(
      sim.tick(),
      (e) => e instanceof SDKError && e.code === "CLOSED",
    );
  } finally {
    p.close();
  }
});

test("raw gate and pin width, offline checks and replay after closing", async () => {
  const p = await Project.open(inverter);
  try {
    const c = p.main,
      gate = c.one("NOT Gate");
    for (const t of ["Y", { component: gate.id, port: 0 }]) {
      const plan = Sequence.fromSteps({
        inputs: { A: 0 },
        steps: [{ A: 1 }],
        observe: [t],
      });
      const bad = await plan.withExpected(t, { 1: 2 }).check(c);
      assert.equal(bad.status, "incomplete");
      assert.equal(bad.error, "WIDTH");
      assert.equal(bad.record, null);
    }
    const plan = Sequence.fromSteps({
      inputs: { A: 0 },
      steps: [{ A: 1 }],
      observe: ["Y"],
    });
    const r = await plan.run(c, { actions: true });
    p.close();
    assert.deepEqual(r.trace("Y"), [1, 0]);
    assert.deepEqual(
      r.samples.map((s) => s.ticks),
      [0, 0],
    );
    assert.equal(r.check(plan.withExpected("Y", { 1: 0 })).status, "passed");
    assert.equal(r.check(plan.withExpected("Y", { 1: 1 })).status, "failed");
    assert.throws(() => r.check(plan.withExpected("Y", { 1: 2 })), {
      code: "WIDTH",
    });
    assert.deepEqual(
      [...r.actions()].map((e) => [e.before.read("Y"), e.after.read("Y")]),
      [[1, 0]],
    );
  } finally {
    p.close();
  }
});
function register(external: boolean) {
  return `<project source="2.16.2.2.jar" version="1.0">
 <lib name="0" desc="#Wiring"/><lib name="4" desc="#Memory"/>
 <main name="main"/><circuit name="main">
 ${pin(70, 120, "D", 8)}${pin(70, 130, "Enable", 1)}${external ? pin(70, 140, "C", 1) : '<comp lib="0" name="Clock" loc="(70,140)"/>'}
 ${pin(70, 180, "Reset", 1)}${pin(320, 120, "Q", 8, true)}
 <comp lib="4" name="Register" loc="(230,120)">
  <a name="width" val="8"/><a name="trigger" val="rising"/>
  <a name="Select" val="low"/></comp>
 <wire from="(70,120)" to="(200,120)"/><wire from="(70,130)" to="(200,130)"/>
 <wire from="(70,140)" to="(210,140)"/><wire from="(70,180)" to="(220,180)"/>
 <wire from="(220,140)" to="(220,180)"/><wire from="(230,120)" to="(320,120)"/>
 </circuit></project>`;
}
const initial = { D: 6, C: 1, Enable: 1, Reset: 0 };
const capture = Sequence.fromSteps({
  inputs: initial,
  atZero: { C: 0 },
  steps: [[{ C: 1 }, { D: 9 }, { Reset: 1 }], []],
  expected: { Q: { 1: 6 } },
  observe: [{ driver: "Q" }],
});

test("complete input rows are snapshotted in one pass with sparse checks", () => {
  let passes = 0;
  const rows = {
    *[Symbol.iterator]() {
      assert.equal(++passes, 1);
      const inputs = { A: 0, B: 1 };
      const checks = { Y: 1 };
      yield [inputs, checks] as const;
      checks.Y = 0;
      yield inputs;
      inputs.A = 1;
      inputs.B = 0;
      yield [inputs, checks] as const;
      yield [{ B: 0, A: 0 }, new Map([[["driver", "Y"] as const, 1]])] as const;
    },
  };
  const plan = Sequence.fromRows(rows, {
    observe: [{ pin: "Y" }, { driver: "Y" }, "Z", "Z"],
  });
  assert.deepEqual(plan.toJSON(), {
    ticks: 3,
    inputs: { A: 0, B: 1 },
    events: [
      { tick: 2, values: { A: 1, B: 0 } },
      { tick: 3, input: "A", value: 0 },
    ],
    watches: [
      {
        pin: "Y",
        expected: [
          { tick: 0, value: 1 },
          { tick: 2, value: 0 },
        ],
      },
      { driver: "Y", expected: [{ tick: 3, value: 1 }] },
      { pin: "Z" },
    ],
  });
});

test("one input row reads the initial sample without a clock advance", async () => {
  const plan = Sequence.fromRows([[{ A: 0 }, { Y: 0 }]]);
  using doc = await Project.open(inverter);
  const report = await new Sequence(plan.toJSON()).check(doc.main, {
    actions: true,
  });
  assert.equal(plan.ticks, 0);
  assert.deepEqual(report.trace("Y"), [1]);
  assert.deepEqual([...report.record!.actions()], []);
  const retry = CircuitTest.fromFailure(report).cases;
  assert.ok(retry instanceof Sequence);
  assert.equal(retry.ticks, 0);
  assert.equal(report.withExpected("Y", { 0: 1 }).status, "passed");
});

test("row plans enforce full inputs, unsigned values and sequence limits", () => {
  const options = { observe: ["Y"] };
  const a = { A: 0 };
  for (const rows of [
    [],
    [a, {}],
    [a, { B: 0 }],
    [a, { ...a, B: 1 }],
    [a, [a]],
    [a, [a, null]],
    [a, [a, {}, {}]],
    [a, [a, { "": 0 }]],
  ])
    assert.throws(() =>
      Reflect.apply(Sequence.fromRows, Sequence, [rows, options]),
    );
  for (const n of [-1, 0.5, NaN, Infinity, 2 ** 32]) {
    assert.throws(() => Sequence.fromRows([a, { A: n }], options), RangeError);
    assert.throws(() => Sequence.fromRows([a, [a, { Y: n }]]), RangeError);
  }
  const repeated = new Map<WatchTarget, number>([
    ["Y", 0],
    [{ pin: "Y" }, 1],
  ]);
  assert.throws(() => Sequence.fromRows([a, [a, repeated]]), TypeError);
  assert.throws(() => Sequence.fromRows([a, a]), RangeError);
  const longest = Array.from({ length: 2049 }, () => a);
  assert.equal(Sequence.fromRows(longest, options).ticks, 2048);
  function* untilLimit<T>(rows: T[]) {
    yield* rows;
    assert.fail("read past the first over-budget row");
  }
  assert.throws(
    () => Sequence.fromRows(untilLimit([...longest, a]), options),
    RangeError,
  );
  assert.throws(
    () =>
      Sequence.fromRows(
        untilLimit([
          [a, { Y: 0, B: 0, C: 0, D: 0 }] as const,
          ...longest.slice(1),
        ]),
      ),
    RangeError,
  );
  const manyChanges = longest.map((_, i) => ({ A: i, B: i, C: i }));
  assert.throws(
    () => Sequence.fromRows(untilLimit(manyChanges), options),
    RangeError,
  );
});

test("a sparse row plan survives exchange, measurement and offline revision", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "node-rows-"));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const plan = Sequence.fromRows([
    [{ A: 0 }, { Y: 1 }],
    { A: 0 },
    [
      { A: 1 },
      new Map<WatchTarget, number>([
        ["Y", 1],
        [["driver", "Y"], 0],
      ]),
    ],
  ]);
  await plan.save(join(folder, "plan.json"));
  await promisify(execFile)(
    process.platform === "win32" ? "python" : "python3",
    [
      "-IBS",
      "-c",
      `
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from vibelogisim import Project, Sequence
folder = Path(sys.argv[2])
case = Sequence.load(folder / "plan.json")
with Project.open(sys.argv[3]) as p:
    report = case.check(p.main)
assert [len(step.checks) for step in report.by_step()] == [1, 0, 2]
assert report.by_step()[2].check(("driver", "Y")).status == "passed"
case = Sequence.from_rows([({"A": 0}, {"Y": 1}), {"A": 0}, ({"A": 1}, {"Y": 0, ("driver", "Y"): 0})])
case.save(folder / "corrected.json")
`,
      resolve(import.meta.dirname, "../../python"),
      folder,
      inverter,
    ],
    { timeout: 30000 },
  );
  const revised = await Sequence.load(join(folder, "corrected.json"));
  const project = await Project.open(inverter);
  const data = await plan.run(project.main).finally(() => project.close());
  const measured = data.byStep();
  assert.deepEqual(
    measured.map((s) => [s.tick, s.inputs.A, s.read("Y")]),
    [
      [0, 0, 1],
      [1, 0, 1],
      [2, 1, 0],
    ],
  );
  assert.ok(
    measured.every(
      (s) => !s.checks.length && s.sample === data.samples[s.tick],
    ),
  );
  assert.throws(() => measured[0].check("Y"), { code: "NOT_FOUND" });
  const report = data.check(plan);
  const result = report.byStep();
  assert.ok(Object.isFrozen(result));
  for (const s of result) {
    assert.ok(s instanceof StepResult && Object.isFrozen(s));
    assert.ok(Object.isFrozen(s.inputs) && Object.isFrozen(s.checks));
    for (const check of s.checks) assert.equal(check.sample, s.sample);
  }
  assert.deepEqual(
    result.map((s) => s.checks.length),
    [1, 0, 2],
  );
  assert.equal(result[0].check({ pin: "Y" }), report.rows[0]);
  assert.throws(() => result[1].check("Y"), { code: "NOT_FOUND" });
  assert.equal(result[1].bits(["driver", "Y"]), "1");
  assert.equal(result[2].check({ driver: "Y" }), report.rows[2]);
  const corrected = report.withExpected("Y", { 2: 0 });
  assert.deepEqual(corrected.sequence.toJSON(), revised.toJSON());
  assert.equal(data.check(revised).status, "passed");
  assert.equal(result[2].check("Y").status, "failed");
  assert.equal(corrected.byStep()[2].check("Y").status, "passed");
  assert.equal(corrected.byStep()[2].sample, result[2].sample);
});

test("reference programs see complete inputs, never the previous answers", () => {
  const old = Sequence.fromSteps({
    inputs: { D: 6, C: 0 },
    atZero: [{ C: 1 }, { D: 9 }],
    steps: [{ C: 0 }, { C: 1 }],
    expected: { Q: { 2: 9 }, Aux: { 0: 1, 1: 2 } },
  });
  const next = old.replaceAfter(0, {
    steps: [[], { C: 0 }, [{ D: 7 }, { C: 1 }]],
    reference: function* (steps) {
      let q = 0;
      for (const step of steps) {
        assert.equal(step.expected.size, 0);
        for (const a of step.actions()) if (a.rising("C")) q = a.before.D;
        yield { Q: q, Aux: 0 };
      }
    },
  });
  assert.deepEqual(
    [...next.steps()].map((s) => Object.fromEntries(s.expected)),
    [{ Aux: 1 }, { Q: 6, Aux: 0 }, { Q: 6, Aux: 0 }, { Q: 7, Aux: 0 }],
  );
  assert.equal([...next.steps()][3].beforeChange("C").D, 7);
  assert.throws(() => old.withReference(() => [{}]));
  assert.throws(() => old.withReference(() => [{}, {}, {}, {}]));
  assert.throws(() => old.withReference(() => [{}, {}, { Q: 0x100000000 }]));
  assert.throws(() => old.append([{ D: 1 }, { D: 0 }]));
  assert.deepEqual([...old.prefix(0).steps()], [[...old.steps()][0]]);
  assert.throws(() => old.prefix(-1));
  assert.deepEqual(
    [...old.steps()].map((s) => Object.fromEntries(s.expected)),
    [{ Aux: 1 }, { Aux: 2 }, { Q: 9 }],
  );
});

for (const engine of ["rust", "compatibility"] as const) {
  test(
    "a reply-driven clock samples the updated enable for " + engine,
    async (t) => {
      const folder = await mkdtemp(join(tmpdir(), "reply-clock-"));
      t.after(() => rm(folder, { force: true, recursive: true }));
      const path = join(folder, "cell.circ");
      await writeFile(path, register(true));
      using p = await Project.open(path);
      const c = p.main;
      const observe = { C: c.pin("C"), Enable: c.pin("Enable"), Q: c.pin("Q") };
      for (const enable of [0, 1]) {
        await using sim = await c.simulate({ engine, observe });
        await sim.set({ D: 42, Enable: 1 - enable });
        sim.respond(
          (e) => {
            assert.equal(e.settled, null);
            assert.equal(e.rising("C"), false);
            return { C: 1 };
          },
          { drives: "C" },
        );
        const event = await sim.nextEvent({
          steps: [{ Enable: enable }],
          limit: 1,
          conditions: { rise: (e) => e.rising("C") },
        });
        assert.equal(event.accepted("C", "Enable"), !!enable);
        assert.equal(event.settled.read("Q"), 42 * enable);
      }
    },
  );
  test("step-end samples retain write then clear for " + engine, async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "node-actions-"));
    t.after(() => rm(folder, { force: true, recursive: true }));
    const path = join(folder, "cell.circ");
    await writeFile(path, register(true));
    const p = await Project.open(path);
    try {
      const report = await capture.check(p.main, { engine, actions: true });
      const plain = await capture.run(p.main, { engine });
      p.close();
      assert.equal(report.status, "failed");
      const record = report.record!;
      assert.deepEqual(
        report.byStep().map((s) => s.inputs),
        [
          { ...initial, C: 0 },
          { ...initial, D: 9, Reset: 1 },
          { ...initial, D: 9, Reset: 1 },
        ],
      );
      assert.deepEqual(record.trace("Q"), [0, 0, 0]);
      assert.throws(() => [...plain.actions()], { code: "NOT_RECORDED" });
      const actions = [...record.actions()];
      assert.deepEqual(
        actions.map((e) => e.after.read("Q")),
        [0, 6, 6, 0],
      );
      assert.equal(actions[1].after.read({ driver: "Q" }), 6);
      assert.equal(actions[1].drive.before.D, 6);
      assert.equal(actions[3].after.sample, record.samples[1]);
      assert.deepEqual(
        record.samples.map((s) => s.ticks),
        [0, 0, 0],
      );
      const changed = Sequence.fromSteps({
        inputs: initial,
        atZero: { C: 0 },
        steps: [[{ D: 9 }, { C: 1 }, { Reset: 1 }]],
        observe: ["Q"],
      });
      assert.throws(() => record.check(changed), { code: "INPUTS" });
      assert.equal(
        record.check(capture.prefix(1).withExpected("Q", { 1: 0 })).status,
        "passed",
      );
      assert.equal(
        report.compare(record.check(capture.withExpected("Q", { 1: 0 })))
          .incomparable[0].reason,
        "EXPECTATION",
      );
      assert.throws(() => record.check(capture.withObserved("Other")), {
        code: "NOT_OBSERVED",
      });
    } finally {
      p.close();
    }
  });
  test(
    "clock, response and observation boundaries for " + engine,
    async (t) => {
      const folder = await mkdtemp(join(tmpdir(), "node-clock-"));
      t.after(() => rm(folder, { force: true, recursive: true }));
      const path = join(folder, "clock.circ");
      await writeFile(path, register(false));
      const p = await Project.open(path);
      try {
        const c = p.main;
        const seq = Sequence.fromSteps({
          inputs: { D: 6, Enable: 1, Reset: 0 },
          steps: [{ D: 9 }, [], { D: 1, Reset: 1 }],
          observe: [["c230_120", 0]],
        });
        const rows = Sequence.fromRows(
          [
            { D: 6, Enable: 1, Reset: 0 },
            { D: 9, Enable: 1, Reset: 0 },
            { D: 9, Enable: 1, Reset: 0 },
            { D: 1, Enable: 1, Reset: 1 },
          ],
          { observe: [["c230_120", 0]] },
        );
        assert.deepEqual(rows.toJSON(), seq.toJSON());
        const r = await rows.run(c, { actions: true, engine });
        assert.equal(r.byStep()[1].read({ component: "c230_120", port: 0 }), 6);
        const actions = [...r.actions()];
        assert.deepEqual(
          actions.map((e) => [
            e.drive.tick,
            e.drive.index,
            e.after.sample.ticks,
          ]),
          [
            [1, 0, 1],
            [1, 1, 1],
            [2, 0, 2],
            [3, 0, 3],
            [3, 1, 3],
          ],
        );
        const sim = await c.simulate({
          engine,
          observe: {
            clk: await c.one("Clock").out,
            D: c.pin("D"),
            Q: c.pin("Q"),
            Enable: c.pin("Enable"),
          },
          initial: { D: 6, Enable: 1, Reset: 0 },
        });
        try {
          sim.respond(
            (e) => (e.rising("clk") ? { D: e.before.read("D") + 1 } : {}),
            { drives: "D" },
          );
          sim.watch((e) => {
            assert.throws(() => sim.tick(), { code: "RUN_OWNER" });
            assert.throws(() => sim.close(), { code: "RUN_OWNER" });
          });
          await assert.rejects(sim.set({ D: 8 }), { code: "DRIVE_CONFLICT" });
          const edge = await sim.nextEdge("clk", { limit: 2 });
          assert.equal(edge.after.read("Q"), 6);
          assert.equal(edge.after.read("D"), 6);
          assert.equal(edge.settled.read("D"), 7);
          assert.equal(edge.accepted("clk", "Enable"), true);
          await assert.rejects(sim.sample.fork(p, { limit: 4 }), {
            code: "EXTERNAL_STATE",
          });
          const f = Failure.fromJson(sim.sample.failure("D", 6).toJson());
          assert.equal((await f.replay(p, { limit: 4 })).read("D"), 7);
          assert.equal((await sim.untilChange("D", { limit: 2 })).ticks, 3);
          await sim.reset();
          assert.equal(sim.ticks, 0);
          assert.equal(sim.sample.source.epoch, 1);
        } finally {
          await sim.close();
        }
      } finally {
        p.close();
      }
    },
  );
}
test("independent vectors retain unavailable rows, compare and isolate one failure", async () => {
  const p = await Project.open(inverter);
  try {
    const table = new Vectors([
      { inputs: { A: 0 }, expected: { Y: 1 } },
      { inputs: { A: 1 }, expected: { Z: 0 } },
    ]);
    const partial = await table.check(p.main);
    assert.equal(partial.passed, 1);
    assert.equal(partial.unavailable[0].error, "NOT_FOUND");
    assert.equal(partial.completed, false);
    assert.throws(() => partial.assertPassed(), { code: "UNAVAILABLE" });
    const cases = new Vectors([
      { inputs: { A: 1 }, expected: { Y: 1 } },
      { inputs: { A: 0 }, expected: { Y: 1 } },
    ]);
    const bad = await cases.check(p.main);
    assert.throws(() => bad.assertPassed(), { code: "MISMATCH" });
    assert.equal(bad.rows[1].sample!.source.epoch, 1);
    const retry = CircuitTest.fromFailure(bad);
    assert.equal((await retry.check(p)).failed.length, 1);
    const cmp = bad.compare(
      await new Vectors([...cases.toList()].reverse()).check(p.main),
    );
    assert.deepEqual([cmp.kept.length, cmp.stillFailed.length], [1, 1]);
    assert.throws(() => new Vectors([...cases.toList(), ...cases.toList()]));
  } finally {
    p.close();
  }
});
test("an interrupted responder cannot be retried", async () => {
  const p = await Project.open(inverter);
  try {
    const sim = await p.simulate();
    try {
      sim.respond(() => ({ missing: 1 }), { drives: "A" });
      await assert.rejects(sim.reset(), { code: "DRIVE_CONFLICT" });
      await assert.rejects(sim.reset(), { code: "RESPONSE_FAILED" });
      assert.throws(() => sim.read("Y"), { code: "RESPONSE_FAILED" });
    } finally {
      await sim.close();
    }
  } finally {
    p.close();
  }
});

test("Python and Node exchange the stimulus, the named requirement and replayable evidence", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "node-exchange-"));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const path = join(folder, "cell.circ");
  await writeFile(path, register(true));
  const p = await Project.open(path);
  try {
    const failed = await capture.check(p.main, { actions: true });
    const f = failed.failed[0].failure();
    await capture.save(join(folder, "plan.json"));
    const named = CircuitTest.fromFailure(failed);
    await named.save(join(folder, "named.json"));
    await assert.rejects(named.save(join(folder, "named.json")), {
      code: "EEXIST",
    });
    await named.save(join(folder, "named.json"), { overwrite: true });
    await writeFile(join(folder, "evidence.json"), f.toJson());
    await promisify(execFile)(
      process.platform === "win32" ? "python" : "python3",
      [
        "-IBS",
        "-c",
        `
from pathlib import Path
import json, sys
sys.path.insert(0,sys.argv[1])
from vibelogisim import Project, Sequence, CircuitTest, Failure
folder=Path(sys.argv[2])
case=Sequence.load(folder/"plan.json")
with Project.open(folder/"cell.circ") as p:
    record=case.run(p.main,actions=True)
    assert [a.after["Q"] for a in record.actions()]==[0,6,6,0]
    original=record.check(case)
    assert original.status=="failed"
    changed=record.check(case.with_expected("Q",{1:0}))
    (folder/"reports.json").write_text(json.dumps([original.to_dict(),original.compare(changed).to_dict()]),encoding="utf-8")
    short=CircuitTest.load(folder/"named.json")
    assert short.check(p).status=="failed"
    failure=Failure.from_json((folder/"evidence.json").read_text(encoding="utf-8"))
    assert failure.replay(p,limit=0).read(failure.signal)==0
    (folder/"py.json").write_text(record.check(case).failed[0].failure().to_json(),encoding="utf-8")
    def model(steps):
        q=0
        for step in steps:
            assert not step.expected
            for action in step.actions():
                if action.rising("C"):
                    q=action.before["D"]
                if action.after["Reset"]:
                    q=0
            yield {"Q":q,("driver","Q"):q}
    continued=case.replace_after(0,steps=[({"C":1},{"D":9}),{"C":0},{"C":1}],reference=model)
    continued.save(folder/"continued.json")
    assert continued.check(p.main).status=="passed"
    CircuitTest("main",continued).save(folder/"return.json")
`,
        resolve(import.meta.dirname, "../../python"),
        folder,
      ],
      { timeout: 30000 },
    );
    const changed = failed.record!.check(capture.withExpected("Q", { 1: 0 }));
    const pair = JSON.parse(
      await readFile(join(folder, "reports.json"), "utf8"),
    );
    assert.deepEqual(
      JSON.parse(JSON.stringify([failed, failed.compare(changed)])),
      pair,
    );
    const py = Failure.fromJson(
      await readFile(join(folder, "py.json"), "utf8"),
    );
    assert.equal((await py.replay(p, { limit: 0 })).read(py.signal), 0);
    const continued = await Sequence.load(join(folder, "continued.json"));
    assert.deepEqual((await continued.run(p.main)).trace("Q"), [0, 6, 6, 9]);
    const returned = await CircuitTest.load(join(folder, "return.json"));
    assert.equal((await returned.check(p)).status, "passed");
    const alternative = capture.replaceAfter(0, {
      steps: [[{ C: 1 }, { D: 9 }], { C: 0 }, { C: 1 }],
      reference: function* (steps) {
        let q = 0;
        for (const step of steps) {
          for (const a of step.actions()) {
            if (a.rising("C")) q = a.before.D;
            if (a.after.Reset) q = 0;
          }
          yield new Map<string | readonly ["driver", string], number>([
            ["Q", q],
            [["driver", "Q"], q],
          ]);
        }
      },
    });
    assert.deepEqual(alternative.toJSON(), continued.toJSON());
    assert.throws(() =>
      Failure.fromJson(
        py.toJson().replace('"version":2', '"version":2,"version":2'),
      ),
    );
    await writeFile(
      join(folder, "bad.json"),
      String.raw`[{"inputs":{"A":0,"\u0041":1},"expected":{"Y":0}}]`,
    );
    await assert.rejects(Vectors.load(join(folder, "bad.json")), /重复/);
  } finally {
    p.close();
  }
});

test("counterexamples stay bound to the original document, engine and revision", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "node-replay-"));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const path = join(folder, "original.circ"),
    copy = join(folder, "other.circ");
  for (const file of [path, copy]) await writeFile(file, register(false));
  const p = await Project.open(path),
    q = await Project.open(copy);
  try {
    const c = p.main;
    const run = await p.simulate({
      observe: { Q: c.pin("Q"), clk: await c.one("Clock").out },
    });
    const sample = await run.tick();
    const failure = sample.failure("clk", 0);
    await assert.rejects(failure.replay(p, { limit: 0 }), {
      code: "REPLAY_LIMIT",
    });
    assert.equal(p.revision, q.revision);
    await assert.rejects(failure.replay(q, { limit: 1 }), {
      code: "REFERENCE",
    });
    const fork = await sample.fork(p, { limit: 1 });
    try {
      assert.notEqual(fork.sample.source.run, sample.source.run);
      await fork.tick(2);
      assert.equal(run.ticks, 1);
    } finally {
      await fork.close();
    }
    await assert.rejects(run.set({ D: 256 }));
    assert.equal(run.sample.source.batch, 0);
    const evidence = failure.toJson();
    assert.ok(!evidence.includes(path) && !evidence.includes('"Q"'));
    const edit = await p.edit();
    await edit.main.one("Clock").update({ label: "new" });
    await p.apply(edit);
    await assert.rejects(failure.replay(p, { limit: 1 }), {
      code: "STALE_REVISION",
    });
    assert.equal((await run.tick()).source.revision, sample.source.revision);
    await run.close();
    assert.equal(await readFile(path, "utf8"), register(false));
  } finally {
    p.close();
    q.close();
  }
});

test("non-binary measurements and missing signals remain distinct", async () => {
  const p = await Project.new();
  try {
    const d = await p.edit();
    await d.main.input("D", [30, 80]);
    await d.main.output("Q", [160, 80]);
    const plan = Sequence.fromSteps({
      inputs: { D: 0 },
      steps: [[]],
      observe: ["Q"],
    });
    const actual = await plan.append({ D: 0 }).run(d.main, { actions: true });
    assert.deepEqual(actual.trace("Q"), [null, null, null]);
    assert.deepEqual(actual.trace("Q", { bits: true }), ["x", "x", "x"]);
    const step = actual.byStep()[1];
    assert.equal(step.bits("Q"), "x");
    assert.throws(() => step.read("Q"), { code: "UNKNOWN" });
    const [event] = [...actual.actions()];
    assert.throws(() => event.after.read("Q"), { code: "UNKNOWN" });
    assert.throws(() => event.after.read("absent"), { code: "NOT_FOUND" });
    assert.equal(actual.check(plan).status, "unchecked");
    assert.equal(
      actual.check(plan.withExpected("Q", { 1: 0 })).status,
      "failed",
    );
    await d.close();
  } finally {
    p.close();
  }
});

test("two instances have separate probes and failed drives stay atomic", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "node-nested-"));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const path = join(folder, "cells.circ");
  await writeFile(
    path,
    `<project source="2.16.2.2.jar" version="1.0">
 <lib name="0" desc="#Wiring"/><main name="main"/><circuit name="main">
 <comp name="copy" loc="(200,100)"/><comp name="copy" loc="(200,160)"/>
 ${pin(120, 100, "A", 1)}${pin(120, 160, "B", 1)}</circuit>
 <circuit name="copy"><appear>
 <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
 <circ-port pin="110,70" x="95" y="95" width="10" height="10"/>
 <circ-port pin="40,70" x="16" y="96" width="8" height="8"/></appear>
 ${pin(40, 70, "D", 1)}${pin(110, 70, "Q", 1, true)}
 <wire from="(40,70)" to="(110,70)"/></circuit></project>`,
  );
  const p = await Project.open(path);
  try {
    const [a, b] = p.main.components.filter((c) => c.kind === "copy");
    await assert.rejects(
      p.simulate({ observe: { unbound: p.circuit("copy").pin("Q") } }),
      { code: "REFERENCE" },
    );
    for (const engine of ["rust", "compatibility"] as const) {
      const run = await p.simulate({
        engine,
        observe: { a: a.inside.pin("Q"), b: b.inside.pin("Q") },
      });
      try {
        const first = await run.set({ A: 1, B: 0 });
        assert.equal(first.read("a"), 1);
        assert.equal(first.read("b"), 0);
        assert.deepEqual(first.source.observe.b.path, [b.id]);
        await assert.rejects(run.set({ A: 0, B: 2 }));
        assert.ok(first.equals(run.sample));
        const state = await run.set({ A: 0, B: 1 });
        assert.equal(state.read("a"), 0);
        assert.equal(state.read("b"), 1);
        const miss = Failure.fromJson(state.failure("b", 0).toJson());
        assert.equal((await miss.port(p)).circuit.instance[0], b.id);
        assert.equal((await miss.replay(p, { limit: 0 })).read("b"), 1);
      } finally {
        await run.close();
      }
    }
  } finally {
    p.close();
  }
});
test("event iterators pause at every match and observers cannot change a batch", async () => {
  const p = await Project.open(inverter);
  try {
    const sim = await p.simulate({
      observe: { Y: p.main.pin("Y"), A: p.main.pin("A") },
    });
    const steps = [{ A: 1 }, { A: 0 }].values();
    const conditions = {
      rise: (event: import("../node.ts").Transition) => event.rising("A"),
      fall: (event: import("../node.ts").Transition) => event.falling("Y"),
    };
    try {
      const first = await sim.nextEvent({ limit: 2, steps, conditions });
      assert.deepEqual(first.matches, ["rise", "fall"]);
      assert.equal(sim.read("Y"), 0);
      assert.throws(() => Object.assign(first.inputs!, { A: 2 }), TypeError);
      const second = await sim.nextEvent({
        limit: 1,
        steps,
        conditions: { back: (e) => e.rising("Y") },
      });
      assert.equal(second.before, first.settled);
      await assert.rejects(sim.nextEvent({ limit: 1, steps, conditions }), {
        code: "NO_STIMULUS",
      });
    } finally {
      await sim.close();
    }
  } finally {
    p.close();
  }
});
test("full-length plans compare the stimulus once and preserve earlier evidence", async () => {
  const p = await Project.open(inverter);
  try {
    const ticks = 2048;
    const plan = Sequence.fromSteps({
      inputs: { A: 0 },
      steps: Array.from({ length: ticks }, () => []),
      observe: ["Y"],
    }).withReference(function* (steps) {
      for (const s of steps) yield { Y: 1 - s.inputs.A };
    });
    const report = await plan.check(p.main);
    assert.equal(report.passed, ticks + 1);
    const changed = plan.replaceAfter(ticks - 1, {
      steps: [{ A: 1 }],
      reference: function* (steps) {
        for (const s of steps) yield { Y: 1 };
      },
    });
    const comparison = report.compare(await changed.check(p.main));
    assert.equal(comparison.kept.length, ticks);
    assert.equal(comparison.incomparable[0].reason, "INPUTS");
    assert.equal(comparison.regressed.length, 0);
  } finally {
    p.close();
  }
});

test("observe queries and signal names are matched by value", () => {
  const plan = capture
    .withExpected(["driver", "Q"], { 1: 7 })
    .withObserved(["c230_120", 0])
    .withExpected(["c230_120", 0], { 1: 8 });
  const step = [...plan.steps()][1];
  assert.equal(step.expected.get("Q"), 6);
  assert.equal(step.expected.get({ pin: "Q" }), 6);
  assert.equal(step.expected.get({ driver: "Q" }), 7);
  assert.equal(step.expected.get(["driver", "Q"]), 7);
  assert.equal(step.expected.get(["c230_120", 0]), 8);
  assert.throws(() => step.rising("Missing"), { code: "NOT_FOUND" });
  assert.throws(() => [...step.actions()][0].falling("Missing"), {
    code: "NOT_FOUND",
  });
});
test("a changed external dependency invalidates a replay even with an identical main file", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "node-library-"));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const original = await readFile(inverter, "utf8");
  const lib = join(folder, "helper.circ"),
    path = join(folder, "main.circ");
  await writeFile(lib, original);
  await writeFile(
    path,
    original.replace(
      '<main name="main"/>',
      '<lib name="7" desc="file#helper.circ"/><main name="main"/>',
    ),
  );
  const p = await Project.open(path, { trustLibraries: true });
  let f: Failure;
  try {
    const run = await p.main.simulate({ initial: { A: 0 } });
    try {
      f = run.sample.failure("Y", 0);
    } finally {
      await run.close();
    }
  } finally {
    p.close();
  }
  await writeFile(lib, original + " ");
  const changed = await Project.open(path, { trustLibraries: true });
  try {
    assert.equal(changed.revision, f.source.revision);
    await assert.rejects(f.replay(changed, { limit: 0 }), {
      code: "LIBRARIES",
    });
  } finally {
    changed.close();
  }
});

test("edit a verdict after close, retaining its checks and only its interval", async () => {
  const plan = Sequence.fromSteps({
    inputs: { A: 0 },
    steps: [{ A: 1 }, { A: 0 }],
    expected: { Y: { 0: 0, 1: 1, 2: 0 } },
  });
  const project = await Project.open(inverter);
  const first = await plan.check(project.main);
  const full = await plan.withObserved(["driver", "Y"]).run(project.main);
  const missing = await plan.withObserved("missing").check(project.main);
  project.close();
  assert.equal(missing.status, "incomplete");
  const steps = missing.byStep();
  assert.deepEqual(
    steps.map((s) => s.inputs.A),
    [0, 1, 0],
  );
  assert.ok(steps.every((s) => s.sample === null));
  assert.equal(steps[1].check("Y"), missing.unavailable[1]);
  assert.equal(steps[1].check("Y").status, "unreached");
  assert.throws(() => steps[1].read("Y"), { code: "UNAVAILABLE" });
  assert.throws(() => steps[1].bits("missing"), { code: "UNAVAILABLE" });
  assert.throws(() => steps[1].read("unobserved"), { code: "NOT_FOUND" });
  assert.deepEqual(
    missing.sequence.toJSON(),
    plan.withObserved("missing").toJSON(),
  );
  assert.throws(() => missing.withExpected("Y", { 0: 1 }), {
    code: "UNAVAILABLE",
  });

  const change = { 0: 1, 1: 0 };
  const revised = first.withExpected("Y", change);
  assert.equal(revised.record, first.record);
  assert.equal(first.passed, 0);
  assert.deepEqual(
    [revised.passed, revised.total, revised.failed[0].tick],
    [2, 3, 2],
  );
  assert.equal(revised.withExpected("Y", { 2: 1 }).status, "passed");
  assert.equal(first.withExpected("Y", { 2: 1 }).status, "failed");
  assert.deepEqual(first.sequence.toJSON(), plan.toJSON());
  assert.deepEqual(
    first.record!.check(revised.sequence).toJSON(),
    revised.toJSON(),
  );
  assert.deepEqual(
    first.compare(revised).incomparable.map((r) => r.reason),
    ["EXPECTATION", "EXPECTATION"],
  );
  const data = first.record!;
  const subset = data.check(data.sequence.withExpected("Y", change));
  assert.deepEqual([subset.passed, subset.total], [2, 2]);
  assert.deepEqual(
    revised.compare(subset).incomparable.map((r) => r.reason),
    ["REMOVED"],
  );
  assert.throws(() => revised.withExpected("Y", { 1: 2 }), { code: "WIDTH" });

  const prefix = full.check(plan.prefix(1)).withExpected("Y", change);
  assert.deepEqual(
    prefix.sequence.toJSON(),
    plan.prefix(1).withExpected("Y", change).toJSON(),
  );
  assert.equal(prefix.samples.length, 2);
  assert.equal(prefix.record!.samples.length, 3);
  const shorter = prefix.byStep();
  assert.equal(shorter.length, 2);
  assert.equal(shorter[1].sample, full.samples[1]);
  assert.equal(shorter[1].check("Y"), prefix.rows[1]);
  assert.equal(full.byStep()[1].read(["driver", "Y"]), 0);
  assert.throws(() => shorter[1].read(["driver", "Y"]), { code: "NOT_FOUND" });
  assert.throws(() => shorter[1].bits({ driver: "Y" }), { code: "NOT_FOUND" });
  assert.throws(() => shorter[1].check({ driver: "Y" }), { code: "NOT_FOUND" });
  assert.throws(() => prefix.withExpected(["driver", "Y"], change));
});
