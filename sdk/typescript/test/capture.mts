import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Capture, Project } from "../node.ts";

const register = resolve(import.meta.dirname, "../examples/register.circ");

test("share selected observations in caller order and keep the original port and prefix", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "capture-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, "data.json");
  using p = await Project.open(register);
  await using run = await p.simulate({
    initial: { D: 9, Enable: 1 },
    observe: {
      Q: p.main.pin("Q"),
      privateClock: await p.main.one("Clock").out,
    },
  });
  const written = await run.tick();
  const held = await run.set({ Reset: 1 });
  const released = await run.set({ Reset: 0 });
  await run.set({ D: 7 });
  await run.close();
  const selected = [released, written, held, written];
  assert.throws(() => new Capture([]));
  assert.throws(() => new Capture(selected, { signals: [] }));
  // @ts-expect-error JavaScript callers should not accidentally share every signal.
  assert.throws(() => new Capture(selected, { signal: ["Q"] }));
  assert.throws(() => new Capture(selected, { signals: ["Q", "Q"] }));
  assert.throws(() => new Capture(selected, { signals: ["q"] }), {
    code: "NOT_FOUND",
  });
  const c = new Capture(selected.values(), { signals: ["Q"] });
  assert.ok(!c.toJson().includes("privateClock"));
  assert.equal(written.read("privateClock"), 1);
  assert.throws(() => c.samples[1].bits("privateClock"), { code: "NOT_FOUND" });
  assert.equal(c.toJSON().runs[0].batches.length, 2);
  assert.ok(Object.isFrozen(c.samples));
  await c.save(file);
  await assert.rejects(c.save(file), { code: "EEXIST" });
  await c.save(file, { overwrite: true });
  const saved = await Capture.load(file);
  assert.deepEqual(saved.toJSON(), c.toJSON());
  const requests = t.mock.method(p, "request");
  const fresh = await saved.replay(p, { limit: 1, maxBatches: 2 });
  assert.ok(requests.mock.calls.every(({ arguments: [op] }) => op !== "observe"));
  requests.mock.restore();
  assert.deepEqual(
    fresh.samples.map((s) => [s.ticks, s.source.batch, s.read("Q")]),
    [
      [1, 2, 0],
      [1, 0, 9],
      [1, 1, 0],
      [1, 0, 9],
    ],
  );
  assert.notEqual(fresh.samples[0].source.run, run.sample.source.run);
  assert.equal(new Set(fresh.samples.map((s) => s.source.run)).size, 1);
  assert.equal(
    (await saved.samples[1].port(p, "Q")).component.id,
    p.main.pin("Q").id,
  );
  await using branch = await fresh.samples[1].fork(p, {
    limit: 1,
    maxBatches: 0,
  });
  assert.equal((await branch.set({ Reset: 1 })).read("Q"), 0);
  assert.equal(
    (await saved.samples[1].failure("Q", 0).replay(p, { limit: 1 })).read("Q"),
    9,
  );
  await writeFile(
    file,
    c.toJson().replace('"Q":"1001"', String.raw`"Q":"1001","\u0051":"1001"`),
  );
  await assert.rejects(Capture.load(file), /重复/);
});

test("aggregate budgets precede startup and a false intermediate reading closes the run", async (t) => {
  using p = await Project.open(register);
  await using run = await p.simulate({ initial: { D: 7, Enable: 1 } });
  const a = await run.tick(),
    b = await run.set({ Reset: 1 });
  await run.reset({ initial: { D: 8, Enable: 1 } });
  await run.set({ Reset: 0 });
  const c = await run.tick(2);
  await using independent = await p.simulate({ engine: "compatibility" });
  const d = await independent.tick();
  const data = new Capture([b, c, a, d, c]).toJSON();
  assert.equal(data.runs.length, 3);
  const selected = Capture.fromJSON(data);
  const raw = t.mock.method(p, "raw");
  const calls = (op: string) =>
    raw.mock.calls.filter((call) => call.arguments[0] === op).length;
  await assert.rejects(selected.replay(p, { limit: 3 }), {
    code: "REPLAY_LIMIT",
  });
  await assert.rejects(selected.replay(p, { limit: 4, maxBatches: 1 }), {
    code: "REPLAY_LIMIT",
  });
  for (const [field, code] of [
    ["document", "REFERENCE"],
    ["revision", "STALE_REVISION"],
    ["dependencies", "LIBRARIES"],
  ] as const) {
    const changed = selected.toJSON();
    changed.runs[2][field] += "!";
    await assert.rejects(Capture.fromJSON(changed).replay(p, { limit: 4 }), {
      code,
    });
  }
  assert.equal(calls("start"), 0);
  const fresh = await selected.replay(p, { limit: 4, maxBatches: 2 });
  assert.deepEqual(
    fresh.samples.map((s) => s.read("Q")),
    [0, 8, 7, 0, 8],
  );
  assert.equal(calls("start"), 3);
  assert.equal(calls("stop"), 3);
  data.samples[2][3].Q = "0000";
  await assert.rejects(Capture.fromJSON(data).replay(p, { limit: 4 }), {
    code: "REPLAY_MISMATCH",
  });
  assert.equal(calls("start"), 4);
  assert.equal(calls("stop"), 4);
});

