/** Real Rust -> Java document, simulation and folder paths against the native host; no model service. */
import assert from "node:assert/strict";
import { legacySource, verifyLegacyReader } from "./runtime-scenarios.mts";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import {
  cp,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { eventStream } from "./event-stream.mts";
import { verifySimulation } from "./simulation-scenarios.mts";
import { verifyEditing } from "./editing-scenarios.mts";
import { verifyRelocatedExport } from "./export-scenarios.mts";
import { verifyLogic } from "./logic-scenarios.mts";
import { verifySimulationPaint } from "./paint-scenarios.mts";
import { sameRun, simulationClient } from "./simulation-client.mts";
import { agentScript, verifyAgentTurn } from "./agent-scenarios.mts";
import { scriptedProfile, startScriptedModel } from "./scripted-model.mts";
import { documentViews } from "./document-views.mts";
import { verifyAtomicConnect } from "./connect-native-scenarios.mts";
import { verifyToolDiscovery } from "./tool-discovery-scenarios.mts";
import { verifyTraceClocks } from "./trace-scenarios.mts";
const root = path.resolve(import.meta.dirname, "../..");
const state = await mkdtemp(path.join(tmpdir(), "vibe-native-check-"));
// The sidecar reads its model services at start: point them at a scripted model.
const model = await startScriptedModel(agentScript);
await mkdir(path.join(state, "profile"), { recursive: true });
await writeFile(
  path.join(state, "profile", "builtin-provider.json"),
  JSON.stringify(scriptedProfile(model.url)),
);
let child: ChildProcess | undefined,
  url = "",
  logs = "";
let stream: Awaited<ReturnType<typeof eventStream>> | undefined;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function start(resources?: string) {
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
      ...(resources && { VIBE_WORKBENCH_RESOURCES: resources }),
      VIBE_WORKBENCH_STATE: state,
      VIBE_WORKBENCH_PORT: "0",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  url = "";
  logs = "";
  child.stderr!.on("data", (b) => {
    logs += b;
    const match = logs.match(/Rust host: (http:\/\/127\.0\.0\.1:\d+)/);
    if (match) url = match[1];
  });
  for (let n = 0; n < 200 && !url; n++) {
    if (child.exitCode !== null) throw new Error(logs);
    await sleep(25);
  }
  assert(url, logs || "Host did not start");
  stream = await eventStream(url);
  await stream.wait((e) => e.topic === "resync");
}
async function stop() {
  if (!child || child.exitCode !== null) return;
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
        () => reject(new Error("Host did not close live event streams")),
        10000,
      );
      timer.unref();
    }),
  ]);
  await stream?.close();
  child = undefined;
}
/** Edits, undo and redo answer with what they changed; scripts work with whole views. */
const documentOf = documentViews();
/** The host's answer as it is. */
async function post(request: any) {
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
async function command(request: any) {
  return documentOf(await post(request));
}
// Older projects may carry picture metadata on an ordinary two-row matrix.
// Preserve the drawing and both row inputs without substituting a library.
async function verifyPictureMatrix() {
  const xml = `<project source="2.16.2.2.jar" version="1.0">
      <lib name="5" desc="#I/O"/><main name="main"/><circuit name="main">
      <comp lib="5" name="DotMatrix" loc="(150,220)">
        <a name="inputtype" val="row"/><a name="matrixrows" val="2"/><a name="matrixcols" val="4"/>
        <a name="vibePicture" val='{"version":1,"label":"Picture","size":40,"image":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC","x":{"offset":60,"step":-1},"y":{"offset":90,"step":2}}'/>
      </comp></circuit></project>`;
  const { id, revision } = await post({
    op: "import",
    name: "matrix.circ",
    xml,
  });
  const view = await post({ op: "observe", id, revision, circuit: "main" });
  const matrix = view.focus.components[0];
  assert.equal(matrix.factoryClass, "com.cburch.logisim.std.io.DotMatrix");
  assert.deepEqual(
    matrix.ends.map(
      ({
        location,
        width,
      }: {
        location: { x: number; y: number };
        width: number;
      }) => [location.x, location.y, width],
    ),
    [
      [150, 220, 4],
      [150, 230, 4],
    ],
  );
  assert.equal((await post({ op: "source", id, revision })).xml, xml);
  await post({ op: "close", id, revision, discard: true });
}

// A custom runtime can require compilation. Only omit the prebuilt bridge
// in a disposable copy, never move files out of a live installation.
async function verifySourceBridge(resources: string, xml: string) {
  await stop();
  const copy = path.join(state, "source-check");
  const classes = path.join(resources, "native/classes");
  for (const member of ["native", "config", "runtimes/java"]) {
    await cp(path.join(resources, member), path.join(copy, member), {
      recursive: true,
      filter: (source) => source !== classes,
    });
  }
  assert(!existsSync(path.join(copy, "native/classes")));
  const { artifacts } = JSON.parse(
    await readFile(path.join(copy, "config/runtime-lock.json"), "utf8"),
  );
  await start(copy);
  const version = "2.16.2.2.jar";
  const key = "logisim.jar";
  // Exercise the shipped adapter directly, independently of the rebuild below.
  // The queue check is deterministic even on a heavily loaded runner.
  const bin = (name: string) =>
    path.join(
      copy,
      "runtimes/java/bin",
      process.platform === "win32" ? name + ".exe" : name,
    );
  const classpath = [
    path.join(classes, artifacts[key].sha256 + ".jar"),
    path.join(copy, "native", "Logisim-ITA.jar"),
  ].join(path.delimiter);
  const dest = path.join(state, key);
  await mkdir(dest);
  const opts = { cwd: dest, timeout: 30_000, windowsHide: true };
  const bridgeTests = [
    path.join(import.meta.dirname, "ExperimentStateCheck.java"),
    path.resolve(
      import.meta.dirname,
      "../../crates/logisim-runtime/java/tests/MouseSourceTest.java",
    ),
    path.resolve(
      import.meta.dirname,
      "../../crates/logisim-runtime/java/tests/VramReceiverTest.java",
    ),
  ];
  execFileSync(
    bin("javac"),
    ["-encoding", "UTF-8", "-cp", classpath, "-d", dest, ...bridgeTests],
    opts,
  );
  for (const source of bridgeTests) {
    execFileSync(
      bin("java"),
      [
        "-Djava.awt.headless=true",
        "-Duser.home=" + dest,
        "-cp",
        dest + path.delimiter + classpath,
        "com.cburch.logisim.file." + path.basename(source, ".java"),
        version,
      ],
      opts,
    );
  }
  const { id, revision } = await command({
    op: "import",
    name: "check-" + version + ".circ",
    xml: xml.replace(/<project[^>]*?source="[^"]*"/, (tag) =>
      tag.replace(/source="[^"]*"/, 'source="' + version + '"'),
    ),
  });
  const request = {
    op: "simulate",
    id,
    revision,
    circuit: "main",
    vectors: [
      { inputs: { input: 0 }, expected: { output: 1 } },
      { inputs: { input: 1 }, expected: { output: 0 } },
    ],
  };
  for (const engine of ["compatibility", "auto"]) {
    const result = await command({ ...request, engine });
    assert.equal(result.runtime.runtimeJarSha256, artifacts[key].sha256);
    assert.equal(
      result.engine,
      engine === "auto" ? "rust" : "compatibility",
      result.fallbackReason,
    );
    assert.equal(result.passed, 2);
  }
  const builds = await readdir(path.join(state, "java"));
  assert.equal(
    builds.filter((name) =>
      existsSync(path.join(state, "java", name, "complete")),
    ).length,
    1,
  );
  console.log(
    "Verified the bundled bridge and rebuilt classes against the same inverter.",
  );
}
try {
  await start();
  // Picking a file can prepare a worker before we know the document.
  // Abort, reopen and choose immediately. No hint can add a document.
  const beforePicker = (await post({ op: "status" })).documents;
  for (const active of [true, false, true]) {
    assert.equal(await post({ op: "prepareOpen", active }), null);
  }
  assert.deepEqual((await post({ op: "status" })).documents, beforePicker);
  let doc = await command({ op: "new", name: "example.circ" });
  const edit = async (value: any) =>
    (doc = await command({
      op: "edit",
      id: doc.id,
      revision: doc.revision,
      circuit: "main",
      edit: value,
    }));
  await edit({
    kind: "place",
    name: "Pin",
    library: "0",
    location: { x: 100, y: 100 },
    attributes: { label: "input" },
  });
  await edit({
    kind: "place",
    name: "NOT Gate",
    library: "1",
    location: { x: 200, y: 100 },
    attributes: {},
  });
  await edit({
    kind: "place",
    name: "Pin",
    library: "0",
    location: { x: 280, y: 100 },
    attributes: { label: "output", output: "true", facing: "west" },
  });
  await assert.rejects(
    () => command({ op: "source", id: doc.id, revision: "obsolete" }),
    /版本|revision|改变/,
  );
  const matchingSource = await command({
    op: "source",
    id: doc.id,
    revision: doc.revision,
  });
  assert.equal(matchingSource.revision, doc.revision);
  const observed = await command({
    op: "observe",
    id: doc.id,
    revision: doc.revision,
    circuit: "main",
  });
  const gateInput = observed.focus.components
    .find((c: any) => c.factoryName === "NOT Gate")
    .ends.find((p: any) => p.direction === "input").location;
  await edit({ kind: "wire", points: [{ x: 100, y: 100 }, gateInput] });
  await edit({
    kind: "wire",
    points: [
      { x: 200, y: 100 },
      { x: 280, y: 100 },
    ],
  });
  const project = path.join(state, "project");
  await mkdir(project);
  await command({ op: "folderOpen", path: project });
  const source = path.join(project, "example.circ");
  doc = await command({
    op: "save",
    id: doc.id,
    revision: doc.revision,
    path: source,
  });
  const saved = await readFile(source, "utf8");
  const input = doc.circuits[0].components.find(
    (c: any) => c.attributes.label === "input",
  );
  const output = doc.circuits[0].components.find(
    (c: any) => c.attributes.label === "output",
  );
  const props = await command({
    op: "properties",
    id: doc.id,
    revision: doc.revision,
    circuit: "main",
    component: input.id,
  });
  assert(
    props.children.some(
      (n: any) => n.tag === "attribute" && n.attributes.name === "width",
    ),
  );
  const beforeInvalid = doc.revision;
  await assert.rejects(() =>
    edit({ kind: "attributes", id: input.id, values: { width: "0" } }),
  );
  assert.equal(
    (await command({ op: "read", id: doc.id })).revision,
    beforeInvalid,
  );
  const client = simulationClient(command, stream!);
  const run = await client.start(doc, "main");
  await client.act({ kind: "input", componentId: input.id, bits: "1" });
  assert.equal(
    client.bits(output.id),
    "0",
    JSON.stringify(client.mirror().components[output.id]),
  );
  const verify = (vectors: any[]) =>
    command({
      op: "simulate",
      id: doc.id,
      revision: doc.revision,
      circuit: "main",
      vectors,
    });
  const check = await verify([
    { inputs: { input: 0 }, expected: { output: 1 } },
    { inputs: { input: 1 }, expected: { output: 0 } },
    { inputs: { input: 0 }, expected: { output: 0 } },
    { inputs: { input: 1 } },
  ]);
  assert.deepEqual([check.passed, check.failed, check.unchecked], [2, 1, 1]);
  await assert.rejects(() => verify([{ inputs: { input: 2 } }]), /range/);
  await assert.rejects(
    () => verify([{ inputs: { input: 0 }, expected: { typo: 1 } }]),
    /输出引脚/,
  );
  assert.equal(
    (await verify([{ inputs: { input: 1 }, expected: { output: 0 } }])).passed,
    1,
    "Native rejection must not poison the next verification",
  );
  // Checks run in their own process: the run and its input stay.
  const afterChecks = await client.act({ kind: "pause" });
  assert(
    sameRun(afterChecks.run, run),
    "Verification replaced the user live session",
  );
  assert.equal(
    client.bits(output.id),
    "0",
    "Verification modified the user input state",
  );
  assert.equal(await readFile(source, "utf8"), saved);
  assert.equal(
    (await command({ op: "read", id: doc.id })).revision,
    doc.revision,
    "Stimulus changed document",
  );
  await edit({
    kind: "wire",
    points: [
      { x: 30, y: 200 },
      { x: 80, y: 200 },
    ],
  });
  const automaticallySaved = await readFile(source, "utf8");
  assert.notEqual(
    automaticallySaved,
    saved,
    "Folder edits must reach the source",
  );
  const restoredRevision = doc.revision,
    id = doc.id;
  await stop();
  await start();
  doc = await command({ op: "read", id });
  assert.equal(doc.revision, restoredRevision);
  assert.equal(doc.dirty, false);
  assert.equal(doc.canUndo, true);
  assert.equal(
    await readFile(source, "utf8"),
    automaticallySaved,
    "Recovery changed the source",
  );
  // Save As must not alias the old path to the open copy, including after restart.
  const copyPath = path.join(state, "copy.circ");
  const copied = await command({
    op: "save",
    id,
    revision: doc.revision,
    path: copyPath,
  });
  const reopened = await command({ op: "open", path: source });
  assert.notEqual(reopened.id, id);
  // Rust returns a canonical, namespaced Windows path while TEMP may use an
  // 8.3 alias. Resolve both existing files before comparing their identity.
  assert.equal(
    path.toNamespacedPath(
      realpathSync.native((await command({ op: "read", id })).path),
    ),
    path.toNamespacedPath(realpathSync.native(copyPath)),
  );
  // A clean document follows its file: the next request reads the change in
  // place, with the content it was showing left in undo history.
  await writeFile(copyPath, saved);
  const reloaded = await command({ op: "read", id });
  assert.notEqual(reloaded.revision, copied.revision);
  assert.equal(reloaded.dirty, false);
  assert.equal(reloaded.id, id);
  assert.equal(
    await readFile(copyPath, "utf8"),
    saved,
    "The document was not read from its file",
  );
  assert(
    (await command({ op: "historyList", id })).entries.some(
      (e: any) => e.title === "读取磁盘版本",
    ),
    "The reload is not in the document history",
  );
  const undoReload = await command({
    op: "undo",
    id,
    revision: reloaded.revision,
  });
  assert.equal(undoReload.revision, copied.revision);
  assert.equal(undoReload.dirty, true);
  await assert.rejects(() =>
    command({ op: "close", id, revision: reloaded.revision, discard: true }),
  );
  const closing = simulationClient(command, stream!);
  await closing.start(undoReload, "main");
  await command({
    op: "close",
    id,
    revision: undoReload.revision,
    discard: true,
  });
  assert.equal(
    (await closing.ended())?.reasonCode,
    "document-closed",
    "Closing a document ends its run",
  );
  assert.equal(
    (await command({ op: "read", id: reopened.id })).revision,
    reopened.revision,
  );
  await stop();
  await start();
  assert.equal((await command({ op: "open", path: copyPath })).id, id);
  await verifySimulationPaint(command, stream!, url);
  await verifyEditing(command, stream!);
  {
    // The connection panel reads the nets of the selection with observe's
    // IDs; an edit answers with the width conflicts of the page it changed.
    const connected = await command({
      op: "import",
      name: "connections.circ",
      xml: '<?xml version="1.0"?><project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/><main name="main"/><options/><mappings/><toolbar/><circuit name="main"><comp lib="0" name="Pin" loc="(100,100)"/><comp lib="1" name="NOT Gate" loc="(200,100)"/><comp lib="0" name="Pin" loc="(300,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp><wire from="(100,100)" to="(170,100)"/><wire from="(200,100)" to="(300,100)"/></circuit></project>',
    });
    const scope = {
      id: connected.id,
      revision: connected.revision,
      circuit: "main",
    };
    const at = (x: number) =>
      connected.circuits[0].components.find((c: any) => c.location.x === x);
    const { focus } = await command({
      op: "connections",
      ...scope,
      components: [at(200).id],
      wires: [],
    });
    const observed = (await command({ op: "observe", ...scope })).focus;
    const nativeAt = (x: number) =>
      observed.components.find((c: any) => c.location.x === x).componentId;
    assert.deepEqual(
      focus.components.map((c: any) => [c.componentId, c.partial ?? false]),
      [
        [nativeAt(100), true],
        [nativeAt(200), false],
        [nativeAt(300), true],
      ],
    );
    const nets = new Set(focus.bitNets.map((n: any) => n.netId));
    assert.equal(nets.size, 2);
    assert.deepEqual(
      focus.bitNets,
      observed.bitNets
        .filter((n: any) => nets.has(n.netId))
        .map((n: any) => ({
          netId: n.netId,
          contacts: n.contacts.map((c: any) => ({
            componentId: c.componentId,
            endIndex: c.endIndex,
            bit: c.bit,
          })),
        })),
    );
    assert.deepEqual(
      focus.wires.map((w: any) => w.wireId),
      observed.wires.map((w: any) => w.wireId),
    );
    const widened = await post({
      op: "edit",
      ...scope,
      edit: { kind: "attributes", id: at(300).id, values: { width: "8" } },
    });
    assert(
      widened.change.widthErrors.main.length > 0,
      "Width conflict missing",
    );
    const undone = await post({
      op: "undo",
      id: connected.id,
      revision: widened.change.revision,
    });
    assert.deepEqual(undone.change.widthErrors, { main: [] });
  }
  await verifyPictureMatrix();
  const legacyPath = path.join(state, "legacy-2.15.circ");
  await writeFile(legacyPath, legacySource);
  const legacy = await command({ op: "open", path: legacyPath });
  await verifyLegacyReader(command, legacy);
  assert.equal(await readFile(legacyPath, "utf8"), legacySource);
  if (process.env.VIBE_WORKBENCH_RESOURCES)
    assert(
      ![state, path.join(state, "verification")].some((dir) =>
        existsSync(path.join(dir, "java")),
      ),
      "The product compiled the bridge instead of using its precompiled classes",
    );
  const retained = await verifySimulation(command, stream!, state);
  await stop();
  await start();
  assert(
    (await command({ op: "observationList", id: retained.documentId })).some(
      (r: any) => r.id === retained.recordId,
    ),
    "Observation did not survive restart",
  );
  await verifyAgentTurn(command, stream!, state);
  await verifyAtomicConnect(post);
  await verifyToolDiscovery(post);
  await verifyTraceClocks(post);
  await verifyLogic(post);
  await verifyRelocatedExport(
    post,
    async () => {
      await stop();
      await start();
    },
    path.join(state, "relocated"),
  );
  if (process.env.VIBE_VERIFY_CWD && process.env.VIBE_WORKBENCH_RESOURCES)
    await verifySourceBridge(process.env.VIBE_WORKBENCH_RESOURCES, saved);
  console.log(
    "Verified: native placement and property rejection; NOT simulation; isolated vector comparisons and tick traces; transient stimuli; recovery and undo; folder auto-save and external explicit save; Save As identity; external reload and undo; guarded close and simulation cleanup; a scripted AI turn's edit, folder checkpoint and undo; a turn that rewrites the open file reads it again.",
  );
} finally {
  await stop();
  await model.close();
  await rm(state, { recursive: true, force: true });
}
