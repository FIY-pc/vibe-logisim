import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Capture, Failure, Project, type ScreenPlacement } from "../node.ts";

test("mouse drives are local to an instance and add no chip ports", async () => {
  using p = await Project.new();
  using draft = await p.edit();
  const pad = await draft.addCircuit("Pad");
  await pad.peripherals.mouse([160, 120]);
  await draft.main.place(pad, [300, 100]);
  await draft.main.place(pad, [300, 240]);
  await p.apply(draft);
  const [left, right] = p.main.find("Pad");
  assert.deepEqual(await left.ports, []);
  const signals = {
    a: await left.inside.peripherals.mice[0].x,
    b: await right.inside.peripherals.mice[0].x,
  };
  await using sim = await p.simulate({ drives: signals, observe: signals });
  const first = await sim.set({ a: 13 });
  assert.deepEqual([first.read("a"), first.read("b")], [13, 0]);
  const second = await sim.set({ b: 244 });
  assert.deepEqual([second.read("a"), second.read("b")], [13, 244]);
});

test("save a button, attached mouse and display, then drive them in either language", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "board-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "board.circ");
  {
    using p = await Project.new();
    const d = await p.edit(),
      c = d.main,
      io = c.peripherals;
    const button = await io.button([180, 100], { key: "Space", label: "Push" });
    const mouse = await io.mouse([180, 120]);
    const screen = await io.display([350, 100], {
      inputs: { B: 1, X: 8, Y: 8 },
      layers: [
        {
          kind: "group",
          id: "group",
          x: 0,
          y: 0,
          children: [
            {
              kind: "text",
              id: "label",
              x: "X",
              y: "Y",
              content: "B = {B}",
              size: 16,
              color: "#000000",
            },
          ],
        },
      ],
    });
    await mouse.attach(screen, { region: [10, 10, 200, 80] });
    const pins = await screen.signals;
    await c.connect(await button.out, pins.B);
    await c.connect(await mouse.x, pins.X);
    await c.connect(await mouse.y, pins.Y);
    await p.apply(d);
    await p.save(file);
  }
  using p = await Project.open(file);
  const {
    buttons: [button],
    displays: [screen],
    mice: [mouse],
  } = p.main.peripherals;
  assert.equal(button.appearance.key, "Space");
  assert.equal(
    (mouse.mapping.attachment as { screenId: string }).screenId,
    screen.drawing.screenId,
  );
  {
    await using sim = await p.simulate({
      drives: { B: button, X: await mouse.x, Y: await mouse.y },
      observe: await screen.signals,
    });
    for (const [B, X, Y] of [
      [1, 28, 35],
      [0, 71, 62],
    ]) {
      const sample = await sim.set({ B, X, Y });
      assert.deepEqual(await sim.received(screen), sample.signals);
      assert.equal(sim.sample, sample);
      assert.deepEqual(
        ["B", "X", "Y"].map((k) => sample.read(k)),
        [B, X, Y],
      );
    }
  }
  const rev = p.revision,
    d = await p.edit(),
    io = d.main.peripherals;
  const old = d.revision;
  await assert.rejects(
    io.displays[0].updateLayer("label", { x: "Missing +" }),
    { code: "DISPLAY" },
  );
  assert.equal(d.revision, old);
  await io.displays[0].updateLayer("label", {
    content: "Active = {B}",
    angle: "Y * 2",
  });
  await io.mice[0].update({ x: [255, 0, 8] });
  await io.buttons[0].updateButton({ label: "Test" });
  await p.apply(d);
  assert.equal(p.main.peripherals.buttons[0].appearance.label, "Test");
  await p.undo();
  assert.equal(p.revision, rev);
  await promisify(execFile)(
    process.platform === "win32" ? "python" : "python3",
    [
      "-IBS",
      "-c",
      `
import sys
sys.path.insert(0,sys.argv[1])
from vibelogisim import Project
with Project.open(sys.argv[2]) as p:
    io = p.main.peripherals
    mouse = io.mice.one()
    display = io.displays.one()
    assert mouse.mapping["attachment"]["screenId"] == display.drawing["screenId"]
    with p.simulate(drives={"B":io.buttons.one(),"X":mouse.x,"Y":mouse.y}, observe=display.signals) as s:
        s.set(B=1,X=28,Y=35)
        assert [s.read(k) for k in ("B","X","Y")] == [1,28,35]
`,
      resolve(import.meta.dirname, "../../python"),
      file,
    ],
  );
});
test("screen placement is separate from pixel dimensions", async () => {
  using p = await Project.new();
  const d = await p.edit(),
    io = d.main.peripherals;
  const revision = d.revision;
  for (const screen of [
    { x: 80, y: -40, width: 340, height: 200 },
    [80, -40, 340, 200],
    { dx: 80, dy: -40, width: 340, height: 200 },
    { x: 80, y: 40, width: 340, height: 200 },
    { x: 80, y: 40, w: 340, h: 200 },
    { dx: 80, dy: 40, w: 340, h: 200 },
    { offsetX: 80, offsetY: -40, width: 340, height: 200 },
    { x: 131071, y: 0, extent: 340 },
    { x: 0, y: 0, extent: 39 },
    { x: 0, y: 0, extent: 65536 },
  ]) {
    await assert.rejects(
      // @ts-expect-error Also reject malformed placements from untyped callers.
      io.display([250, 100], { screen }),
      { code: "DISPLAY", message: /screen.*x.*y.*extent.*长边/ },
    );
    assert.equal(d.revision, revision);
  }
  const screen: ScreenPlacement = { x: 90, y: -35, extent: 340 };
  const display = await io.display([250, 100], { size: [240, 320], screen });
  assert.deepEqual(display.drawing.screen, screen);
  assert.deepEqual(display.drawing.size, [240, 320]);
  assert.equal(io.displays.length, 1);
  await display.edit((drawing) => {
    drawing.screen!.extent = 65535;
  });
  await assert.rejects(
    display.edit((drawing) => {
      drawing.screen!.extent = 0;
    }),
    { code: "DISPLAY", message: /screen.*extent/ },
  );
  assert.equal(display.drawing.screen!.extent, 65535);
});
test("query and connect verified memory contacts by role", async () => {
  using p = await Project.new();
  const d = await p.edit(),
    c = d.main;
  const clock = await c.input("CLK", [60, 300]);
  const ram = await c.place("RAM", [400, 200], {
    library: "#Memory",
    attributes: { bus: "separate", addrWidth: 6, dataWidth: 16 },
  });
  assert.equal((await ram.address).width, 6);
  assert.deepEqual(
    (await ram.ports).map((q) => q.role),
    [
      "dataOut",
      "address",
      "chipSelect",
      "load",
      "clear",
      "clock",
      "store",
      "dataIn",
    ],
  );
  await c.connect(clock, await ram.port("clock"));
  assert.deepEqual(await c.adjacent(clock, { kind: "RAM", end: "clock" }), [
    ram,
  ]);
  assert.deepEqual(await c.adjacent(clock, { kind: "RAM", end: "load" }), []);
  await p.apply(d);
  assert.equal((await p.main.one("RAM").port("dataIn")).width, 16);
});
test("replace and patch ROM words through a draft", async () => {
  using p = await Project.new();
  const d = await p.edit();
  const addr = await d.main.input("A", [80, 100], { width: 3 });
  const rom = await d.main.place("ROM", [330, 100], {
    library: "#Memory",
    attributes: { addrWidth: 3, dataWidth: 8, Select: "high" },
  });
  assert.equal((await rom.out).role, "dataOut");
  await rom.load(Array(8).fill(91));
  await d.main.connect(addr, await rom.address);
  await p.apply(d);
  const patch = await p.edit(),
    chip = patch.main.one("ROM");
  await chip.load([0, 255, 3]);
  await chip.load([128], { at: 7 });
  assert.deepEqual(await chip.words(), [0, 255, 3, 0, 0, 0, 0, 128]);
  assert.deepEqual(await p.main.one("ROM").words(), Array(8).fill(91));
  await p.apply(patch);
  await p.undo();
  assert.deepEqual(await p.main.one("ROM").words(), Array(8).fill(91));
});

