import assert from "node:assert/strict";
import type {
  DocumentView as Document,
  FrameEvent,
  RunInfo,
} from "../../sdk/typescript/index.ts";
import { eventStream } from "./event-stream.mts";
import {
  sameRun,
  simulationClient,
  type Stream,
} from "./simulation-client.mts";
type Command = (request: any) => Promise<any>;

/** The frames of `run` in a stream's events, from its `run` event on. */
function framesOf(events: any[], run: RunInfo): FrameEvent[] {
  const start = events.findLastIndex(
    (e) =>
      e.topic === "simulation" &&
      e.data.kind === "run" &&
      sameRun(e.data.run, run),
  );
  const frames: FrameEvent[] = [];
  for (const { topic, data } of events.slice(start + 1)) {
    if (topic !== "simulation") continue;
    if (data.kind !== "frame") break;
    frames.push(data);
  }
  return frames;
}
/** The picture as the window lays frames over each other: wire and junction
 * colors by geometry, component ops by id. */
function picture(frames: FrameEvent[]) {
  const wires = new Map<string, string>(),
    dots = new Map<string, string>(),
    components = new Map<string, unknown[]>(),
    ops: unknown[] = [],
    lists: number[][] = [];
  for (const { full, paint } of frames) {
    if (full) {
      wires.clear();
      dots.clear();
      components.clear();
      ops.length = lists.length = 0;
    }
    ops.push(...paint.ops);
    lists.push(...paint.lists);
    for (const [color, xs] of Object.entries(paint.wires))
      for (let i = 0; i < xs.length; i += 4)
        wires.set(xs.slice(i, i + 4).join(), color);
    for (const [color, xs] of Object.entries(paint.dots))
      for (let i = 0; i < xs.length; i += 2)
        dots.set(xs.slice(i, i + 2).join(), color);
    for (const [id, list] of Object.entries(paint.components))
      components.set(
        id,
        lists[list].map((n) => ops[n]),
      );
  }
  return { wires, dots, components };
}

/** Rust centers pin digits on a fixed grid. AWT centers the same glyphs
 * using the host's Dialog font. Only their origin can round differently.
 * Replays within one engine still compare the unmodified frames exactly. */
function assertSamePictures(
  actual: ReturnType<typeof picture>[],
  native: ReturnType<typeof picture>[],
) {
  const expected = structuredClone(native);
  for (const [index, frame] of expected.entries()) {
    for (const [id, ops] of frame.components) {
      const drawn = actual[index]?.components.get(id);
      for (const [i, op] of ops.entries()) {
        const other = drawn?.[i];
        if (
          !Array.isArray(op) ||
          op[0] !== "T" ||
          !/^[01xE]$/.test(op[1]) ||
          !Array.isArray(other)
        )
          continue;
        assert.deepEqual(ops[i - 1], ["F", "Dialog", 0, 12]);
        const text = [...op];
        for (const axis of [2, 3]) {
          if (
            Number.isInteger(op[axis]) &&
            Number.isInteger(other[axis]) &&
            Math.abs(op[axis] - other[axis]) === 1
          )
            text[axis] = other[axis];
        }
        ops[i] = text;
      }
    }
  }
  assert.deepEqual(actual, expected);
}

/** The run's picture as the window gets it: the first frame carries the
 * whole view, later ones only what changed, a new subscription starts with
 * the whole state again, and a circuit may lie anywhere. */
