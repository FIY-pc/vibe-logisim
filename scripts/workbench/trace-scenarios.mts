/** Same-tick ordering, direct clocks, native port order and whole-trace fallback. */
import assert from "node:assert/strict";
import { installedSources } from "./runtime-scenarios.mts";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { ToolContext } from "../../packages/agent-runtime/src/tools/context.mts";
import { circuitTools } from "../../packages/agent-runtime/src/tools/index.mts";
import { stimulus } from "../../packages/agent-runtime/src/tools/verify.mts";
import {
  findTraceBaseline,
  listTraceChecks,
} from "../../packages/agent-runtime/src/tools/trace-history.mts";
import {
  checkTrace,
  traceExpectations,
} from "../../packages/agent-runtime/src/tools/trace-checks.mts";
import type { DocumentView, InputEvent } from "../../sdk/typescript/index.ts";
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
  for (const version of await installedSources(command)) {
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
    // A floating select keeps ROM enabled. The address change before
    // the first edge takes effect immediately. The one after the next
    // edge must wait for another rising edge.
    await check(
      "rom-capture",
      '<comp lib="1" name="Register" loc="(450,300)"/>' +
        pin("430,320", "CLK") +
        pin("160,300", "A", 2) +
        '<comp lib="1" name="ROM" loc="(300,300)"><a name="addrWidth" val="2"/><a name="contents">addr/data: 2 8\na5 5a 0 ff\n</a></comp>' +
        '<wire from="(300,300)" to="(420,300)"/>',
      { CLK: 0, A: 0 },
      [
        event(1, "A", 1),
        event(1, "CLK", 1),
        event(2, "CLK", 0),
        event(2, "CLK", 1),
        event(2, "A", 3),
        event(3, "CLK", 0),
        event(3, "CLK", 1),
      ],
      [0],
      [[0, 0x5a, 0x5a, 0xff]],
    );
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
    <comp lib="0" name="Pin" loc="(380,200)"><a name="output" val="true"/><a name="label" val="Q"/><a name="width" val="4"/><a name="facing" val="west"/></comp>
    <wire from="(300,200)" to="(380,200)"/>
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

function verifyIncompleteChecks() {
  const pins = [{ name: "out", width: 32 }];
  const row = (tick: number) => ({ tick, values: { out: 0xffffffff } });
  const samples = [
    {
      tick: 0,
      oscillating: false,
      signals: { out: { bits: "1".repeat(32), value: 0xffffffff } },
    },
  ];
  const points = traceExpectations([row(0)], 1, pins);
  // Even if the checked prefix passed, an aborted run cannot pass.
  assert.equal(
    checkTrace(points, { completed: false, samples }).status,
    "incomplete",
  );
  const missing = checkTrace(traceExpectations([row(1), row(0)], 1, pins), {
    completed: false,
    samples,
  });
  assert.equal(missing.passed, 1);
  assert.equal(missing.unreached, 1);
  assert.equal(missing.issues[0].tick, 1);
  samples[0].oscillating = true;
  const unstable = checkTrace(points, { completed: false, samples });
  assert.equal(unstable.failed, 1);
  assert.equal(unstable.issues[0].reason, "oscillating");
  samples[0].oscillating = false;
  for (const bits of ["1", "0".repeat(32), "x".repeat(32)]) {
    samples[0].signals.out.bits = bits;
    assert.equal(
      checkTrace(points, { completed: true, samples }).status,
      "failed",
    );
  }
}

export async function verifyTraceClocks(post: (request: any) => Promise<any>) {
  verifyIncompleteChecks();
  const { folder, runtime } = await post({ op: "status", summary: true });
  for (const version of await installedSources(post, "2.16.2.2")) {
    const file = path.join(folder.path, `pulse-${version}.circ`);
    const xml = source(version);
    await writeFile(file, xml);
    const doc = await post({ op: "open", path: file });
    let revision = doc.revision;
    const history: any[] = [];
    const context = new ToolContext({
      findTrace: (id) => findTraceBaseline(history, id),
      listTraces: (...args) => listTraceChecks(history, ...args),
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
      const call = {
        id: "trace-" + history.length,
        type: "toolCall" as const,
        name: tool.name,
        arguments: JSON.parse(JSON.stringify(args)),
      };
      tool.prepareArguments!(call.arguments);
      const input = validateToolArguments(tool, call);
      const result = await tool.execute(call.id, input);
      const text = result.content[0];
      assert(text.type === "text");
      const data = JSON.parse(text.text);
      if (data.error) throw new Error(data.error.message);
      if (args.listChecks) {
        assert.equal(data.revision, revision);
        assert.equal(data.completed, undefined);
        assert.equal(data.samples, undefined);
        assert.equal(result.details, null);
        return data;
      }
      assert(data.completed && data.isolated && data.revision === revision);
      if (data.checks?.id) {
        assert.equal(result.details.traceCheck.id, data.checks.id);
        assert(
          !text.text.includes('"failedMask"') &&
            !text.text.includes('"checksum"'),
        );
        // Reopen the call and its local result as persisted JSON.
        history.push(
          ...JSON.parse(
            JSON.stringify([
              { role: "assistant", stopReason: "toolUse", content: [call] },
              {
                role: "toolResult",
                toolName: tool.name,
                toolCallId: call.id,
                ...result,
              },
            ]),
          ),
        );
      }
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
    assert.equal(exact.checks, undefined);
    assert.deepEqual((await trace({ listChecks: true })).previousChecks, []);
    for (const { tick, signals } of exact.samples) {
      assert.equal(signals.CLK.value, Number(tick >= 2 && tick % 2 === 0));
      assert.equal(signals.Q.value, Math.floor(tick / 2) % 16);
    }
    // Only the first row is returned. A late mismatch must still be visible.
    const long = {
      ...counter,
      ticks: 161,
      watches: undefined,
      outputPins: ["Q"],
      inputClocks: [{ ...clock, cycles: 80 }],
      rowLimit: 1,
    };
    const expected = Array.from({ length: 162 }, (_, tick) => ({
      tick,
      values: { Q: Math.floor(tick / 2) % 16 },
    }));
    const ok = await trace({ ...long, expected });
    assert.equal(ok.samples.length, 1);
    assert.deepEqual(ok.checks, {
      id: ok.checks.id,
      status: "passed",
      total: 162,
      passed: 162,
      failed: 0,
      unreached: 0,
      issues: [],
    });
    const wrong = expected
      .map(({ tick, values }) => ({
        tick,
        values: { Q: tick < 128 ? values.Q : values.Q ^ 1 },
      }))
      .reverse();
    const { checks } = await trace({ ...long, expected: wrong });
    assert.equal(checks.status, "failed");
    assert.equal(checks.passed, 128);
    assert.equal(checks.failed, 34);
    assert.equal(checks.issues.length, 8);
    assert.deepEqual(checks.issues[0], {
      tick: 128,
      name: "Q",
      expected: 1,
      actual: 0,
      bits: "0000",
      reason: "mismatch",
    });
    const pageOne = await trace({ listChecks: true, rowLimit: 1 });
    assert.equal(pageOne.more, true);
    assert.deepEqual(pageOne.previousChecks, [
      { id: checks.id, revision, ticks: 161, total: 162, passed: 128 },
    ]);
    const pageTwo = await trace({ listChecks: true, rowStart: 1 });
    assert.equal(pageTwo.more, false);
    assert.deepEqual(pageTwo.previousChecks, [
      { id: ok.checks.id, revision, ticks: 161, total: 162, passed: 162 },
    ]);
    for (const invalid of [
      { listChecks: false },
      { listChecks: "true" },
      { listChecks: true, recheck: checks.id },
      { listChecks: true, traceFile: "checks.json" },
      { listChecks: true, ticks: 1 },
      { listChecks: true, rowStart: -1 },
      { listChecks: true, rowLimit: 9 },
    ])
      await assert.rejects(trace(invalid), /listChecks/);
    assert.deepEqual(
      (await trace({ listChecks: true, circuit: "store" })).previousChecks,
      [],
    );
    assert.deepEqual(
      listTraceChecks(history, "other", "main", 0, 8).previousChecks,
      [],
    );
    const repeated = await trace({
      recheck: pageOne.previousChecks[0].id,
      rowStart: 161,
    });
    assert.deepEqual(repeated.checks.issues, checks.issues);
    assert.equal(repeated.samples[0].tick, 161);
    assert.deepEqual(repeated.checks.comparison, {
      id: checks.id,
      revision,
      retained: 128,
      fixed: 0,
      regressed: 0,
      stillFailing: 34,
    });
    assert.equal(findTraceBaseline([], checks.id), undefined);
    assert.equal(findTraceBaseline(history.slice(0, -1), checks.id), undefined);
    assert.equal(findTraceBaseline(history.slice(-1), checks.id), undefined);
    const edited = structuredClone(history);
    edited.at(-2).content[0].arguments.expected[0].values.Q ^= 1;
    assert.equal(findTraceBaseline(edited, checks.id), undefined);
    const corrupt = structuredClone(history);
    corrupt.at(-1).details.traceCheck.failed = "AAAA";
    assert.equal(findTraceBaseline(corrupt, checks.id), undefined);
    const badResult = structuredClone(history);
    badResult.at(-1).isError = true;
    for (const incomplete of [
      history.slice(0, -1),
      edited,
      corrupt,
      badResult,
    ]) {
      assert.deepEqual(
        listTraceChecks(incomplete, doc.id, "main", 0, 8).previousChecks,
        pageTwo.previousChecks,
      );
    }
    assert.deepEqual(
      listTraceChecks(history.slice(-1), doc.id, "main", 0, 8).previousChecks,
      [],
    );
    for (const field of ["aborted", "error"]) {
      const interrupted = structuredClone(history);
      interrupted.at(-2).stopReason = field;
      assert.equal(findTraceBaseline(interrupted, checks.id), undefined);
      assert.deepEqual(
        listTraceChecks(interrupted, doc.id, "main", 0, 8).previousChecks,
        pageTwo.previousChecks,
      );
    }
    await assert.rejects(trace({ recheck: "missing" }), /找不到/);
    await assert.rejects(trace({ recheck: checks.id, ticks: 1 }), /recheck/);
    await assert.rejects(
      trace({ recheck: checks.id, circuit: "store" }),
      /同一文档/,
    );
    // A rejected check on a different file must not redirect the next edit.
    const second = `second-${version}.circ`;
    await writeFile(path.join(folder.path, second), xml);
    await assert.rejects(
      trace({ recheck: checks.id, path: second }),
      /同一文档/,
    );
    assert.equal((await context.target({})).document.id, doc.id);
    await assert.rejects(
      trace({ traceFile: "../outside.json", path: second }),
      /traceFile|路径/,
    );
    assert.equal((await context.target({})).document.id, doc.id);
    await trace({ ...long, path: second });
    const otherDoc = (await context.target({})).document;
    assert.notEqual(otherDoc.id, doc.id);
    await trace({ ...long, path: path.basename(file) });
    assert.equal((await context.target({})).document.id, doc.id);
    await post({ op: "close", id: otherDoc.id, revision, discard: true });
    await assert.rejects(trace({ outputPins: ["Q"] }), /ticks/);
    const positional = await trace({
      ...long,
      expected,
      buttonEvents: [{ component: "c100_100", tick: 1, pressed: true }],
    });
    assert.equal(positional.checks.id, undefined);
    for (const invalid of [
      [],
      ...[null, false, 1.3, "0", ""].map((Q) => [{ tick: 0, values: { Q } }]),
      [{ tick: 0.5, values: { Q: 1 } }],
      [expected[1], expected[1]],
      [{ tick: 162, values: { Q: 0 } }],
      [{ tick: 0, values: { Q: 16 } }],
      [{ tick: 0, values: { Q: -1 } }],
      [{ tick: 0, values: {} }],
      [{ tick: 0, values: { other: 0 } }],
    ])
      await assert.rejects(trace({ ...long, expected: invalid }), /expected/);
    await assert.rejects(
      trace({ ...counter, expected: [expected[1]] }),
      /outputPins/,
    );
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
    const named = { ...prepared, watches: undefined, outputPins: ["Q"] };
    const external = await trace(named);
    assert.deepEqual(external.resolvedOutputPins, [
      { name: "Q", component: "c480_200", port: 0, width: 8 },
    ]);
    assert.equal(external.samples[4].signals.Q.value, 42);
    const readback = { ...named, expected: [{ tick: 4, values: { Q: 42 } }] };
    const checked = await trace(readback);
    assert.equal(checked.checks.status, "passed");
    const name = `pulses-${version}.json`;
    const json = path.join(folder.path, name);
    const { circuit, ...plan } = readback;
    const sourceText = "\ufeff" + JSON.stringify(plan);
    await writeFile(json, sourceText);
    const fromFile = { traceFile: name, circuit };
    const saved = await trace(fromFile);
    assert.equal(saved.samples.length, 1);
    assert.equal(saved.checks.status, "passed");
    assert.equal(
      saved.checks.fileSha256,
      createHash("sha256").update(sourceText).digest("hex"),
    );
    assert.equal(await readFile(json, "utf8"), sourceText);
    for (const invalid of [
      { ...fromFile, ticks: 4 },
      { ...fromFile, expected: readback.expected },
      { traceFile: json },
      { traceFile: "../outside.json" },
      { traceFile: "." },
      { traceFile: name, recheck: saved.checks.id },
    ])
      await assert.rejects(trace(invalid), /traceFile|recheck|路径/);
    for (const bad of [
      JSON.stringify({ ...plan, path: "other.circ" }),
      JSON.stringify({ ...plan, recheck: saved.checks.id }),
      JSON.stringify({ ...plan, traceFile: name }),
      JSON.stringify({ ...plan, inputs: { CLK: false } }),
      JSON.stringify({ ...plan, expected: [{ tick: 1, values: { Q: null } }] }),
      JSON.stringify({ ...plan, expected: undefined }),
      "bad JSON",
      " ".repeat(1024 * 1024 + 1),
      "",
    ]) {
      await writeFile(json, bad);
      await assert.rejects(trace(fromFile), /traceFile/);
    }
    if (process.platform !== "win32") {
      const outside = await mkdtemp(path.join(tmpdir(), "trace-outside-"));
      try {
        const valid = path.join(outside, "valid.json");
        await writeFile(valid, sourceText);
        await rm(json);
        await symlink(valid, json);
        await assert.rejects(trace(fromFile), /traceFile/);
      } finally {
        await rm(json, { force: true });
        await rm(outside, { recursive: true, force: true });
      }
    }
    await writeFile(json, sourceText + "\n");
    await assert.rejects(trace({ recheck: saved.checks.id }), /已改变/);
    await writeFile(json, sourceText);
    const floating = await trace({
      ...named,
      expected: [{ tick: 0, values: { Q: 0 } }],
    });
    assert.equal(floating.checks.status, "failed");
    assert.equal(floating.checks.issues[0].reason, "unknown");
    const mixedPins = await trace({
      ...named,
      watches: [{ component: "c400_200", port: 0, name: "bus" }],
    });
    for (const { signals } of mixedPins.samples)
      assert.deepEqual(signals.bus, signals.Q);
    for (const invalid of [
      { outputPins: [] },
      { outputPins: [""] },
      { outputPins: ["CLK"] },
      { outputPins: ["missing"] },
      { outputPins: ["Q", "Q"] },
      { watches: ram.watches },
      { watches: Array(24).fill({ component: "c400_200", port: 0 }) },
    ])
      await assert.rejects(
        trace({ ...named, ...invalid }),
        /outputPins|输出引脚/,
      );
    assert.equal((await post({ op: "read", id: doc.id })).canUndo, false);
    assert.equal(await readFile(file, "utf8"), xml);
    // Reissue exactly the same request after moving the pin in this document.
    await post({
      op: "edit",
      id: doc.id,
      revision,
      circuit: "store",
      edit: { kind: "move", ids: ["c480_200"], delta: { x: 40, y: 0 } },
    });
    revision = (await post({ op: "read", id: doc.id })).revision;
    assert.notEqual(revision, doc.revision);
    const moved = await trace(named);
    assert.equal(moved.resolvedOutputPins[0].component, "c520_200");
    assert.deepEqual(moved.samples, external.samples);
    const replay = await trace({ recheck: checked.checks.id });
    assert.equal(replay.resolvedOutputPins[0].component, "c520_200");
    assert.equal(replay.checks.status, "passed");
    const found = await trace({ listChecks: true, circuit });
    const oldCheck = found.previousChecks.find(
      (entry: any) => entry.traceFile === name,
    );
    assert.deepEqual(oldCheck, {
      id: saved.checks.id,
      revision: doc.revision,
      ticks: plan.ticks,
      total: 1,
      passed: 1,
      traceFile: name,
      fileSha256: saved.checks.fileSha256,
    });
    const replayFile = await trace({ recheck: oldCheck.id });
    assert.equal(replayFile.checks.fileSha256, saved.checks.fileSha256);
    assert.equal(replayFile.checks.comparison.retained, 1);
    assert.equal(replayFile.resolvedOutputPins[0].component, "c520_200");
    await rm(json);
    await assert.rejects(trace({ recheck: saved.checks.id }), /traceFile/);
    assert.deepEqual(replay.checks.comparison, {
      id: checked.checks.id,
      revision: doc.revision,
      retained: 1,
      fixed: 0,
      regressed: 0,
      stillFailing: 0,
    });

    // Both results fail the same number of points. The failures moved.
    const mixedChecks = await trace({
      ...long,
      expected: [
        { tick: 0, values: { Q: 0 } },
        { tick: 16, values: { Q: 0 } },
        { tick: 17, values: { Q: 8 } },
        { tick: 18, values: { Q: 2 } },
      ],
    });
    const shorter = xml.replace('val="0xf"', 'val="0x7"');
    await writeFile(file, shorter);
    revision = (await post({ op: "read", id: doc.id })).revision;
    const rerun = await trace({ recheck: mixedChecks.checks.id });
    assert.equal(rerun.checks.failed, mixedChecks.checks.failed);
    assert.deepEqual(rerun.checks.comparison, {
      id: mixedChecks.checks.id,
      revision: mixedChecks.revision,
      retained: 1,
      fixed: 1,
      regressed: 1,
      stillFailing: 1,
      firstFixed: { tick: 16, name: "Q", expected: 0 },
      firstRegression: {
        tick: 17,
        name: "Q",
        expected: 8,
        actual: 0,
        bits: "0000",
      },
    });
    await writeFile(
      file,
      shorter.replace(
        '<circuit name="main">',
        '<circuit name="main">' + pin("180,80", "EXTRA"),
      ),
    );
    revision = (await post({ op: "read", id: doc.id })).revision;
    await assert.rejects(trace({ recheck: mixedChecks.checks.id }), /接口/);
    const other = version.startsWith("2.15") ? "2.16.2.2" : "2.15.0.2.exe";
    const previous = revision;
    await writeFile(file, source(other));
    revision = (await post({ op: "read", id: doc.id })).revision;
    if (runtime.legacyAvailable) {
      assert.notEqual(revision, previous);
      await assert.rejects(trace({ recheck: mixedChecks.checks.id }), /运行时/);
    } else {
      // An unverified external change must stay on disk, leaving the
      // last validated revision in the editor until explicitly reloaded.
      assert.equal(revision, previous);
      const status = await post({ op: "sourceStatus", id: doc.id });
      assert.equal(status.state, "modified");
      assert.equal(await readFile(file, "utf8"), source(other));
    }
    await post({
      op: "close",
      id: doc.id,
      revision,
      discard: true,
    });
  }
  console.log(
    "Verified pulse counts, counter wrap, ordered RAM writes and readback on the installed native readers.",
  );
}
