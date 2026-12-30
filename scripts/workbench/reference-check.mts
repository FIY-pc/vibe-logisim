import assert from "node:assert/strict";
import { createCanvas } from "@napi-rs/canvas";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { ServiceStore } from "../../packages/agent-runtime/src/models/services.mts";
import { startScriptedModel } from "./scripted-model.mts";
import {
  storeReference,
  readReferences,
} from "../../packages/agent-runtime/src/conversations/references.mts";
const state = await mkdtemp(path.join(tmpdir(), "vibe-reference-"));
try {
  const observation = {
    id: "record",
    title: "before edge",
    revision: "revision-1",
    rootCircuit: "main",
    circuit: "child",
    instancePath: ["instance-1"],
    signals: [{ key: "q:0", label: "Q", bits: "0011" }],
    frame: {
      circuit: "child",
      instancePath: ["instance-1"],
      clock: { enabled: false, frequency: 4 },
      children: [],
    },
  };
  const render = "data:image/png;base64,iVBORw0KGgo=";
  // One kept frame: the detail carries the state, the image op its picture.
  const host = async (request: any) =>
    request.op === "observationGet"
      ? observation
      : request.op === "observationImage"
        ? render
        : [observation];
  const ref = await storeReference(
    state,
    "folder",
    "document",
    { kind: "observation", documentId: "document", recordId: "record" },
    host,
  );
  observation.title = "renamed";
  observation.signals[0].bits = "1100";
  const [frozen] = await readReferences(state, "folder", [ref.id]);
  assert.equal(frozen.label, "before edge");
  assert(frozen.text.includes("0011"));
  assert(frozen.text.includes("instance-1"));
  assert(frozen.text.includes('"frequency":4'));
  assert.equal(frozen.image, render);
  await assert.rejects(readReferences(state, "other-folder", [ref.id]));
  await assert.rejects(readReferences(state, "folder", ["../../escape"]));
  await assert.rejects(
    storeReference(
      state,
      "folder",
      "other-document",
      { kind: "observation", documentId: "document", recordId: "record" },
      host,
    ),
    /另一/,
  );
  await assert.rejects(
    storeReference(
      state,
      "folder",
      "document",
      {
        kind: "material",
        label: "image",
        path: "x",
        image: "https://example.invalid/image",
      },
      host,
    ),
    /图片/,
  );
  const excerpt = await storeReference(
    state,
    "folder",
    "document",
    {
      kind: "material",
      label: "notes",
      path: "notes.txt",
      text: "a".repeat(24001),
      textSelection: true,
      folderId: "folder",
      pathVersion: 7,
    },
    host,
  );
  assert.equal(excerpt.truncated, true);
  assert.equal(excerpt.textSelection, true);
  assert.equal(excerpt.folderId, "folder");
  assert.equal(excerpt.pathVersion, 7);
  assert.equal(
    (await readReferences(state, "folder", [excerpt.id]))[0].text.length,
    24000,
  );
  const imageInput = {
    kind: "material" as const,
    label: "image.png",
    path: "image.png",
    image: "data:image/png;base64," + "A".repeat(12_000_000),
  };
  await assert.rejects(
    storeReference(state, "folder", "document", imageInput, host),
    /图片无法引用/,
  );
  imageInput.image = "data:image/png;base64," + "A".repeat(8_000_000);
  const images = [];
  for (let i = 0; i < 3; i++)
    images.push(
      await storeReference(state, "folder", "document", imageInput, host),
    );
  await assert.rejects(
    readReferences(
      state,
      "folder",
      images.map((item) => item.id),
    ),
    /引用图片合计过大/,
  );
  await verifyWorkerReferences(path.join(state, "worker"));
  console.log(
    "References retain immutable evidence, workspace scope, image size budgets and text truncation.",
  );
} finally {
  await rm(state, { recursive: true, force: true });
}