export async function verifySimulationPaint(
  command: Command,
  stream: Stream,
  url: string,
) {
  const client = simulationClient(command, stream);
  const pin = (x: number, y: number, output = false) =>
    `<comp lib="0" name="Pin" loc="(${x},${y})">${output ? '<a name="facing" val="west"/><a name="output" val="true"/>' : ""}</comp>`;
  const phases = `<circuit name="phases">
    <comp lib="0" name="Clock" loc="(100,100)"/>
    <wire from="(100,100)" to="(140,100)"/>
    <wire from="(140,100)" to="(170,100)"/>
    <wire from="(140,100)" to="(140,180)"/>
    <comp lib="0" name="Pin" loc="(140,180)">
      <a name="tristate" val="true"/><a name="facing" val="north"/>
    </comp>
    <comp lib="1" name="NOT Gate" loc="(200,100)"><a name="size" val="30"/></comp>
    <wire from="(200,100)" to="(280,100)"/>${pin(280, 100, true)}
  </circuit>`;
  const xml = `<project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/><main name="main"/><options/><mappings/><toolbar/><circuit name="main"><wire from="(100,100)" to="(200,100)"/>${pin(100, 100)}${pin(200, 100, true)}</circuit><circuit name="empty"/><circuit name="far">${pin(120000, 90000)}</circuit><circuit name="outside">${pin(20000000, 20000000)}</circuit>${phases}</project>`;
  const doc: Document = await command({
    op: "import",
    name: "paint.circ",
    xml,
  });
  const main = doc.circuits.find((c) => c.name === "main")!;
  const at = (x: number) => main.components.find((c) => c.location.x === x)!.id;
  const input = at(100),
    output = at(200);
  const wire = "100,100,200,100";

  const run = await client.start(doc, "main");
  const [first] = framesOf(stream.events, run);
  assert(first.full, "A run's first frame carries its picture");
  const before = picture([first]);
  assert(before.wires.get(wire), "The picture has the wire");
  assert(
    before.components.get(input)?.length &&
      before.components.get(output)?.length,
    "The picture has both pins",
  );
  const sequence = await client.send({
    kind: "input",
    componentId: input,
    bits: "1",
  });
  await client.settled(sequence);
  const frames = framesOf(stream.events, run);
  const next = frames.findIndex((f) => f.commandSequence >= sequence);
  assert(!frames[next].full, "Later frames carry what changed");
  const after = picture(frames.slice(0, next + 1));
  assert(
    after.wires.get(wire) && after.wires.get(wire) !== before.wires.get(wire),
    "The wire takes its new value's color",
  );
  assert.notDeepEqual(
    after.components.get(output),
    before.components.get(output),
    "The output pin shows its new value",
  );
  assert(
    Object.keys(frames[next].paint.components).every(
      (id) => id === input || id === output,
    ),
  );

  // A reloaded page subscribes again and gets the whole state: the picture
  // and values the first page laid over from deltas.
  const again = await eventStream(url);
  try {
    const replay = simulationClient(command, again);
    await replay.until(
      (m) => sameRun(m.run, run) && m.frame !== null,
      "the whole state on a new subscription",
    );
    const [head, whole] = again.events
      .filter((e) => e.topic === "simulation")
      .map((e) => e.data);
    assert(head.kind === "run" && sameRun(head.run, run));
    assert(
      whole.kind === "frame" && whole.full,
      "A new subscription starts with the whole state",
    );
    assert.equal(whole.commandSequence, client.mirror().frame?.commandSequence);
    assert.deepEqual(
      picture([whole]),
      picture(framesOf(stream.events, run)),
      "A new subscription's picture is the one laid over from deltas",
    );
    assert.deepEqual(replay.mirror().components, client.mirror().components);
  } finally {
    await again.close();
  }

  // The same wire can carry E for different internal clock phases.
  // Re-entering an earlier phase must restore every op and junction.
  const timed = await client.start(doc, "phases");
  const byX = (x: number) =>
    doc.circuits
      .find((c) => c.name === "phases")!
      .components.find((c) => c.location.x === x)!.id;
  const clock = byX(100),
    driver = byX(140),
    gate = byX(200);
  const setDriver = (bits: string) =>
    client.act({ kind: "input", componentId: driver, bits });
  const current = () => picture(framesOf(stream.events, timed));
  const idle = await setDriver("x");
  const low = idle.components[clock].ports[0];
  assert.match(low, /^[01]$/);
  const firstPhase = current();
  assert(firstPhase.dots.size && firstPhase.components.get(gate)?.length);
  const opposite = await client.act({ kind: "tick" });
  const high = opposite.components[clock].ports[0];
  assert.equal(high, low === "0" ? "1" : "0");
  assert.notDeepEqual(
    current().components.get(gate),
    firstPhase.components.get(gate),
  );
  await client.act({ kind: "tick" });
  assert.deepEqual(current(), firstPhase);
  assert.equal((await setDriver(high)).components[clock].ports[0], "E");
  const conflict = current();
  await client.act({ kind: "tick" });
  assert.equal((await setDriver(low)).components[clock].ports[0], "E");
  assert.notDeepEqual(
    current().components.get(clock),
    conflict.components.get(clock),
  );
  await setDriver("x");
  await client.act({ kind: "tick" });
  assert.deepEqual(current(), firstPhase);

  const empty = await client.start(doc, "empty");
  assert(!sameRun(empty, run), "Another circuit starts another run");
  const [blank] = framesOf(stream.events, empty);
  assert.equal(blank.circuit, "empty");
  assert(
    blank.full &&
      [blank.paint.wires, blank.paint.dots, blank.paint.components].every(
        (map) => !Object.keys(map).length,
      ),
    "An empty circuit paints nothing",
  );
  // A tick on a circuit with no clock still advances the run's clock and keeps
  // it live, as the released version did; it is not a failure.
  const ticked = await client.act({ kind: "tick" });
  assert.equal(ticked.frame?.clock.ticks, 1);
  assert(sameRun(ticked.run, empty));

  for (const circuit of ["far", "outside"]) {
    const started = await client.start(doc, circuit);
    const [far] = framesOf(stream.events, started);
    assert.equal(far.circuit, circuit);
    assert.equal(
      Object.keys(far.paint.components).length,
      1,
      "A circuit anywhere starts and paints",
    );
  }
  assert.equal(
    (await command({ op: "read", id: doc.id })).revision,
    doc.revision,
  );
  await command({
    op: "close",
    id: doc.id,
    revision: doc.revision,
    discard: true,
  });
  assert.equal(
    (await client.ended())?.reasonCode,
    "document-closed",
    "Closing the document ends its run",
  );
  console.log(
    "Verified run pictures: the whole view first, then what changed, the whole state again on a new subscription; empty and distant circuits start.",
  );
}

/** One split at a crossing is repaired into a through wire by both loaders.
 * Compare every shown port and the decoded drawings, including the frame
 * after a handover to the clock. Unnamed pins are addressed by id. */
