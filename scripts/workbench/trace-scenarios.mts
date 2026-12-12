import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { ToolContext } from "../../packages/agent-runtime/src/tools/context.mts";
import { circuitTools } from "../../packages/agent-runtime/src/tools/index.mts";

function pin(label: string, x: number, y: number, width = 1) {
  return `<comp lib="0" name="Pin" loc="(${x},${y})"><a name="label" val="${label}"/><a name="width" val="${width}"/></comp>`;
}

// Drive the native parts from input pins, with no free-running Clock.
function source(version: string) {
  return `<project source="${version}" version="1.0">
  <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/><lib desc="#I/O" name="5"/><main name="main"/>
  <circuit name="main">
    <comp lib="4" name="Counter" loc="(300,200)"><a name="width" val="4"/><a name="max" val="0xf"/></comp>
    ${pin("CLK", 280, 220)}${pin("CLR", 290, 220)}
    <comp lib="5" name="Button" loc="(100,100)"/>
  </circuit>
  <circuit name="store">
    <comp lib="4" name="RAM" loc="(400,200)"><a name="addrWidth" val="4"/><a name="dataWidth" val="8"/><a name="bus" val="separate"/><a name="Select" val="low"/></comp>
    ${pin("A", 260, 200, 4)}${pin("D", 260, 220, 8)}${pin("WE", 290, 240)}${pin("CS", 310, 240)}
    ${pin("CLK", 330, 240)}${pin("OE", 350, 240)}${pin("CLR", 370, 240)}
    <comp lib="0" name="Pin" loc="(480,200)"><a name="output" val="true"/><a name="label" val="Q"/><a name="width" val="8"/><a name="facing" val="west"/></comp>
    <wire from="(400,200)" to="(480,200)"/>
  </circuit></project>`;
}

const change = (tick: number, name: string, value: number) => ({
  tick,
  name,
  value,
});
const high = change(2, "CLK", 1),
  low = change(3, "CLK", 0);
const clock = { name: "CLK", firstRiseTick: 2, cycles: 1 };

