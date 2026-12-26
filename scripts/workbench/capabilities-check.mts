// Exercise the same request preparation as the worker, including Pi's final
// serialization. All requests terminate at this in-memory transport.
import assert from "node:assert/strict";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import {
  resolveCapabilities,
  type ModelFacts,
} from "../../packages/agent-runtime/src/models/capabilities.mts";
import { modelRequest } from "../../packages/agent-runtime/src/models/request.mts";
import { transport } from "../../packages/agent-runtime/src/models/services.mts";
import { acceptsReasoning } from "../../packages/agent-runtime/src/models/choice.mts";

const conn = {
  baseUrl: "https://fixture.invalid/v1",
  api: "openai-completions",
  apiKey: "test",
  name: "Example",
  model: "later",
  effort: "none",
};
const context = normalizeContext({
  messages: [{ role: "user", content: "OK", timestamp: 0 }],
});
const levels = { reasoning: true, efforts: ["low", "high", "max"] };
const messages = { ...conn, api: "anthropic-messages" };
const responses = { ...conn, api: "openai-responses" };
async function capture(
  c: typeof conn,
  facts: ModelFacts | null,
  effort: string,
) {
  const plan = modelRequest({ ...c, effort }, facts);
  const send = await transport(c.api);
  let body: any;
  const result = await send.streamSimple(plan.model, context, {
    apiKey: c.apiKey,
    reasoning: plan.thinkingLevel === "off" ? undefined : plan.thinkingLevel,
    maxRetries: 0,
    onPayload: (p: any) => plan.payload(p, 128),
    fetch: (async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ error: { message: "captured" } }, { status: 400 });
    }) as typeof fetch,
  });
  await result.result();
  assert.equal(body?.model, c.model);
  return body;
}

for (const c of [conn, responses, messages]) {
  for (const facts of [
    null,
    { reasoning: true },
    { reasoning: false, ...{ efforts: ["low"] } },
  ])
    assert.equal(resolveCapabilities(c, facts).reasoning.kind, "none");
  const body = await capture(c, null, "none");
  for (const field of [
    "thinking",
    "reasoning",
    "reasoning_effort",
    "enable_thinking",
    "thinking_budget",
  ])
    assert.ok(!(field in body));
}
for (const provider of ["moonshotai", "zai"]) {
  const facts = { ...levels, provider };
  for (const effort of ["low", "max"]) {
    const body = await capture(
      {
        ...conn,
        baseUrl:
          provider === "zai"
            ? "https://api.z.ai/api/paas/v4"
            : "https://api.moonshot.ai/v1",
      },
      facts,
      effort,
    );
    assert.equal(body.reasoning_effort, effort);
    assert.equal(body.thinking, undefined);
  }
  assert.equal(resolveCapabilities(responses, facts).reasoning.kind, "none");
  const toggle = { provider, toggleThinking: true, reasoning: true };
  assert.equal(resolveCapabilities(conn, toggle).reasoning.kind, "toggle");
  assert.throws(
    () => modelRequest({ ...conn, effort: "high" }, toggle),
    /重新选择/,
  );
  for (const [value, type] of [
    ["on", "enabled"],
    ["off", "disabled"],
  ]) {
    const body = await capture(conn, toggle, value);
    assert.deepEqual(body.thinking, { type });
    assert.equal(body.reasoning_effort, undefined);
  }
}
const future = {
  provider: "openai",
  efforts: ["none", "minimal", "low", "max", "future"],
};
for (const value of ["none", "off", "minimal", "future", "max"]) {
  const body = await capture(responses, future, value);
  assert.equal(
    body.reasoning?.effort,
    value === "none" ? undefined : value === "off" ? "none" : value,
  );
}
assert.equal(
  (await capture(conn, { provider: "openrouter", toggleThinking: true }, "off"))
    .reasoning.enabled,
  false,
);
assert.deepEqual(
  (await capture(conn, { provider: "openrouter", ...levels }, "high"))
    .reasoning,
  { effort: "high" },
);
const hybrid = {
  ...levels,
  provider: "anthropic",
  adaptiveThinking: true,
  toggleThinking: true,
  budgetThinking: true,
  maxOutput: 8192,
};
const choice = resolveCapabilities(messages, hybrid).reasoning;
assert.equal(choice.kind, "budget");
for (const value of [
  "auto",
  "off",
  "none",
  "high",
  "budget:1024",
  "budget:8191",
])
  assert.ok(acceptsReasoning(choice, value));
