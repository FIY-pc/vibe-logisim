/** Actual Rust -> Java simulation commands; no model or user workspace involved. */
import assert from "node:assert/strict";
import { installedSources } from "./runtime-scenarios.mts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DocumentView as Document } from "../../sdk/typescript/index.ts";
import { verifyDisplays } from "./display-check.mts";
import { eventStream } from "./event-stream.mts";
import {
  verifyIndependentRegions,
  verifyPaneHandover,
  verifyInteractiveBus,
  verifyInteractiveInstances,
  verifyInteractiveInputs,
  verifyInteractiveClocks,
} from "./paint-scenarios.mts";
import { sameRun, simulationClient } from "./simulation-client.mts";

const root = path.resolve(import.meta.dirname, "../..");
const directory = await mkdtemp(
  path.join(tmpdir(), "vibe-simulation-controls-"),
);
const executable =
  process.env.VIBE_VERIFY_HOST ||
  path.join(
    root,
    "target/debug/vibe-workbench-host" +
      (process.platform === "win32" ? ".exe" : ""),
  );
const child = spawn(executable, [], {
  cwd: process.env.VIBE_VERIFY_CWD || root,
  env: {
    ...process.env,
    VIBE_LOGISIM_NO_UPDATE_CHECK: "1",
    VIBE_WORKBENCH_STATE: path.join(directory, "state"),
    VIBE_WORKBENCH_RESOURCES: root,
    VIBE_WORKBENCH_PORT: "0",
  },
  stdio: ["ignore", "ignore", "pipe"],
});
let url = "";
let logs = "";
let startupError: Error | null = null;
child.on("error", (error) => {
  startupError = error;
});
child.stderr.on("data", (chunk) => {
  logs += chunk;
  url = logs.match(/Rust host: (http:\/\/127\.0\.0\.1:\d+)/)?.[1] || "";
});

async function command<T>(request: Record<string, unknown>): Promise<T> {
  const response = await fetch(url + "/api/command", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await response.json()) as {
    error?: { code: string; message: string };
    result: T;
  };
  if (body.error)
    throw Object.assign(new Error(body.error.message), body.error);
  assert(response.ok, `Host returned HTTP ${response.status}`);
  return body.result;
}
let stream: Awaited<ReturnType<typeof eventStream>> | undefined;
let client: ReturnType<typeof simulationClient> | undefined;