export async function verifyInteractiveInputs(
  command: Command,
  stream: Stream,
  version: string,
) {
  const xml = `<project source="${version}" version="1.0">
<lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/><main name="main"/>
<circuit name="main">
<comp lib="0" name="Pin" loc="(100,200)"/>
<comp lib="0" name="Pin" loc="(200,100)"><a name="tristate" val="false"/><a name="facing" val="south"/></comp>
<comp lib="1" name="NOT Gate" loc="(290,200)"><a name="size" val="30"/></comp>
<comp lib="0" name="Pin" loc="(340,200)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
<comp lib="0" name="Pin" loc="(200,300)"><a name="output" val="true"/><a name="facing" val="north"/></comp>
<wire from="(100,200)" to="(200,200)"/><wire from="(200,200)" to="(260,200)"/>
<wire from="(200,100)" to="(200,300)"/><wire from="(290,200)" to="(340,200)"/>
</circuit></project>`;
  const client = simulationClient(command, stream);
  const doc: Document = await command({
    op: "import",
    name: "crossing.circ",
    xml,
  });
  const { id, revision } = doc;
  const scope = { documentId: id, revision, circuit: "main" };
  // Load the editor before asking for automatic input propagation.
  await command({ op: "catalog", id, revision, circuit: "main" });
  const play = async (engine: "auto" | "compatibility") => {
    const run: RunInfo = await command({
      op: "simulationStart",
      ...scope,
      engine,
      frequency: 32,
    });
    await client.until((m) => sameRun(run, m.run) && !!m.frame, "crossing");
    if (engine === "auto") assert.equal(run.engine, "rust");
    else assert.notEqual(run.engine, "rust");
    const states: ReturnType<typeof picture>[] = [];
    function check(a: string, b: string, tick = 0, frequency = 32) {
      const m = client.mirror();
      assert(sameRun(run, m.run));
      assert.equal(m.frame?.commandSequence, states.length);
      assert.equal(m.frame?.clock.frequency, frequency);
      assert.equal(m.frame?.clock.ticks, tick);
      const inverse = a === "x" ? "E" : a === "0" ? "1" : "0";
      assert.deepEqual(m.components, {
        c100_200: { control: "input", input: a, ports: [a] },
        c200_100: { control: "input", input: b, ports: [b] },
        c290_200: { ports: [inverse, a] },
        c340_200: { ports: [inverse] },
        c200_300: { ports: [b] },
      });
      states.push(picture(framesOf(stream.events, run)));
    }
    // An omitted three-state setting defaults to x. A disconnected NOT
    // input would keep giving E even after the first two clicks.
    const poke = () =>
      client.act({ kind: "poke", componentId: "c100_200", x: 90, y: 200 });
    check("x", "0");
    await poke();
    check("0", "0");
    await poke();
    check("1", "0");
    await poke();
    check("x", "0");
    await client.act({ kind: "input", componentId: "c100_200", bits: "1" });
    check("1", "0");
    await client.act({ kind: "input", componentId: "c200_100", bits: "1" });
    check("1", "1");
    const replay = await command({
      op: "simulationInputs",
      ...scope,
      pins: { c100_200: false, c200_100: true },
    });
    assert.equal(replay.runId, run.runId);
    await client.settled(replay.commandSequence);
    check("0", "1");
    await client.act({ kind: "input", componentId: "c100_200", bits: "x" });
    check("x", "1");
    await client.act({ kind: "configure", frequency: 12 });
    check("x", "1", 0, 12);
    assert.equal(client.mirror().run?.engine, run.engine);
    await client.act({ kind: "tick" });
    check("x", "1", 1, 12);
    assert.equal(client.mirror().run?.engine, run.engine);
    await client.act({ kind: "poke", componentId: "c200_100", x: 200, y: 90 });
    check("x", "0", 1, 12);
    await poke();
    check("0", "0", 1, 12);
    await client.stop();
    await client.ended();
    return states;
  };
  assertSamePictures(await play("auto"), await play("compatibility"));
  assert.deepEqual(await command({ op: "read", id }), doc);
  // Editing preserves explicit stimuli in a new run. Reset on that
  // run must restore the original defaults on both independent wires.
  const before: RunInfo = await command({
    op: "simulationStart",
    ...scope,
    engine: "auto",
  });
  await client.until((m) => sameRun(m.run, before) && !!m.frame, "before edit");
  const pins = { c100_200: "1", c200_100: "1" };
  for (const componentId of Object.keys(pins))
    await client.act({ kind: "input", componentId, bits: "1" });
  const { change } = await command({
    op: "edit",
    id,
    revision,
    circuit: "main",
    edit: { kind: "attributes", id: "c340_200", values: { label: "Result" } },
  });
  assert.equal((await client.ended())?.reasonCode, "revision-changed");
  const refreshed: RunInfo = await command({
    op: "simulationRefresh",
    ...scope,
    revision: change.revision,
    previousRunId: before.runId,
    pins,
    frequency: 32,
    automatic: true,
    engine: "auto",
  });
  assert.notEqual(refreshed.runId, before.runId);
  await client.until(
    (m) => sameRun(m.run, refreshed) && !!m.frame,
    "after edit",
  );
  assert.equal(refreshed.engine, "rust");
  assert.equal(client.bits("c340_200"), "0");
  assert.equal(client.bits("c200_300"), "1");
  const reset = await client.act({ kind: "reset" });
  assert(sameRun(reset.run, refreshed));
  assert.equal(reset.run?.engine, "rust");
  assert.equal(reset.frame?.clock.frequency, 32);
  assert.equal(reset.components.c100_200.input, "x");
  assert.equal(reset.components.c200_100.input, "0");
  assert.equal(client.bits("c340_200"), "E");
  assert.equal(client.bits("c200_300"), "0");
  await client.stop();
  await client.ended();
  await command({ op: "close", id, revision: change.revision, discard: true });
  console.log(
    `PASS: ${version} independent crossing, reset after edit and a tick without an oscillator.`,
  );
}

/** Mixed inputs can sample their own disconnected regions without forming
 * the product of all assignments. Joining two lanes must resolve their
 * common wire. Joining all six must not require a truth table. */
export async function verifyIndependentRegions(
  command: Command,
  stream: Stream,
  version: string,
) {
  const client = simulationClient(command, stream);
  const ys = [100, 160, 220, 280, 340, 400];
  const lanes = ys
    .map(
      (y, i) => `
    <comp lib="0" name="Pin" loc="(100,${y})">${i % 2 ? '<a name="tristate" val="false"/>' : ""}</comp>
    <wire from="(100,${y})" to="(190,${y})"/>
    <comp lib="1" name="NOT Gate" loc="(220,${y})"><a name="size" val="30"/></comp>
    <wire from="(220,${y})" to="(300,${y})"/>
    <comp lib="0" name="Pin" loc="(300,${y})"><a name="output" val="true"/><a name="facing" val="west"/></comp>`,
    )
    .join("");
  for (const joined of [1, 2, ys.length]) {
    const joins = ys
      .slice(1, joined)
      .map((y, i) => `<wire from="(100,${ys[i]})" to="(100,${y})"/>`)
      .join("");
    const xml = `<project source="${version}" version="1.0">
      <lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/><main name="main"/>
      <circuit name="main">${lanes}${joins}
        <wire from="(150,70)" to="(150,100)"/><wire from="(150,100)" to="(150,130)"/>
        <wire from="(120,130)" to="(150,130)"/><wire from="(150,130)" to="(180,130)"/>
      </circuit></project>`;
    const doc: Document = await command({
      op: "import",
      name: "regions.circ",
      xml,
    });
    const { id, revision } = doc;
    const scope = { documentId: id, revision, circuit: "main" };
    await command({ op: "catalog", id, revision, circuit: "main" });
    const play = async (engine: "auto" | "compatibility") => {
      const run: RunInfo = await command({
        op: "simulationStart",
        ...scope,
        engine,
      });
      await client.until(
        (m) => sameRun(m.run, run) && !!m.frame,
        "independent inputs",
      );
      if (engine === "auto") assert.equal(run.engine, "rust");
      const frames: ReturnType<typeof picture>[] = [];
      function check(bits: string) {
        assert.equal(client.mirror().frame?.commandSequence, frames.length);
        const drives = new Set(bits.slice(0, joined).replaceAll("x", ""));
        const shared = drives.size > 1 ? "E" : ([...drives][0] ?? "x");
        for (const [i, y] of ys.entries()) {
          const input = `c100_${y}`;
          const output = `c300_${y}`;
          const level = bits[i];
          assert.equal(client.mirror().components[input].input, level);
          const wire = i < joined ? shared : level;
          const inverse = wire === "0" ? "1" : wire === "1" ? "0" : "E";
          assert.equal(client.bits(input), wire);
          assert.deepEqual(client.mirror().components[`c220_${y}`].ports, [
            inverse,
            wire,
          ]);
          assert.equal(client.bits(output), inverse);
        }
        const drawing = picture(framesOf(stream.events, run));
        // A loose T crosses the first lane. Only the vertical wire is
        // segmented at the crossing, so the repaired T has just one dot.
        const wire = "150,70,150,130";
        assert(drawing.wires.has(wire));
        assert(drawing.dots.has("150,130"));
        assert(!drawing.dots.has("150,100"));
        if (frames.length)
          assert.equal(drawing.wires.get(wire), frames[0].wires.get(wire));
        frames.push(drawing);
      }
      check("x0x0x0");
      const replay = await command({
        op: "simulationInputs",
        ...scope,
        pins: Object.fromEntries(ys.map((y, i) => [`c100_${y}`, i % 2 === 0])),
      });
      await client.settled(replay.commandSequence);
      check("101010");
      await client.act({
        kind: "poke",
        componentId: "c100_220",
        x: 90,
        y: 220,
      });
      check("10x010");
      await client.act({ kind: "input", componentId: "c100_160", bits: "1" });
      check("11x010");
      await client.act({ kind: "input", componentId: "c100_100", bits: "x" });
      check("x1x010");
      await client.act({ kind: "reset" });
      check("x0x0x0");
      assert.equal(client.mirror().run?.engine, run.engine);
      await client.stop();
      await client.ended();
      return frames;
    };
    assertSamePictures(await play("auto"), await play("compatibility"));
    assert.deepEqual(await command({ op: "read", id }), doc);
    await command({ op: "close", id, revision, discard: true });
  }
  console.log(
    `PASS: ${version} independent input regions, mixed cycles and shorted pins.`,
  );
}

