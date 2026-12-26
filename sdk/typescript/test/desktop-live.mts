// Set VIBE_TEST_DESKTOP to the Linux portable executable to run this test.
// A fresh X server, workbench state, HOME and circuit copy isolate it from
// existing windows and grants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { join, resolve, dirname } from "node:path";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Client, Project, Sequence, type WindowInfo } from "../node.ts";

const execute = promisify(execFile);
const executable = process.env.VIBE_TEST_DESKTOP;
const python = resolve(import.meta.dirname, "../../python");

test(
  "Python and Node hand back separate undoable changes to a real workbench",
  {
    skip: !executable || process.platform !== "linux",
    timeout: 60000,
  },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "desktop-sdk-"));
    const state = join(folder, "state");
    const path = join(folder, "example.circ");

    const previous = process.env;
    const app = resolve(executable!);
    process.env = {
      ...previous,
      VIBE_SDK_APP: app,
      VIBE_WORKBENCH_RESOURCES: join(dirname(app), "resources/workbench"),
      VIBE_WORKBENCH_STATE: state,
      VIBE_LOGISIM_NO_UPDATE_CHECK: "1",
      HOME: folder,
      CODEX_HOME: join(folder, "codex"),
      XDG_CONFIG_HOME: join(folder, "config"),
      XDG_DATA_HOME: join(folder, "data"),
      XDG_CACHE_HOME: join(folder, "cache"),
      GDK_BACKEND: "x11",
      NO_AT_BRIDGE: "1",
      JAVA_TOOL_OPTIONS: "-Xmx512m",
    };
    for (const key of [
      "VIBE_WORKSPACE_CONNECTION",
      "VIBE_SDK_BIN",
      "VIBE_WORKBENCH_INSTALL_CHECK",
      "WAYLAND_DISPLAY",
      "DISPLAY",
      "XAUTHORITY",
    ])
      delete process.env[key];
    const xvfb = spawn(
      "Xvfb",
      ["-displayfd", "1", "-screen", "0", "1580x1020x24", "-nolisten", "tcp"],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const display = once(createInterface({ input: xvfb.stdout }), "line");
    const stopped = once(xvfb, "close");
    let release = async () => {};
    t.after(async () => {
      try {
        await release();
      } finally {
        process.env = previous;
        xvfb.kill();
        await stopped;
        await rm(folder, { recursive: true, force: true });
      }
    });
    const [number] = await Promise.race([
      display,
      stopped.then(() => {
        throw Error("Xvfb stopped");
      }),
    ]);
    assert.match(number, /^\d+$/);
    process.env.DISPLAY = ":" + number;
    await mkdir(state);
    const fixture = join(import.meta.dirname, "interop/branch.py");
    await execute("python3", ["-IBS", fixture, "build", path]);
    // More than one normal signals page. The display has a real, wired value.
    {
      using board = await Project.open(path);
      const d = await board.edit();
      await d.main.draw((batch) => {
        for (let i = 0; i < 105; i++)
          batch.place(
            "Constant",
            [120 + (i % 15) * 60, 700 + Math.floor(i / 15) * 40],
            { library: "#Wiring" },
          );
      });
      const light = await d.main.place("Constant", [120, 400], {
        library: "#Wiring",
        attributes: { value: "0x1" },
      });
      const display = await d.main.peripherals.display([280, 400], {
        inputs: { D: 1 },
      });
      await d.main.connect(await light.out, (await display.signals).D!);
      await board.apply(d);
      await board.save();
    }
    const source = await readFile(path, "utf8");
    await writeFile(join(state, "program-access"), "enabled");
    const host = spawn(app, ["--open-circuit", path], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    const exited = once(host, "close");
    const client = new Client();
    release = async () => {
      client.close();
      host.kill();
      await exited;
    };
    const x = async (...args: string[]) =>
      (await execute("xdotool", args, { timeout: 12000 })).stdout.trim();
    const window = (
      await x(
        "search",
        "--sync",
        "--onlyvisible",
        "--all",
        "--pid",
        String(host.pid),
        "--name",
        "Vibe Logisim",
      )
    )
      .split("\n")
      .at(-1)!;
    await x("windowmove", window, "0", "0", "windowfocus", "--sync", window);
    const find = async (ready: (w: WindowInfo) => boolean) => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && host.exitCode === null) {
        const matches = await client.windows();
        const result = matches.find((w) => w.path === path && ready(w));
        if (result) return result;
        await new Promise<void>((resolve) => setTimeout(resolve, 40));
      }
      throw Error("Expected workbench revision was not visible");
    };
    const initial = await find(() => true);
    const py = async (program: string) =>
      JSON.parse(
        (
          await execute(
            "python3",
            [
              "-I",
              "-B",
              "-S",
              "-c",
              `
import sys, json
sys.path.insert(0,sys.argv[1])
from vibelogisim import Client
with Client() as c, c.attach(sys.argv[2]) as doc:
    ${program}
`,
              python,
              path,
            ],
            { timeout: 12000 },
          )
        ).stdout,
      );
    const first = await py(
      `print(json.dumps(doc.replace(doc.source().replace('val="Y"', 'val="First"'))))`,
    );
    assert.equal(first.dirty, true);
    assert.equal(first.saved, false);
    assert.match(first.change, /^VL#[a-f0-9]{12}$/);
    assert.notEqual(first.revision, initial.revision);
    await find((w) => w.revision === first.revision);
    const doc = await client.attach({ path });
    assert.equal(doc.document, initial.document);
    assert.equal(doc.dirty, true);
    assert.equal(doc.view.autoSave, false);
    const xml = await doc.source();
    assert.match(xml, /val="First"/);
    assert.equal((await doc.outline()).revision, first.revision);
    assert.equal((await doc.signals()).available, false);
    assert.equal(
      "save" in doc || "undo" in doc || "redo" in doc || "export" in doc,
      false,
    );
    const old = doc.main.pin("First");
    const stale = await client.attach({ window: initial.window });
    const draft = await doc.edit();
    const output = await draft.main.signal("First");
    const copy = await draft.main.output("Copy", [370, 220]);
    await draft.main.connect(output, copy, { tapX: 300 });
    await draft.main.pin("First").update({ label: "Second" });
    const spec = Sequence.fromSteps({
      inputs: { A: 0 },
      steps: [1, 2, 3].map((A) => ({ A })),
      observe: ["Second", "Copy"],
    });
    const record = await spec.run(draft.main);
    assert.deepEqual(record.trace("Second"), [0, 0, 1, 1]);
    assert.deepEqual(record.trace("Copy"), [0, 0, 1, 1]);
    assert.equal(await doc.source(), xml);
    const second = await doc.apply(draft, { title: "Branch high bit" });
    assert.equal(
      record.check(spec.withExpected("Copy", { 2: 1 })).status,
      "passed",
    );
    assert.equal(second.state, "applied");
    assert.equal(second.dirty, true);
    assert.equal(second.saved, false);
    assert.equal(second.detached, undefined);
    assert.ok(second.change);
    const firstEdit = await client.change(first.change, {
      circuit: doc.main.name,
    });
    assert.equal(firstEdit.before.revision, initial.revision);
    assert.equal(firstEdit.after.revision, first.revision);
    assert.equal(firstEdit.current.revision, second.revision);
    assert.match(firstEdit.before.xml!, /val="Y"/);
    assert.match(firstEdit.after.xml!, /val="First"/);
    assert.match(firstEdit.current.xml!, /val="Second"/);
    assert.match(firstEdit.current.xml!, /val="Copy"/);
    assert.deepEqual(firstEdit.changedCircuits, [doc.main.name]);
    assert.deepEqual(firstEdit.currentChangedCircuits, [doc.main.name]);
    const secondEdit = await client.change(second.change);
    assert.deepEqual(
      secondEdit,
      await py(`print(json.dumps(c.change(${JSON.stringify(second.change)})))`),
    );
    assert.notEqual(secondEdit.entry, firstEdit.entry);
    assert.deepEqual(secondEdit.currentChangedCircuits, []);
    assert.ok(!("xml" in secondEdit.current));
    await assert.rejects(client.attach({ reference: second.change }), {
      code: "REFERENCE",
    });
    using checked = await client.attach({ change: firstEdit });
    assert.equal(checked.revision, second.revision);
    assert.equal(doc.revision, second.revision);
    assert.equal(doc.main.pin("Second").id, old.id);
    await assert.rejects(client.location(old));
    assert.match(
      await client.location(doc.main.pin("Second")),
      /^http:\/\/127\.0\.0\.1:/,
    );
    const unchanged = await doc.replace(await doc.source());
    assert.equal(unchanged.state, "unchanged");
    assert.equal(unchanged.change, undefined);
    await find((w) => w.revision === second.revision);
    assert.equal(
      await py("print(json.dumps(doc.source()))"),
      await doc.source(),
    );
    assert.equal(await readFile(path, "utf8"), source);
    await x("key", "--clearmodifiers", "ctrl+z");
    await find((w) => w.revision === first.revision);
    await assert.rejects(client.attach({ change: firstEdit }), {
      code: "STALE_WORKSPACE",
    });
    assert.equal(
      (await client.change(first.change)).current.revision,
      first.revision,
    );
    assert.equal(await py("print(json.dumps(doc.source()))"), xml);
    await assert.rejects(stale.replace(xml), { code: "STALE_WORKSPACE" });
    await x("key", "--clearmodifiers", "ctrl+shift+z");
    await find((w) => w.revision === second.revision);
    await x("key", "--clearmodifiers", "ctrl+s");
    await find((w) => !w.dirty && w.revision === second.revision);
    assert.equal(await readFile(path, "utf8"), await doc.source());
    // Start interactive simulation in this isolated window, then compare it
    // with a private experiment whose input is intentionally different.
    const saved = await client.attach({ path });
    await x("mousemove", "680", "25", "click", "1");
    const deadline = Date.now() + 5500;
    let frame = await saved.signals();
    while (!frame.available && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 75));
      frame = await saved.signals();
    }
    assert.ok(frame.available, "Expected a live frame in the Linux desktop");
    const whole = await saved.sample();
    assert.ok(whole.available);
    assert.equal(whole.next, null);
    assert.equal(whole.components.length, whole.total);
    assert.equal(frame.next, 100);
    assert.ok(whole.total > 100);
    assert.deepEqual(whole.components.slice(0, 100), frame.components);
    const displayId = saved.main.peripherals.displays[0]!.component.id;
    assert.deepEqual(
      whole.components.find((c) => c.id === displayId)?.display,
      ["1"],
    );
    const observed = whole.components.find((c) => c.id === old.id)?.ports[0]
      .bits;
    assert.equal(observed, "0");
    const run = await saved.simulate({ initial: { A: 2 } });
    try {
      assert.equal(run.sample.bits("Second"), "1");
      assert.equal(run.sample.bits("Copy"), "1");
    } finally {
      await run.close();
    }
    const live = await py("print(json.dumps(doc.sample()))");
    assert.equal(live.startedAt, frame.startedAt);
    assert.equal(live.commandSequence, frame.commandSequence);
    assert.deepEqual(live.components, whole.components);
    await execute("python3", [
      "-IBS",
      "-c",
      `
import sys
sys.path.insert(0, sys.argv[1])
from vibelogisim import Project
with Project.open(sys.argv[2]) as p, p.simulate() as sim:
    for i in range(4):
        sample = sim.set(A=i)
        assert sample.read("Second") == sample.read("Copy") == i >> 1
`,
      python,
      path,
    ]);
    client.close();
    await assert.rejects(doc.source(), { code: "CLOSED" });
    await assert.rejects(stale.source(), { code: "CLOSED" });
  },
);
