import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { Message } from "@earendil-works/pi-ai";
import {
  messagesDefaultOutput,
  resolveParameters,
  type ModelSpecs,
} from "./parameters.mts";
import type { ServiceConfig } from "./types.mts";

// SDK errors can cross a stream as strings. Only these exact local
// instructions are safe to surface intact in the conversation.
const limitMessages = {
  input: "本次输入预计超过模型输入上限，请缩短问题或减少引用后重试。",
  context: "当前上下文没有留够输出空间，请缩短问题或减少引用后重试。",
  thinking: "思考预算超出可用输出上限，请降低思考预算或检查模型参数。",
  output: "本次输出空间不足，请降低思考预算后重试。",
  response:
    "Responses 接口至少需要 16 个输出 token，请检查输出上限或缩短输入。",
};
export const isBudgetMessage = (message: string) =>
  Object.values(limitMessages).includes(message);

type Configuration = Pick<ServiceConfig, "api" | "contextWindow" | "maxOutput">;
type RequestBudget = {
  inputTokens?: number;
  /** A particular operation (e.g. a connection test) wants a smaller response. */
  requestedOutput?: number;
  /** Required room including a user-selected thinking budget, if any. */
  minOutput?: number;
};

/** Estimate the actual projected request. Summaries have their own messages
 * and instructions, and must not be charged for the entire original turn. */
export const estimateInput = (messages: readonly Message[]) =>
  estimateContextTokens(messages).tokens;

/** Return the value to send, not the advertised maximum. Pass the original
 * settings here so a catalog refresh can never create a user request. */
export function outputLimit(
  config: Configuration,
  metadata: ModelSpecs | null = null,
  { inputTokens = 0, requestedOutput, minOutput = 1 }: RequestBudget = {},
) {
  const { contextWindow, maxInput, maxOutput } = resolveParameters(
    config,
    metadata,
  );
  if (maxInput != null && inputTokens > maxInput)
    throw new Error(limitMessages.input);

  // The fallback window drives local compaction only. It cannot establish a
  // hard rejection for a deployment that has never specified a capacity.
  const remaining =
    config.contextWindow != null || metadata?.contextWindow != null
      ? contextWindow - inputTokens
      : Infinity;
  const available = Math.min(remaining, maxOutput ?? Infinity);
  if (available < minOutput) {
    if (remaining < minOutput) throw new Error(limitMessages.context);
    throw new Error(limitMessages.thinking);
  }

  const desired = requestedOutput ?? config.maxOutput;
  if (desired == null && config.api !== "anthropic-messages") return undefined;
  // Leave room for the answer when thinking consumes the same ceiling.
  const fallback = messagesDefaultOutput(minOutput - 1);
  const limit = Math.min(desired ?? fallback, available);
  if (limit < minOutput) throw new Error(limitMessages.output);
  // The SDK rounds Responses limits up to 16. Never silently raise a user cap.
  if (config.api === "openai-responses" && limit < 16)
    throw new Error(limitMessages.response);
  return limit;
}

/** Pi inserts defaults even on protocols where the service can choose. Keep
 * its protocol-specific Completions spelling, including legacy max_tokens. */
export function generationPayload(
  config: Configuration,
  metadata: ModelSpecs | null = null,
  budget: RequestBudget = {},
) {
  const limit = outputLimit(config, metadata, budget);
  return (payload: any) => {
    const next = { ...payload };
    delete next.max_tokens;
    delete next.max_completion_tokens;
    delete next.max_output_tokens;
    if (limit !== undefined) {
      if (config.api === "openai-responses") next.max_output_tokens = limit;
      else if (config.api === "anthropic-messages" || "max_tokens" in payload)
        next.max_tokens = limit;
      else next.max_completion_tokens = limit;
    }
    return next;
  };
}