/** Both gate outputs and the next gate's input observe the resolved
 * wire. Include a released line, equal drives and opposing drives. */
export async function verifyInteractiveBus(
  command: Command,
  stream: Stream,
  version: string,
) {
  const client = simulationClient(command, stream);
  const ids = ["c180_100", "c190_110", "c180_180", "c190_190"];
  const pins = ids
    .map(
      (id) =>
        `<comp lib="0" name="Pin" loc="(${id.slice(1).replace("_", ",")})"><a name="tristate" val="false"/></comp>`,
    )
    .join("");
  const xml = `<project source="${version}" version="1.0">
    <lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/><main name="main"/>
    <circuit name="main">${pins}
    <comp lib="1" name="Controlled Buffer" loc="(200,100)"/>
    <comp lib="1" name="Controlled Inverter" loc="(200,180)"><a name="negatecontrol" val="true"/></comp>
    <wire from="(200,100)" to="(200,180)"/><wire from="(200,100)" to="(260,100)"/>
    <comp lib="1" name="NOT Gate" loc="(290,100)"><a name="size" val="30"/></comp>
    <wire from="(290,100)" to="(340,100)"/>
    <comp lib="0" name="Pin" loc="(340,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
    </circuit></project>`;
  const doc: Document = await command({ op: "import", name: "bus.circ", xml });
  const { id, revision } = doc;
  const scope = { documentId: id, revision, circuit: "main" };
  await command({ op: "catalog", id, revision, circuit: "main" });
  const play = async (engine: "auto" | "compatibility") => {
    const run: RunInfo = await command({
      op: "simulationStart",
      ...scope,
      engine,
    });
    await client.until((m) => sameRun(run, m.run) && !!m.frame, "shared wire");
    if (engine === "auto") assert.equal(run.engine, "rust");
    await client.act({
      kind: "trace",
      signals: [
        { componentId: "c200_100", port: 0 },
        { componentId: "c200_180", port: 0 },
        { componentId: "c290_100", port: 1 },
        { componentId: "c340_100", port: 0 },
      ],
    });
    const frames: ReturnType<typeof picture>[] = [];
    const expected: string[][] = [];
    function check(bits: string, wire: string) {
      const m = client.mirror();
      assert.equal(m.run?.engine, run.engine);
      assert.equal(m.frame?.commandSequence, frames.length + 1);
      for (const [i, k] of ids.entries())
        assert.equal(m.components[k].input, bits[i]);
      const out = wire === "0" ? "1" : wire === "1" ? "0" : "E";
      assert.deepEqual(m.components.c200_100.ports, [wire, bits[0], bits[1]]);
      assert.deepEqual(m.components.c200_180.ports, [wire, bits[2], bits[3]]);
      assert.deepEqual(m.components.c290_100.ports, [out, wire]);
      assert.equal(client.bits("c340_100"), out);
      expected.push([wire, wire, wire, out]);
      assert.deepEqual(
        m.trace?.samples.map((s) => s.values),
        expected,
      );
      frames.push(picture(framesOf(stream.events, run)));
    }
    check("0000", "1");
    for (const [bits, wire] of [
      ["0001", "x"],
      ["1101", "1"],
      ["1100", "1"],
      ["0110", "0"],
      ["0011", "x"],
      ["0100", "E"],
    ] as const) {
      const replay = await command({
        op: "simulationInputs",
        ...scope,
        pins: Object.fromEntries(ids.map((id, i) => [id, bits[i] === "1"])),
      });
      await client.settled(replay.commandSequence);
      check(bits, wire);
    }
    const manual = await client.act({ kind: "toggle-propagation" });
    assert.equal(manual.run?.runId, run.runId);
    assert.notEqual(manual.run?.engine, "rust");
    assert.equal(client.bits("c340_100"), "E");
    assert.deepEqual(
      manual.trace?.samples.map((s) => s.values),
      expected,
    );
    await client.stop();
    await client.ended();
    return frames;
  };
  assertSamePictures(await play("auto"), await play("compatibility"));
  assert.deepEqual(await command({ op: "read", id }), doc);
  await command({ op: "close", id, revision, discard: true });
}

