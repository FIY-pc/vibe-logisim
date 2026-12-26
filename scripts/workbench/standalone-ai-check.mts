/** A real host + sidecar + native circuit; only the model is scripted. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { startScriptedModel, scriptedProfile } from "./scripted-model.mts";
import { ToolContext } from "../../packages/agent-runtime/src/tools/context.mts";
import { fileTools } from "../../packages/agent-runtime/src/tools/files.mts";
import { ConversationStore } from "../../packages/agent-runtime/src/conversations/store.mts";

const root = path.resolve(import.meta.dirname, "../..");
const directory = await mkdtemp(path.join(tmpdir(), "vibe-standalone-"));
const state = path.join(directory, "state");
let modelFailure: unknown;
let checkId = "";
let compactNext = false;
const model = await startScriptedModel(({ question, calls, request }) => {
  try {
    if (!request.tools) {
      assert(checkId && JSON.stringify(request.messages).includes(checkId));
      return { text: "The Copy output was checked." };
    }
    const tools = request.tools.map((t: any) => t.function.name);
    assert(tools.includes("place_component"));
    assert(tools.includes("synthesize_logic"));
    const trace = (args: Record<string, unknown>) => ({
      tool: { name: "trace_circuit", args },
    });
    if (question === "check output") {
      if (!calls.length)
        return trace({
          ticks: 1,
          inputs: { A: 1, B: 0 },
          outputPins: ["Copy"],
          expected: [{ tick: 1, values: { Copy: 1 } }],
        });
      assert.equal(calls[0].result.checks.status, "passed");
      checkId = calls[0].result.checks.id;
      assert(checkId);
      return { text: "Checked Copy." };
    }
    assert(
      !question.startsWith("<context-checkpoint>"),
      "Lost the unanswered request on retry",
    );
    const repeat = question === "repeat check";
    if (repeat || question === "follow up") {
      if (compactNext) {
        compactNext = false;
        return { error: "maximum context length exceeded" };
      }
      if (!calls.length) {
        const visible = JSON.stringify(request.messages);
        assert(visible.includes("<context-checkpoint>"));
        if (repeat) assert(!visible.includes(checkId));
        return trace({ listChecks: true });
      }
      const previous = calls[0].result.previousChecks;
      if (question === "follow up") {
        assert(previous.some((check: any) => check.id === checkId));
        return { text: "Previous check retained." };
      }
      assert.equal(previous.length, 1);
      assert.equal(previous[0].id, checkId);
      if (calls.length === 1) return trace({ recheck: previous[0].id });
      assert.equal(calls[1].result.checks.comparison.retained, 1);
      return { text: "Copy still matches." };
    }
    if (question === "optional") {
      if (!calls.length)
        return {
          tool: { name: "define_circuit", args: { addLibrary: "TTL" } },
        };
      assert.equal(calls[0].error, null, JSON.stringify(calls[0].error));
      assert.equal(calls[0].result.addedLibrary.descriptor, "#TTL");
      assert.match(calls[0].result.warnings.join(" "), /7402.*2\.15.*2\.16/);
      assert.equal(calls[0].result.dirty, true);
      return { text: "已添加 TTL 元件库。" };
    }
    if (question === "combinational") {
      const step = (action: string, fields = {}) => ({
        tool: { name: "synthesize_logic", args: { action, ...fields } },
      });
      const previous = calls.at(-1);
      if (!previous) return step("read");
      assert.equal(previous.error, null, JSON.stringify(previous.error));
      const { result } = previous;
      switch (calls.length) {
        case 1:
          assert.deepEqual(result.connected, ["Copy"]);
          assert.deepEqual(result.outputs, ["Sum", "Carry"]);
          return step("preview", {
            inputs: ["A", "B"],
            twoInputOnly: true,
            nandOnly: true,
            outputs: [
              { name: "Sum", expression: "A ^ B" },
              { name: "Carry", column: "x001" },
            ],
          });
        case 2:
          assert.equal(result.revision, calls[0].result.revision);
          assert.equal(result.autoSave, false);
          assert.equal(result.check.rows, 4);
          assert.deepEqual(result.check.unconstrained, { Carry: 1 });
          assert.equal(result.nandOnly, true);
          assert.equal(result.twoInputOnly, true);
          assert.deepEqual(result.check.preserved, ["Copy"]);
          assert.deepEqual(
            result.functions.map((f: any) => f.column),
            ["0110", "0001"],
          );
          assert(previous.image);
          assert(result.previewId);
          assert.deepEqual(result.sharedOutputs, []);
          assert.equal(result.added.gates, 6);
          return step("preview", {
            inputs: ["A", "B"],
            twoInputOnly: true,
            nandOnly: true,
            outputs: [
              { name: "Sum", expression: "A ^ B" },
              { name: "Carry", expression: "A & !Sum" },
            ],
          });
        case 3:
          assert.equal(result.revision, calls[0].result.revision);
          assert.deepEqual(result.sharedOutputs, ["Sum"]);
          assert.deepEqual(result.check.unconstrained, {});
          assert.equal(result.added.gates, 7);
          assert.deepEqual(result.check.preserved, ["Copy"]);
          assert.deepEqual(
            result.functions.map((f: any) => f.column),
            ["0110", "0001"],
          );
          assert(previous.image);
          assert.notEqual(result.previewId, calls[1].result.previewId);
          return step("apply", { previewId: result.previewId });
        case 4:
          assert.equal(result.dirty, true);
          assert.notEqual(result.revision, calls[0].result.revision);
          assert(result.ids.components.length && result.ids.wires.length);
          return step("compare", {
            inputs: ["A", "B"],
            outputs: [
              { name: "Sum", expression: "A | B" },
              { name: "Carry", column: "x001" },
            ],
          });
        case 5:
          assert.equal(result.revision, calls[3].result.revision);
          assert.equal(result.failedRows, 1);
          assert.deepEqual(result.unconstrained, { Carry: 1 });
          assert.deepEqual(result.outputs, [
            { name: "Sum", checked: 4, mismatches: 1 },
            { name: "Carry", checked: 3, mismatches: 0 },
          ]);
          assert.deepEqual(result.examples, [
            {
              inputs: { A: 1, B: 1 },
              selected: { A: 1, B: 1 },
              outputs: [{ name: "Sum", expected: "1", actual: "0" }],
            },
          ]);
          assert.equal(result.previewId, undefined);
          return { text: "已生成两个输出，并识别出另一份规格的反例。" };
        default:
          throw new Error("Unexpected synthesis step");
      }
    }
    for (const name of [
      "write_file",
      "exec_command",
      "create_circuit",
      "open_circuit",
      "list_files",
    ])
      assert(!tools.includes(name), name + " should require a project");
    assert(request.messages[0].content.includes("standalone circuit"));
    if (!calls.length)
      return {
        tool: {
          name: "place_component",
          args: {
            components: [
              {
                factory: "Pin",
                location: { x: question === "second" ? 200 : 100, y: 100 },
                attributes: { label: question },
              },
            ],
          },
        },
      };
    assert.equal(calls[0].error, null, JSON.stringify(calls[0].error));
    return { text: "已在当前电路添加输入引脚。" };
  } catch (error) {
    modelFailure = error;
    return { text: "Fixture assertion failed" };
  }
});
await mkdir(path.join(state, "profile"), { recursive: true });
await writeFile(
  path.join(state, "profile/builtin-provider.json"),
  JSON.stringify(scriptedProfile(model.url)),
);
let child: ChildProcess,
  url = "",
  logs = "";
async function start() {
  url = "";
  logs = "";
  child = spawn(
    path.join(
      root,
      "target/debug",
      "vibe-workbench-host" + (process.platform === "win32" ? ".exe" : ""),
    ),
    [],
    {
      cwd: root,
      env: {
        ...process.env,
        VIBE_LOGISIM_NO_UPDATE_CHECK: "1",
        VIBE_WORKBENCH_STATE: state,
        VIBE_WORKBENCH_RESOURCES: process.env.VIBE_WORKBENCH_RESOURCES || root,
        VIBE_LOGISIM_AGENT_ROOT: root,
        VIBE_LOGISIM_NODE: process.execPath,
        VIBE_WORKBENCH_PORT: "0",
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  child.stderr!.on("data", (chunk) => {
    logs += chunk;
    url = logs.match(/Rust host: (http:\/\/127\.0\.0\.1:\d+)/)?.[1] || "";
  });
  for (let i = 0; i < 200 && !url; i++) {
    if (child.exitCode !== null) throw new Error(logs);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert(url, logs);
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await once(child, "exit");
}
async function command(request: any): Promise<any> {
  const response = await fetch(url + "/api/command", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.json();
  if (body.error)
    throw Object.assign(new Error(body.error.message), body.error);
  return body.result;
}
const agent = (method: string, args: any = {}) =>
  command({ op: "agent", method, args });
async function ask(
  documentId: string,
  question: string,
  references: string[] = [],
  followUpMessageId?: string,
) {
  const started = await agent("ask", {
    documentId,
    circuit: "main",
    question,
    references,
    followUpMessageId,
  });
  for (let i = 0; i < 300; i++) {
    const history = await agent("history");
    const turn = history.messages.find(
      (m: any) => m.id === started.turnId && m.type === "turn",
    );
    if (turn && turn.status !== "running") {
      assert.equal(turn.status, "completed", turn.error);
      if (modelFailure) throw modelFailure;
      return history;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Standalone AI turn timed out: " + logs);
}
try {
  const aliases = new ConversationStore(path.join(directory, "aliases.json"));
  const draftScope = aliases.documentKey({ id: "draft", path: null });
  const aliasPath = path.join(directory, "saved.circ");
  assert.equal(
    aliases.documentKey({ id: "draft", path: aliasPath }),
    draftScope,
  );
  assert.equal(
    new ConversationStore(aliases.file).documentKey({
      id: "reopened",
      path: aliasPath,
    }),
    draftScope,
  );
  await start();
  let doc = await command({ op: "new", name: "单独电路.circ" });
  await agent("bind", { documentId: doc.id });
  const original = await agent("history");
  assert(original.workspaceKey.startsWith("document:"));
  const refs = await agent("stageReferences", {
    documentId: doc.id,
    references: [
      {
        kind: "material",
        path: "notes.txt",
        label: "设计要求",
        text: "添加一个输入引脚。",
      },
    ],
  });
  await ask(doc.id, "first", [refs[0].id]);
  doc = await command({ op: "read", id: doc.id });
  assert.equal(doc.path, null);
  assert.equal(doc.dirty, true);
  assert.equal(doc.circuits[0].components.length, 1);
  assert.equal((await command({ op: "status" })).folder, null);
  const file = path.join(directory, "单独电路.circ");
  doc = await command({
    op: "save",
    id: doc.id,
    revision: doc.revision,
    path: file,
  });
  await agent("bind", { documentId: doc.id });
  assert.equal((await agent("history")).workspaceKey, original.workspaceKey);
  const saved = await readFile(file, "utf8");
  await ask(doc.id, "second");
  doc = await command({ op: "read", id: doc.id });
  assert.equal(doc.circuits[0].components.length, 2);
  assert.equal(doc.dirty, true);
  assert.equal(
    await readFile(file, "utf8"),
    saved,
    "standalone edits wait for user save",
  );
  await command({ op: "undo", id: doc.id, revision: doc.revision });
  doc = await command({ op: "read", id: doc.id });
  assert.equal(doc.circuits[0].components.length, 1);
  const second = await command({ op: "new", name: "另一电路.circ" });
  await agent("bind", { documentId: second.id });
  const separate = await agent("history");
  assert.notEqual(separate.workspaceKey, original.workspaceKey);
  assert.equal(separate.messages.length, 0);
  await assert.rejects(agent("readReferences", { ids: [refs[0].id] }));
  await assert.rejects(
    agent("ask", { documentId: doc.id, question: "stale", references: [] }),
    /电路已切换/,
  );
  await agent("bind", { documentId: doc.id });
  assert.equal(
    (await agent("readReferences", { ids: [refs[0].id] }))[0].text,
    "添加一个输入引脚。",
  );
  await command({
    op: "close",
    id: doc.id,
    revision: doc.revision,
    discard: true,
  });
  // Never fall through to another open document when the bound one is closed.
  const context = new ToolContext({
    host: { call: command },
    folder: null,
    userDocumentId: doc.id,
    userCircuit: "main",
    emit: () => {},
    assertCurrent: () => {},
  });
  await assert.rejects(context.resolveDocument());
  const reopened = await command({ op: "open", path: file });
  await agent("bind", { documentId: reopened.id });
  assert.equal(
    (await agent("history")).conversationId,
    original.conversationId,
  );
  await stop();
  await start();
  const restored =
    (await command({ op: "status" })).documents.find(
      (d: any) => d.path === file,
    ) || (await command({ op: "open", path: file }));
  await agent("bind", { documentId: restored.id });
  const history = await agent("history");
  assert.equal(history.conversationId, original.conversationId);
  assert.equal(
    history.messages.filter((m: any) => m.type === "user").length,
    2,
  );
  // Nonstandard library ids and a crossing with a split on only one axis.
  const pin = (name: string, x: number, y: number, output = false) =>
    `<comp name="Pin" lib="5" loc="(${x},${y})"><a name="label" val="${name}"/>${output ? '<a name="output" val="true"/><a name="facing" val="west"/>' : ""}</comp>`;
  const logic = path.join(directory, "logic.circ");
  const before = `<project source="2.7.1" version="1.0">
  <lib name="5" desc="#Wiring"/><lib name="2" desc="#Gates"/>
  <main name="main"/><options/><mappings/><toolbar/><circuit name="main">
  ${pin("A", 100, 200)}${pin("B", 200, 100)}${pin("Copy", 300, 200, true)}
  ${pin("Sum", 600, 150, true)}${pin("Carry", 600, 280, true)}
  <wire from="(100,200)" to="(200,200)"/><wire from="(200,200)" to="(300,200)"/>
  <wire from="(200,100)" to="(200,300)"/></circuit></project>`;
  await writeFile(logic, before);
  const src = await command({ op: "open", path: logic });
  await agent("bind", { documentId: src.id });
  const receipt = await ask(src.id, "check output");
  const initial = receipt.messages.find((m: any) => m.type === "user");
  assert(initial);
  await agent("bind", { documentId: second.id });
  await agent("bind", { documentId: src.id });
  compactNext = true;
  await ask(src.id, "repeat check");
  assert(!compactNext);
  await ask(src.id, "follow up", [], initial.id);
  console.log("PASS: restored trace checks survive a summary and follow-up.");
  await ask(src.id, "combinational");
  const done = await command({ op: "read", id: src.id });
  assert(done.dirty);
  assert.equal(await readFile(logic, "utf8"), before);
  assert.notEqual(done.revision, src.revision);
  const gates = done.circuits[0].components.filter((c: any) =>
    c.name.endsWith(" Gate"),
  );
  assert.equal(gates.length, 7);
  assert(
    gates.every(
      (g: any) => g.name === "NAND Gate" && g.attributes.inputs === "2",
    ),
  );
  const undo = await command({
    op: "undo",
    id: src.id,
    revision: done.revision,
  });
  assert.equal(undo.revision, src.revision);
  await ask(src.id, "optional");
  const added = await command({ op: "read", id: src.id });
  assert.equal(added.libraries.at(-1).descriptor, "#TTL");
  assert.equal(await readFile(logic, "utf8"), before);
  const rollback = await command({
    op: "undo",
    id: src.id,
    revision: added.revision,
  });
  assert.equal(rollback.revision, src.revision);
  console.log(
    "PASS: scripted addLibrary with nonstandard library ids and exact undo.",
  );
  console.log(
    "PASS: scripted synthesis read, preview image, checked outputs, apply, compare with a counterexample and one-step undo.",
  );
  const read = fileTools({
    root: null,
    vision: false,
    assertCurrent: () => {},
  });
  assert.deepEqual(
    read.map((tool) => tool.name),
    ["read_file"],
  );
  const result = await read[0].execute("read", { path: "index.md" });
  assert(!JSON.stringify(result).includes('"error"'));
  await assert.rejects(read[0].execute("read", { path: file }), /路径不在/);
  console.log(
    "PASS: unsaved and standalone AI editing, references, deferred save, undo, isolated scopes, Save As/reopen/restart history and closed-document guard.",
  );
} finally {
  await stop();
  await model.close();
  await rm(directory, { recursive: true, force: true });
}
