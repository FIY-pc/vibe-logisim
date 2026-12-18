import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  blankDisplay,
  displayDefinition,
  displaySymbol,
  displayValues,
  editDisplay,
  isDisplay,
  isDisplayCircuit,
  placeDisplay,
} from "../../apps/workbench/src/display/device.ts";
import type { DocumentView } from "../../apps/workbench/src/generated/DocumentView.ts";
import type { Edit } from "../../apps/workbench/src/generated/Edit.ts";
import type { simulationClient, Transport } from "./simulation-client.mts";
import { documentViews } from "./document-views.mts";

export async function verifyDisplays(
  command: Transport,
  run: ReturnType<typeof simulationClient>,
  directory: string,
) {
  const file = path.join(directory, "receiver.circ");
  const wire = (x: number, y: number, to: number) =>
    `<wire from="(${x},${y})" to="(${to},${y})"/>`;
  const pin = (x: number, y: number, width: number, tristate = false) =>
    `<comp lib="0" name="Pin" loc="(${x},${y})"><a name="width" val="${width}"/><a name="tristate" val="${tristate}"/></comp>`;
  const source = `<project source="2.16.2.2" version="1.0">
    <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/>
    <main name="main"/>
    <circuit name="main">
      <comp lib="0" name="Clock" loc="(100,240)"/>
      <comp lib="4" name="Counter" loc="(300,200)"><a name="width" val="4"/><a name="max" val="0xf"/></comp>
      ${wire(100, 240, 280)}<wire from="(280,240)" to="(280,220)"/>
      ${pin(100, 400, 4, true)}${wire(100, 400, 400)}
      ${pin(100, 420, 1, true)}${wire(100, 420, 400)}
    </circuit>
  </project>`;
  await writeFile(file, source);
  const view = documentViews();
  let doc: DocumentView = view(await command({ op: "open", path: file }));
  const target = () => ({ id: doc.id, revision: doc.revision });
  const edit = async (edit: Edit, circuit = "main") => {
    doc = view(await command({ op: "edit", ...target(), circuit, edit }));
  };
  const first = () => doc.circuits[0].components.find(isDisplay)!;
  const second = () => doc.circuits[0].components.filter(isDisplay)[1];
  await edit(placeDisplay({ x: 400, y: 200 }));
  assert.equal(doc.circuits.filter(isDisplayCircuit).length, 1);
  const definition = blankDisplay();
  const value = () =>
    displayValues(definition, run.mirror().components[first().id]).Q;
  await run.start(doc, "main");
  assert.equal(value(), null, "unwired display");
  await run.stop();
  await run.ended();
  await edit({
    kind: "wire",
    points: [
      { x: 300, y: 200 },
      { x: 400, y: 200 },
    ],
  });
  definition.layers.push({
    kind: "text",
    id: "number",
    size: 32,
    color: "#000000",
    x: 40,
    y: 40,
    content: "{Q}",
  });
  await edit(editDisplay(first(), definition));
  await edit(placeDisplay({ x: 400, y: 400 }));
  assert.deepEqual(displayDefinition(second()), blankDisplay());
  const count = async (steps: number) => {
    await run.start(doc, "main");
    for (let i = 0; i <= steps; i++) {
      if (i) await run.act({ kind: "tick" });
      const expected = (Math.ceil(i / 2) % 16).toString(2).padStart(4, "0");
      assert.equal(value(), expected, `tick ${i}`);
      assert.equal(run.bits(first().id), expected);
    }
    await run.act({ kind: "input", componentId: "c100_400", bits: "1101" });
    assert.equal(
      displayValues(definition, run.mirror().components[second().id]).Q,
      "1101",
    );
    assert.equal(
      value(),
      (Math.ceil(steps / 2) % 16).toString(2).padStart(4, "0"),
    );
    await run.act({ kind: "reset" });
    assert.equal(value(), "0000");
    await run.stop();
    await run.ended();
  };
  await count(32);
  assert.equal(await readFile(file, "utf8"), source);
  await command({ op: "save", ...target() });
  await command({ op: "close", ...target() });
  const saved = await readFile(file, "utf8");
  assert.equal(saved.match(/<a name="displayDefinition">/g)?.length, 2);
  // Opening and simulating a legacy drawing leaves the file unchanged.
  // The first edit migrates just that component, and undo restores the source.
  const legacy = saved.replaceAll(
    'name="displayDefinition"',
    'name="vibeDisplay"',
  );
  await writeFile(file, legacy);
  doc = view(await command({ op: "open", path: file }));
  assert.deepEqual(displayDefinition(first()), definition);
  assert.equal(displaySymbol(definition).ports[0].width, 4);
  await count(9);
  console.log(
    "PASS: wired display, counter wrap, independent values, reset and reopen",
  );

  const latched = blankDisplay();
  latched.inputs.push({ name: "Frame", width: 1 }, { name: "Loose", width: 8 });
  latched.update = { onChange: "Frame" };
  assert.equal(await readFile(file, "utf8"), legacy);
  await edit(editDisplay(second(), latched));
  assert.deepEqual(displayDefinition(first()), definition);
  assert.ok(Object.hasOwn(first().attributes, "vibeDisplay"));
  assert.ok(Object.hasOwn(second().attributes, "displayDefinition"));
  assert.ok(!Object.hasOwn(second().attributes, "vibeDisplay"));
  assert.equal(doc.circuits.filter(isDisplayCircuit).length, 2);
  const symbols = await command({
    op: "symbols",
    ...target(),
    circuit: "main",
    symbols: [second()],
  });
  const symbol = symbols.symbols[0];
  assert.deepEqual(symbol.ports, displaySymbol(latched).ports);
  doc = view(await command({ op: "undo", ...target() }));
  assert.deepEqual(displayDefinition(second()), blankDisplay());
  const restored = await command({ op: "source", ...target() });
  assert.equal(restored.xml, legacy);
  assert.equal(doc.circuits.filter(isDisplayCircuit).length, 1);
  doc = view(await command({ op: "redo", ...target() }));
  assert.deepEqual(displayDefinition(second()), latched);
  const input = async (componentId: string, bits: string) =>
    run.act({ kind: "input", componentId, bits });
  const owner = await run.start(doc, "main", 16);
  const screen = () =>
    displayValues(latched, run.mirror().components[second().id]);
  await input("c100_400", "0000");
  await input("c100_420", "0");
  assert.deepEqual(screen(), { Q: "0000", Frame: "0", Loose: null });
  await input("c100_400", "1101");
  assert.equal(run.bits(second().id), "1101");
  assert.equal(screen().Q, "0000");
  await input("c100_420", "1");
  assert.deepEqual(screen(), { Q: "1101", Frame: "1", Loose: null });
  await input("c100_400", "0010");
  assert.equal(screen().Q, "1101");

  // The live wires disagree with the latched screen. Restarting and
  // restoring pins cannot reproduce that state, nor the recorded waveform.
  const followDrawing = async (running: boolean) => {
    const m = await run.until(
      (m) => m.run?.revision === doc.revision || !m.run,
      "running display revision",
    );
    assert.equal(m.run?.runId, owner.runId);
    assert.equal(m.frame!.clock.running, running);
    assert.equal(m.frame!.clock.frequency, 16);
    assert.equal(run.bits(second().id), "0010");
    assert.equal(screen().Q, "1101");
  };
  await run.act({
    kind: "trace",
    signals: [{ componentId: "c300_200", port: 0 }],
  });
  await run.act({ kind: "toggle-clock" });
  await run.until(
    (m) => (m.frame?.clock.ticks ?? 0) >= 3,
    "clock before drawing",
  );
  const beforeDrawing = run.mirror().frame!.clock.ticks;
  await edit(editDisplay(first(), { ...definition, size: [640, 360] }));
  await followDrawing(true);
  const placement = { x: 90, y: -35, extent: 340 };
  await edit(editDisplay(second(), { ...latched, screen: placement }));
  assert.deepEqual(displayDefinition(second())?.screen, placement);
  await followDrawing(true);
  await run.until(
    (m) => (m.frame?.clock.ticks ?? 0) > beforeDrawing,
    "continued clock",
  );
  await run.act({ kind: "pause" });
  const paused = run.mirror().frame!.clock.ticks;
  const trace = structuredClone(run.mirror().trace);
  assert(trace && trace.signals.length);
  for (const op of ["undo", "redo"]) {
    doc = view(await command({ op, ...target() }));
    assert.deepEqual(
      displayDefinition(second())?.screen,
      op === "undo" ? undefined : placement,
    );
    await followDrawing(false);
    assert.equal(run.mirror().frame!.clock.ticks, paused);
    assert.deepEqual(run.mirror().trace, trace);
  }
  console.log(
    "PASS: drawing, undo and redo preserve running and paused clocks, latch and trace",
  );
  await input("c100_420", "x");
  assert.deepEqual(screen(), { Q: null, Frame: null, Loose: null });
  await input("c100_420", "1");
  assert.equal(screen().Q, "0010");
  await input("c100_400", "1x00");
  await input("c100_420", "0");
  assert.equal(screen().Q, "1x00");
  await run.act({ kind: "configure", automatic: false });
  await input("c100_400", "1001");
  assert.equal(run.mirror().frame!.clock.pending, true);
  assert.equal(screen().Q, null);
  await run.act({ kind: "configure", automatic: true });
  assert.equal(screen().Q, "1x00");
  await run.act({ kind: "reset" });
  assert.equal(screen().Q, null);
  await run.stop();
  await run.ended();
  await edit({ kind: "delete", ids: [second().id] });
  assert.equal(doc.circuits.filter(isDisplayCircuit).length, 1);
  await command({ op: "close", ...target(), discard: true });
  console.log(
    "PASS: pinout change, native geometry, undo, mixed widths, invalid trigger, pending, reset",
  );

  // Two instances bind identical local IDs. Neither camera visits a cell
  // until after its data has changed again with a steady trigger.
  const parent = (y: number) => `${pin(100, y, 4)}${pin(100, y + 20, 1)}
    ${wire(100, y, 300)}${wire(100, y + 20, 300)}<comp name="cell" loc="(300,${y})"/>`;
  const nested = `<project source="2.16.2.2" version="1.0">
    <lib desc="#Wiring" name="0"/><main name="main"/>
    <circuit name="main">${parent(100)}${parent(300)}</circuit>
    <circuit name="cell"><appear>
      <rect x="100" y="80" width="60" height="60" fill="none" stroke="#000000"/>
      <circ-port x="96" y="96" width="8" height="8" pin="100,100"/>
      <circ-port x="96" y="116" width="8" height="8" pin="100,120"/>
      <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
    </appear>
    ${pin(100, 100, 4)}${pin(100, 120, 1)}${wire(100, 100, 400)}${wire(100, 120, 400)}
    </circuit></project>`;
  doc = view(
    await command({ op: "import", name: "instances.circ", xml: nested }),
  );
  await edit(placeDisplay({ x: 400, y: 100 }, latched), "cell");
  const info = await run.start(doc, "main");
  for (const [y, q] of [
    [100, "0101"],
    [300, "1111"],
  ] as const) {
    await input("c100_" + y, q);
    await input("c100_" + (y + 20), "1");
    await input("c100_" + y, "0010");
  }
  const child = "c400_100";
  await run.navigate(["c300_100"]);
  assert.equal(run.bits(child), "0010");
  assert.equal(
    displayValues(latched, run.mirror().components[child]).Q,
    "0101",
  );
  const { commandSequence } = await command({
    op: "simulationMirror",
    runId: info.runId,
    instancePath: ["c300_300"],
  });
  const other = (await run.settled(commandSequence)).frame!.mirror!;
  assert.equal(displayValues(latched, other.components[child]).Q, "1111");
  await run.navigate(["c300_300"]);
  assert.equal(
    displayValues(latched, run.mirror().components[child]).Q,
    "1111",
  );
  await run.act({ kind: "reset" });
  assert.equal(
    displayValues(latched, run.mirror().components[child]).Q,
    "0000",
  );
  await run.stop();
  await run.ended();
  await command({ op: "close", ...target(), discard: true });
  console.log(
    "PASS: hidden instances, independent reception, mirrored view and reset",
  );

  const pulses = `<project source="2.16.2.2" version="1.0">
    <lib desc="#Wiring" name="0"/><lib desc="#I/O" name="5"/><main name="main"/>
    <circuit name="main">
      ${pin(100, 100, 32)}
      <comp lib="5" name="Button" loc="(100,120)"/>${wire(100, 120, 400)}
      <comp lib="0" name="Ground" loc="(100,140)"/>
      <comp lib="0" name="Power" loc="(200,140)"/>
      ${wire(100, 140, 200)}${wire(200, 140, 400)}
    </circuit></project>`;
  doc = view(await command({ op: "import", name: "pulse.circ", xml: pulses }));
  // Start with no declared inputs. Author the interface before wiring D.
  const custom = blankDisplay();
  custom.inputs = [];
  await edit(placeDisplay({ x: 400, y: 100 }, custom));
  custom.inputs = [
    { name: "D", width: 32 },
    { name: "Write", width: 1 },
    { name: "Bad", width: 1 },
  ];
  custom.update = { onChange: "Write" };
  await edit(editDisplay(first(), custom));
  assert.equal(doc.circuits.filter(isDisplayCircuit).length, 1);
  await edit({
    kind: "wire",
    points: [
      { x: 100, y: 100 },
      { x: 400, y: 100 },
    ],
  });
  await run.start(doc, "main");
  const word = "10000000000000001010101011110000";
  await input("c100_100", word);
  const before = run.mirror().components[first().id];
  assert.equal(displayValues(custom, before).D, "0".repeat(32));
  // Both button edges occur within a single command. A frame-only latch
  // would see no change, since all three raw ports finish where they began.
  await run.act({ kind: "pulse", componentId: "c100_120" });
  const after = run.mirror().components[first().id];
  assert.deepEqual(after.ports, before.ports);
  assert.deepEqual(displayValues(custom, after), {
    D: word,
    Write: "0",
    Bad: "E",
  });
  await run.stop();
  await run.ended();
  await command({ op: "close", ...target(), discard: true });
  console.log(
    "PASS: blank pinout, 32-bit data, contention and both edges inside one command",
  );
}