/** Watch two oscillators with different low/high durations, including
 * intermediate edges during playback and an engine switch mid-cycle. */
export async function verifyInteractiveClocks(
  command: Command,
  stream: Stream,
  version: string,
) {
  const xml = `<project source="${version}" version="1.0">
<lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>
<main name="main"/><circuit name="main">
<comp lib="0" name="Clock" loc="(100,100)"><a name="lowDuration" val="2"/></comp>
<comp lib="0" name="Pin" loc="(100,120)"/>
<comp lib="1" name="AND Gate" loc="(230,110)"><a name="inputs" val="2"/><a name="size" val="30"/></comp>
<comp lib="0" name="Pin" loc="(290,110)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
<wire from="(100,100)" to="(200,100)"/><wire from="(100,120)" to="(200,120)"/><wire from="(230,110)" to="(290,110)"/>
<comp lib="0" name="Clock" loc="(100,200)"><a name="highDuration" val="3"/></comp>
<comp lib="0" name="Pin" loc="(290,200)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
<wire from="(100,200)" to="(290,200)"/>
</circuit></project>`;
  const doc: Document = await command({
    op: "import",
    name: "cycles.circ",
    xml,
  });
  const { id, revision } = doc;
  await command({ op: "catalog", id, revision, circuit: "main" });
  const client = simulationClient(command, stream);
  async function play(engine: "auto" | "compatibility") {
    const run: RunInfo = await command({
      op: "simulationStart",
      documentId: id,
      revision,
      circuit: "main",
      engine,
    });
    await client.until((m) => sameRun(run, m.run) && !!m.frame, "cycles");
    const frames: ReturnType<typeof picture>[] = [];
    let tick = 0,
      pin = "x";
    const samples: string[][] = [];
    function check() {
      const m = client.mirror();
      const a = tick % 3 === 2 ? "1" : "0";
      const b = tick % 4 === 0 ? "0" : "1";
      const out = a === "0" || pin === "0" ? "0" : pin === "1" ? "1" : "E";
      assert(sameRun(run, m.run));
      assert.equal(
        m.run?.engine ?? "compatibility",
        engine === "auto" ? "rust" : "compatibility",
      );
      assert.equal(m.frame?.commandSequence, frames.length);
      assert.equal(m.frame?.clock.ticks, tick);
      assert.equal(m.frame?.clock.running, false);
      assert.deepEqual(m.components, {
        c100_100: { control: "clock", ports: [a] },
        c100_120: { control: "input", input: pin, ports: [pin] },
        c230_110: { ports: [out, a, pin] },
        c290_110: { ports: [out] },
        c100_200: { control: "clock", ports: [b] },
        c290_200: { ports: [b] },
      });
      if (m.trace?.recording) {
        samples.push([out, a, pin]);
        assert.deepEqual(
          m.trace.samples.map((s) => s.values),
          samples,
        );
        assert.equal(m.trace.samples.at(-1)!.tick, tick);
      }
      frames.push(picture(framesOf(stream.events, run)));
    }
    check();
    while (tick < 23) {
      if (tick === 5 || tick === 8 || tick === 20) {
        await client.act({
          kind: "poke",
          componentId: "c100_120",
          x: 90,
          y: 120,
        });
        pin = pin === "x" ? "0" : pin === "0" ? "1" : "x";
        check();
      }
      if (tick === 17) {
        await client.act({
          kind: "trace",
          signals: [0, 1, 2].map((port) => ({ componentId: "c230_110", port })),
        });
        check();
      }
      await client.act({ kind: "tick" });
      tick++;
      check();
    }
    assert.equal(samples.length, 8);
    assert.deepEqual(
      client.mirror().trace?.samples.map((s) => s.cause),
      ["start", "tick", "tick", "tick", "poke", "tick", "tick", "tick"],
    );
    await client.act({ kind: "input", componentId: "c100_120", bits: "1" });
    pin = "1";
    check();
    const previous = client.mirror().trace!;
    const { trace } = await client.act({ kind: "reset" });
    tick = 0;
    pin = "x";
    samples.length = 0;
    check();
    assert(trace?.recording);
    assert.notEqual(trace.id, previous.id);
    assert.deepEqual(trace.signals, previous.signals);
    assert.deepEqual(trace.samples, [
      { sample: 0, tick: 0, cause: "reset", values: ["0", "0", "x"] },
    ]);
    const resumed = await client.act({ kind: "toggle-propagation" });
    assert.equal(resumed.run?.engine ?? "compatibility", "compatibility");
    assert.equal(resumed.trace?.id, trace.id);
    assert.deepEqual(resumed.trace?.samples, trace.samples);
    await client.stop();
    await client.ended();
    return frames;
  }
  assertSamePictures(await play("auto"), await play("compatibility"));

  // Pictures can skip edges. Samples must remain contiguous even when
  // the bridge rejects a new selection in the middle of playback.
  const live: RunInfo = await command({
    op: "simulationStart",
    documentId: id,
    revision,
    circuit: "main",
    engine: "auto",
    frequency: 64,
  });
  await client.until((m) => sameRun(live, m.run) && !!m.frame, "start");
  const sequence = await client.send({ kind: "play" });
  await client.until(
    (m) => m.frame?.commandSequence === sequence && m.frame.clock.ticks > 3,
    "running clock",
  );
  const driving = await client.act({
    kind: "input",
    componentId: "c100_120",
    bits: "1",
  });
  const before = driving.frame!.clock.ticks;
  assert.equal(driving.run?.engine, "rust");
  assert(driving.frame!.clock.running);
  assert.equal(
    driving.components.c290_110.ports[0],
    before % 3 === 2 ? "1" : "0",
  );
  const step = await client.act({ kind: "tick" });
  assert(!step.frame!.clock.running);
  assert(step.frame!.clock.ticks > before);
  const toggles = await Promise.all([
    client.send({ kind: "toggle-clock" }),
    client.send({ kind: "toggle-clock" }),
  ]);
  const stopped = await client.settled(Math.max(...toggles));
  assert(!stopped.frame!.clock.running);
  await client.act({ kind: "configure", frequency: 16 });
  const resume = await client.act({ kind: "toggle-clock" });
  assert(resume.frame!.clock.running);
  assert.equal(resume.run?.engine, "rust");
  const phase = resume.frame!.clock.ticks;
  const reading = await client.act({
    kind: "trace",
    signals: ["c100_100", "c100_120", "c290_110", "c290_200"].map(
      (componentId) => ({ componentId, port: 0 }),
    ),
  });
  assert(sameRun(live, reading.run));
  assert.equal(reading.run?.engine, "rust");
  assert(reading.frame!.clock.running);
  const traceId = reading.trace!.id;
  const first = reading.trace!.samples[0].tick;
  assert(first >= phase);
  await client.until(
    (m) => (m.frame?.clock.ticks ?? 0) >= first + 3,
    "recorded clock",
  );
  const duplicate = { componentId: "c100_100", port: 0 };
  await assert.rejects(
    client.send({
      kind: "trace",
      signals: [duplicate, duplicate],
    }),
    /波形信号已变化|Signal selection changed/,
  );
  await client.until(
    (m) => m.run?.engine === "compatibility" && !!m.frame?.clock.running,
    "resumed trace",
  );
  const change = stream.events.findLastIndex(
    (e) =>
      e.topic === "simulation" &&
      e.data.kind === "run" &&
      sameRun(e.data.run, live) &&
      e.data.run.engine === "compatibility",
  );
  assert(change > 0);
  const prior = stream.events
    .slice(0, change)
    .findLast((e) => e.topic === "simulation" && e.data.kind === "frame");
  assert(prior.data.clock.ticks >= first + 3);
  await client.until(
    (m) => (m.frame?.clock.ticks ?? 0) > prior.data.clock.ticks,
    "resumed clock",
  );
  const last = await client.act({ kind: "pause" });
  assert(!last.frame!.clock.running);
  assert.equal(last.frame!.clock.frequency, 16);
  assert.equal(last.trace!.id, traceId);
  const samples = last.trace!.samples;
  assert.equal(samples.length, last.frame!.clock.ticks - first + 1);
  for (const [i, s] of samples.entries()) {
    assert.equal(s.tick, first + i);
    assert.equal(s.cause, i === 0 ? "start" : "tick");
    const a = s.tick % 3 === 2 ? "1" : "0";
    assert.deepEqual(s.values, [a, "1", a, s.tick % 4 === 0 ? "0" : "1"]);
  }
  await client.stop();
  await client.ended();
  assert.deepEqual(await command({ op: "read", id }), doc);
  await command({ op: "close", id, revision, discard: true });
  console.log(
    `PASS: ${version} single steps, playback, input changes and trace handover.`,
  );
}