test("device state belongs to an occurrence, with independent input and replay", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "board-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "panel.circ");
  await writeFile(
    file,
    `<project source="2.16.2.2.jar" version="1.0">
    <lib name="0" desc="#Wiring"/><lib name="5" desc="#I/O"/><lib name="4" desc="#Memory"/>
    <main name="main"/><circuit name="main">
    <comp name="cell" loc="(200,100)"/><comp name="cell" loc="(200,160)"/>
    <comp lib="0" name="Clock" loc="(80,100)"/>
    <wire from="(80,100)" to="(120,100)"/><wire from="(120,100)" to="(200,100)"/>
    <wire from="(120,100)" to="(120,160)"/><wire from="(120,160)" to="(200,160)"/>
    </circuit><circuit name="cell"><appear>
    <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
    <circ-port pin="330,140" x="96" y="96" width="8" height="8"/>
    </appear><comp lib="5" name="Button" loc="(100,100)"/>
    <comp lib="4" name="RAM" loc="(400,100)">
        <a name="addrWidth" val="4"/><a name="dataWidth" val="8"/>
        <a name="bus" val="separate"/><a name="Select" val="high"/></comp>
    <comp lib="0" name="Constant" loc="(260,100)"><a name="width" val="4"/><a name="value" val="0x1"/></comp>
    <comp lib="0" name="Constant" loc="(260,120)"><a name="width" val="8"/><a name="value" val="0x5b"/></comp>
    <comp lib="0" name="Pin" loc="(330,140)"><a name="tristate" val="false"/></comp>
    <comp lib="0" name="Constant" loc="(310,140)"><a name="value" val="0x1"/></comp>
    <comp lib="0" name="Constant" loc="(350,140)"><a name="value" val="0x0"/></comp>
    <comp lib="0" name="Constant" loc="(370,140)"><a name="value" val="0x0"/></comp>
    <wire from="(100,100)" to="(100,180)"/>
    <wire from="(100,180)" to="(290,180)"/>
    <wire from="(290,180)" to="(290,140)"/>
    </circuit></project>`,
  );
  using p = await Project.open(file);
  const [left, right] = p.main.find("cell").map((part) => part.inside);
  const drives = { a: left.one("Button"), b: right.one("Button") };
  for (const engine of ["rust", "compatibility"] as const) {
    await using sim = await p.simulate({ engine, drives, observe: drives });
    await sim.set({ a: 1, b: 0 });
    const sample = await sim.tick();
    assert.equal(sample.read("a"), 1);
    assert.equal(sample.read("b"), 0);
    assert.deepEqual(await sim.memory(left.one("RAM"), 0, 2), [0, 91]);
    assert.deepEqual(await sim.memory(right.one("RAM"), 0, 2), [0, 0]);
    await assert.rejects(sim.registers(right.one("RAM")), {
      code: "UNSUPPORTED_DEVICE",
    });
    assert.equal(sim.sample, sample);
    const capture = Capture.fromJson(
      new Capture([sample], { signals: ["b"] }).toJson(),
    );
    const [fresh] = (await capture.replay(p, { limit: 1 })).samples;
    assert.equal(fresh.read("b"), 0);
    assert.deepEqual(
      (await fresh.port(p, "b")).circuit.instance,
      right.instance,
    );
    const failure = Failure.fromJson(sample.failure("a", 0).toJson());
    assert.equal((await failure.replay(p, { limit: 1 })).read("a"), 1);
  }
});
