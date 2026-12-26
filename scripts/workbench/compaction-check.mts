/** Long turns through the actual runner and Pi transport, using only a local model fixture. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TurnRunner } from "../../packages/agent-runtime/src/turn/runner.mts";
import { ServiceStore } from "../../packages/agent-runtime/src/models/services.mts";
import {
  compactAt,
  ConversationContext,
} from "../../packages/agent-runtime/src/turn/context-budget.mts";
import { startScriptedModel } from "./scripted-model.mts";
import { closeNetwork } from "../../packages/agent-runtime/src/network/fetch.mts";

const directory = await mkdtemp(path.join(tmpdir(), "vibe-compaction-"));
const evidence =
  "Circuit evidence: preserve A/B/Sum/Cout and verify all vectors.\n".repeat(
    650,
  );
await writeFile(path.join(directory, "evidence.txt"), evidence);
let steps = 0,
  summaries = 0;
let failSummary = false,
  holdSummary = false,
  rejectContext = false;
const seen: any[] = [];
const model = await startScriptedModel(({ request }) => {
  seen.push(request);
  assert.notEqual(request.max_tokens ?? request.max_completion_tokens, 8192);
  if (
    JSON.stringify(request.messages[0]).includes(
      "context summarization assistant",
    )
  ) {
    summaries++;
    assert.equal(
      request.reasoning_effort,
      "high",
      "summarization inherits the selected reasoning effort",
    );
    assert.equal(request.tools, undefined, "summary cannot execute tools");
    assert.match(JSON.stringify(request.messages), /preserve|checkpoint/i);
    return {
      text: failSummary
        ? ""
        : "Goal: Preserve the circuit interface A/B/Sum/Cout. Work in evidence.txt. Evidence read and all vectors must be verified. Continue the pending inspection, then report results.",
      delayMs: holdSummary ? 2000 : 0,
    };
  }
  if (rejectContext) {
    rejectContext = false;
    return { error: "maximum context length exceeded" };
  }
  steps++;
  if (steps <= 12)
    return { tool: { name: "read_file", args: { path: "evidence.txt" } } };
  return { text: "Inspection completed; interface preserved." };
});
const options = {
  profileDir: path.join(directory, "profile"),
  conversationsFile: path.join(directory, "conversations.json"),
  instructions:
    "Preserve the circuit interface and inspect the evidence before reporting.",
  host: {
    call: async (request: any): Promise<any> => {
      if (request.op === "status")
        return {
          folder: { id: "fixture", path: directory, name: "Fixture" },
          documents: [],
        };
      if (request.op === "folderCheckpoint") return { change: null };
      throw new Error(`Unexpected host operation ${request.op}`);
    },
  },
};
new ServiceStore(options.profileDir).save({
  name: "Local fixture",
  baseUrl: model.url,
  apiKey: "fixture-only",
  model: "fixture/tool-model",
  api: "openai-completions",
  contextWindow: 64000,
  effort: "high",
  vision: false,
});
let runner = new TurnRunner(options);
const requestText = "Inspect the large circuit and preserve its interface.";
const ask = async (extra: any = {}) => {
  const ended = new Promise<any>((resolve) => {
    const handler = (e: any) => {
      if (e.type === "turn-completed") {
        runner.off("event", handler);
        resolve(e);
      }
    };
    runner.on("event", handler);
  });
  await runner.ask({
    question: requestText,
    references: [],
    selection: [],
    ...extra,
  });
  return ended;
};
try {
  await runner.resume("fixture");
  const statuses: any[] = [];
  runner.on("event", (e) => {
    if (e.type === "status") statuses.push(e.contextUsage);
  });
  const result = await ask();
  assert.equal(result.status, "completed", result.error);
  assert.equal(
    steps,
    13,
    "tools continue through compaction within the same user turn",
  );
  assert.ok(summaries >= 2, "a long turn updates an earlier summary");
  assert.ok(statuses.some((s) => s?.status === "compacting"));
  assert.ok(statuses.at(-1).compactions >= 2);
  assert.equal(
    runner.transcript.filter((m) => m.role === "toolResult").length,
    12,
    "complete tool output is retained",
  );
  assert.ok(
    runner.transcript
      .filter((m) => m.role === "toolResult")
      .every((m: any) => m.content[0].text.includes(evidence)),
  );
  const projected = seen.filter(
    (r) =>
      r.tools && JSON.stringify(r.messages).includes("<context-checkpoint>"),
  );
  assert.ok(projected.length > 0);
  for (const request of projected) {
    const text = JSON.stringify(request.messages);
    assert.equal(
      text.split(requestText).length,
      2,
      "keep the active request exactly once",
    );
    assert(
      !text.includes("<workspace_context>"),
      "avoid repeating a stale workspace snapshot",
    );
  }
  const workspace = JSON.parse(
    await readFile(options.conversationsFile, "utf8"),
  ).workspaces.fixture;
  const checkpoints = workspace.conversations[workspace.activeId].compactions;
  assert(checkpoints.length >= 2);
  assert(
    !JSON.stringify(checkpoints).includes(requestText),
    "the reminder is only for the running turn",
  );
  const last = projected.at(-1).messages;
  for (const m of last.filter((m: any) => m.role === "tool"))
    assert.ok(
      last.some((a: any) =>
        a.tool_calls?.some((t: any) => t.id === m.tool_call_id),
      ),
      "tool results keep their matching calls",
    );
  const afterInspection = summaries;
  const fresh = await ask({ question: "Which operations did you inspect?" });
  assert.equal(fresh.status, "completed", fresh.error);
  assert.equal(summaries, afterInspection);
  assert(!JSON.stringify(seen.at(-1).messages).includes(requestText));
  // Tokenizer disagreement is recovered through a forced summary in the same turn.
  rejectContext = true;
  const overflow = await ask({ question: "Continue checking." });
  assert.equal(overflow.status, "completed", overflow.error);
  assert.equal(rejectContext, false);
  assert(
    !JSON.stringify(seen.at(-1).messages).includes(requestText),
    "a new turn must not inherit the reminder",
  );
  const originalUser = runner.history.find((m) => m.type === "user")!;
  const count = runner.snapshot().contextUsage!.compactions;
  await runner.stop();
  runner = new TurnRunner(options);
  await runner.resume("fixture");
  assert.equal(runner.snapshot().contextUsage!.compactions, count);
  const beforeContinue = summaries;
  assert.equal(
    (await ask({ question: "Report the preserved interface." })).status,
    "completed",
  );
  assert.equal(
    summaries,
    beforeContinue,
    "ordinary follow-up reuses a stable summary prefix",
  );
  const priorCheckpoint = seen
    .at(-2)
    .messages.find(
      (m: any) =>
        typeof m.content === "string" &&
        m.content.includes("<context-checkpoint>"),
    );
  const nextCheckpoint = seen
    .at(-1)
    .messages.find(
      (m: any) =>
        typeof m.content === "string" &&
        m.content.includes("<context-checkpoint>"),
    );
  assert.deepEqual(
    nextCheckpoint,
    priorCheckpoint,
    "cached prefix is unchanged until next compaction",
  );
  holdSummary = true;
  rejectContext = true;
  const compacting = new Promise<void>((resolve) => {
    const onStatus = (e: any) => {
      if (e.contextUsage?.status === "compacting") {
        runner.off("event", onStatus);
        resolve();
      }
    };
    runner.on("event", onStatus);
  });
  const interrupted = ask({ question: "Continue once more." });
  await compacting;
  await runner.interrupt();
  assert.equal((await interrupted).status, "interrupted");
  assert.equal(runner.snapshot().contextUsage!.compactions, count);
  holdSummary = false;
  assert.equal(
    (
      await ask({
        followUpMessageId: originalUser.id,
        question: "Use a different circuit instead.",
      })
    ).status,
    "completed",
  );
  assert.equal(
    runner.snapshot().contextUsage!.compactions,
    count,
    "following up on a pre-compaction question preserves every summary",
  );
  assert.equal(
    runner.transcript.filter((m) => m.role === "toolResult").length,
    12,
  );

  // Failure and cancellation do not persist partial summaries or lose the raw log.
  const saved = JSON.parse(await readFile(options.conversationsFile, "utf8"));
  assert.ok(saved.workspaces.fixture);
  const full = [
    { role: "user", content: evidence.repeat(4), timestamp: 1 },
    {
      role: "assistant",
      content: [{ type: "text", text: "Evidence recorded" }],
      timestamp: 2,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
      },
      stopReason: "stop",
    },
  ] as any;
  const context = new ConversationContext();
  const config = runner.services.resolve(runner.selection)!;
  const { modelFor, transport } =
    await import("../../packages/agent-runtime/src/models/services.mts");
  const api = await transport(config.api);
  const stream = (m: any, c: any, o: any) =>
    api.streamSimple(m, c, { ...o, apiKey: "fixture-only", maxRetries: 0 });
  // A long response counts towards the NEXT request's input, even when
  // plenty of the total context window remains free.
  const measured = [
    full[0],
    {
      ...full[1],
      usage: {
        ...full[1].usage,
        input: 260000,
        output: 20000,
        totalTokens: 280000,
      },
    },
    { role: "user", content: "resume", timestamp: 3 },
  ];
  const limited = new ConversationContext();
  const modelWindow = 400000;
  const inputLimit = 272000;
  const usage = limited.usage(measured, modelWindow, undefined, inputLimit);
  assert.equal(usage.tokens, 280002);
  assert.equal(usage.contextWindow, modelWindow);
  assert.equal(usage.maxInput, inputLimit);
  assert.ok(usage.compactAt < inputLimit);
  assert.equal(compactAt(modelWindow), 340000);
  assert.equal(compactAt(modelWindow, undefined, 110000), 290000);
  const prepareMeasured = (maxInput?: number) =>
    limited.prepare(
      measured,
      { ...modelFor(config), contextWindow: modelWindow },
      stream,
      undefined,
      () => {},
      false,
      { thinkingLevel: "high", maxInput },
    );
  const beforeMeasured = summaries;
  assert.equal(await prepareMeasured(), false);
  assert.equal(await prepareMeasured(inputLimit), true);
  assert.equal(summaries, beforeMeasured + 1);
  assert.equal(limited.project(measured).at(-1), measured.at(-1));
  assert.equal(measured[1].usage.totalTokens, 280000);

  // A completed tool batch can push the current question past the cut.
  // Keep its attachment once in memory, without changing the saved transcript.
  const attachment = { type: "image", mimeType: "image/png", data: "AA==" };
  const illustrated = [
    {
      ...full[0],
      content: [{ type: "text", text: full[0].content }, attachment],
    },
    full[1],
  ];
  const withImage = new ConversationContext();
  assert.equal(
    await withImage.prepare(
      illustrated,
      modelFor(config),
      stream,
      undefined,
      () => {},
      true,
      { thinkingLevel: "high", question: requestText },
    ),
    true,
  );
  const current = withImage.project(illustrated)[0];
  assert.ok(current.role === "user" && Array.isArray(current.content));
  assert.deepEqual(
    current.content.filter((part) => part.type === "image"),
    [attachment],
  );
  assert.equal(illustrated[0].content[1], attachment);
  assert.ok(!JSON.stringify(withImage.checkpoints).includes(attachment.data));
  withImage.finishTurn();
  assert.ok(
    !JSON.stringify(withImage.project(illustrated)).includes(attachment.data),
  );

  const afterCut = async (question: string, contextWindow = 64000) => {
    const budget = new ConversationContext();
    const messages = [
      {
        ...full[0],
        content:
          question +
          "\n\n<workspace_context>\n" +
          evidence.repeat(4) +
          "\n</workspace_context>",
      },
      full[1],
    ];
    assert(
      await budget.prepare(
        messages,
        { ...modelFor(config), contextWindow },
        stream,
        undefined,
        () => {},
        true,
        { thinkingLevel: "high", question },
      ),
    );
    const projected = JSON.stringify(budget.project(messages));
    assert(!projected.includes("<workspace_context>"));
    budget.finishTurn();
    assert.deepEqual(
      budget.project(messages),
      new ConversationContext(budget.checkpoints).project(messages),
    );
    return projected;
  };
  const echoed = "Preserve the circuit interface A/B/Sum/Cout.";
  assert.equal((await afterCut(echoed)).split(echoed).length, 2);
  assert((await afterCut(requestText)).includes(requestText));
  assert(!(await afterCut(requestText, 512)).includes(requestText));
  assert(!(await afterCut(requestText.repeat(160))).includes(requestText));
  // A rejection can leave a failed response and a paired result after a
  // still-unanswered request. With no older history there is nothing to cut.
  for (const stopReason of ["error", "aborted"]) {
    const unanswered = {
      role: "user",
      content: "Preserve the input pin.",
      timestamp: 3,
    };
    const tail = [
      unanswered,
      {
        ...full[1],
        stopReason,
        timestamp: 4,
        content: [
          {
            type: "toolCall",
            id: "cancelled",
            name: "read_file",
            arguments: {},
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "cancelled",
        toolName: "read_file",
        content: [],
        timestamp: 5,
      },
    ] as any;
    const budget = new ConversationContext();
    const prepare = (messages: any[]) =>
      budget.prepare(
        messages,
        modelFor(config),
        stream,
        undefined,
        () => {},
        true,
        { thinkingLevel: "high" },
      );
    assert.equal(await prepare(tail), false);
    assert.equal(await prepare([...full, ...tail]), true);
    assert.equal(budget.checkpoints[0].through, full.length);
    const retry = budget.project([...full, ...tail]);
    assert.equal(retry.length, 2);
    assert.equal(retry[1], unanswered);
    assert.equal(await prepare([...full, ...tail]), false);
  }
  failSummary = true;
  await assert.rejects(
    context.prepare(full, modelFor(config), stream, undefined, () => {}, true, {
      thinkingLevel: "high",
    }),
    /没有返回摘要/,
  );
  assert.equal(context.checkpoints.length, 0);
  assert.equal(context.compacting, false);
  failSummary = false;
  holdSummary = true;
  const controller = new AbortController();
  const pending = context.prepare(
    full,
    modelFor(config),
    stream,
    controller.signal,
    () => {},
    true,
    { thinkingLevel: "high" },
  );
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending);
  assert.equal(context.checkpoints.length, 0);
  assert.equal(context.compacting, false);
  console.log(
    `Verified long-turn continuation through ${count} compactions, stable prefixes, intact tool history, restart, follow-up, failed summary and cancellation; no real model calls.`,
  );
} finally {
  await runner.stop();
  await model.close();
  await closeNetwork();
  await rm(directory, { recursive: true, force: true });
}