/** Reusing a definition cannot share its wires or its inputs between
 * instances. Addressing the same local id in two views must still work. */
export async function verifyInteractiveInstances(
  command: Command,
  stream: Stream,
  version: string,
) {
  const client = simulationClient(command, stream);
  const ys = [100, 160, 220, 280, 340];
  const lanes = ys
    .map(
      (y) => `
    <comp lib="0" name="Pin" loc="(60,${y})"><a name="tristate" val="false"/></comp>
    <comp name="cell" loc="(200,${y})"/>
    <comp lib="0" name="Pin" loc="(300,${y})"><a name="output" val="true"/><a name="facing" val="west"/></comp>
    <wire from="(60,${y})" to="(170,${y})"/><wire from="(200,${y})" to="(300,${y})"/>`,
    )
    .join("");
  const xml = `<project source="${version}" version="1.0">
    <lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/><main name="main"/>
    <circuit name="main">${lanes}</circuit>
    <circuit name="cell">
      <comp lib="0" name="Pin" loc="(60,100)"><a name="tristate" val="false"/></comp>
      <comp lib="1" name="NOT Gate" loc="(160,100)"><a name="size" val="30"/></comp>
      <comp lib="0" name="Pin" loc="(300,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <wire from="(60,100)" to="(130,100)"/><wire from="(160,100)" to="(300,100)"/>
    </circuit></project>`;
  const doc: Document = await command({
    op: "import",
    name: "instances.circ",
    xml,
  });
  const { id, revision } = doc;
  await command({ op: "catalog", id, revision, circuit: "main" });
  const play = async (engine: "auto" | "compatibility", reset: boolean) => {
    const run: RunInfo = await command({
      op: "simulationStart",
      documentId: id,
      revision,
      circuit: "main",
      engine,
    });
    await client.until((m) => sameRun(m.run, run) && !!m.frame, "instances");
    if (engine === "auto") assert.equal(run.engine, "rust");
    const frames: ReturnType<typeof picture>[] = [];
    function capture() {
      assert(sameRun(client.mirror().run, run));
      assert.equal(client.mirror().frame?.commandSequence, frames.length);
      frames.push(picture(framesOf(stream.events, run)));
    }
    function check(bits: string) {
      for (const [i, y] of ys.entries()) {
        const input = bits[i],
          output = input === "0" ? "1" : "0";
        assert.equal(client.bits(`c60_${y}`), input);
        assert.deepEqual(client.mirror().components[`c200_${y}`].ports, [
          input,
          output,
        ]);
        assert.equal(client.bits(`c300_${y}`), output);
      }
      capture();
    }
    check("00000");
    await client.act({ kind: "poke", componentId: "c60_340", x: 50, y: 340 });
    check("00001");
    assert.equal(client.mirror().run?.engine, run.engine);
    for (const [y, input] of [
      [100, "0"],
      [340, "1"],
    ] as const) {
      const previous = client.mirror().trace?.id;
      const child = await client.navigate([`c200_${y}`]);
      assert.equal(child.frame?.circuit, "cell");
      assert.equal(child.run?.engine, run.engine);
      assert(child.trace?.full);
      assert.notEqual(child.trace.id, previous);
      assert.deepEqual(child.trace.samples, []);
      assert.equal(child.components.c60_100.control, "parent-input");
      assert.equal(child.components.c60_100.input, input);
      assert.deepEqual(child.components.c160_100.ports, [
        input === "0" ? "1" : "0",
        input,
      ]);
      capture();
    }
    // Both the parent and the child have c60_100. It starts at 0 on
    // the parent and 1 on the selected instance.
    const traced = await client.act({
      kind: "trace",
      signals: ["c60_100", "c300_100"].map((componentId) => ({
        componentId,
        port: 0,
      })),
    });
    assert.equal(traced.run?.engine, run.engine);
    assert.deepEqual(traced.frame?.instancePath, ["c200_340"]);
    assert.deepEqual(traced.trace?.samples.at(-1)?.values, ["1", "0"]);
    const selection = traced.trace!.signals;
    let selected = traced.trace!.id;
    capture();
    await client.act({ kind: "trace-stop" });
    assert.equal(client.mirror().run?.engine, run.engine);
    capture();
    if (reset) {
      const child = await client.act({ kind: "reset" });
      assert.equal(child.run?.engine, run.engine);
      assert.deepEqual(child.frame?.instancePath, ["c200_340"]);
      assert.equal(child.components.c60_100.input, "0");
      assert.deepEqual(child.components.c160_100.ports, ["1", "0"]);
      assert.notEqual(child.trace?.id, selected);
      assert.deepEqual(child.trace?.signals, selection);
      assert.deepEqual(child.trace?.samples, []);
      assert.equal(child.trace?.recording, false);
      selected = child.trace!.id;
      capture();
    }
    const resumed = await client.act({ kind: "toggle-propagation" });
    assert.equal(resumed.run?.engine ?? "compatibility", "compatibility");
    assert.deepEqual(resumed.frame?.instancePath, ["c200_340"]);
    assert.equal(resumed.trace?.id, selected);
    assert.deepEqual(resumed.trace?.signals, selection);
    assert.equal(resumed.trace?.recording, false);
    assert.deepEqual(
      resumed.trace?.samples.map((s) => s.values),
      reset ? [] : [["1", "0"]],
    );
    capture();
    await client.navigate([]);
    assert.deepEqual(client.mirror().trace?.samples, []);
    check(reset ? "00000" : "00001");
    await client.stop();
    await client.ended();
    return frames;
  };
  for (const reset of [false, true])
    assertSamePictures(
      await play("auto", reset),
      await play("compatibility", reset),
    );
  assert.deepEqual(await command({ op: "read", id }), doc);
  await command({ op: "close", id, revision, discard: true });
  await verifyParentInputs(command, stream, version);
  console.log(
    `PASS: ${version} distinct inputs and navigation across repeated instances.`,
  );
}

