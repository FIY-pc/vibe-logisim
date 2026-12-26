/** A durable context projection over the intact transcript, using Pi's compactor. */
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import type {
  ImageContent,
  Model,
  Message,
  ThinkingLevel,
} from "@earendil-works/pi-ai";
import {
  estimateContextTokens,
  estimateTextTokens,
} from "@earendil-works/pi-ai/utils/estimate";
import {
  findCutPoint,
  generateSummaryWithUsage,
} from "@earendil-works/pi-coding-agent";

interface CheckpointBoundary {
  /** Exclusive index in the original transcript. Its messages remain on disk. */
  through: number;
  timestamp: number;
}
export type CompactionCheckpoint = CheckpointBoundary &
  (
    | { kind?: "summary"; summary: string }
    | { kind: "openai"; scope: string; output: Record<string, unknown>[] }
  );
export interface CompactionOptions {
  thinkingLevel?: ThinkingLevel | "off";
  question?: string;
  maxInput?: number;
  minOutput?: number;
}
export interface ContextUsage {
  tokens: number;
  contextWindow: number;
  maxInput?: number;
  source: "usage" | "estimate";
  compactAt: number;
  status: "ready" | "compacting";
  compactions: number;
}
export function compactAt(window: number, maxInput?: number, minOutput = 1) {
  const reserve = Math.min(window * 0.25, Math.max(16_384, window * 0.15));
  // Input-only caps don't need to reserve output a second time, but leave
  // room for estimation error and the next tool result.
  const input =
    maxInput == null ? Infinity : maxInput - Math.min(4096, maxInput * 0.05);
  return Math.max(
    1,
    Math.floor(Math.min(input, window - Math.max(reserve, minOutput))),
  );
}

const visible = (m: AgentMessage) =>
  !(
    m.role === "assistant" &&
    (m.stopReason === "error" || m.stopReason === "aborted")
  );

/** Pi omits failed assistant responses; their results must be omitted too.
 * Inspect the intact transcript before slicing at a checkpoint. Results whose
 * calls live in a canonical remote prefix must still pass through unchanged.
 */
function replayFilter(messages: AgentMessage[]) {
  const failedCalls = new Set(
    messages.flatMap((m) =>
      m.role === "assistant" && !visible(m)
        ? m.content.flatMap((c) => (c.type === "toolCall" ? [c.id] : []))
        : [],
    ),
  );
  return (m: AgentMessage) =>
    visible(m) && !(m.role === "toolResult" && failedCalls.has(m.toolCallId));
}

