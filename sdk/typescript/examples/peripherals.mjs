// Compare the same pointer movement on live and change-triggered displays.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Project } from "@vibe-logisim/sdk/node";

/** @param {string} path @param {boolean} onChange */
async function make(path, onChange) {
  using project = await Project.new();
  await using draft = await project.edit();
  const sheet = draft.main;
  const devices = sheet.peripherals;
  const button = await devices.button([220, 100], {
    label: "标记",
    key: "Space",
  });
  const mouse = await devices.mouse([220, 120], {
    x: [0, 319, 9],
    y: [0, 179, 8],
  });
  const screen = await devices.display([440, 100], {
    inputs: { Mark: 1, X: 9, Y: 8 },
    update: onChange ? { onChange: "Mark" } : "live",
    layers: [
      {
        id: "dot",
        kind: "ellipse",
        x: "X",
        y: "Y",
        width: 12,
        height: 12,
        fill: { when: "Mark", yes: "#cb402d", no: "#107764" },
      },
      {
        id: "position",
        kind: "text",
        x: 12,
        y: 20,
        anchor: "left",
        content: "X {X}   Y {Y}",
        size: 16,
        color: "#253340",
      },
    ],
  });
  await mouse.attach(screen);
  const pins = await screen.signals;
  await sheet.connect(await button.out, pins.Mark);
  await sheet.connect(await mouse.x, pins.X);
  await sheet.connect(await mouse.y, pins.Y);
  await project.apply(draft);
  await project.save(path);
}

/** @param {string} path @param {boolean} onChange */
async function check(path, onChange) {
  const mode = onChange ? "onChange" : "live";
  using project = await Project.open(path);
  const {
    buttons: [button],
    mice: [mouse],
    displays: [screen],
  } = project.main.peripherals;
  const drives = { press: button, left: await mouse.x, top: await mouse.y };
  await using sim = await project.simulate({
    drives,
    observe: await screen.signals,
  });
  // Mark, input X, input Y, expected X and Y when only Mark triggers a refresh.
  for (const [mark, x, y, heldX, heldY] of [
    [0, 100, 55, 0, 0],
    [1, 300, 71, 300, 71],
    [1, 310, 71, 300, 71], // Move with the button held.
    [0, 310, 71, 310, 71], // Release without moving.
  ]) {
    await sim.set({ press: mark, left: x, top: y });
    const pins = ["Mark", "X", "Y"].map((k) => sim.read(k));
    assert.deepEqual(pins, [mark, x, y]);

    const saved = await sim.received(screen);
    const [sx, sy] = onChange ? [heldX, heldY] : [x, y];
    assert.deepEqual(saved, {
      Mark: String(mark),
      X: sx.toString(2).padStart(9, "0"),
      Y: sy.toString(2).padStart(8, "0"),
    });
    console.log(
      `${mode} Mark=${mark} pin X=${pins[1]} received X=${parseInt(saved.X, 2)}`,
    );
  }
}

const { values, positionals } = parseArgs({
  options: { "on-change": { type: "boolean", default: false } },
  allowPositionals: true,
});
if (positionals.length > 1)
  throw new Error("Usage: peripherals.mjs [--on-change] [new.circ]");
const folder = await mkdtemp(join(tmpdir(), "pad-"));
try {
  for (const onChange of [false, true]) {
    const keep = onChange === values["on-change"] && positionals[0];
    const path = keep || join(folder, onChange ? "mark.circ" : "live.circ");
    await make(path, onChange);
    await check(path, onChange);
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