/** The two pins appear in reverse declaration order. They are connected
 * inside the child, but the parent must still drive them independently. */
async function verifyParentInputs(
  command: Command,
  stream: Stream,
  version: string,
) {
  const client = simulationClient(command, stream);
  const pin = (y: number) =>
    `<comp lib="0" name="Pin" loc="(60,${y})"><a name="tristate" val="false"/></comp>`;
  const xml = `<project source="${version}" version="1.0">
    <lib desc="#Wiring" name="0"/><main name="main"/>
    <circuit name="main">${pin(100)}${pin(160)}
      <comp name="cell" loc="(200,100)"/>
      <wire from="(60,100)" to="(170,100)"/>
      <wire from="(60,160)" to="(140,160)"/><wire from="(140,160)" to="(140,110)"/>
      <wire from="(140,110)" to="(170,110)"/>
    </circuit>
    <circuit name="cell">${pin(160)}${pin(100)}
      <wire from="(60,100)" to="(60,160)"/><wire from="(60,100)" to="(300,100)"/>
      <comp lib="0" name="Pin" loc="(300,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
    </circuit></project>`;
  const doc: Document = await command({ op: "import", name: "pins.circ", xml });
  const { id, revision } = doc;
  const scope = { documentId: id, revision, circuit: "main" };
  await command({ op: "catalog", id, revision, circuit: "main" });
  for (const engine of ["compatibility", "auto"] as const) {
    const run: RunInfo = await command({
      op: "simulationStart",
      ...scope,
      engine,
    });
    await client.until((m) => sameRun(m.run, run) && !!m.frame, "parent pins");
    if (engine === "auto") assert.equal(run.engine, "rust");
    for (const [a, b] of ["10", "11", "01", "00"]) {
      const { commandSequence } = await command({
        op: "simulationInputs",
        ...scope,
        pins: { c60_100: a === "1", c60_160: b === "1" },
      });
      await client.settled(commandSequence);
      const wire = a === b ? a : "E";
      assert.deepEqual(client.mirror().components.c200_100.ports, [a, b, wire]);
      const view = await client.navigate(["c200_100"]);
      assert.equal(view.run?.engine, run.engine);
      assert.equal(view.components.c60_100.input, a);
      assert.equal(view.components.c60_160.input, b);
      for (const id of ["c60_100", "c60_160", "c300_100"])
        assert.equal(client.bits(id), wire);
      await client.navigate([]);
    }
    await client.stop();
    await client.ended();
  }
  assert.deepEqual(await command({ op: "read", id }), doc);
  await command({ op: "close", id, revision, discard: true });
}

/** Keep both views and their inputs when adding an independent root.
 * The parent, both instances and the independent sheet reuse c60_100. */
