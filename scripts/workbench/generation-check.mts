/** Inspect requests produced by the real SDK without contacting a model service. */
import assert from "node:assert/strict";
import {
  TurnRunner,
  type AskRequest,
} from "../../packages/agent-runtime/src/turn/runner.mts";
import { closeNetwork } from "../../packages/agent-runtime/src/network/fetch.mts";
import { startScriptedModel } from "./scripted-model.mts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  ModelCatalog,
  URL as feed,
  VERSION,
} from "../../packages/agent-runtime/src/models/catalog.mts";
import direct from "../../packages/agent-runtime/src/models/catalog.direct.json" with { type: "json" };
import { tmpdir } from "node:os";
import path from "node:path";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import {
  ServiceStore,
  modelFor,
  transport,
} from "../../packages/agent-runtime/src/models/services.mts";
import {
  estimateInput,
  generationPayload,
  outputLimit,
} from "../../packages/agent-runtime/src/models/generation.mts";
import {
  resolveParameters,
  overridesFor,
} from "../../packages/agent-runtime/src/models/parameters.mts";
import { selectionFor } from "../../packages/agent-runtime/src/models/selection.mts";
import { validate } from "../../packages/agent-runtime/src/models/validate.mts";
import type { ServiceConfig } from "../../packages/agent-runtime/src/models/types.mts";