export class ConversationContext {
  checkpoints: CompactionCheckpoint[];
  compacting = false;
  private reminder?: {
    checkpoint: CompactionCheckpoint;
    text: string;
    images: ImageContent[];
  };
  constructor(checkpoints: CompactionCheckpoint[] = []) {
    this.checkpoints = checkpoints;
  }
  finishTurn() {
    this.reminder = undefined;
  }
  checkpoint(messages: AgentMessage[], scope?: string) {
    return this.checkpoints.findLast(
      (c) =>
        c.through <= messages.length &&
        (scope
          ? c.kind === "openai" && c.scope === scope
          : c.kind !== "openai"),
    );
  }
  acceptRemote(
    through: number,
    scope: string,
    output: Record<string, unknown>[],
  ) {
    this.checkpoints.push({
      kind: "openai",
      through,
      scope,
      output,
      timestamp: Date.now(),
    });
  }
  project(messages: AgentMessage[], scope?: string): AgentMessage[] {
    const checkpoint = this.checkpoint(messages, scope);
    const include = replayFilter(messages);
    if (!checkpoint) return messages.filter(include);
    const reminder =
      this.reminder?.checkpoint === checkpoint ? this.reminder : undefined;
    const prefix: AgentMessage[] = [];
    if (checkpoint.kind !== "openai") {
      const text = `<context-checkpoint>\nThe earlier conversation was summarized below. Continue the current task using this checkpoint and the recent messages.\n${checkpoint.summary}${reminder?.text ?? ""}\n</context-checkpoint>`;
      prefix.push({
        role: "user",
        content: reminder?.images.length
          ? [{ type: "text", text }, ...reminder.images]
          : text,
        timestamp: checkpoint.timestamp,
      });
    }
    return [
      ...messages.filter((m) => m.role === "system"),
      ...prefix,
      ...messages
        .slice(checkpoint.through)
        .filter((m) => m.role !== "system" && include(m)),
    ];
  }
  usage(
    messages: AgentMessage[],
    window: number,
    scope?: string,
    maxInput?: number,
    minOutput?: number,
  ): ContextUsage {
    const checkpoint = this.checkpoint(messages, scope);
    const projected = this.project(messages, scope);
    // A fresh checkpoint invalidates usage measured against the old prefix.
    // Opaque ciphertext is only an estimate until the next inference reports usage.
    if (checkpoint?.kind === "openai")
      projected.unshift({
        role: "user",
        content: "",
        timestamp: checkpoint.timestamp,
      });
    const estimate = estimateContextTokens(projected as Message[]);
    const opaqueTokens =
      checkpoint?.kind === "openai" && estimate.lastUsageIndex === null
        ? Math.ceil(JSON.stringify(checkpoint.output).length / 3.5)
        : 0;
    return {
      tokens: estimate.tokens + opaqueTokens,
      contextWindow: window,
      ...(maxInput == null ? {} : { maxInput }),
      source: estimate.lastUsageIndex === null ? "estimate" : "usage",
      compactAt: compactAt(window, maxInput, minOutput),
      status: this.compacting ? "compacting" : "ready",
      compactions: this.checkpoints.length,
    };
  }
  async prepare(
    messages: AgentMessage[],
    model: Model<any>,
    stream: StreamFn,
    signal: AbortSignal | undefined,
    changed: () => void,
    force = false,
    options: CompactionOptions = {},
  ): Promise<boolean> {
    const before = this.usage(
      messages,
      model.contextWindow,
      undefined,
      options.maxInput,
      options.minOutput,
    );
    if (!force && before.tokens < before.compactAt) return false;
    const previous = this.checkpoint(messages);
    const start = previous?.through ?? (messages[0]?.role === "system" ? 1 : 0);
    // A provider rejection may append a failed response after an unanswered
    // request. Keep that request verbatim on retry, using original indices
    // for checkpoints. Completed tool batches can still be summarized.
    const include = replayFilter(messages);
    const last = messages.findLastIndex(include);
    const end = messages[last]?.role === "user" ? last : last + 1;
    if (end <= start) return false;
    if (end === last) {
      // A summary cannot shrink the system instructions, tool definitions
      // or unanswered user request. Avoid an extra model call when those
      // alone exceed the budget. The normal send check reports the limit.
      const required = messages.filter(
        (m, i) => m.role === "system" || i === last,
      );
      const { tokens } = estimateContextTokens(required as Message[]);
      if (
        tokens > (options.maxInput ?? Infinity) ||
        tokens + (options.minOutput ?? 1) > model.contextWindow
      )
        return false;
    }
    const entries = messages.map((message, i) => ({
      type: "message" as const,
      id: String(i),
      parentId: i ? String(i - 1) : null,
      timestamp: new Date(message.timestamp).toISOString(),
      message,
    }));
    const cut = findCutPoint(
      entries,
      start,
      end,
      Math.min(20_000, model.contextWindow * 0.2, before.compactAt * 0.25),
    );
    // If a single tool batch fills the window, summarize that completed batch.
    const through =
      cut.firstKeptEntryIndex > start ? cut.firstKeptEntryIndex : end;
    const history = messages
      .slice(start, through)
      .filter((m) => m.role !== "system" && include(m));
    if (!history.length) return false;
    this.compacting = true;
    changed();
    try {
      signal?.throwIfAborted();
      // Pi owns serialization and its structured summary/update prompt. Passing
      // real messages avoids flattening the conversation twice or cutting text
      // in the middle of a tool call, an instruction or a verification result.
      const result = await generateSummaryWithUsage(
        history,
        model,
        undefined,
        undefined,
        undefined,
        signal,
        "Preserve the user's goal and constraints, circuit names and file paths, interface and connectivity decisions, changes actually applied, verification results, unresolved errors and the exact next action. Distinguish observations from instructions. Keep this checkpoint concise; do not continue the task or call tools.",
        previous?.kind !== "openai" ? previous?.summary : undefined,
        options.thinkingLevel,
        stream,
      );
      signal?.throwIfAborted();
      if (!result.text.trim())
        throw new Error("上下文压缩没有返回摘要，原始记录已保留，请重试");
      const checkpoint = {
        through,
        summary: result.text,
        timestamp: Date.now(),
      };
      const candidate = new ConversationContext([
        ...this.checkpoints,
        checkpoint,
      ]);
      // A cut inside a tool turn must not discard the user's images. Keep
      // them only in this turn's projection, never in the saved summary.
      const user = messages.findLastIndex((m) => m.role === "user");
      const prompt = messages[user];
      const images =
        user < through &&
        prompt?.role === "user" &&
        Array.isArray(prompt.content)
          ? prompt.content.filter((part) => part.type === "image")
          : [];
      if (images.length) candidate.reminder = { checkpoint, text: "", images };
      const after = candidate.usage(messages, model.contextWindow).tokens;
      if (after >= before.tokens)
        throw new Error("上下文摘要没有缩短对话，原始记录已保留，请重试");
      // Keep short corrections verbatim without a stale workspace snapshot.
      const question = options.question;
      if (
        user >= 0 &&
        user < through &&
        question?.trim() &&
        !result.text.includes(question)
      ) {
        const text = `\n\nOriginal request for this turn, already in progress. Continue from the recorded steps.\n${question}`;
        const budget = Math.min(
          1024,
          model.contextWindow / 50,
          before.tokens - after - 1,
          before.compactAt - after - 1,
        );
        if (estimateTextTokens(text) <= budget)
          candidate.reminder = { checkpoint, text, images };
      }
      this.reminder = candidate.reminder;
      this.checkpoints.push(checkpoint);
      return true;
    } finally {
      this.compacting = false;
      changed();
    }
  }
}