for (const value of [
  "on",
  "budget:0",
  "budget:1023",
  "budget:8192",
  "budget:1e4",
  "medium",
])
  assert.ok(!acceptsReasoning(choice, value));
assert.throws(
  () => modelRequest({ ...messages, effort: "budget:8192" }, hybrid),
  /预算/,
);
assert.equal(
  (await capture(messages, hybrid, "auto")).thinking.type,
  "adaptive",
);
assert.equal(
  (await capture(messages, hybrid, "off")).thinking.type,
  "disabled",
);
const explicit = await capture(messages, hybrid, "max");
assert.equal(explicit.output_config.effort, "max");
assert.equal(explicit.thinking.type, "adaptive");
const budget = await capture(messages, hybrid, "budget:4096");
assert.deepEqual(budget.thinking, { type: "enabled", budget_tokens: 4096 });
assert.ok(budget.max_tokens > 4096);
assert.equal(budget.output_config?.effort, undefined);
assert.throws(
  () =>
    modelRequest(
      { ...messages, contextWindow: 64000, effort: "budget:4096" },
      hybrid,
    ).payload({}, 61000),
  /输出/,
);
const request = modelRequest({ ...conn, effort: "high" }, levels);
const withdrawn = { ...levels, efforts: ["low"] };
assert.throws(
  () => modelRequest({ ...conn, effort: "high" }, withdrawn),
  /重新选择/,
);
assert.equal(request.payload({}, 0).reasoning_effort, "high");
assert.equal(
  (
    await capture(
      conn,
      { provider: "alibaba", toggleThinking: true, budgetThinking: true },
      "budget:2048",
    )
  ).thinking_budget,
  2048,
);
console.log(
  "Verified distinct defaults, off, levels, toggles, adaptive mode, budgets, withdrawal and final SDK bodies offline.",
);

import {
  observeLevel,
  rejectedLevels,
} from "../../packages/agent-runtime/src/models/feedback.mts";
const list = {},
  snapshot = {};
let updates = 0;
const reject = async (status: number, param: string, value: string) => {
  const f = observeLevel(
    async () =>
      Response.json(
        { error: { code: "unsupported_value", param, value } },
        { status },
      ),
    list,
    snapshot,
    conn.model,
    "high",
    { reasoning_effort: "high" },
    () => updates++,
  );
  const res = await f("https://fixture.invalid/");
  assert.equal((await res.json()).error.value, value);
};
await reject(503, "reasoning_effort", "high");
await reject(400, "reasoning.effort", "high");
await reject(400, "reasoning_effort", "low");
assert.equal(updates, 0);
await reject(400, "reasoning_effort", "high");
assert.equal(updates, 1);
const rejectedEfforts = rejectedLevels(list, snapshot, conn.model);
assert.deepEqual(rejectedEfforts, ["high"]);
assert.equal(rejectedLevels({}, snapshot, conn.model), undefined);
assert.equal(rejectedLevels(list, snapshot, "other"), undefined);
assert.throws(
  () =>
    modelRequest({ ...conn, effort: "high" }, { ...levels, rejectedEfforts }),
  /拒绝/,
);
assert.deepEqual(
  resolveCapabilities(conn, {
    ...levels,
    rejectedEfforts,
  }).reasoning.options.map((o) => o.value),
  ["none", "low", "max"],
);
assert.equal(rejectedLevels(list, {}, conn.model), undefined);
console.log(
  "Verified scoped refusal, refresh, unrelated errors and response replay.",
);