const base: ServiceConfig = {
  id: "local",
  name: "Local model",
  api: "openai-responses",
  baseUrl: "https://model.example/v1",
  apiKey: "local-test-key",
  model: "fixture-model",
  contextWindow: 1000000,
  effort: "none",
  vision: false,
};
const context = normalizeContext({
  messages: [
    { role: "user", content: "Continue working.", timestamp: Date.now() },
  ],
});
async function capture(config: ServiceConfig, metadata: any = null) {
  let body: any;
  const api = await transport(config.api);
  const stream = await api.streamSimple(modelFor(config, metadata), context, {
    apiKey: config.apiKey,
    onPayload: generationPayload(config, metadata, {
      inputTokens: estimateInput(context.messages),
    }),
    maxRetries: 0,
    fetch: (async (_input, init) => {
      body = JSON.parse(String(init?.body));
      // Authentication and request construction have run; no network is used.
      return new Response(JSON.stringify({ error: { message: "captured" } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  });
  const response = await stream.result();
  assert.equal(response.stopReason, "error");
  assert.ok(body, "the SDK must reach the supplied transport");
  return body;
}
const cap = (body: any) =>
  body.max_output_tokens ?? body.max_completion_tokens ?? body.max_tokens;
for (const api of [
  "openai-responses",
  "openai-completions",
  "anthropic-messages",
]) {
  const config = { ...base, api };
  for (const maxOutput of [undefined, 1024, 32768, 131072]) {
    const body = await capture(config, maxOutput ? { maxOutput } : null);
    assert.equal(
      cap(body),
      api === "anthropic-messages"
        ? Math.min(8192, maxOutput ?? Infinity)
        : undefined,
      "metadata limits never become requested output sizes",
    );
  }
  for (const maxOutput of [4096, 65536]) {
    const custom = await capture(
      { ...config, maxOutput },
      { maxOutput: 32768 },
    );
    assert.equal(cap(custom), Math.min(maxOutput, 32768));
  }
  const limits = { contextWindow: 64000, maxInput: 60000, maxOutput: 12000 };
  const manual = { ...config, maxOutput: 16000 };
  assert.equal(outputLimit(manual, limits, { inputTokens: 54000 }), 10000);
  assert.equal(outputLimit(manual, limits, { inputTokens: 60000 }), 4000);
  assert.throws(
    () => outputLimit(manual, limits, { inputTokens: 61000 }),
    /输入上限/,
  );
  assert.throws(
    () => outputLimit(manual, limits, { inputTokens: 54000, minOutput: 12000 }),
    /输出空间/,
  );
  assert.equal(outputLimit(manual, limits, { requestedOutput: 64 }), 64);
}
const messages = { api: "anthropic-messages" };
assert.equal(outputLimit(messages, null, { minOutput: 16001 }), 17024);
assert.equal(
  outputLimit(messages, { maxOutput: 16500 }, { minOutput: 16001 }),
  16500,
);
assert.throws(
  () => outputLimit(messages, { maxOutput: 16000 }, { minOutput: 16001 }),
  /思考预算/,
);
assert.throws(() => generationPayload({ ...base, maxOutput: 10 }), /16/);
assert.equal(resolveParameters({}, null).vision, undefined);
assert.equal(resolveParameters({ vision: true }, null).vision, true);
assert.equal(
  resolveParameters({ vision: true }, { vision: false }).vision,
  false,
);
assert.equal(
  resolveParameters({ vision: false }, { vision: true }).vision,
  false,
);
assert.equal(validate({ ...base, contextWindow: 8000 }).contextWindow, 8000);
assert.equal(
  validate({ ...base, contextWindow: 5000000 }).contextWindow,
  5000000,
);
assert.throws(() => validate({ ...base, contextWindow: -1 }), /正整数/);
assert.throws(() => validate({ ...base, maxOutput: 0 }), /正整数/);
const directory = await mkdtemp(path.join(tmpdir(), "vibe-generation-"));
try {
  const store = new ServiceStore(directory);
  const saved = store.save({ ...base, maxOutput: 131072 });
  assert.equal(selectionFor(store.read(saved.id))?.maxOutput, 131072);
  store.save({ ...saved, maxOutput: undefined });
  assert.equal(store.read(saved.id)?.maxOutput, undefined);
  const auto = store.save({
    ...saved,
    contextWindow: undefined,
    vision: undefined,
    maxOutput: undefined,
  });
  const reopened = new ServiceStore(directory).read(auto.id)!;
  const specs = {
    contextWindow: 64000,
    maxInput: 40000,
    vision: true,
    maxOutput: 16000,
  };
  assert.equal(reopened.contextWindow, undefined);
  assert.equal(selectionFor(reopened)?.vision, undefined);
  assert.deepEqual(resolveParameters(reopened, specs), specs);
  const resolved = modelFor(reopened, specs);
  assert.equal(resolved.contextWindow, 64000);
  assert.equal(resolved.maxTokens, 16000);
  assert.deepEqual(resolved.input, ["text", "image"]);
  assert.equal((await capture(reopened, specs)).max_output_tokens, undefined);
  const manual = store.save({
    ...reopened,
    vision: false,
    contextWindow: 98765,
    maxOutput: 12345,
  });
  assert.deepEqual(modelFor({ ...reopened, ...manual }, specs).input, ["text"]);
  assert.equal(
    resolveParameters(overridesFor(manual, manual.model), specs).contextWindow,
    64000,
  );
  assert.equal(
    manual.contextWindow,
    98765,
    "retain the user's preference for later catalog updates",
  );
  assert.deepEqual(
    resolveParameters(overridesFor(manual, "other"), specs),
    specs,
  );
  assert.deepEqual(resolveParameters(reopened, null), {
    contextWindow: 256000,
    maxInput: undefined,
    vision: undefined,
    maxOutput: undefined,
  });
  assert.throws(
    () => store.validate({ ...manual, api: "openai-completions", apiKey: "" }),
    /密钥/,
  );
  // Round trip a different model in the same conversation. Neither a
  // remembered selection nor the selector should leak the default's overrides.
  const requests: any[] = [];
  const server = await startScriptedModel(({ request }) => {
    requests.push(request);
    return { text: "OK" };
  });
  const options = {
    profileDir: path.join(directory, "profile"),
    conversationsFile: path.join(directory, "conversations.json"),
    host: {
      call: async (r: any): Promise<any> => {
        if (r.op === "status")
          return {
            folder: { id: "fixture", path: directory, name: "Fixture" },
            documents: [],
          };
        if (r.op === "folderCheckpoint") return { change: null };
        throw new Error(r.op);
      },
    },
  };
  // No service is configured yet. A cache from a previous installation
  // must not hide new offline entries or replace more recent capabilities.
  const profileDir = await mkdtemp(path.join(directory, "catalog-"));
  const baseUrl = "https://api.openai.com/v1";
  const example = Object.values(direct.providers.openai.models).find(
    (m) =>
      m.modalities.input.includes("image") &&
      m.limit.context &&
      "input" in m.limit &&
      m.limit.output,
  )!;
  const bundled = {
    contextWindow: example.limit.context,
    maxInput: "input" in example.limit ? example.limit.input : null,
    maxOutput: example.limit.output,
    vision: true,
  };
  const previous = { ...example, limit: { context: 4096, output: 512 } };
  const feedFor = (model: typeof previous) => ({
    openai: { models: { [model.id]: model } },
  });
  await writeFile(
    path.join(profileDir, "model-metadata.json"),
    JSON.stringify({
      version: VERSION,
      updatedAt: Date.parse(direct.retrievedAt) - 1,
      providers: feedFor(previous),
    }),
  );
  const draft = new TurnRunner({ ...options, profileDir });
  const exact = { baseUrl, model: example.id, api: base.api };
  const checkBundled = () => {
    const result = draft.modelParameters(exact)!;
    assert.deepEqual(
      {
        contextWindow: result.contextWindow,
        maxInput: result.maxInput,
        maxOutput: result.maxOutput,
        vision: result.vision,
      },
      bundled,
    );
    assert.ok(result.reasoningControl);
    assert.ok(result.source);
  };
  checkBundled();
  assert.equal(
    draft.modelParameters({ ...exact, baseUrl: base.baseUrl }),
    null,
  );
  assert.equal(
    draft.modelParameters({ ...exact, model: exact.model + "-unknown" }),
    null,
  );
  const added = { ...previous, id: "fresh-model" };
  let downloads = 0;
  draft.catalog.fetchMetadata = async () => async (url, init) => {
    downloads++;
    assert.equal(url, feed);
    assert.deepEqual(init?.headers, { Accept: "application/json" });
    assert.equal(init?.body, undefined);
    return Response.json(feedFor(added));
  };
  assert.equal(await draft.refreshModelCatalog(base), false);
  assert.equal(downloads, 0);
  assert.deepEqual(
    await Promise.all([
      draft.refreshModelCatalog(exact),
      draft.refreshModelCatalog(exact),
    ]),
    [true, true],
  );
  assert.equal(await draft.refreshModelCatalog(exact), false);
  assert.equal(downloads, 1);
  checkBundled();
  const refreshed = { baseUrl, model: added.id };
  assert.equal(draft.modelParameters(refreshed)?.maxOutput, 512);
  await draft.stop();
  const cached = new ModelCatalog({
    profileDir,
    fetchMetadata: async () => {
      throw new Error("offline");
    },
  });
  await cached.refreshMetadata(true);
  assert.equal(cached.metadataFor(exact, exact.model)?.vision, true);
  assert.equal(cached.metadataFor(refreshed, refreshed.model)?.maxOutput, 512);
  const ask: AskRequest = {
    question: "Check the picture",
    documentId: null,
    circuit: null,
    selection: [],
    references: [
      {
        id: "shape",
        workspaceKey: "fixture",
        kind: "material",
        label: "shape",
        text: "",
        hasImage: true,
        image: "data:image/png;base64,AA==",
      },
    ],
  };
  const fixture = {
    ...base,
    api: "openai-completions",
    baseUrl: server.url,
    models: ["another", "private-alias"],
    maxOutput: 12000,
  };
  const send = async (runner: TurnRunner, request = ask) => {
    const ended = new Promise<void>((resolve, reject) => {
      const onEvent = (e: any) => {
        if (e.type !== "turn-completed") return;
        runner.off("event", onEvent);
        if (e.status === "completed") resolve();
        else reject(new Error(e.error));
      };
      runner.on("event", onEvent);
    });
    await runner.ask(request);
    await ended;
  };
  const open = async () => {
    const runner = new TurnRunner(options);
    assert.equal(runner.modelParameters(fixture), null);
    const lookup = runner.catalog.metadataFor.bind(runner.catalog);
    runner.catalog.metadataFor = (c, id) =>
      c.baseUrl === server.url && id === "another"
        ? {
            ...specs,
            id,
            name: id,
            efforts: [],
            reasoning: null,
            toolCall: null,
            budgetThinking: false,
            toggleThinking: false,
            provider: null,
            source: "fixture",
            status: null,
          }
        : lookup(c, id);
    await runner.resume("fixture");
    return runner;
  };
  let runner = await open();
  try {
    await runner.configureService({ ...fixture, effort: "high" });
    assert.equal(runner.snapshot().workspaceKey, "fixture");
    assert.equal(runner.snapshot().vision, false);
    assert.equal(runner.snapshot().defaultEffort, "high");
    await runner.selectModel({ model: fixture.model, effort: "low" });
    await runner.stop();
    runner = await open();
    assert.equal(runner.snapshot().effort, "low");
    assert.equal(runner.snapshot().defaultEffort, "high");
    await runner.selectModel({ model: fixture.model, effort: "none" });
    assert.equal(runner.snapshot().reasoning?.kind, "none");
    assert.equal(runner.snapshot().defaultEffort, "high");
    await runner.selectModel({
      model: fixture.model,
      effort: runner.snapshot().defaultEffort!,
    });
    assert.equal(runner.snapshot().effort, "high");
    await assert.rejects(runner.ask(ask), /图片/);
    assert.equal(requests.length, 0);
    const other = runner.modelParameters({
      baseUrl: server.url + "/models",
      model: "another",
      api: fixture.api,
    })!;
    assert.equal(other.source, "fixture");
    assert.equal(other.reasoningControl.kind, "none");
    assert.deepEqual(
      {
        contextWindow: other.contextWindow,
        maxInput: other.maxInput,
        maxOutput: other.maxOutput,
        vision: other.vision,
      },
      specs,
    );
    await runner.selectModel({ model: "another" });
    assert.equal(runner.snapshot().vision, true);
    assert.equal(runner.snapshot().contextUsage?.provisionalWindow, false);
    assert.equal(runner.snapshot().defaultEffort, "none");
    assert.equal(
      (await runner.listModels()).models.find(
        (row) => row.model === fixture.model,
      )?.defaultEffort,
      "high",
    );
    assert.equal(
      runner.snapshot().contextUsage?.contextWindow,
      specs.contextWindow,
    );
    assert.equal(runner.snapshot().contextUsage?.maxInput, specs.maxInput);
    assert.ok(runner.snapshot().contextUsage!.compactAt < specs.maxInput);
    await send(runner);
    assert.equal(requests.length, 1);
    assert.equal(
      cap(requests[0]),
      undefined,
      "switching models clears the manual output cap",
    );
    assert.match(JSON.stringify(requests[0].messages), /image_url/);
    await runner.stop();
    runner = await open();
    assert.equal(
      runner.snapshot().contextUsage?.contextWindow,
      specs.contextWindow,
    );
    await runner.selectModel({ model: fixture.model });
    assert.equal(runner.snapshot().effort, "high");
    assert.equal(
      runner.snapshot().contextUsage?.contextWindow,
      base.contextWindow,
    );
    await assert.rejects(runner.ask(ask), /图片/);
    await runner.selectModel({ model: "private-alias" });
    assert.equal(runner.snapshot().vision, undefined);
    assert.equal(runner.snapshot().contextUsage?.provisionalWindow, true);
    await send(runner);
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify(requests[1].messages.at(-1)), /image_url/);
    assert.equal(cap(requests[1]), undefined);
    await runner.selectModel({ model: "another" });
    const oversized = { ...ask, question: "x".repeat(4 * specs.maxInput) };
    await assert.rejects(send(runner, oversized), /输入上限/);
    assert.equal(
      requests.length,
      2,
      "summarizing history cannot fix an oversized new question",
    );
    const retained = runner.transcript.findLast((m) => m.role === "user");
    assert.ok(Array.isArray(retained?.content));
    assert.ok(retained.content.some((part) => part.type === "image"));
  } finally {
    await runner.stop();
    await server.close();
    await closeNetwork();
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
console.log(
  "Verified SDK wire limits, endpoint defaults, independent input limits, effective settings and model switching offline.",
);
