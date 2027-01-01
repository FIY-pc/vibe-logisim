import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Project, type Vram } from "../node.ts";

test("pixel and character screens use native signals and retain mouse placement", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "video-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "screens.circ");
  {
    using p = await Project.new();
    const draft = await p.edit(),
      io = draft.main.peripherals;
    const pixels = await io.pixelScreen([300, 200]);
    const text = await io.textScreen([300, 500]);
    await io.display([300, 800], {
      inputs: { Addr: 12, Data: 8, WE: 1, Clk: 1, Clr: 1 },
    });
    const mouse = await io.mouse([140, 100]);
    await mouse.attach(text, { region: [8, 16, 16, 32] });
    await text.edit((drawing) => {
      drawing.screen = { x: 70, y: -20, extent: 600 };
    });
    assert.deepEqual(Object.keys(await pixels.signals), [
      "Addr",
      "Data",
      "WE",
      "Clk",
      "Clr",
    ]);
    assert.deepEqual(
      Object.values(await text.signals).map((p) => p.width),
      [10, 8, 1, 1, 1],
    );
    const revision = draft.revision;
    await assert.rejects(io.pixelScreen([700, 100], { height: 96 }), {
      code: "DISPLAY",
    });
    // @ts-expect-error Reject invalid values from untyped callers too.
    await assert.rejects(io.textScreen([700, 100], { bits: 4 }), {
      code: "DISPLAY",
    });
    await assert.rejects(
      io.textScreen([700, 100], { screen: { x: 50, y: 0, extent: 39 } }),
      { code: "DISPLAY" },
    );
    await assert.rejects(
      text.edit((d) => {
        d.vram!.width = 80;
      }),
      { code: "DISPLAY" },
    );
    assert.equal(draft.revision, revision);
    await p.apply(draft);
    await p.save(path);
  }
  using project = await Project.open(path);
  const io = project.main.peripherals;
  const [pixels, text, panel] = io.displays;
  const expected: Vram = { kind: "pixel", width: 64, height: 64, bits: 8 };
  assert.deepEqual(pixels.vram, expected);
  assert.deepEqual(pixels.drawing.size, [192, 192]);
  assert.deepEqual(text.vram, { kind: "text", width: 40, height: 25, bits: 8 });
  assert.deepEqual(text.drawing.size, [320, 400]);
  assert.equal(text.drawing.screen?.extent, 600);
  assert.equal(panel.component.kind, pixels.component.kind);
  assert.equal(panel.vram, undefined);
  assert.deepEqual(io.mice[0].mapping.attachment, {
    screenId: text.drawing.screenId,
    x: 8,
    y: 16,
    width: 16,
    height: 32,
  });
});

test("screen reads check frame length, alphabet and the selected device", async (t) => {
  using p = await Project.new();
  const draft = await p.edit();
  await draft.main.peripherals.pixelScreen([300, 100], {
    width: 32,
    height: 32,
    bits: 1,
  });
  await p.apply(draft);
  const [display] = p.main.peripherals.displays;
  await using run = await p.simulate({ observe: await display.signals });
  let values: unknown = "0".repeat(1023) + "1";
  const stub = t.mock.method(
    p,
    "raw",
    async (
      op: string,
      { run: id, target }: { run: string; target: unknown },
    ) => {
      assert.equal(op, "device");
      assert.deepEqual(target, {
        kind: "vram",
        component: display.component.id,
        path: [],
      });
      return {
        run: id,
        revision: run.revision,
        engine: run.engine,
        ticks: run.ticks,
        supported: true,
        values,
      };
    },
  );
  try {
    const cells = await run.vram(display);
    assert.equal(cells.length, 1024);
    assert.deepEqual(cells.slice(-2), [0, 1]);
    for (values of [null, "0".repeat(1023), "1".repeat(1025), "2".repeat(1024)])
      await assert.rejects(run.vram(display), { code: "PROTOCOL" });
  } finally {
    stub.mock.restore();
  }
});

test("screen words change only on an enabled rising edge or a clear", async () => {
  using p = await Project.new();
  const draft = await p.edit(),
    board = draft.main;
  const pixels = await board.peripherals.pixelScreen([300, 100], {
    width: 128,
    height: 96,
    bits: 4,
  });
  assert.deepEqual(pixels.drawing.size, [256, 192]);
  const pins = await pixels.signals;
  assert.equal(pins.Addr.width, 14);
  for (const [i, [name, pin]] of Object.entries(pins).entries()) {
    assert.ok(pin.width !== null);
    const source = await board.input(name, [100, 100 + 20 * i], {
      width: pin.width,
    });
    await board.connect(source, pin);
  }
  await board.peripherals.display([300, 500]);
  await p.apply(draft);
  const [display, panel] = p.main.peripherals.displays;
  for (const engine of ["rust", "compatibility"] as const) {
    await using run = await p.simulate({
      engine,
      observe: await display.signals,
    });
    await run.set({ Addr: 129, Data: 15, WE: 1, Clk: 0, Clr: 0 });
    await run.set({ Clk: 1 });
    const sample = await run.set({ Data: 2 });
    const cells = await run.vram(display);
    assert.equal(cells.length, 128 * 96);
    assert.equal(cells[129], 15);
    assert.equal(run.read("Data"), 2);
    assert.equal(run.sample, sample);
    await assert.rejects(run.received(display), { code: "UNSUPPORTED_DEVICE" });
    await assert.rejects(run.vram(panel), { code: "UNSUPPORTED_DEVICE" });
    await run.set({ Clr: 1 });
    assert.ok((await run.vram(display)).every((cell) => cell === 0));
    assert.equal(cells[129], 15);
  }
});