try {
  for (let attempts = 0; attempts < 200 && !url; attempts++) {
    if (startupError) throw startupError;
    if (child.exitCode !== null) throw new Error(logs);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert(url, logs || "Rust host did not start");
  stream = await eventStream(url);
  const run = simulationClient((request) => command(request), stream);
  client = run;
  await verifyDisplays(command, run, directory);
  const clock = () => run.mirror().frame!.clock;
  /** A command that changes nothing, for a frame of the run as it is. */
  const probe = () => run.act({ kind: "configure" });
  const source = `<project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/><lib desc="#I/O" name="5"/><lib desc="#Memory" name="4"/><main name="main"/><options/><mappings/><toolbar/>
<circuit name="main"><comp lib="0" name="Clock" loc="(100,100)"/><comp lib="0" name="Pin" loc="(100,160)"><a name="label" val="input"/></comp><comp name="bank" loc="(300,100)"/><comp name="bank" loc="(500,100)"/></circuit>
<circuit name="bank"><comp lib="0" name="Clock" loc="(100,100)"/><comp lib="0" name="Pin" loc="(100,160)"><a name="label" val="input"/></comp><comp lib="5" name="Button" loc="(100,240)"/><comp lib="5" name="Button" loc="(160,240)"/>
<comp lib="4" name="RAM" loc="(350,350)"><a name="addrWidth" val="4"/><a name="dataWidth" val="8"/></comp></circuit></project>`;
  const firstPath = path.join(directory, "first.circ");
  const secondPath = path.join(directory, "second.circ");
  await writeFile(firstPath, source);
  await writeFile(secondPath, source);
  const first = await command<Document>({ op: "open", path: firstPath });
  const second = await command<Document>({ op: "open", path: secondPath });
  assert.notEqual(
    first.id,
    second.id,
    "Separate documents must retain identity",
  );

  const input = first.circuits[0].components.find((c) => c.name === "Pin")!.id;
  const replay = (
    document: Document,
    value: boolean,
    extra: Record<string, unknown> = {},
  ) =>
    command<{ runId: string; startedAt: number; commandSequence: number }>({
      op: "simulationInputs",
      documentId: document.id,
      revision: document.revision,
      circuit: "main",
      pins: { [input]: value },
      ...extra,
    });
  await assert.rejects(replay(first, true, { pins: {} }));
  await assert.rejects(replay(first, true, { revision: "old" }));
  assert.equal(run.mirror().run, null);
  const played = await replay(first, true, { engine: "auto" });
  await run.until(
    (m) =>
      m.run?.documentId === first.id &&
      (m.frame?.commandSequence ?? -1) >= played.commandSequence,
    "binary input replay",
  );
  assert.equal(run.bits(input), "1");
  const active = run.mirror().run!;
  // This fixture deliberately includes a combined-data RAM in the child.
  assert.equal(active.engine, "compatibility");
  assert.match(active.fallbackReason ?? "", /bank.*RAM/);
  assert.equal(played.startedAt, active.startedAt);
  assert(played.runId && played.runId === active.runId);
  await assert.rejects(replay(second, false), /另一电路/);
  await assert.rejects(replay(first, false, { circuit: "bank" }), /另一电路/);
  await assert.rejects(
    replay(first, false, { pins: { [input]: false, missing: true } }),
  );
  assert.equal(run.bits(input), "1");
  await run.settled(
    (await replay(first, false, { engine: "compatibility" })).commandSequence,
  );
  assert.equal(run.bits(input), "0");
  assert(sameRun(active, run.mirror().run));
  assert.equal(
    (await command<Document>({ op: "read", id: first.id })).revision,
    first.revision,
  );
  assert.equal(await readFile(firstPath, "utf8"), source);
  await run.stop();
  await run.ended();
  console.log(
    "PASS: atomic root inputs, stale and different target guards, no save or revision.",
  );

  // When idle, replay honors the selected engine and leaves no state in
  // the other document. The root pin has the same location in both files.
  const replayPath = path.join(directory, "replay.circ");
  await writeFile(
    replayPath,
    source.replace(/<comp lib="4" name="RAM".*?<\/comp>/, ""),
  );
  const own = await command<Document>({ op: "open", path: replayPath });
  for (const choice of ["auto", "compatibility"] as const) {
    const assignment = await replay(own, true, { engine: choice });
    await run.until(
      (m) =>
        m.run?.runId === assignment.runId &&
        (m.frame?.commandSequence ?? -1) >= assignment.commandSequence,
      "replay with selected engine " + choice,
    );
    const started = run.mirror().run!;
    assert.equal(
      started.engine,
      choice === "auto" ? "rust" : "compatibility",
      started.fallbackReason,
    );
    assert.equal(started.fallbackReason, undefined);
    assert.equal(run.bits(input), "1");
    await run.stop();
    await run.ended();
  }
  await command({
    op: "close",
    id: own.id,
    revision: own.revision,
    discard: true,
  });

  const main = await run.start(first, "main", 7.5);
  assert.equal(main.rootCircuit, "main");
  assert.notEqual(main.runId, active.runId);
  // A three-state input may start unknown. Establish the value to protect.
  await run.act({ kind: "input", componentId: input, bits: "0" });
  assert.equal(run.bits(input), "0");
  const mirror = async (
    instancePath: string[] | null,
    runId = run.mirror().run!.runId,
    rootCircuit?: string,
  ) => {
    const { commandSequence } = await command<{ commandSequence: number }>({
      op: "simulationMirror",
      runId,
      rootCircuit,
      instancePath,
    });
    return (await run.settled(commandSequence)).frame!;
  };
  const showRoot = async (rootCircuit: string, instancePath: string[] = []) => {
    const { commandSequence } = await command<{ commandSequence: number }>({
      op: "simulationNavigate",
      runId: run.mirror().run!.runId,
      rootCircuit,
      instancePath,
    });
    return (await run.settled(commandSequence)).frame!;
  };
  const beforeLateOperations = run.mirror().frame!.commandSequence;
  // Multiple actual instances cannot be turned into a disconnected input target.
  await assert.rejects(showRoot("bank"), { code: "NOT_SUBCIRCUIT" });
  await assert.rejects(mirror([], main.runId, "bank"), {
    code: "NOT_SUBCIRCUIT",
  });
  await assert.rejects(showRoot("missing"), { code: "UNKNOWN_CIRCUIT" });
  await assert.rejects(mirror([], active.runId));
  await assert.rejects(
    command({
      op: "simulationCommand",
      runId: active.runId,
      command: { kind: "input", componentId: input, bits: "1" },
    }),
  );
  await assert.rejects(
    command({
      op: "simulationNavigate",
      runId: active.runId,
      instancePath: [],
    }),
  );
  assert.deepEqual(
    await command({ op: "simulationStop", runId: active.runId }),
    { stopped: false },
  );
  assert.equal(run.mirror().run?.runId, main.runId);
  assert.equal(run.mirror().frame?.commandSequence, beforeLateOperations);
  assert.equal(run.bits(input), "0");
  console.log(
    "PASS: late input, navigation and stop cannot target a new process for the same file.",
  );
  assert.equal(clock().automatic, true, "A run starts with propagation on");
  assert.equal(clock().frequency, 7.5, "A run starts at the frequency asked");
  assert.equal(clock().running, false);
  assert.deepEqual(run.mirror().frame?.instancePath, []);

  await run.act({ kind: "toggle-propagation" });
  assert.equal(clock().automatic, false);
  await assert.rejects(replay(first, true));
  assert.equal(clock().frequency, 7.5);
  await run.act({ kind: "toggle-propagation" });
  assert.equal(clock().automatic, true);
  assert.equal(
    (await run.act({ kind: "toggle-clock" })).frame?.clock.running,
    true,
  );
  assert.equal(
    (await run.act({ kind: "toggle-clock" })).frame?.clock.running,
    false,
  );
  // The runtime decides each toggle from its own state, so toggles sent at
  // once both count, without a frame in between.
  const toggles = await Promise.all([
    run.send({ kind: "toggle-clock" }),
    run.send({ kind: "toggle-clock" }),
  ]);
  assert.equal(
    (await run.settled(Math.max(...toggles))).frame?.clock.running,
    false,
  );
  assert(sameRun(run.mirror().run, main));

  await run.act({ kind: "toggle-clock" });
  const bank = await run.start(first, "bank", 3.25);
  assert(!sameRun(bank, main), "A start ends the run and starts another");
  assert.equal(run.mirror().frame?.circuit, "bank");
  assert.equal(clock().running, false, "A run starts paused");
  assert.equal(clock().frequency, 3.25);
  await run.act({ kind: "toggle-clock" });

  // A start that cannot happen keeps the run there is.
  for (const frequency of [-1, 0, 0.2]) {
    await assert.rejects(run.start(second, "main", frequency), /时钟频率/);
    const kept = await probe();
    assert(sameRun(kept.run, bank), "A rejected start ended the run");
    assert.equal(kept.frame?.clock.running, true);
    assert.equal(kept.frame?.clock.frequency, 3.25);
  }

  const other = await run.start(second, "main", 32768);
  assert.equal(other.documentId, second.id);
  assert.equal(clock().automatic, true);
  assert.equal(clock().running, false);
  assert.equal(clock().frequency, 32768);
  await run.act({ kind: "play" });
  await run.act({ kind: "configure", frequency: 65536.5 });
  assert.equal(clock().frequency, 65536.5);
  const before = clock().ticks;
  await run.until(
    (m) => (m.frame?.clock.ticks ?? 0) > before,
    "clock advances after a high rate change",
  );
  await run.act({ kind: "pause" });
  assert.equal(clock().running, false);
  await run.act({ kind: "configure", frequency: 11.5 });
  assert.equal(clock().frequency, 11.5);

  const instances = first.circuits
    .find((c) => c.name === "main")!
    .components.filter((c) => c.name === "bank");
  const button = first.circuits
    .find((c) => c.name === "bank")!
    .components.find((c) => c.name === "Button")!;
  const otherButton = first.circuits
    .find((c) => c.name === "bank")!
    .components.find((c) => c.name === "Button" && c.id !== button.id)!;
  assert.equal(instances.length, 2);
  assert(
    button && otherButton,
    "Native fixture must contain two momentary buttons",
  );
  const buttonValue = (id = button.id) => run.bits(id);
  const press = (id = button.id, value: "0" | "1" = "1") =>
    run.act({ kind: "button", componentId: id, value });
  await run.start(first, "main");
  await run.navigate([instances[0].id]);
  await assert.rejects(replay(first, true), /父电路|父图|root instance/);
  assert.equal(buttonValue(), "0");
  await press();
  assert.equal(buttonValue(), "1");
  // The same button id in two instances has two independent values. Merely
  // showing its sibling must not release this button or change the trace.
  const ram = first.circuits
    .find((c) => c.name === "bank")!
    .components.find((c) => c.name === "RAM")!;
  await run.act({ kind: "memory", componentId: ram.id, offset: 0, count: 4 });
  const memory = run.mirror().memory;
  assert(memory);
  await run.act({
    kind: "trace",
    signals: [{ componentId: button.id, port: 0 }],
  });
  const trace = run.mirror().trace;
  assert(trace?.recording);
  const sibling = await mirror([instances[1].id]);
  assert.deepEqual(sibling.instancePath, [instances[0].id]);
  assert.deepEqual(sibling.mirror?.instancePath, [instances[1].id]);
  assert.equal(sibling.mirror!.components[button.id].ports[0], "0");
  assert.equal(buttonValue(), "1");
  assert(sibling.mirror!.full && !sibling.full);
  assert(sibling.mirror!.paint.lists.length);
  await assert.rejects(mirror(["missing-instance"]));
  const unchanged = (await probe()).frame!;
  assert.deepEqual(unchanged.mirror?.instancePath, [instances[1].id]);
  assert(!unchanged.mirror!.full);
  assert.deepEqual(unchanged.mirror!.components, {});
  assert.equal((await mirror(null)).mirror, undefined);
  assert.equal(buttonValue(), "1");
  assert.deepEqual(run.mirror().memory, memory);
  assert.deepEqual(run.mirror().trace, trace);
  await run.act({ kind: "trace-stop" });

  const clockId = (circuit: string) =>
    first.circuits
      .find((c) => c.name === circuit)!
      .components.find((c) => c.name === "Clock")!.id;
  const mainClock = clockId("main");
  const bankClock = clockId("bank");
  await mirror([]);
  for (let tick = 1; tick <= 4; tick++) {
    const frame = (await run.act({ kind: "tick" })).frame!;
    assert.equal(frame.clock.ticks, tick);
    assert.equal(frame.components[bankClock].ports[0], String(tick % 2));
    assert.equal(
      frame.mirror!.components[mainClock].ports[0],
      String(tick % 2),
    );
  }
  await mirror(null);
  await press(button.id, "0");
  assert.equal(buttonValue(), "0");
  await press();
  await press(otherButton.id);
  assert.equal(buttonValue(otherButton.id), "1");
  await assert.rejects(
    run.send({ kind: "button", componentId: "missing-button", value: "1" }),
    /Unknown input|可操作输入/,
  );
  await assert.rejects(run.navigate(["missing-instance"]), /子电路实例/);
  await probe();
  assert.equal(
    buttonValue(),
    "1",
    "Reject an invalid target before releasing the current button",
  );
  await run.navigate([]);
  await run.navigate([instances[0].id]);
  assert.equal(
    buttonValue(),
    "0",
    "Leaving a pressed child instance must release the momentary button",
  );
  assert.equal(
    buttonValue(otherButton.id),
    "0",
    "All held buttons are released",
  );
  await run.navigate([]);
  await run.navigate([instances[1].id]);
  assert.equal(
    buttonValue(),
    "0",
    "A sibling instance must not inherit a pressed button",
  );
  await press();
  await run.act({ kind: "reset" });
  assert.equal(
    buttonValue(),
    "0",
    "Reset clears held stimuli and their release bookkeeping",
  );
  await press();
  await run.start(first, "main");
  await run.navigate([instances[1].id]);
  assert.equal(buttonValue(), "0", "A new run must not inherit held stimuli");

  // Identical ids in a child and its parent must never alias. The panel
  // survives navigation without requiring an active trace or extra clock.
  const panel = () => run.mirror().frame!.peripheral;
  const bind = (pins: string[]) =>
    run.act({
      kind: "peripheral",
      generation: panel().generation,
      display: "",
      commit: "",
      pins,
    });
  await bind([input]);
  await assert.rejects(bind([input, input]), { code: "PERIPHERAL_INTERFACE" });
  const generation = panel().generation;
  const drive = (values: Record<string, string>) =>
    run.act({ kind: "drive", generation, values });
  const pulse = () =>
    run.act({ kind: "pin-pulse", generation, componentId: input });
  await drive({ [input]: "0" });
  await pulse();
  assert.equal(panel().pins[input].bits, "0");
  await drive({ [input]: "1" });
  await assert.rejects(pulse(), { code: "INPUT_NOT_OPERABLE" });
  assert.equal(panel().pins[input].bits, "1");
  assert.equal(clock().ticks, 0);
  assert.equal(run.mirror().frame!.circuit, "bank");
  await run.navigate([]);
  assert.equal(run.bits(input), "1");
  await run.act({ kind: "reset" });
  await assert.rejects(drive({ [input]: "0" }), { code: "PERIPHERAL_CHANGED" });
  await run.act({ kind: "toggle-propagation" });
  await assert.rejects(
    run.act({
      kind: "drive",
      generation: panel().generation,
      values: { [input]: "0" },
    }),
    { code: "PERIPHERAL_NOT_READY" },
  );
  await run.act({ kind: "toggle-propagation" });
  await bind([]);
  await assert.rejects(
    run.act({
      kind: "drive",
      generation: panel().generation,
      values: { [input]: "1" },
    }),
  );
  await run.stop();
  await run.ended();
  // Panel pulses operate native buttons, never a child with the same
  // anchor. A tap, a numeral and a counter must agree on the whole bus.
  for (const version of await installedSources(command, "2.16.2.2")) {
    const file = path.join(directory, "signals-" + version + ".circ");
    await writeFile(
      file,
      `<project source="${version}" version="1.0">
<lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/><lib desc="#I/O" name="5"/><main name="main"/>
<circuit name="main">
<comp lib="4" name="Counter" loc="(300,200)"><a name="width" val="4"/><a name="max" val="0xf"/></comp>
<comp lib="5" name="Button" loc="(100,240)"/><comp lib="5" name="Button" loc="(100,300)"/>
<wire from="(100,240)" to="(280,240)"/><wire from="(280,240)" to="(280,220)"/>
<wire from="(100,300)" to="(290,300)"/><wire from="(290,300)" to="(290,220)"/>
<comp lib="0" name="Probe" loc="(400,200)"/><comp lib="5" name="Hex Digit Display" loc="(350,120)"/>
<wire from="(300,200)" to="(350,200)"/><wire from="(350,200)" to="(400,200)"/><wire from="(350,120)" to="(350,200)"/>
<comp lib="5" name="LED" loc="(400,260)"/>
<wire from="(300,210)" to="(350,210)"/><wire from="(350,210)" to="(350,260)"/><wire from="(350,260)" to="(400,260)"/>
<comp lib="0" name="Pin" loc="(120,400)"><a name="tristate" val="false"/></comp><comp name="nested" loc="(500,400)"/>
</circuit><circuit name="nested"><comp lib="5" name="Button" loc="(100,240)"/></circuit></project>`,
    );
    const document = await command<Document>({ op: "open", path: file });
    const part = (name: string, y?: number) =>
      document.circuits[0].components.find(
        (p) => p.name === name && (y === undefined || p.location.y === y),
      )!.id;
    const plus = part("Button", 240),
      clear = part("Button", 300),
      led = part("LED"),
      pin = part("Pin");
    const outputs = ["Probe", "Hex Digit Display", "Counter"].map((n) =>
      part(n),
    );
    await run.start(document, "main");
    await bind([plus, clear, led, pin, ...outputs]);
    const pulsePart = (componentId: string) =>
      run.act({
        kind: "pin-pulse",
        componentId,
        generation: panel().generation,
      });
    const bits = (id: string) => panel().pins[id].bits;
    for (const id of [plus, led, ...outputs]) {
      await assert.rejects(
        run.act({
          kind: "drive",
          generation: panel().generation,
          values: { [pin]: "1", [id]: "1" },
        }),
        { code: "INPUT_NOT_OPERABLE" },
      );
      assert.equal(bits(pin), "0");
    }
    await run.act({ kind: "button", componentId: plus, value: "1" });
    await assert.rejects(pulsePart(plus), { code: "INPUT_NOT_OPERABLE" });
    await run.act({ kind: "button", componentId: plus, value: "0" });
    await run.navigate([part("nested")]);
    const secondary = (await mirror([])).mirror!;
    assert.equal(secondary.circuit, "main");
    assert.deepEqual(secondary.instancePath, []);
    assert(secondary.full && secondary.paint.lists.length);
    await pulsePart(clear);
    for (let i = 0; i <= 17; i++) {
      if (i) {
        const delta = (await pulsePart(plus)).frame!;
        assert.equal(delta.circuit, "nested");
        assert.equal(
          delta.mirror?.components[outputs[0]]?.ports[0],
          (i % 16).toString(2).padStart(4, "0"),
        );
        assert.equal(delta.mirror!.full, false);
        assert(Object.keys(delta.mirror!.paint.components).length);
      }
      assert.equal(bits(plus), "0");
      assert.equal(bits(led), i === 15 ? "1" : "0");
      for (const id of outputs)
        assert.equal(
          bits(id),
          (i % 16).toString(2).padStart(4, "0"),
          version + " " + id,
        );
    }
    const secondStream = await eventStream(url);
    try {
      const client = simulationClient(
        (request) => command(request),
        secondStream,
      );
      const restored = (
        await client.until(
          (m) => m.frame?.full === true,
          "second view reconnect",
        )
      ).frame!;
      assert(restored.mirror?.full);
      assert.equal(restored.mirror.components[outputs[0]].ports[0], "0001");
      assert(restored.mirror.paint.lists.length);
    } finally {
      await secondStream.close();
    }
    await pulsePart(clear);
    assert.equal(bits(outputs[0]), "0000");
    assert.equal(
      run.mirror().frame!.mirror?.components[outputs[0]].ports[0],
      "0000",
    );
    assert.equal((await mirror(null)).mirror, undefined);
    console.log(
      "PASS: same-run second view, panel updates and full state on reconnect",
      version,
    );
    assert.equal(clock().ticks, 0);
    await run.stop();
    await run.ended();
    console.log(version, "native controls, child view and bus samples agree");
  }
  // Both differently oriented instances use the same library. Connecting
  // the wrong one (or using a fixed end index) produces another value.
  const library = path.join(directory, "mirror.circ");
  const pair = path.join(directory, "pair.circ");
  const head =
    '<project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/>';
  const leaf =
    head +
    `<main name="Mirror"/><circuit name="Mirror">
<appear><rect x="100" y="80" width="100" height="40"/>
<circ-port x="196" y="96" width="8" height="8" pin="200,100"/>
<circ-port x="96" y="96" width="8" height="8" pin="100,100"/>
<circ-anchor x="197" y="97" width="6" height="6" facing="east"/></appear>
<comp lib="0" name="Pin" loc="(100,100)"><a name="width" val="4"/><a name="label" val="Code"/></comp>
<comp lib="0" name="Pin" loc="(200,100)"><a name="width" val="4"/><a name="label" val="Count"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
<wire from="(100,100)" to="(200,100)"/></circuit>
<circuit name="Blink"><comp lib="0" name="Clock" loc="(100,200)"/>
<comp lib="0" name="Pin" loc="(200,200)"><a name="label" val="On"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
<wire from="(100,200)" to="(200,200)"/></circuit></project>`;
  await writeFile(library, leaf);
  await writeFile(
    pair,
    head +
      `<main name="pair"/><circuit name="pair">
<comp lib="0" name="Pin" loc="(300,100)"><a name="width" val="4"/><a name="facing" val="west"/></comp>
<comp lib="0" name="Pin" loc="(500,100)"><a name="width" val="4"/></comp>
</circuit></project>`,
  );
  let board = await command<Document>({ op: "open", path: pair });
  const scope = () => ({ id: board.id, revision: board.revision });
  const change = async (edit: unknown) => {
    await command({ op: "edit", ...scope(), circuit: "pair", edit });
    board = await command<Document>({ op: "read", id: board.id });
  };
  const add = (path: string) => change({ kind: "addCircuitLibrary", path });
  await assert.rejects(add(pair));
  await add(library);
  await assert.rejects(add(library));
  const lib = board.libraries.find((l) => l.descriptor === "file#mirror.circ");
  assert(lib);
  for (const x of [200, 600])
    await change({
      kind: "place",
      library: lib.id,
      name: "Mirror",
      attributes: { facing: x === 200 ? "west" : "east" },
      location: { x, y: 100 },
    });
  await change({
    kind: "place",
    library: lib.id,
    name: "Blink",
    attributes: {},
    location: { x: 750, y: 200 },
  });
  board = await command<Document>({ op: "save", ...scope() });
  const at = (x: number) =>
    board.circuits[0].components.find((c) => c.location.x === x)!.id;
  const owner = await run.start(board, "pair");
  const select = (x: number) =>
    run.act({
      kind: "peripheral",
      generation: panel().generation,
      display: at(x),
      commit: "Count",
      pins: [at(300), at(500)],
    });
  const stepFrame = async () => {
    await run.act({ kind: "next-frame", generation: panel().generation });
    await run.until(
      (m) => m.frame?.clock.running === false,
      "frame boundary or step limit",
    );
  };
  await run.act({
    kind: "peripheral",
    generation: panel().generation,
    display: at(750),
    commit: "On",
    pins: [],
  });
  await stepFrame();
  assert.equal(clock().ticks, 1);
  assert.equal(panel().captured, 1);
  assert(panel().committed);
  assert(!panel().limitReached);
  assert.equal(clock().frequency, 2);
  await stepFrame();
  assert.equal(clock().ticks, 2);
  await select(200);
  await run.act({
    kind: "drive",
    generation: panel().generation,
    values: { [at(300)]: "0000" },
  });
  const assign = () =>
    run.act({
      kind: "drive",
      generation: panel().generation,
      values: { [at(300)]: "0101", [at(500)]: "1100" },
    });
  await assign();
  const word = () =>
    panel().ports.find((p) => p.name === "Count" && !p.input)?.bits;
  assert.equal(word(), "0101");
  assert(panel().committed);
  await select(600);
  assert.equal(word(), "1100");
  assert(!panel().committed);
  await assert.rejects(
    run.act({
      kind: "pin-pulse",
      generation: panel().generation,
      componentId: at(300),
    }),
  );
  await stepFrame();
  assert.equal(clock().ticks, 1026);
  assert(panel().limitReached);
  assert.equal(word(), "1100");
  await run.act({ kind: "reset" });
  assert(!panel().limitReached);
  assert.equal(clock().ticks, 0);
  const joined = await eventStream(url);
  try {
    const observer = simulationClient((q) => command(q), joined);
    const restored = await observer.until(
      (m) => m.frame?.full === true && m.run?.runId === owner.runId,
      "panel on reconnect",
    );
    assert.deepEqual(restored.frame!.peripheral, panel());
  } finally {
    await joined.close();
  }
  await writeFile(library, leaf + "\n");
  await assert.rejects(assign(), { code: "PERIPHERAL_CHANGED" });
  assert.equal((await run.ended())?.reasonCode, "dependencies-changed");
  await assert.rejects(
    command({
      op: "simulationRefresh",
      documentId: board.id,
      revision: board.revision,
      previousRunId: owner.runId,
      circuit: "pair",
      frequency: 8,
      automatic: true,
      pins: { [at(300)]: "0101" },
    }),
  );
  // Even if editing stopped the old process first, do not replay its
  // stimuli into a different implementation behind the same ports.
  const pending = await run.start(board, "pair");
  await change({
    kind: "wire",
    points: [
      { x: 100, y: 500 },
      { x: 180, y: 500 },
    ],
  });
  assert.equal((await run.ended())?.reasonCode, "revision-changed");
  await writeFile(
    library,
    leaf.replace(
      '<wire from="(100,100)" to="(200,100)"/>',
      '<comp lib="0" name="Constant" loc="(200,100)"><a name="width" val="4"/><a name="value" val="0x3"/></comp>',
    ),
  );
  await assert.rejects(
    command({
      op: "simulationRefresh",
      documentId: board.id,
      revision: board.revision,
      previousRunId: pending.runId,
      circuit: "pair",
      frequency: 8,
      automatic: true,
      pins: { [at(300)]: "0101" },
    }),
    { code: "SESSION_ENDED" },
  );
  for (const document of [first, second]) {
    const current = await command<Document>({ op: "read", id: document.id });
    assert.equal(current.revision, document.revision);
    assert.equal(current.dirty, false);
    assert.equal(current.canUndo, document.canUndo);
  }
  assert.equal(await readFile(firstPath, "utf8"), source);
  assert.equal(await readFile(secondPath, "utf8"), source);
  // While a busy tick is being encoded, a pin and a view change can
  // both be acknowledged before the next sample. An edit inside the child
  // restores the last input shown by a root frame, never a child's ports.
  const lanes = Array.from({ length: 120 }, (_, lane) => {
    const x = 600 + (lane % 8) * 720;
    const y = 80 + Math.floor(lane / 8) * 60;
    let xml = `<comp lib="0" name="Clock" loc="(${x},${y})"/>`;
    for (let i = 0; i < 8; i++) {
      const start = x + i * 70;
      xml += `<wire from="(${start},${y})" to="(${start + 40},${y})"/>
<comp lib="1" name="NOT Gate" loc="(${start + 70},${y})"><a name="size" val="30"/></comp>`;
    }
    return (
      xml +
      `<wire from="(${x + 560},${y})" to="(${x + 610},${y})"/>
<comp lib="0" name="Pin" loc="(${x + 610},${y})"><a name="output" val="true"/><a name="facing" val="west"/></comp>`
    );
  }).join("");
  const busy = await command<Document>({
    op: "import",
    name: "switch.circ",
    xml: source
      .replace("<main name=", '<lib desc="#Gates" name="1"/><main name=')
      .replace('<circuit name="main">', (head) => head + lanes),
  });
  const busyRun = await run.start(busy, "main", 512);
  await run.act({ kind: "input", componentId: input, bits: "1" });
  await run.act({ kind: "play" });
  for (const bits of ["0", "1", "0", "1", "0", "1"]) {
    const from = stream.events.length;
    await run.send({ kind: "tick" });
    const sequence = await run.send({
      kind: "input",
      componentId: input,
      bits,
    });
    await run.navigate([instances[0].id]);
    const saved = stream.events
      .slice(from)
      .find(
        ({ topic, data }) =>
          topic === "simulation" &&
          data.kind === "frame" &&
          !data.instancePath.length &&
          data.commandSequence >= sequence &&
          data.components[input]?.input === bits,
      );
    assert(
      saved,
      "The input must reach the root frame before switching instances",
    );
    assert(saved.data.commandSequence < run.mirror().frame!.commandSequence);
    assert(sameRun(busyRun, run.mirror().run));
    await run.navigate([]);
    assert.equal(run.bits(input), bits);
  }
  await run.stop();
  await run.ended();
  await command({
    op: "close",
    id: busy.id,
    revision: busy.revision,
    discard: true,
  });

  for (const version of await installedSources(command, "2.16.2.2")) {
    await verifyInteractiveInputs(command, stream, version);
    await verifyInteractiveClocks(command, stream, version);
    await verifyIndependentRegions(command, stream, version);
    await verifyInteractiveBus(command, stream, version);
    await verifyInteractiveInstances(command, stream, version);
    await verifyPaneHandover(command, stream, version);

    // Identical coordinates in two disconnected circuits, with independent
    // stimuli and counters. A second camera must never double the clock.
    const counter = `<comp lib="0" name="Pin" loc="(100,160)"/>
<comp name="leaf" loc="(450,200)"/>
<comp lib="1" name="Counter" loc="(300,200)"><a name="width" val="2"/><a name="max" val="0x3"/></comp>
<comp lib="0" name="Clock" loc="(280,220)"/>`;
    const clocks = `<project source="${version}" version="1.0"><lib desc="#Wiring" name="0"/><lib desc="#Memory" name="1"/><main name="main"/><options/><mappings/><toolbar/>
<circuit name="main">${counter}</circuit>
<circuit name="aux">${counter}</circuit>
<circuit name="peer">${counter}</circuit>
<circuit name="leaf"><comp lib="0" name="Pin" loc="(100,160)"/></circuit></project>`;
    // A refused pane never joined the clock. Moving its keyboard
    // must not reset the running counter or present an obsolete reason.
    const draft = await command<Document>({
      op: "import",
      name: "draft.circ",
      xml: clocks
        .replace("<main ", '<lib desc="#I/O" name="5"/><main ')
        .replace(
          '<circuit name="aux">',
          '<circuit name="aux"><comp lib="5" name="Keyboard" loc="(600,300)"/>',
        ),
    });
    const live = await replay(draft, true, { engine: "auto" });
    await run.until(
      (m) =>
        m.run?.runId === live.runId &&
        (m.frame?.commandSequence ?? -1) >= live.commandSequence,
      "a clock with an unsupported draft",
    );
    assert.equal(run.mirror().run!.engine, "rust");
    await run.act({ kind: "tick" });
    assert.equal(run.bits("c300_200"), "01");
    await assert.rejects(mirror([], live.runId, "aux"), {
      code: "INPUT_NOT_OPERABLE",
    });
    const moved = await command<{ change: { revision: string } }>({
      op: "edit",
      id: draft.id,
      revision: draft.revision,
      circuit: "aux",
      edit: {
        kind: "move",
        ids: ["c600_300"],
        delta: { x: 80, y: 0 },
      },
    });
    for (const attempt of [
      () => showRoot("aux"),
      () => mirror([], live.runId, "aux"),
    ]) {
      await assert.rejects(attempt(), {
        code: "INPUT_NOT_OPERABLE",
        message: /aux.*680, 300/,
      });
      assert.equal(run.mirror().run!.runId, live.runId);
      assert.equal(run.bits("c300_200"), "01");
    }
    await run.stop();
    await run.ended();
    await command({
      op: "close",
      id: draft.id,
      revision: moved.change.revision,
      discard: true,
    });

    const clocksPath = path.join(directory, `clocks-${version}.circ`);
    await writeFile(clocksPath, clocks);
    const pair = await command<Document>({ op: "open", path: clocksPath });
    const session = await run.start(pair, "main", 8);
    const other = () => mirror([], session.runId, "aux");
    const count = "c300_200";
    const aux = (await other()).mirror!;
    assert.equal(aux.rootCircuit, "aux");
    assert.equal(aux.components[count].ports[0], "00");
    await assert.rejects(replay(pair, true, { circuit: "aux" }));
    await run.act({ kind: "input", componentId: input, bits: "0" });
    await bind([input]);
    await run.act({ kind: "tick" });
    assert.equal(clock().ticks, 1);
    assert.equal(run.bits(count), "01");
    assert.equal(run.mirror().frame!.mirror!.components[count].ports[0], "01");
    assert.equal((await showRoot("aux")).rootCircuit, "aux");
    await run.act({ kind: "input", componentId: input, bits: "1" });
    assert.equal(run.bits(input), "1");
    assert.equal(panel().pins[input].bits, "0");
    await assert.rejects(replay(pair, false));
    assert.equal(run.bits(input), "1");
    for (const value of [false, true]) {
      const applied = await replay(pair, value, { circuit: "aux" });
      assert.equal(applied.runId, session.runId);
      await run.settled(applied.commandSequence);
      assert.equal(run.bits(input), value ? "1" : "0");
      assert.equal(panel().pins[input].bits, "0");
    }
    await run.act({ kind: "tick" });
    await run.act({ kind: "tick" });
    assert.equal(clock().ticks, 3);
    assert.equal(run.bits(count), "10");
    assert.equal(run.mirror().frame!.mirror!.components[count].ports[0], "10");

    const prepare = (rootCircuit?: string) =>
      command<{ token: string }>({
        op: "observationPrepare",
        run: session,
        rootCircuit,
        circuit: "aux",
        instancePath: [],
      });
    await assert.rejects(prepare());
    const { token } = await prepare("aux");
    const kept = await command<{ rootCircuit: string }>({
      op: "observationCapture",
      title: "Aux",
      token,
    });
    assert.equal(kept.rootCircuit, "aux");
    const nested = await showRoot("aux", ["c450_200"]);
    assert.equal(nested.circuit, "leaf");
    assert.equal(nested.rootCircuit, "aux");
    await assert.rejects(
      run.act({ kind: "input", componentId: input, bits: "1" }),
      { code: "PARENT_INPUT" },
    );
    await assert.rejects(replay(pair, false, { circuit: "aux" }));
    await showRoot("aux");

    // Interleave real ticks between both halves of a focus swap. The two
    // cameras can point at main momentarily, whichever request arrives first.
    const advance = async () => {
      await run.act({ kind: "tick" });
      await run.act({ kind: "tick" });
    };
    await mirror([]);
    await run.navigate([]);
    await advance();
    assert.equal((await other()).mirror!.components[count].ports[0], "11");
    await mirror([]);
    await advance();
    await showRoot("aux");
    assert.equal(run.bits(count), "00");
    await mirror(null);
    await run.navigate([]);
    assert.equal(run.mirror().frame!.rootCircuit, undefined);
    assert.equal(run.bits(input), "0");
    assert.equal(run.bits(count), "00");
    await advance();
    assert.equal(run.bits(count), "01");
    await showRoot("aux");
    assert.equal(run.bits(input), "1");
    assert.equal(
      run.bits(count),
      "00",
      "Detached circuit retained its last state",
    );
    assert.equal((await mirror([])).mirror!.components[input].ports[0], "0");
    await run.act({ kind: "reset" });
    assert.equal(clock().ticks, 0);
    assert.equal(run.bits(count), "00");
    assert.notEqual(run.bits(input), "1");
    assert.equal(run.mirror().frame!.mirror!.components[count].ports[0], "00");

    // Both panes can be disconnected from the launch root. A manual
    // propagation step and the following settle must leave all three in sync.
    const peer = () => mirror([], session.runId, "peer");
    await peer();
    await run.act({ kind: "toggle-propagation" });
    await run.act({ kind: "tick" });
    assert.equal(clock().pending, true);
    await run.act({ kind: "step" });
    await run.act({ kind: "toggle-propagation" });
    assert.equal(clock().ticks, 1);
    assert.equal(run.bits(count), "01");
    assert.equal((await peer()).mirror!.components[count].ports[0], "01");
    assert.equal((await mirror([])).mirror!.components[count].ports[0], "01");
    await run.act({ kind: "play" });
    await run.until((m) => (m.frame?.clock.ticks ?? 0) >= 3, "shared clock");
    await run.act({ kind: "pause" });
    const counted = (Math.ceil(clock().ticks / 2) % 4)
      .toString(2)
      .padStart(2, "0");
    assert.equal(run.bits(count), counted);
    assert.equal(
      (await mirror([])).mirror!.components[count].ports[0],
      counted,
    );
    assert(sameRun(run.mirror().run, session));
    assert.equal(run.mirror().run!.rootCircuit, "main");
    await run.stop();
    await run.ended();
    assert.equal(
      (await command<Document>({ op: "read", id: pair.id })).revision,
      pair.revision,
    );
    assert.equal(await readFile(clocksPath, "utf8"), clocks);

    // Rebuild a running pair after an edit. A pin id names a location
    // within one circuit, never an input shared between its two panes.
    for (const engine of ["auto", "compatibility"] as const) {
      const doc = await command<Document>({ op: "read", id: pair.id });
      const previous = await run.start(doc, "main", 8);
      await run.act({ kind: "input", componentId: input, bits: "0" });
      await showRoot("aux");
      await run.act({ kind: "input", componentId: input, bits: "1" });
      await mirror([], previous.runId, "peer");
      const { change } = await command<{ change: { revision: string } }>({
        op: "edit",
        id: doc.id,
        revision: doc.revision,
        circuit: "main",
        edit: {
          kind: "wire",
          points: [
            { x: 100, y: 160 },
            { x: engine === "auto" ? 150 : 190, y: 160 },
          ],
        },
      });
      assert.equal((await run.ended())?.reasonCode, "revision-changed");
      const auxPins = { circuit: "aux", mirror: false, pins: { [input]: "1" } };
      const peerPins = {
        circuit: "peer",
        mirror: true,
        pins: { [input]: "0" },
      };
      const refresh = (independent: (typeof auxPins)[]) =>
        command<{ runId: string }>({
          op: "simulationRefresh",
          documentId: doc.id,
          revision: change.revision,
          previousRunId: previous.runId,
          frequency: 8,
          automatic: true,
          circuit: "main",
          engine,
          pins: { [input]: "0" },
          independent,
        });
      await assert.rejects(refresh([auxPins, auxPins]));
      await assert.rejects(refresh([{ ...auxPins, circuit: "main" }]));
      await assert.rejects(refresh([auxPins, { ...peerPins, mirror: false }]));
      const rebuilt = await refresh([auxPins, peerPins]);
      await run.until(
        (m) => m.run?.runId === rebuilt.runId && !!m.frame,
        "independent refresh",
      );
      const current = run.mirror();
      assert.equal(
        current.run!.engine,
        engine === "auto" ? "rust" : "compatibility",
        current.run!.fallbackReason,
      );
      assert.equal(current.frame!.rootCircuit, "aux");
      assert.equal(current.frame!.mirror!.rootCircuit, "peer");
      assert.equal(run.bits(input), "1");
      assert.equal(current.frame!.mirror!.components[input].input, "0");
      await run.act({ kind: "tick" });
      assert.equal(run.bits(count), "01");
      assert.equal((await mirror([])).mirror!.components[count].ports[0], "01");
      assert.equal(run.mirror().frame!.mirror!.components[input].input, "0");
      await run.stop();
      await run.ended();
    }
    assert.equal(await readFile(clocksPath, "utf8"), clocks);
    console.log(
      `PASS: ${version} independent circuits share ticks and retain distinct inputs, panel and observation roots.`,
    );

    const xml = `<project source="${version}" version="1.0"><lib desc="#Wiring" name="0"/><lib desc="#Memory" name="1"/><main name="main"/><options/><mappings/><toolbar/>
<circuit name="main">
<comp lib="0" name="Pin" loc="(100,100)"><a name="width" val="4"/></comp>
<comp lib="0" name="Pin" loc="(300,100)"><a name="width" val="4"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
<comp lib="1" name="Counter" loc="(300,200)"><a name="width" val="2"/><a name="max" val="0x3"/></comp>
<comp lib="0" name="Clock" loc="(280,220)"/>
</circuit></project>`;
    const file = path.join(directory, `refresh-${version}.circ`);
    await writeFile(file, xml);
    const doc = await command<Document>({ op: "open", path: file });
    const before = await run.start(doc, "main", 8);
    await run.act({ kind: "input", componentId: "c100_100", bits: "1010" });
    await run.act({ kind: "tick" });
    assert.equal(run.bits("c300_200"), "01");
    assert.notEqual(run.bits("c300_100"), "1010");
    await run.act({ kind: "play" });
    const { change } = await command<{ change: { revision: string } }>({
      op: "edit",
      id: doc.id,
      revision: doc.revision,
      circuit: "main",
      edit: {
        kind: "wire",
        points: [
          { x: 100, y: 100 },
          { x: 300, y: 100 },
        ],
      },
    });
    assert.equal((await run.ended())?.reasonCode, "revision-changed");
    const refresh = (extra = {}) =>
      command<{ runId: string }>({
        op: "simulationRefresh",
        documentId: doc.id,
        previousRunId: before.runId,
        revision: change.revision,
        circuit: "main",
        pins: { c100_100: "1010" },
        frequency: 8,
        automatic: true,
        ...extra,
      });
    await assert.rejects(refresh({ previousRunId: active.runId }));
    await assert.rejects(
      refresh({ documentId: first.id, revision: first.revision }),
    );
    await assert.rejects(refresh({ revision: doc.revision }));
    await assert.rejects(refresh({ pins: { c300_100: "1111" } }));
    const automatic = version === "2.16.2.2";
    const refreshed = await refresh({ automatic });
    await run.until(
      (m) => m.run?.runId === refreshed.runId && !!m.frame,
      "refresh",
    );
    assert.equal(run.bits("c300_100"), "1010");
    assert.equal(clock().automatic, automatic);
    if (automatic) {
      await run.until(
        (m) => m.frame!.clock.ticks >= 1,
        "resumed clock after rewiring",
      );
      assert(clock().running);
      await run.act({ kind: "pause" });
      const count = (Math.ceil(clock().ticks / 2) % 4)
        .toString(2)
        .padStart(2, "0");
      assert.equal(run.bits("c300_200"), count);
    } else {
      assert.equal(run.bits("c300_200"), "00");
      assert.equal(clock().ticks, 0);
      assert.equal(clock().running, false);
    }
    assert.equal(clock().frequency, 8);
    await assert.rejects(refresh());
    assert.equal(run.mirror().run?.runId, refreshed.runId);
    await run.act({ kind: "reset" });
    assert.notEqual(run.bits("c300_100"), "1010");
    await run.stop();
    await run.ended();
    await assert.rejects(refresh({ previousRunId: refreshed.runId }));
    assert.equal(
      (await command<Document>({ op: "read", id: doc.id })).revision,
      change.revision,
    );
    assert.equal(await readFile(file, "utf8"), xml);
    const current = await command<Document>({ op: "read", id: doc.id });
    const prior = await run.start(current, "main");
    await command({
      op: "reload",
      id: doc.id,
      revision: current.revision,
      source_revision: doc.revision,
      discard: true,
    });
    assert.equal((await run.ended())?.reasonCode, "revision-changed");
    await assert.rejects(
      refresh({ previousRunId: prior.runId, revision: doc.revision }),
      /重新载入/,
    );
    console.log(
      `PASS: ${version} edited wire, counter reset, clock follows previous playback and propagation, stale and stopped runs protected.`,
    );
  }
  console.log(
    "Verified runs starting at their frequency with propagation on, sequential/concurrent toggles decided by the runtime, starts of other circuits and documents, rejected starts keeping the run, held buttons across instances/reset/new runs, and unchanged revisions/source bytes.",
  );
} finally {
  if (url && child.exitCode === null) await client?.stop().catch(() => {});
  await stream?.close();
  if (child.pid && child.exitCode === null) {
    const exited = once(child, "exit");
    if (process.platform === "win32") {
      const kill = spawn(
        path.join(
          process.env.SystemRoot || "C:\\Windows",
          "System32/taskkill.exe",
        ),
        ["/PID", String(child.pid), "/T", "/F"],
        { stdio: "ignore" },
      );
      const [code] = await once(kill, "exit");
      assert.equal(code, 0, "Windows host process tree did not terminate");
    } else child.kill();
    await Promise.race([
      exited,
      new Promise((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Rust host did not terminate")),
          10_000,
        );
        timer.unref();
      }),
    ]);
  }
  await rm(directory, { recursive: true, force: true });
}