export async function verifyPaneHandover(
  command: Command,
  stream: Stream,
  version: string,
) {
  const pin = (y: number) =>
    `<comp lib="0" name="Pin" loc="(60,${y})"><a name="tristate" val="false"/></comp>`;
  const lane = (y: number) => `${pin(y)}
      <comp name="cell" loc="(200,${y})"/>
      <wire from="(60,${y})" to="(170,${y})"/>`;
  const xml = `<project source="${version}" version="1.0">
    <lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/><main name="main"/>
    <circuit name="main">${lane(100)}${lane(160)}
      <comp lib="0" name="Clock" loc="(60,220)"/>
    </circuit>
    <circuit name="cell">${pin(100)}
      <comp lib="1" name="NOT Gate" loc="(160,100)"><a name="size" val="30"/></comp>
      <comp lib="0" name="Pin" loc="(300,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <wire from="(60,100)" to="(130,100)"/><wire from="(160,100)" to="(300,100)"/>
    </circuit>
    <circuit name="aux">${pin(100)}</circuit></project>`;
  const doc: Document = await command({
    op: "import",
    name: "panes.circ",
    xml,
  });
  const { id, revision } = doc;
  await command({ op: "catalog", id, revision, circuit: "main" });
  const client = simulationClient(command, stream);
  const left = ["c200_100"];
  const right = ["c200_160"];
  for (const task of ["panel", "mirror", "navigate", "waveform"]) {
    const run: RunInfo = await command({
      op: "simulationStart",
      documentId: id,
      revision,
      circuit: "main",
      engine: "auto",
    });
    await client.until((m) => sameRun(m.run, run) && !!m.frame, "pane pair");
    assert.equal(run.engine, "rust");
    const show = async (
      op: string,
      instancePath: string[],
      rootCircuit?: string,
    ) => {
      const { commandSequence } = await command({
        op,
        runId: run.runId,
        instancePath,
        rootCircuit,
      });
      return (await client.settled(commandSequence)).frame!;
    };
    const sibling = (await show("simulationMirror", right)).mirror!;
    assert(sibling.full && sibling.paint.lists.length);
    assert.equal(sibling.components.c300_100.ports[0], "1");
    const changed = await client.act({
      kind: "input",
      componentId: "c60_160",
      bits: "1",
    });
    assert.equal(changed.frame!.mirror!.components.c300_100.ports[0], "0");
    await client.navigate(left);
    assert.equal(client.bits("c300_100"), "1");
    await client.act({
      kind: "trace",
      signals: [{ componentId: "c60_100", port: 0 }],
    });
    const before = await client.act({ kind: "tick" });
    assert.equal(before.run?.engine, "rust");
    assert.deepEqual(before.frame?.mirror?.instancePath, right);
    const trace = before.trace!;
    const sequence = before.frame!.commandSequence;
    if (task === "waveform") {
      // Same port id, opposite values. Hide the first recording while
      // switching focus and adding an independent root at a later tick.
      const focus = async (instancePath: string[]) =>
        client.settled(
          (
            await command({
              op: "simulationNavigate",
              runId: run.runId,
              instancePath,
              keepTrace: true,
            })
          ).commandSequence,
        );
      await show("simulationMirror", left);
      assert.deepEqual((await focus(right)).trace?.signals, []);
      assert.equal(client.bits("c60_100"), "1");
      assert.deepEqual((await client.act({ kind: "tick" })).trace?.samples, []);
      assert.deepEqual((await client.keep("Second pane")).trace?.samples, []);
      await show("simulationMirror", [], "aux");
      assert.equal(client.mirror().run?.engine, "rust");
      assert.deepEqual((await client.act({ kind: "tick" })).trace?.signals, []);
      const returned = (await focus(left)).trace!;
      assert.equal(returned.id, trace.id);
      assert.deepEqual(returned.signals, trace.signals);
      assert.deepEqual(
        returned.samples.map((s) => [s.tick, ...s.values]),
        [
          [0, "0"],
          [1, "0"],
          [2, "0"],
          [3, "0"],
        ],
      );
      await client.act({ kind: "trace-stop" });
      const held = client.mirror().trace!;
      await focus(right);
      await client.act({ kind: "tick" });
      assert.deepEqual((await focus(left)).trace?.samples, held.samples);
      assert.equal(client.mirror().trace?.id, held.id);
      assert.equal(client.mirror().trace?.recording, false);
      await focus(right);
      await client.act({ kind: "reset" });
      const reset = (await focus(left)).trace!;
      assert.notEqual(reset.id, trace.id);
      assert.deepEqual(reset.samples, []);
      assert.deepEqual(reset.signals, trace.signals);
      await focus(right);
      const next = (
        await client.act({
          kind: "trace",
          signals: [{ componentId: "c60_100", port: 0 }],
        })
      ).trace!;
      assert.deepEqual((await focus(left)).trace?.signals, []);
      assert.equal((await focus(right)).trace?.id, next.id);
      await client.navigate(left);
      assert.deepEqual((await focus(right)).trace?.signals, []);
      await client.stop();
      await client.ended();
      continue;
    }
    if (task === "panel") {
      await client.act({
        kind: "peripheral",
        generation: before.frame!.peripheral.generation,
        display: "",
        commit: "",
        pins: ["c60_100", "c60_160"],
      });
    } else {
      await show(
        task === "mirror" ? "simulationMirror" : "simulationNavigate",
        [],
        "aux",
      );
    }
    const current = client.mirror();
    assert(sameRun(current.run, run));
    assert.equal(current.run?.engine, "rust");
    const frame = current.frame!;
    assert.equal(frame.commandSequence, sequence + 1);
    assert.equal(frame.clock.ticks, 1);
    assert.deepEqual(frame.instancePath, task === "navigate" ? [] : left);
    assert.deepEqual(
      frame.mirror?.instancePath,
      task === "mirror" ? [] : right,
    );
    assert.equal(frame.rootCircuit, task === "navigate" ? "aux" : undefined);
    assert.equal(
      frame.mirror?.rootCircuit,
      task === "mirror" ? "aux" : undefined,
    );
    if (task !== "navigate") {
      assert.equal(current.trace?.id, trace.id);
      assert.deepEqual(current.trace?.samples, trace.samples);
      assert.equal(client.bits("c300_100"), "1");
    }
    if (task === "panel") {
      const { generation, pins } = frame.peripheral;
      assert.equal(pins.c60_100.bits, "0");
      assert.equal(pins.c60_160.bits, "1");
      const update = await client.act({
        kind: "drive",
        generation,
        values: { c60_100: "1", c60_160: "0" },
      });
      assert.equal(client.bits("c300_100"), "0");
      assert.equal(update.frame!.mirror!.components.c300_100.ports[0], "1");
      assert.deepEqual(update.trace?.samples.at(-1)?.values, ["1"]);
    } else {
      if (task === "mirror") await show("simulationNavigate", [], "aux");
      assert.equal(client.bits("c60_100"), "0");
      await client.act({ kind: "input", componentId: "c60_100", bits: "1" });
      assert.equal(client.bits("c60_100"), "1");
    }
    await client.navigate([]);
    assert.equal(client.bits("c60_100"), task === "panel" ? "1" : "0");
    assert.equal(client.bits("c60_160"), task === "panel" ? "0" : "1");
    assert.equal(client.bits("c60_220"), "1");
    await client.act({ kind: "tick" });
    assert.equal(client.bits("c60_220"), "0");
    await client.stop();
    await client.ended();
  }
  assert.deepEqual(await command({ op: "read", id }), doc);
  await command({ op: "close", id, revision, discard: true });
  console.log(
    `PASS: ${version} two live instances preserve waveforms across pane focus and late roots.`,
  );
}
