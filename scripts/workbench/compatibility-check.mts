/** Synthetic compatibility workloads; no course files, credentials or model calls. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir, cpus, platform, arch } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  connectionIndex,
  portSignal,
  signalTrace,
  wireSignal,
} from "../../apps/workbench/src/editor/connectivity.ts";
import { applyDocumentChange } from "../../apps/workbench/src/shared/document-change.ts";
import { fileTools } from "../../packages/agent-runtime/src/tools/files.mts";
import { eventStream } from "./event-stream.mts";
import { sameRun, simulationClient } from "./simulation-client.mts";
import { verifyTraces } from "./trace-scenarios.mts";
import { verifyRom } from "./rom-scenarios.mts";
import { verifyEvaluation } from "./evaluation-scenarios.mts";

const root = path.resolve(import.meta.dirname, "../..");
const state = await mkdtemp(path.join(tmpdir(), "vibe-compatibility-"));
let child: ChildProcess | undefined;
let url = "",
  logs = "";
let stream: Awaited<ReturnType<typeof eventStream>> | undefined;
let client: ReturnType<typeof simulationClient>;
const measurements: Record<string, number[]> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function measured<T>(name: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await work();
  (measurements[name] ??= []).push(
    Math.round((performance.now() - start) * 10) / 10,
  );
  return result;
}
async function command(request: any) {
  const response = await fetch(url + "/api/command", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const body = await response.json();
  if (body.error)
    throw Object.assign(new Error(body.error.message), body.error);
  return body.result;
}
const libs = '<lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>';
const project = (circuits: string, libraries = libs) =>
  `<project source="2.7.1" version="1.0">${libraries}<main name="main"/><options/><mappings/><toolbar/>${circuits}</project>`;
const pin = (x: number, y: number, label: string, output = false) =>
  `<comp lib="0" name="Pin" loc="(${x},${y})"><a name="label" val="${label}"/>${output ? '<a name="output" val="true"/><a name="facing" val="west"/>' : ""}</comp>`;
const wire = (x1: number, y1: number, x2: number, y2: number) =>
  `<wire from="(${x1},${y1})" to="(${x2},${y2})"/>`;
const appearance =
  '<appear><rect x="30" y="40" width="60" height="20" fill="none" stroke="#000000" stroke-width="2"/><circ-port x="26" y="46" width="8" height="8" pin="100,100"/><circ-port x="86" y="46" width="8" height="8" pin="280,100"/><circ-anchor x="86" y="46" width="8" height="8" facing="east"/></appear>';
const inverter = (name: string) =>
  `<circuit name="${name}"><a name="appearance" val="custom"/>${appearance}${pin(100, 100, "input")}<comp lib="1" name="NOT Gate" loc="(200,100)"/>${pin(280, 100, "output", true)}${wire(100, 100, 170, 100)}${wire(200, 100, 280, 100)}</circuit>`;
const shell = (instance: string, library = "") =>
  `<circuit name="main">${pin(100, 100, "input")}<comp ${library} name="${instance}" loc="(300,100)"/>${pin(400, 100, "output", true)}${wire(100, 100, 240, 100)}${wire(300, 100, 400, 100)}</circuit>`;
const scope = (doc: any, circuit = "main") => ({
  id: doc.id,
  revision: doc.revision,
  circuit,
});
async function open(name: string, xml: string) {
  const file = path.join(state, name);
  await writeFile(file, xml);
  return command({ op: "open", path: file });
}
/** Ends the current run and starts one of the circuit. */
const start = (doc: any, circuit = "main") => client.start(doc, circuit);
const halt = () => client.stop();
async function evaluate(doc: any, invert: boolean) {
  const result = await command({
    op: "simulate",
    ...scope(doc),
    vectors: [
      { inputs: { input: 0 }, expected: { output: invert ? 1 : 0 } },
      { inputs: { input: 1 }, expected: { output: invert ? 0 : 1 } },
    ],
  });
  assert.equal(result.passed, 2, JSON.stringify(result));
}
async function render(doc: any) {
  const image = await command({
    op: "render",
    ...scope(doc),
    x: 0,
    y: 0,
    width: 1200,
    height: 800,
    scale: 1,
  });
  const bytes = Buffer.from(
    image.image.replace("data:image/png;base64,", ""),
    "base64",
  );
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  return bytes;
}
try {
  await measured("host_start", async () => {
    const executable =
      process.env.VIBE_VERIFY_HOST ||
      path.join(
        root,
        "target",
        "debug",
        "vibe-workbench-host" + (process.platform === "win32" ? ".exe" : ""),
      );
    child = spawn(executable, [], {
      cwd: process.env.VIBE_VERIFY_CWD || root,
      env: {
        ...process.env,
        VIBE_WORKBENCH_STATE: state,
        VIBE_WORKBENCH_PORT: "0",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr!.on("data", (chunk) => {
      logs += chunk;
      url = logs.match(/Rust host: (http:\/\/127\.0\.0\.1:\d+)/)?.[1] || url;
    });
    for (let n = 0; n < 400 && !url; n++) {
      if (child.exitCode !== null) throw new Error(logs);
      await sleep(25);
    }
    assert(url, logs || "Host did not start");
  });
  stream = await eventStream(url);
  client = simulationClient(command, stream);
  const local = await open(
    "custom.circ",
    project(shell("inverter") + inverter("inverter")),
  );
  const observed = await measured(
    "cold_java_observe_including_bridge_setup",
    () => command({ op: "observe", ...scope(local) }),
  );
  const instance = observed.focus.components.find(
    (c: any) => c.factoryName === "inverter",
  );
  assert(instance, "Custom appearance instance missing");
  assert.deepEqual(
    instance.ends.map((p: any) => [p.location.x, p.location.y]).sort(),
    [
      [240, 100],
      [300, 100],
    ],
  );
  const nativeIndex = connectionIndex(observed.focus);
  const nativeInput = instance.ends.find(
    (end: any) => end.direction === "input",
  );
  const target = portSignal(instance, nativeInput);
  const traced = signalTrace(nativeIndex, target.bits, target.origin);
  assert.equal(traced.singleSource?.component.factoryName, "Pin");
  assert.equal(traced.singleSource?.component.selector?.label, "input");
  // The runtime names objects by the document's ids.
  assert(
    local.circuits[0].components.some(
      (c: any) => c.id === traced.singleSource!.component.componentId,
    ),
  );
  assert(wireSignal(nativeIndex, observed.focus.wires[0]));
  const unknownBit = signalTrace(
    nativeIndex,
    [...target.bits, { bit: 1, netId: null }],
    target.origin,
  );
  assert.equal(
    unknownBit.singleSource,
    null,
    "Incomplete bit coverage must not guess a unique source",
  );
  await evaluate(local, true);
  await render(local);
  await verifyEvaluation(command, open, client);
  await verifyTraces(command, open);
  await verifyRom(command, open);
  // Reusing a child many times used to enqueue invalidations on all
  // previous rows. Exercise the full batch on fresh, independent states.
  {
    const repeated = await open(
      "repeated.circ",
      project(
        '<circuit name="main">' +
          Array.from({ length: 10 }, (_, bit) => {
            const y = 100 + bit * 100;
            return [
              pin(100, y, "a" + bit),
              wire(100, y, 240, y),
              `<comp name="cell" loc="(300,${y})"/>`,
              wire(300, y, 400, y),
              `<comp name="cell" loc="(460,${y})"/>`,
              wire(460, y, 560, y),
              pin(560, y, "b" + bit, true),
            ].join("");
          }).join("") +
          "</circuit>" +
          inverter("cell"),
      ),
    );
    const word = (prefix: string, n: number) =>
      Object.fromEntries(
        Array.from({ length: 10 }, (_, bit) => [prefix + bit, (n >> bit) & 1]),
      );
    const rows = Array.from({ length: 1024 }, (_, n) => ({
      inputs: word("a", n),
      expected: word("b", n),
    }));
    const verifyRows = (vectors: typeof rows) =>
      command({ op: "simulate", ...scope(repeated), vectors });
    const full = await verifyRows(rows);
    assert.equal(full.passed, rows.length);
    const fast = await command({
      op: "simulate",
      ...scope(repeated),
      engine: "auto",
      vectors: rows,
    });
    assert.equal(fast.engine, "rust", fast.fallbackReason);
    assert.deepEqual(fast.rows, full.rows);
    await assert.rejects(
      verifyRows([
        ...rows.slice(0, 3),
        { ...rows[3], inputs: { ...rows[3].inputs, a0: 2 } },
      ]),
      /vectors\[3\]\.inputs/,
    );
    assert.equal((await verifyRows(rows.slice(-2))).passed, 2);
    await command({
      op: "close",
      id: repeated.id,
      revision: repeated.revision,
    });
  }
  // Files saved by 2.15 builds run on the bundled 2.15 runtime, which accepts
  // level-triggered flip-flops that ITA 2.16 rejects.
  const legacy = await open(
    "legacy-2.15.circ",
    '<project source="2.15.0.2.exe" version="1.0"><lib desc="#Wiring" name="0"/><lib desc="#Memory" name="1"/><main name="main"/><options/><mappings/><toolbar/><circuit name="main"><comp lib="1" name="D Flip-Flop" loc="(300,100)"><a name="trigger" val="high"/></comp></circuit></project>',
  );
  const legacyObserved = await command({ op: "observe", ...scope(legacy) });
  assert(
    legacyObserved.focus.components.some(
      (c: any) => c.factoryName === "D Flip-Flop",
    ),
    "2.15 flip-flop missing",
  );
  const legacyInfo = await command({
    op: "projectInfo",
    id: legacy.id,
    revision: legacy.revision,
  });
  assert.match(String(legacyInfo.runtimeVersion), /^2\.15\./);
  assert.equal(
    (await command({ op: "observe", ...scope(local) })).focus.components.some(
      (c: any) => c.factoryName === "inverter",
    ),
    true,
    "Switching back to a 2.16 file must restart on the 2.16 runtime",
  );
  // Parenthesized appearance pins are valid XML, but the replacement
  // default ports split a wire and prevent Logisim from loading this file.
  const projectDir = path.join(state, "validation");
  await mkdir(projectDir);
  const folder = await command({ op: "folderOpen", path: projectDir });
  const validateCirc = async (path: string) => {
    await command({ op: "folderValidateCirc", folder_id: folder.id, path });
  };
  const goodXml = project(
    inverter("child").replace('x="26" y="46"', 'x="46" y="36"') +
      `<circuit name="main"><comp name="child" loc="(300,100)"/>${wire(200, 100, 280, 100)}</circuit>`,
  );
  const brokenXml = goodXml.replace(/pin="(\d+,\d+)"/g, 'pin="($1)"');
  const name = "followed.circ";
  const followed = await open(path.join("validation", name), goodXml);
  const id = followed.id;
  const reread = () => command({ op: "read", id });
  const source = () => command({ op: "sourceStatus", id });
  const tools = fileTools({
    root: projectDir,
    assertCurrent() {},
    validateCirc,
  });
  const runTool = (name: string, args: any) =>
    tools.find((t) => t.name === name)!.execute("guard", args, undefined);
  await runTool("read_file", { path: name });
  await assert.rejects(
    runTool("write_file", { path: name, content: brokenXml }),
    /circ-port/,
  );
  assert.equal(await readFile(followed.path, "utf8"), goodXml);
  assert.equal((await reread()).revision, followed.revision);
  // Simulate an external writer. Only the source status changes. Both
  // validation and an explicit reload must surface the original diagnostic.
  const time = new Date("2024-04-01T12:00:00Z");
  const replace = async (xml: string) => {
    await writeFile(followed.path, xml);
    await utimes(followed.path, time, time);
  };
  await replace(brokenXml);
  const failure = await validateCirc(name).then(
    () => assert.fail("a broken appearance must not load"),
    (error: Error) => error.message,
  );
  assert.match(failure, /circ-port[^；]*（共 2 处）/, failure);
  assert.equal(
    failure.match(/\[child\.appear\.circ-port\]/g)?.length,
    1,
    failure,
  );
  const changed = await source();
  assert.equal(changed.state, "modified");
  assert.equal((await reread()).revision, followed.revision);
  await assert.rejects(
    command({
      op: "reload",
      id,
      revision: followed.revision,
      source_revision: changed.revision,
      discard: true,
    }),
    /circ-port/,
  );
  assert.equal((await reread()).revision, followed.revision);
  await command({ op: "observe", ...scope(followed) });
  await replace(goodXml);
  assert.equal((await source()).state, "unchanged");
  assert.equal((await reread()).revision, followed.revision);
  // A repair may have exactly the same size and mtime as the rejected file.
  await replace(brokenXml);
  assert.equal((await source()).state, "modified");
  await replace(goodXml.padEnd(brokenXml.length));
  const fixed = await reread();
  assert.notEqual(fixed.revision, followed.revision);
  assert.equal((await source()).state, "unchanged");
  assert.equal(
    (await command({ op: "historyList", id })).entries.filter(
      (e: any) => e.title === "读取磁盘版本",
    ).length,
    1,
  );
  await command({ op: "observe", ...scope(fixed) });
  await runTool("write_file", { path: "copy.circ", content: goodXml });
  assert.equal(
    await readFile(path.join(projectDir, "copy.circ"), "utf8"),
    goodXml,
  );
  // Repair merges the two horizontal ends at x=300 before splitting
  // the run at the T and the vertical wire at the port. Both crossings
  // (one with a break and one without) stay independent.
  const junctions = [
    '<circuit name="main">',
    pin(100, 100, "a"),
    pin(400, 100, "y", true),
    pin(500, 120, "b", true),
    wire(100, 100, 300, 100),
    wire(300, 100, 400, 100),
    wire(200, 100, 200, 160),
    wire(300, 40, 300, 200),
    wire(350, 40, 350, 200),
    wire(500, 40, 500, 200),
    "</circuit>",
  ].join("");
  for (const source of ["2.7.1", "2.15.0.2.exe"]) {
    const doc = await open(
      `junctions-${source}.circ`,
      project(junctions).replace('source="2.7.1"', `source="${source}"`),
    );
    const { focus } = await command({ op: "observe", ...scope(doc) });
    const key = (w: any) => `${w.from.x},${w.from.y}-${w.to.x},${w.to.y}`;
    // The observation divides the repaired run back into document wire
    // IDs. Its two pieces at x=300 share a bundle, not the crossing wire.
    assert.deepEqual(
      focus.wires.map(key).sort(),
      [
        "100,100-200,100",
        "200,100-200,160",
        "200,100-300,100",
        "300,100-400,100",
        "300,40-300,200",
        "350,40-350,200",
        "500,120-500,200",
        "500,40-500,120",
      ],
      source,
    );
    const bundle = (k: string) =>
      focus.wires.find((w: any) => key(w) === k).bundleId;
    const run = bundle("100,100-200,100");
    assert.ok(run, source);
    for (const part of [
      "200,100-200,160",
      "200,100-300,100",
      "300,100-400,100",
    ])
      assert.equal(bundle(part), run, source);
    assert.equal(bundle("500,40-500,120"), bundle("500,120-500,200"), source);
    for (const x of [300, 350])
      assert.notEqual(bundle(`${x},40-${x},200`), run, source);
  }
  const unrotated = await command({
    op: "template",
    ...scope(local),
    library: "1",
    name: "NOT Gate",
  });
  const eastInput = unrotated.children.find(
    (node: any) => node.tag === "port" && node.attributes.direction === "input",
  );
  const rotated = await command({
    op: "template",
    ...scope(local),
    library: "1",
    name: "NOT Gate",
    attributes: { facing: "north" },
  });
  const rotatedInput = rotated.children.find(
    (node: any) => node.tag === "port" && node.attributes.direction === "input",
  );
  assert.equal(rotatedInput.attributes.x, "0");
  assert.equal(
    rotatedInput.attributes.y,
    String(-Number(eastInput.attributes.x)),
    "Template preview ignored rotation attributes",
  );
  await start(local);
  const nested = await client.navigate([
    local.circuits[0].components.find((c: any) => c.name === "inverter").id,
  ]);
  assert.equal(nested.frame?.circuit, "inverter");
  await halt();
  assert.equal(
    await readFile(path.join(state, "custom.circ"), "utf8"),
    project(shell("inverter") + inverter("inverter")),
  );

  await mkdir(path.join(state, "library"));
  await writeFile(
    path.join(state, "library", "leaf.circ"),
    project(inverter("inverter")),
  );
  await writeFile(
    path.join(state, "library", "module.circ"),
    project(
      shell("inverter", 'lib="2"').replace(
        '<circuit name="main">',
        '<circuit name="main"><a name="appearance" val="custom"/>' +
          appearance.replace('pin="280,100"', 'pin="400,100"'),
      ),
      libs + '<lib desc="file#leaf.circ" name="2"/>',
    ),
  );
  const external = await open(
    "external.circ",
    project(
      shell("main", 'lib="2"'),
      libs + '<lib desc="file#library/module.circ" name="2"/>',
    ),
  );
  const externalObserved = await measured(
    "nested_external_library_observe",
    () => command({ op: "observe", ...scope(external) }),
  );
  assert(
    externalObserved.focus.components.some(
      (c: any) => c.factoryName === "main",
    ),
  );
  await render(external);
  await evaluate(external, true);
  const fallback = await command({
    op: "simulate",
    ...scope(external),
    engine: "auto",
    vectors: [{ inputs: { input: 0 }, expected: { output: 1 } }],
  });
  assert.equal(fallback.engine, "compatibility");
  assert.equal(fallback.passed, 1);
  assert.match(fallback.fallbackReason, /外部库/);
  await start(external);
  await halt();
  const direct = await open(
    "direct.circ",
    project(
      shell("inverter", 'lib="2"'),
      libs + '<lib desc="file#library/leaf.circ" name="2"/>',
    ),
  );
  await evaluate(direct, true);
  const directOutput = direct.circuits[0].components.find(
    (component: any) => component.attributes.label === "output",
  );
  const originalSimulation = await start(direct);
  /** Drives the input low and keeps the frame it settled in. */
  const settledOutput = async () => {
    await client.act({
      kind: "input",
      componentId: direct.circuits[0].components.find(
        (c: any) => c.attributes.label === "input",
      ).id,
      bits: "0",
    });
    const bits = client.bits(directOutput.id);
    const captured = await client.keep("Synthetic library check");
    assert.equal(
      captured.frame.components.find((c) => c.id === directOutput.id)?.ports[0]
        .bits,
      bits,
      "A capture keeps the frame the page shows",
    );
    return bits;
  };
  assert.equal(await settledOutput(), "1");
  const beforeLibraryChange = await command({
    op: "observe",
    ...scope(direct),
  });
  assert(
    beforeLibraryChange.focus.components
      .find((c: any) => c.factoryName === "inverter")
      .ends.some((p: any) => p.location.x === 240),
  );
  await writeFile(
    path.join(state, "library", "leaf.circ"),
    project(inverter("inverter").replace('x="26"', 'x="16"')),
  );
  const afterLibraryChange = await command({ op: "observe", ...scope(direct) });
  assert(
    afterLibraryChange.focus.components
      .find((c: any) => c.factoryName === "inverter")
      .ends.some((p: any) => p.location.x === 230),
    "Changed external library returned cached port geometry",
  );
  await writeFile(
    path.join(state, "library", "leaf.circ"),
    project(inverter("inverter").replace("NOT Gate", "Missing Gate")),
  );
  await assert.rejects(
    () => command({ op: "observe", ...scope(direct) }),
    /Missing Gate|加载|load|覆盖/,
  );
  await writeFile(
    path.join(state, "library", "leaf.circ"),
    project(
      inverter("inverter")
        .replace("NOT Gate", "Buffer")
        .replace('to="(170,100)"', 'to="(180,100)"'),
    ),
  );
  await evaluate(direct, false);
  const unchangedSimulation = await client.act({ kind: "pause" });
  assert(
    sameRun(unchangedSimulation.run, originalSimulation),
    "External checks replaced the run",
  );
  assert.equal(
    client.bits(directOutput.id),
    "1",
    "A run keeps the library it started with, whatever checks ran since",
  );
  await halt();
  await start(direct);
  assert.equal(
    await settledOutput(),
    "0",
    "A new run must load the changed library",
  );
  await halt();
  await writeFile(
    path.join(state, "library", "leaf.circ"),
    project(inverter("inverter").replace('to="(170,100)"', 'to="(170,110)"')),
  );
  await assert.rejects(
    () => command({ op: "observe", ...scope(direct) }),
    /水平|垂直|斜线/,
  );
  await writeFile(
    path.join(state, "library", "leaf.circ"),
    project(inverter("inverter")),
  );
  await evaluate(direct, true);
  await start(direct);
  assert.equal(
    await settledOutput(),
    "1",
    "Stop/start retained the previous library",
  );
  await halt();
  const originalPath = path.join(state, "direct.circ");
  const originalBytes = await readFile(originalPath);
  await mkdir(path.join(state, "exported", "nested"), { recursive: true });
  const moved = await command({
    op: "save",
    id: direct.id,
    revision: direct.revision,
    path: path.join(state, "exported", "nested", "copy.circ"),
  });
  assert.equal(moved.id, direct.id, "Save As must retain document identity");
  assert.deepEqual(
    await readFile(originalPath),
    originalBytes,
    "Save As changed the original source",
  );
  const movedObserved = await command({ op: "observe", ...scope(moved) });
  assert(
    movedObserved.focus.components.some(
      (c: any) => c.factoryName === "inverter",
    ),
  );
  await render(moved);
  await evaluate(moved, true);

  console.log(
    "Custom appearance, local subcircuit navigation, relative and nested external libraries: passed",
  );

  // The worker applies each new revision to the project it holds. After
  // edits of every kind, including pins of a subcircuit whose instances
  // follow them, it observes exactly what a whole load of the file does.
  const pair = `<circuit name="pair">${pin(100, 100, "a")}<comp lib="1" name="NOT Gate" loc="(200,100)"/>${pin(280, 100, "y", true)}${wire(100, 100, 170, 100)}${wire(200, 100, 280, 100)}</circuit>`;
  let live = await open(
    "revisions.circ",
    project(
      `<circuit name="main">${pin(100, 100, "input")}<comp name="pair" loc="(300,100)"/><comp name="pair" loc="(300,300)"/><comp name="inverter" loc="(300,500)"/><comp lib="1" name="NOT Gate" loc="(500,100)"/>${pin(600, 100, "output", true)}${wire(100, 100, 240, 100)}${wire(300, 100, 470, 100)}${wire(500, 100, 600, 100)}</circuit>` +
        pair +
        inverter("inverter"),
    ),
  );
  const part = (circuit: string, name: string) =>
    live.circuits
      .find((c: any) => c.name === circuit)
      .components.find(
        (c: any) => c.name === name || c.attributes.label === name,
      ).id;
  const observeAll = async () => {
    const result: Record<string, any> = {};
    for (const circuit of ["main", "pair", "inverter"]) {
      const observed = await command({
        op: "observe",
        ...scope(live, circuit),
      });
      // Text is measured once per loaded project, which can widen the
      // bounds other circuits report; the rest must match.
      for (const summary of observed.project.circuits) delete summary.bounds;
      result[circuit] = observed;
    }
    return result;
  };
  const step = async (circuit: string, edit: any) => {
    const { change } = await command({
      op: "edit",
      ...scope(live, circuit),
      edit,
    });
    live = applyDocumentChange(live, change)!;
    await observeAll();
  };
  await observeAll();
  await step("inverter", {
    kind: "attributes",
    id: part("inverter", "input"),
    values: { label: "in" },
  });
  await step("main", {
    kind: "move",
    ids: [part("main", "NOT Gate")],
    delta: { x: 10, y: 0 },
  });
  await step("main", {
    kind: "wire",
    points: [
      { x: 700, y: 200 },
      { x: 760, y: 200 },
    ],
  });
  await step("main", {
    kind: "place",
    name: "NOT Gate",
    library: "1",
    location: { x: 800, y: 300 },
    attributes: { label: "extra" },
  });
  await step("main", { kind: "delete", ids: [part("main", "output")] });
  await step("pair", {
    kind: "place",
    name: "Pin",
    library: "0",
    location: { x: 100, y: 200 },
    attributes: { label: "b" },
  });
  await step("pair", { kind: "delete", ids: [part("pair", "a")] });
  for (const verb of ["undo", "undo", "redo"]) {
    const { change } = await command({
      op: verb,
      id: live.id,
      revision: live.revision,
    });
    live = applyDocumentChange(live, change)!;
  }
  const applied = await observeAll();
  // Three unrelated files take the worker's places; the same revision then loads whole.
  for (let n = 0; n < 3; n++) {
    const other = await open(
      `unrelated-${n}.circ`,
      project(`<circuit name="main">${pin(100, 100, `x${n}`)}</circuit>`),
    );
    await command({ op: "observe", ...scope(other) });
  }
  assert.deepEqual(await observeAll(), applied);
  console.log("Revisions applied in place observe like a whole load: passed");

  const columns = 32,
    rows = 32;
  const branches: string[] = [];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < columns; col++) {
      const x = 100 + col * 300,
        y = 100 + row * 80,
        n = row * columns + col;
      branches.push(
        pin(x, y, `in_${n}`),
        `<comp lib="1" name="NOT Gate" loc="(${x + 100},${y})"/>`,
        pin(x + 180, y, `out_${n}`, true),
        wire(x, y, x + 70, y),
        wire(x + 100, y, x + 180, y),
      );
    }
  const large = await measured("large_open_3072_components_2048_wires", () =>
    open(
      "large.circ",
      project(`<circuit name="main">${branches.join("")}</circuit>`),
    ),
  );
  await measured("large_first_observe", async () => {
    const result = await command({ op: "observe", ...scope(large) });
    console.log(
      "Observation JSON bytes:",
      Buffer.byteLength(JSON.stringify(result)),
    );
    assert.equal(result.focus.components.length, columns * rows * 3);
  });
  for (let i = 0; i < 5; i++)
    await measured("large_warm_observe", () =>
      command({ op: "observe", ...scope(large) }),
    );
  for (let i = 0; i < 5; i++)
    await measured("large_viewport_render_1200x800", () => render(large));
  await measured("large_simulation_start", () => start(large));
  const input = large.circuits[0].components.find(
    (c: any) => c.attributes.label === "in_0",
  );
  for (let i = 0; i < 5; i++)
    await measured("large_input_ack", () =>
      client.send({
        kind: "input",
        componentId: input.id,
        bits: String(i % 2),
      }),
    );
  await halt();
  console.log(
    JSON.stringify(
      {
        environment: {
          platform: platform(),
          arch: arch(),
          cpu: cpus()[0]?.model,
          logicalCpus: cpus().length,
          node: process.version,
        },
        workload: { components: 3072, wires: 2048, canvas: [1200, 800] },
        milliseconds: measurements,
        limits: [
          "Host API and native JVM measured; does not measure webview paint or pointer interaction.",
          "Synthetic combinational grid; not representative of every CPU, memory, oscillating circuit or external jar plugin.",
          "Cold first observation includes bridge compilation when precompiled resources are not selected.",
        ],
      },
      null,
      2,
    ),
  );
} finally {
  await stream?.close();
  if (child && child.exitCode === null) {
    const stopped = once(child, "exit");
    if (process.platform === "win32") {
      const killer = spawn(
        path.join(
          process.env.SystemRoot || "C:\\Windows",
          "System32/taskkill.exe",
        ),
        ["/PID", String(child.pid), "/T", "/F"],
        { stdio: "ignore" },
      );
      const [code] = await once(killer, "exit");
      assert.equal(code, 0, "Windows host process tree did not terminate");
    } else child.kill();
    await Promise.race([stopped, sleep(5000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  if (!process.env.VIBE_KEEP_COMPATIBILITY)
    await rm(state, { recursive: true, force: true });
  else console.log("Synthetic state:", state);
}
