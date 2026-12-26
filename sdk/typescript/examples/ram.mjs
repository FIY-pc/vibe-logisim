// Write one of two RAM instances and check address 3 and its neighbors.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Project } from "@vibe-logisim/sdk/node";

/** @param {string} path */
async function make(path) {
  using project = await Project.new();
  await using draft = await project.edit();
  const cell = await draft.addCircuit("Cell");
  const ram = await cell.place("RAM", [400, 100], {
    library: "#Memory",
    attributes: { bus: "separate", addrWidth: 4, dataWidth: 8, Select: "high" },
  });

  /** @param {string} role @param {[number, number]} at @param {number} value */
  async function constant(role, at, value, facing = "east") {
    const pin = await ram.port(role);
    assert.ok(pin.width, `Unknown width on ${role}`);
    const source = await cell.place("Constant", at, {
      library: "#Wiring",
      attributes: {
        facing,
        width: pin.width,
        value: "0x" + value.toString(16),
      },
    });
    await cell.connect(await source.out, pin);
  }

  await constant("address", [140, 100], 3);
  await constant("dataIn", [140, 120], 0xa5);
  await constant("chipSelect", [310, 180], 1, "north");
  await constant("load", [350, 180], 0, "north");
  await constant("clear", [370, 180], 0, "north");
  const button = await cell.place("Button", [180, 170], {
    library: "#I/O",
    attributes: { label: "Write" },
  });
  await cell.connect(await button.out, await ram.port("store"));
  await cell.connect(
    await cell.input("Clock", [180, 220]),
    await ram.port("clock"),
  );

  const top = draft.main;
  const clock = await top.place("Clock", [80, 100], { library: "#Wiring" });
  for (const [label, y] of Object.entries({ A: 100, B: 200 })) {
    const unit = await top.place(cell, [300, y], { attributes: { label } });
    await top.connect(await clock.out, await unit.port("Clock"));
  }
  await project.apply(draft);
  await project.save(path);
}

/** @param {string} path */
async function check(path) {
  using project = await Project.open(path);
  const a = project.main.one("Cell", { label: "A" }).inside;
  const b = project.main.one("Cell", { label: "B" }).inside;
  const drives = { A: a.one("Button"), B: b.one("Button") };
  await using sim = await project.simulate({ drives });
  /** @param {number[]} expectedA @param {number[]} expectedB */
  async function verify(expectedA, expectedB) {
    const wordsA = await sim.memory(a.one("RAM"), 2, 3);
    const wordsB = await sim.memory(b.one("RAM"), 2, 3);
    console.log(
      `T${sim.ticks} A[2..4]=(${wordsA.join(", ")}) B[2..4]=(${wordsB.join(", ")})`,
    );
    assert.deepEqual(wordsA, expectedA);
    assert.deepEqual(wordsB, expectedB);
  }

  const empty = [0, 0, 0],
    written = [0, 0xa5, 0];
  await sim.set({ A: 1, B: 0 });
  await verify(empty, empty);
  await sim.tick();
  await verify(written, empty);
  await sim.set({ A: 0, B: 1 });
  await sim.tick(2);
  await verify(written, written);
}

const { positionals } = parseArgs({ allowPositionals: true });
if (positionals.length > 1) throw new Error("Usage: ram.mjs [new.circ]");
const folder = await mkdtemp(join(tmpdir(), "ram-"));
try {
  const path = positionals[0] ?? join(folder, "ram.circ");
  await make(path);
  await check(path);
} finally {
  await rm(folder, { recursive: true, force: true });
}