test("external responses remain replayable but cannot be forked, including duplicate positions", async () => {
  using p = await Project.open(register);
  await using run = await p.simulate({ observe: { D: p.main.pin("D") } });
  const before = run.sample;
  run.respond(() => ({ D: 12 }), { drives: "D" });
  const reserved = run.sample,
    after = await run.set({ Enable: 1 });
  const c = new Capture([before, reserved, after]);
  const decoded = Capture.fromJson(c.toJson());
  const replayed = await decoded.replay(p, { limit: 0, maxBatches: 2 });
  assert.equal(replayed.samples[2].read("D"), 12);
  await using branch = await replayed.samples[0].fork(p, { limit: 0 });
  for (const sample of replayed.samples.slice(1)) {
    await assert.rejects(sample.fork(p, { limit: 0 }), {
      code: "EXTERNAL_STATE",
    });
  }
  assert.equal(new Capture([after, ...decoded.samples]).samples.length, 4);
});

function data() {
  return {
    kind: "capture",
    version: 1,
    runs: [
      {
        document: "doc",
        revision: "rev",
        dependencies: "deps",
        engine: "rust",
        run: "one",
        epoch: 0,
        circuit: "root",
        drives: { k: ["inside", "button"] },
        initial: {},
        observe: { q: { path: ["inside"], component: "out", port: 0 } },
        batches: [
          [2, { k: 1 }],
          [4, {}],
        ],
      },
    ],
    samples: [
      [0, 2, 1, { q: "xe01" }],
      [0, 4, 2, { q: "11xe" }, ["k"]],
    ],
  };
}

test("portable data is detached and malformed histories fail offline", () => {
  const obj = data(),
    c = Capture.fromJSON(obj),
    copy = c.toJSON();
  obj.runs[0].observe.q.path.push("changed");
  Object.assign(copy.runs[0].batches[0][1], { k: 0 });
  copy.samples[0][3].q = "0000";
  assert.deepEqual(c.toJSON(), data());
  assert.throws(() => c.samples[0].read("q"), { code: "UNKNOWN" });
  assert.throws(
    () =>
      Capture.fromJson(
        c.toJson().replace('"version":1', '"version":1,"version":1'),
      ),
    /重复/,
  );
  assert.throws(() =>
    Capture.fromJson(c.toJson().replace('"version":1', '"version":1.0')),
  );
  const run = data().runs[0];
  for (const change of [
    { drives: { k: ["button"] } },
    { epoch: -1 },
    { engine: "auto" },
    { initial: { u: 0 } },
    {
      batches: [
        [2, { j: 1 }],
        [4, {}],
      ],
    },
    {
      batches: [
        [2, {}],
        [1, {}],
      ],
    },
    { observe: { q: { ...run.observe.q, port: 2 ** 32 } } },
    { unknown: true },
  ]) {
    assert.throws(() =>
      Capture.fromJSON({ ...data(), runs: [{ ...run, ...change }] }),
    );
  }
  for (const row of [
    [0, 2, 1, {}],
    [0, 2, 1, { q: "" }],
    [0, 2, 1, { q: "00?" }],
    [0, 2, 1, { Q: "00" }],
    [0, 2, 1, { q: "xe01", extra: "11" }],
    [0, 1, 1, { q: "11" }],
    [0, 5, 1, { q: "11" }],
    [0, 2, 1, { q: "11" }],
    [1, 2, 1, { q: "11" }],
    [0, 4, 3, { q: "11" }],
    [0, 3, 1, { q: "11" }, []],
    [0, 3, 1, { q: "11" }, ["k", "k"]],
    [0, 3, 1, { q: "11" }, ["other"]],
  ]) {
    assert.throws(() =>
      Capture.fromJSON({ ...data(), samples: [...data().samples, row] }),
    );
  }
  assert.throws(() =>
    Capture.fromJSON({ ...data(), samples: data().samples.slice(0, 1) }),
  );
  assert.throws(() =>
    Capture.fromJSON({ ...data(), runs: [run, { ...run, run: "other" }] }),
  );
  assert.throws(() =>
    Capture.fromJSON({
      ...data(),
      runs: [run, run],
      samples: [...data().samples, [1, 4, 2, { q: "11xe" }]],
    }),
  );
  for (const change of [
    { revision: "rev2" },
    {
      batches: [
        [2, { k: 0 }],
        [4, {}],
      ],
    },
  ]) {
    const other = Capture.fromJSON({
      ...data(),
      runs: [{ ...run, ...change }],
    });
    assert.throws(() => new Capture([c.samples[1], other.samples[0]]));
  }
});