/** Exercise the real JSONL worker and SDK against a local scripted endpoint. */
async function verifyWorkerReferences(directory: string) {
  const model = await startScriptedModel(() => ({
    text: "References received.",
  }));
  const service = new ServiceStore(path.join(directory, "profile")).save({
    name: "Local fixture",
    baseUrl: model.url,
    apiKey: "fixture-only",
    model: "fixture/tool-model",
    api: "openai-completions",
    contextWindow: 64000,
    effort: "none",
    vision: true,
  });
  const worker = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL("../../packages/agent-runtime/src/worker.mts", import.meta.url),
      ),
      directory,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const ready = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<any>();
  const pending = new Map<
    string,
    ReturnType<typeof Promise.withResolvers<any>>
  >();
  let sequence = 0,
    stderr = "";
  worker.stderr.on("data", (data) => {
    stderr += data;
  });
  const send = (message: unknown) =>
    worker.stdin.write(JSON.stringify(message) + "\n");
  const call = (method: string, args: unknown = {}) => {
    const id = String(++sequence),
      response = Promise.withResolvers<any>();
    pending.set(id, response);
    send({ id, method, args });
    return response.promise;
  };
  const lines = createInterface({ input: worker.stdout });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.kind === "ready") ready.resolve();
    if (message.kind === "result") {
      const response = pending.get(message.id)!;
      pending.delete(message.id);
      if (message.error) response.reject(new Error(message.error));
      else response.resolve(message.result);
    }
    if (message.kind === "event" && message.event.type === "turn-completed")
      ended.resolve(message.event);
    if (message.kind === "host") {
      const op = message.request.op;
      send({
        kind: "hostResult",
        id: message.id,
        ...(op === "status"
          ? {
              result: {
                folder: { id: "fixture", path: directory, name: "Fixture" },
                documents: [],
              },
            }
          : op === "folderCheckpoint"
            ? { result: { change: null } }
            : {
                error: { message: `Unexpected fixture host operation: ${op}` },
              }),
      });
    }
  });
  // Fail promptly if the sidecar exits instead of leaving a request pending.
  worker.on("exit", (code) => {
    const error = new Error(`Reference worker exited (${code}): ${stderr}`);
    ready.reject(error);
    for (const response of pending.values()) response.reject(error);
    ended.reject(error);
  });
  void ended.promise.catch(() => {});
  try {
    await ready.promise;
    await call("bind", { documentId: "document" });
    const canvas = createCanvas(2, 2);
    canvas.getContext("2d").fillRect(0, 0, 2, 2);
    const images = [
      canvas.toDataURL("image/png"),
      canvas.toDataURL("image/jpeg"),
      canvas.toDataURL("image/webp"),
    ];
    // Existing page captures retain their text, image and path independently
    // of the source formats currently supported by the project reader.
    const inputs = Array.from({ length: 12 }, (_, i) => ({
      kind: "material",
      path: i % 2 ? "slides.PPTX" : "notes.pdf",
      label: i % 2 ? "slides.PPTX" : "notes.pdf",
      page: i + 1,
      text: `Reference evidence ${i + 1}`,
      image: images[i % images.length],
    }));
    const projectFile = {
      kind: "material",
      folderId: "fixture",
      path: "资料/deck.pptx",
      label: "deck.pptx · 路径",
      text: "资料/deck.pptx",
    };
    const all = [...inputs, projectFile];
    const staged = await call("stageReferences", {
      documentId: "document",
      references: all,
    });
    assert.equal(staged.length, all.length);
    const ids = staged.map((item: any) => item.id);
    const resolved = await call("readReferences", { ids });
    assert.deepEqual(
      resolved.map((item: any) => item.text),
      all.map((item) => item.text),
    );
    await call("ask", {
      question: "",
      documentId: "document",
      references: ids,
    });
    const result = await ended.promise;
    assert.equal(result.status, "completed", result.error);
    assert.equal(model.requests.length, 1);
    const content = model.requests[0].messages.findLast(
      (message: any) => message.role === "user",
    ).content;
    assert.equal(
      content.filter((part: any) => part.type === "image_url").length,
      12,
    );
    assert.deepEqual(
      content
        .filter((part: any) => part.type === "image_url")
        .map((part: any) => part.image_url.url),
      inputs.map((input) => input.image),
      "PNG, JPEG and WebP must reach the model with the original MIME and bytes",
    );
    const text = content.find((part: any) => part.type === "text").text;
    const context = JSON.parse(
      text.split("<workspace_context>\n")[1].split("\n</workspace_context>")[0],
    );
    assert.deepEqual(
      context.references.map((item: any) => item.id),
      ids,
    );
    assert.deepEqual(
      context.references.map((item: any) => item.text),
      all.map((item) => item.text),
    );
    assert.deepEqual(
      context.references.map((item: any) => [item.path, item.page]),
      all.map((item) => [item.path, "page" in item ? item.page : undefined]),
    );
    assert.deepEqual(
      content
        .filter((part: any) => part.type === "image_url")
        .map((part: any) => part.image_url.url),
      inputs.map((item) => item.image),
    );
    const last = context.references.at(-1);
    assert.equal(last.folderId, "fixture");
    assert.equal(last.text, projectFile.path);
    assert.equal(last.hasImage, false);
    assert.equal(last.revision, undefined);
    const history = await call("history");
    assert.equal(
      history.messages.find((message: any) => message.type === "user").context
        .references.length,
      all.length,
    );
    const summaries = await call("conversations");
    assert(summaries.conversations[0].title.startsWith(inputs[0].label));
    assert(
      summaries.conversations[0].preview.startsWith(inputs[0].label),
      "Attachment-only conversations remain recognizable and searchable",
    );
    await call("configure", { ...service, vision: false });
    await assert.rejects(
      call("ask", { question: "", documentId: "document", references: ids }),
      /未启用图片输入/,
    );
    assert.equal(
      model.requests.length,
      1,
      "Unsupported image input is rejected before a model request",
    );
    console.log(
      "PASS: PNG/JPEG/WebP references reach the SDK and saved turn through the real sidecar; vision-disabled services reject before sending (local fixture only)",
    );
  } finally {
    const exited = once(worker, "exit");
    worker.stdin.end();
    if (worker.exitCode === null) await exited;
    lines.close();
    await model.close();
  }
}
