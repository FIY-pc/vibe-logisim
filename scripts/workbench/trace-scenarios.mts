/** Same-tick ordering, direct clocks, native port order and whole-trace fallback. */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { ToolContext } from "../../packages/agent-runtime/src/tools/context.mts";
import { circuitTools } from "../../packages/agent-runtime/src/tools/index.mts";
import { stimulus } from "../../packages/agent-runtime/src/tools/verify.mts";
import type { DocumentView } from "../../apps/workbench/src/generated/DocumentView.ts";
import type { InputEvent } from "../../apps/workbench/src/generated/InputEvent.ts";
import type { Transport } from "./simulation-client.mts";

const pin = (at: string, label: string, width = 1) =>
  `<comp lib="0" name="Pin" loc="(${at})"><a name="label" val="${label}"/><a name="width" val="${width}"/></comp>`;
const project = (version: string, parts: string) =>
  `<project source="${version}" version="1.0"><lib name="0" desc="#Wiring"/><lib name="1" desc="#Memory"/><lib name="2" desc="#Gates"/><main name="main"/><options/><mappings/><toolbar/><circuit name="main">${parts}</circuit></project>`;
const event = (tick: number, input: string, value: number) => ({
  tick,
  input,
  value,
});

export async function verifyTraces(
  command: Transport,
  open: (name: string, xml: string) => Promise<DocumentView>,
) {
  for (const version of ["2.15.0.2.exe", "2.16.2.2.jar"]) {
    const check = async (
      name: string,
      parts: string,
      inputs: Record<string, number>,
      events: InputEvent[],
      ports: number[],
      expected: number[][],
      engine = "rust",
      child = "",
    ) => {
      const xml = project(version, parts).replace(
        "</project>",
        child + "</project>",
      );
      const doc = await open(`${name}-${version}.circ`, xml);
      const component = doc.circuits
        .find((c) => c.name === "main")!
        .components.find((c) =>
          child ? c.attributes.label === "Y" : c.library === "1",
        )!.id;
      const args = {
        op: "trace",
        id: doc.id,
        revision: doc.revision,
        circuit: "main",
        ticks: expected[0].length - 1,
        inputs,
        events,
        watches: ports.map((port) => ({ component, port, name: "p" + port })),
      };
      const original = await command(args);
      assert.equal(original.engine, undefined);
      const actual = await command({ ...args, engine: "auto" });
      assert.equal(actual.engine, engine, actual.fallbackReason ?? name);
      if (engine === "compatibility")
        assert.equal(typeof actual.fallbackReason, "string");
      else assert.equal(actual.fallbackReason, undefined);
      assert.equal(actual.completed, true);
      assert.equal(actual.isolated, true);
      assert.deepEqual(actual.samples, original.samples);
      assert.deepEqual(actual.runtime, original.runtime);
      for (const [i, port] of ports.entries()) {
        assert.deepEqual(
          actual.samples.map((sample: any) => sample.signals["p" + port].value),
          expected[i],
          name + " port " + port,
        );
      }
      const again = await command({ ...args, engine: "auto" });
      assert.deepEqual(again, actual);
      assert.deepEqual(await command({ op: "read", id: doc.id }), doc);
      assert.equal(await readFile(doc.path!, "utf8"), xml);
      await command({ op: "close", id: doc.id, revision: doc.revision });
    };
    const output = (x: number, y: number, width = 1) =>
      `<comp lib="0" name="Pin" loc="(${x},${y})"><a name="label" val="Y"/><a name="width" val="${width}"/><a name="output" val="true"/><a name="facing" val="west"/></comp>`;
    const link = (ports: string, body: string) =>
      `<circuit name="Unit"><appear><rect x="40" y="40" width="60" height="60" fill="none" stroke="#000000"/>${ports}<circ-anchor x="97" y="67" width="6" height="6" facing="east"/></appear>${body}</circuit>`;
    const passThrough = link(
      '<circ-port x="36" y="66" width="8" height="8" pin="100,100"/><circ-port x="95" y="65" width="10" height="10" pin="180,100"/>',
      pin("100,100", "I") +
        '<wire from="(100,100)" to="(180,100)"/>' +
        output(180, 100),
    );
    // Sibling instances can cross more boundaries than the nesting limit.
    // CLK reaches the register before its copy travelling to D.
    await check(
      "clock-through-data",
      pin("100,100", "CLK") +
        Array.from(
          { length: 33 },
          (_, i) => `<comp name="Unit" loc="(${160 + i * 60},100)"/>`,
        ).join("") +
        '<comp lib="1" name="Register" loc="(2110,100)"><a name="width" val="1"/></comp>' +
        '<wire from="(100,100)" to="(100,140)"/><wire from="(100,140)" to="(2090,140)"/><wire from="(2090,140)" to="(2090,120)"/>' +
        '<wire from="(2110,100)" to="(2180,100)"/>' +
        output(2180, 100),
      { CLK: 0 },
      [event(1, "CLK", 1)],
      [0],
      [[0, 0]],
      "compatibility",
      passThrough,
    );
    // On release, a delayed PRE is still asserted after CLR falls.
    // ITA stores the intervening all-ones word, even without a clock edge.
    for (const delayed of [false, true]) {
      const prefix =
        pin("50,180", "R") +
        '<wire from="(50,180)" to="(50,260)"/>' +
        (delayed ? '<comp name="Unit" loc="(110,180)"/>' : "");
      const preset = delayed ? 110 : 50;
      const events = [event(1, "R", 0), event(2, "R", 1)];
      for (const register of [true, false]) {
        const x = register ? 290 : 270;
        const width = register ? 8 : 1;
        await check(
          (register ? "register" : "flip-flop") +
            (delayed ? "-delayed-preset" : "-shared-preset"),
          prefix +
            `<wire from="(${preset},180)" to="(${x},180)"/>` +
            `<wire from="(50,260)" to="(${x},260)"/>` +
            (register
              ? '<comp lib="1" name="Register" loc="(300,200)"/><wire from="(290,260)" to="(290,220)"/>' +
                pin("270,200", "D", width) +
                pin("280,220", "CLK")
              : '<comp lib="1" name="D Flip-Flop" loc="(300,200)"/>' +
                pin("240,240", "D") +
                pin("240,200", "CLK")) +
            '<wire from="(300,200)" to="(400,200)"/>' +
            output(400, 200, width),
          { R: 1, D: 0, CLK: 0 },
          events,
          [0],
          [[0, delayed ? (1 << width) - 1 : 0, 0]],
          delayed ? "compatibility" : "rust",
          passThrough,
        );
      }
    }
    // A brief pull on an initially unknown child preset survives after
    // the parent settles to zero. A transparent buffer misses the pulse.
    for (const pull of ["none", "up"]) {
      const q = pull === "up" ? 255 : 0;
      await check(
        "initial-preset-" + pull,
        '<comp name="Unit" loc="(300,200)"/>' +
          pin("240,180", "CLK") +
          pin("240,220", "PRE") +
          '<wire from="(300,200)" to="(400,200)"/>' +
          output(400, 200, 8),
        { CLK: 0, PRE: 0 },
        [],
        [0],
        [[q, q]],
        pull === "up" ? "compatibility" : "rust",
        link(
          '<circ-port x="36" y="46" width="8" height="8" pin="280,220"/><circ-port x="36" y="86" width="8" height="8" pin="290,180"/><circ-port x="95" y="65" width="10" height="10" pin="400,200"/>',
          '<comp lib="1" name="Register" loc="(300,200)"/><comp lib="0" name="Constant" loc="(270,200)"><a name="width" val="8"/><a name="value" val="0x0"/></comp>' +
            pin("280,220", "C") +
            `<comp lib="0" name="Pin" loc="(290,180)"><a name="label" val="P"/><a name="tristate" val="false"/><a name="pull" val="${pull}"/></comp>` +
            '<wire from="(300,200)" to="(400,200)"/>' +
            output(400, 200, 8),
        ),
      );
    }
    const register =
      '<comp lib="1" name="Register" loc="(300,200)"/>' +
      pin("270,200", "D", 8);
    const clock = pin("280,220", "CLK");
    await check(
      "register",
      register + clock + pin("290,220", "CLR") + pin("270,210", "EN"),
      { D: 1, CLK: 0, CLR: 0, EN: 1 },
      [
        event(0, "D", 128),
        event(0, "CLK", 1),
        event(1, "CLK", 0),
        event(2, "CLK", 1),
        event(2, "D", 5),
        event(3, "CLK", 0),
        event(3, "CLK", 1),
        event(4, "EN", 0),
        event(4, "D", 11),
        event(4, "CLK", 0),
        event(4, "CLK", 1),
        event(5, "CLR", 1),
      ],
      [0, 1, 3, 4],
      [
        [128, 128, 128, 5, 5, 0],
        [128, 128, 5, 5, 11, 11],
        [0, 0, 0, 0, 0, 1],
        [1, 1, 1, 1, 0, 0],
      ],
    );
    // The agent schedules counted edges before same-tick data changes.
    // Both engines must latch the previous word, even though D has settled.
    const inputs = { D: 1, CLK: 0, CLR: 0, EN: 1 };
    await check(
      "counted-edges",
      register + clock + pin("290,220", "CLR") + pin("270,210", "EN"),
      inputs,
      stimulus({
        ticks: 6,
        inputs,
        inputClocks: [{ name: "CLK", firstRiseTick: 1, cycles: 3 }],
        inputEvents: [change(1, "D", 2), change(3, "D", 4), change(5, "D", 8)],
      }),
      [0, 1, 2],
      [
        [0, 1, 1, 2, 2, 4, 4],
        [1, 2, 2, 4, 4, 8, 8],
        [0, 1, 0, 1, 0, 1, 0],
      ],
    );
    // The automatic edge is before the events labelled with that tick.
    await check(
      "falling",
      register.replace(
        'name="Register" loc="(300,200)"/>',
        'name="Register" loc="(300,200)"><a name="trigger" val="falling"/></comp>',
      ) +
        '<comp lib="0" name="Clock" loc="(280,220)"><a name="highDuration" val="1"/><a name="lowDuration" val="2"/></comp>',
      { D: 7 },
      [event(3, "D", 31)],
      [0, 2],
      [
        [0, 0, 0, 7, 7, 7, 31],
        [0, 0, 1, 0, 0, 1, 0],
      ],
    );
    await check(
      "counter",
      '<comp lib="1" name="Counter" loc="(300,200)"><a name="width" val="2"/><a name="max" val="0x3"/></comp><comp lib="0" name="Clock" loc="(280,220)"/>',
      {},
      [],
      [0, 6],
      [
        [0, 1, 1, 2, 2, 3, 3, 0],
        [0, 0, 0, 0, 0, 1, 1, 0],
      ],
    );
    await check(
      "flip-flop",
      '<comp lib="1" name="D Flip-Flop" loc="(300,200)"/>' +
        pin("240,240", "D") +
        pin("240,200", "C"),
      { D: 1, C: 0 },
      [event(1, "C", 1), event(2, "D", 0), event(2, "C", 0), event(3, "C", 1)],
      [1, 2],
      [
        [0, 1, 1, 0],
        [1, 0, 0, 1],
      ],
    );
    await check(
      "inverted-clock",
      register +
        '<comp lib="2" name="NOT Gate" loc="(280,220)"><a name="size" val="20"/></comp>' +
        pin("260,220", "C"),
      { D: 11, C: 1 },
      [event(1, "C", 0)],
      [0],
      [[0, 11]],
      "compatibility",
    );
  }
}

// Drive the native parts from input pins, with no free-running Clock.
function source(version: string) {
  return `<project source="${version}" version="1.0">
  <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/><lib desc="#I/O" name="5"/><main name="main"/>
  <circuit name="main">
    <comp lib="4" name="Counter" loc="(300,200)"><a name="width" val="4"/><a name="max" val="0xf"/></comp>
    ${pin("280,220", "CLK")}${pin("290,220", "CLR")}
    <comp lib="5" name="Button" loc="(100,100)"/>
  </circuit>
  <circuit name="store">
    <comp lib="4" name="RAM" loc="(400,200)"><a name="addrWidth" val="4"/><a name="dataWidth" val="8"/><a name="bus" val="separate"/><a name="Select" val="low"/></comp>
    ${pin("260,200", "A", 4)}${pin("260,220", "D", 8)}${pin("290,240", "WE")}${pin("310,240", "CS")}
    ${pin("330,240", "CLK")}${pin("350,240", "OE")}${pin("370,240", "CLR")}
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