export async function verifyTraceClocks(post: (request: any) => Promise<any>) {
  const { folder } = await post({ op: "status", summary: true });
  for (const version of ["2.16.2.2", "2.15.0.2.exe"]) {
    const file = path.join(folder.path, `pulse-${version}.circ`);
    const xml = source(version);
    await writeFile(file, xml);
    const doc = await post({ op: "open", path: file });
    const context = new ToolContext({
      host: { call: post },
      folder,
      emit() {},
      assertCurrent() {},
      userDocumentId: doc.id,
      userCircuit: "main",
    });
    const tool = circuitTools({ context, vision: false }).find(
      (t) => t.name === "trace_circuit",
    )!;
    async function trace(args: Record<string, any>) {
      const input = validateToolArguments(tool, {
        id: "trace",
        type: "toolCall",
        name: tool.name,
        arguments: args,
      });
      const result = await tool.execute("trace", input);
      const text = result.content[0];
      assert(text.type === "text");
      const data = JSON.parse(text.text);
      if (data.error) throw new Error(data.error.message);
      assert(data.completed && data.isolated && data.revision === doc.revision);
      return data;
    }
    const counter = {
      ticks: 33,
      inputs: { CLK: 0, CLR: 1 },
      inputEvents: [change(1, "CLR", 0)],
      watches: [
        { component: "c300_200", port: 2, name: "CLK" },
        { component: "c300_200", port: 0, name: "Q" },
      ],
    };
    const exact = await trace({
      ...counter,
      inputClocks: [{ ...clock, cycles: 16 }],
    });
    assert(
      exact.runtime.runtimeVersion.startsWith(
        version.split(".").slice(0, 2).join("."),
      ),
    );
    assert.equal(exact.samples.length, 34);
    for (const { tick, signals } of exact.samples) {
      assert.equal(signals.CLK.value, Number(tick >= 2 && tick % 2 === 0));
      assert.equal(signals.Q.value, Math.floor(tick / 2) % 16);
    }
    assert.deepEqual(exact.stimulus.clocks, [
      {
        name: "CLK",
        mode: "cycles",
        firstRiseTick: 2,
        firstFallTick: 3,
        risingEdges: 16,
        fallingEdges: 16,
      },
    ]);
    const legacy = await trace({
      ...counter,
      inputClocks: [{ name: "CLK", firstTick: 2 }],
    });
    assert.equal(legacy.stimulus.clocks[0].firstRiseTick, 4);
    assert.equal(legacy.stimulus.clocks[0].risingEdges, 15);
    assert.equal(legacy.samples.at(-1).signals.Q.value, 15);
    const initial = await trace({
      ...counter,
      ticks: 2,
      inputClocks: [{ name: "CLK", firstTick: 0 }],
    });
    assert.equal(initial.stimulus.clocks[0].firstRiseTick, 2);
    const noRise = await trace({
      ...counter,
      ticks: 2,
      inputClocks: [{ name: "CLK" }],
    });
    assert.equal(noRise.stimulus.clocks[0].firstRiseTick, null);
    assert.equal(noRise.stimulus.clocks[0].risingEdges, 0);
    const wide = await trace({
      ...counter,
      ticks: 9,
      inputClocks: [{ ...clock, cycles: 2, highTicks: 2, lowTicks: 3 }],
    });
    assert.deepEqual(
      wide.samples.map((s: any) => s.signals.CLK.value),
      [0, 0, 1, 1, 0, 0, 0, 1, 1, 0],
    );
    const pulse = { component: "c100_100", tick: 2, pressed: true };
    const mixed = await trace({
      ...counter,
      ticks: 3,
      inputClocks: [clock],
      inputEvents: [change(2, "CLR", 0)],
      buttonEvents: [pulse],
    });
    assert.deepEqual(mixed.stimulus.sameTickEvents, [
      { tick: 2, input: "CLK", value: 1 },
      { tick: 2, input: "CLR", value: 0 },
      pulse,
    ]);
    for (const invalid of [
      { inputClocks: [{ name: "CLK", cycles: 1 }] },
      { inputClocks: [{ name: "CLK", firstRiseTick: 2 }] },
      { inputClocks: [{ ...clock, firstTick: 0 }] },
      { inputClocks: [{ ...clock, lastTick: 3 }] },
      { inputClocks: [clock], inputs: { CLK: 1, CLR: 0 } },
      { inputClocks: [clock], ticks: 2 },
      { inputClocks: [clock], inputEvents: [high] },
    ])
      await assert.rejects(
        trace({ ...counter, ...invalid }),
        /firstRiseTick|时钟/,
      );

    // Both input orders show the same settled write bus but clock different data.
    const ram = {
      circuit: "store",
      ticks: 4,
      inputs: { A: 2, D: 9, WE: 1, CS: 0, CLK: 0, OE: 0, CLR: 0 },
      watches: ["Q", "A", "CS", "OE", "CLR", "CLK", "WE", "D"].map(
        (name, port) => ({ component: "c400_200", port, name }),
      ),
    };
    const data = change(2, "D", 42);
    const read = [change(4, "WE", 0), change(4, "OE", 1)];
    const before = await trace({
      ...ram,
      inputEvents: [data, high, low, ...read],
    });
    const after = await trace({
      ...ram,
      inputEvents: [high, data, low, ...read],
    });
    assert.deepEqual(before.samples.slice(0, 4), after.samples.slice(0, 4));
    assert.equal(before.samples[4].signals.Q.value, 42);
    assert.equal(after.samples[4].signals.Q.value, 9);
    const order = (r: any) =>
      r.stimulus.sameTickEvents.map((e: any) => e.input);
    assert.deepEqual(order(before), ["D", "CLK", "WE", "OE"]);
    assert.deepEqual(order(after), ["CLK", "D", "WE", "OE"]);
    const simultaneous = await trace({
      ...ram,
      inputClocks: [clock],
      inputEvents: [data, ...read],
    });
    assert.deepEqual(simultaneous.samples, after.samples);
    assert.deepEqual(
      simultaneous.stimulus.sameTickEvents,
      after.stimulus.sameTickEvents,
    );
    // The sample sees CLK low even though the RAM received a rising edge.
    const pulseInOneTick = await trace({
      ...ram,
      inputEvents: [data, high, change(2, "CLK", 0), ...read],
    });
    assert.deepEqual(order(pulseInOneTick), ["D", "CLK", "CLK", "WE", "OE"]);
    assert.equal(pulseInOneTick.samples[2].signals.CLK.value, 0);
    assert.equal(pulseInOneTick.samples[4].signals.Q.value, 42);
    const prepared = {
      ...ram,
      inputClocks: [clock],
      inputEvents: [change(1, "D", 42), ...read],
    };
    const start = await trace({ ...prepared, rowLimit: 1 });
    assert.equal(start.stimulus.throughTick, 4);
    assert.equal(start.stimulus.firstSameTick, 4);
    assert.deepEqual(start.stimulus.sameTickEvents, []);
    const page = await trace({ ...prepared, rowStart: 4, rowLimit: 1 });
    assert.equal(page.stimulus.throughTick, 4);
    assert.equal(page.stimulus.firstSameTick, 4);
    assert.equal(page.stimulus.sameTickCount, 1);
    assert.equal(page.samples[0].signals.Q.value, 42);
    assert.equal(page.stimulus.clocks[0].risingEdges, 1);
    assert.deepEqual(order(page), ["WE", "OE"]);
    const disabled = await trace({
      ...prepared,
      inputs: { ...ram.inputs, WE: 0 },
    });
    assert.equal(disabled.samples[4].signals.Q.value, 0);
    assert.equal((await post({ op: "read", id: doc.id })).canUndo, false);
    assert.equal(await readFile(file, "utf8"), xml);
    await post({
      op: "close",
      id: doc.id,
      revision: doc.revision,
      discard: true,
    });
  }
  console.log(
    "Verified pulse counts, counter wrap, ordered RAM writes and readback on both native runtimes.",
  );
}
