import {
  resolveParameters,
  overridesFor,
  type ParameterOverrides,
  type ModelSpecs,
  type ReasoningControl,
} from "./parameters.mts";
import { acceptsReasoning, budgetValue, isLevel } from "./choice.mts";

type Connection = ParameterOverrides & { api: string; effort?: string };
export type ModelFacts = ModelSpecs & {
  provider?: string | null;
  defaultEffort?: string;
  reasoning?: boolean | null;
  efforts?: string[];
  rejectedEfforts?: string[];
  toggleThinking?: boolean;
  adaptiveThinking?: boolean;
  budgetThinking?: boolean;
  budgetMin?: number;
  budgetMax?: number;
  toolCall?: boolean | null;
};
type Payload = Record<string, any>;

// Validate the configured choice separately from this conversation. An
// opaque endpoint can preserve one saved effort without advertising a scale.
export function defaultEffortFor(
  service: Connection & { model: string },
  model: string,
  facts?: ModelFacts | null,
) {
  const effort =
    (service.model === model && service.effort) || facts?.defaultEffort;
  if (!effort || effort === "none") return "none";
  const { reasoning } = resolveCapabilities(
    { api: service.api, ...overridesFor(service, model), effort },
    facts,
  );
  return acceptsReasoning(reasoning, effort) ? effort : "none";
}

// Only local adapters name wire fields. A catalog contributes data, never
// request templates. A matching host alone does not imply the same API.
function formatFor(api: string, provider: string | null | undefined) {
  switch (api) {
    case "openai-responses":
      if (!provider || ["openai", "deepseek", "chatgpt"].includes(provider))
        return "responses";
      break;
    case "anthropic-messages":
      if (!provider || provider === "anthropic") return "messages";
      break;
    case "openai-completions":
      switch (provider) {
        case "moonshotai":
        case "moonshotai-cn":
        case "zai":
        case "zhipuai":
        case "deepseek":
          return "thinking";
        case "alibaba":
        case "alibaba-cn":
          return "dashscope";
        case "openrouter":
          return "router";
        case "openai":
        case null:
        case undefined:
          return "effort";
      }
  }
}

// Pi's internal hints are not the set of user choices. At the payload boundary
// write the exact choice after any SDK clamping or provider defaults.
const sdkLevels = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
function hint(value: string) {
  return sdkLevels.find((level) => level === value) ?? ("off" as const);
}

export function resolveCapabilities(c: Connection, facts?: ModelFacts | null) {
  const limits = resolveParameters(c, facts);
  const format = formatFor(c.api, facts?.provider);
  const intents = new Map<string, Payload>([["none", {}]]);
  let range: { min: number; max: number } | undefined;
  let budgetField: ((n: number) => Payload) | undefined;
  const declared = facts?.efforts ?? [];
  const levels = declared.filter(isLevel);
  const toggle = facts?.toggleThinking;
  const disabled = declared.includes("none");
  // Preserve a previously configured explicit standard effort on an opaque
  // compatible endpoint. Never synthesize an entire menu of manual levels.
  if (
    facts?.reasoning == null &&
    facts?.efforts === undefined &&
    !toggle &&
    !facts?.budgetThinking &&
    !facts?.adaptiveThinking &&
    !facts?.provider &&
    (format === "effort" || format === "responses") &&
    c.effort &&
    hint(c.effort) !== "off"
  )
    levels.push(c.effort);
  const addLevels = (encode: (value: string) => Payload) => {
    for (const value of levels) intents.set(value, encode(value));
  };
  const budget = (minimum: number, encode: (value: number) => Payload) => {
    if (!facts?.budgetThinking) return;
    const min = Math.max(minimum, facts.budgetMin ?? minimum);
    const max = Math.min(
      facts.budgetMax ?? Infinity,
      limits.contextWindow - 1,
      (limits.maxOutput ?? Infinity) - 1,
    );
    if (min <= max) {
      range = { min, max };
      budgetField = encode;
    }
  };
  if (facts?.reasoning !== false)
    switch (format) {
      case "responses":
        if (disabled || (toggle && facts?.provider === "deepseek"))
          intents.set("off", { reasoning: { effort: "none" } });
        addLevels((effort) => ({ reasoning: { effort } }));
        break;
      case "effort":
        if (disabled) intents.set("off", { reasoning_effort: "none" });
        addLevels((reasoning_effort) => ({ reasoning_effort }));
        break;
      case "thinking": {
        const enabled = toggle ? { thinking: { type: "enabled" } } : {};
        if (toggle) {
          intents.set("off", { thinking: { type: "disabled" } });
          intents.set("on", enabled);
        } else if (disabled) intents.set("off", { reasoning_effort: "none" });
        addLevels((reasoning_effort) => ({ ...enabled, reasoning_effort }));
        break;
      }
      case "dashscope": {
        const enabled = toggle ? { enable_thinking: true } : {};
        if (toggle) {
          intents.set("off", { enable_thinking: false });
          intents.set("on", enabled);
        } else if (disabled) intents.set("off", { reasoning_effort: "none" });
        addLevels((reasoning_effort) => ({ ...enabled, reasoning_effort }));
        budget(0, (thinking_budget) => ({ ...enabled, thinking_budget }));
        break;
      }
      case "router":
        if (disabled || toggle)
          intents.set("off", {
            reasoning: disabled ? { effort: "none" } : { enabled: false },
          });
        if (toggle) intents.set("on", { reasoning: { enabled: true } });
        addLevels((effort) => ({ reasoning: { effort } }));
        budget(1, (max_tokens) => ({ reasoning: { max_tokens } }));
        break;
      case "messages": {
        if (toggle) intents.set("off", { thinking: { type: "disabled" } });
        const adaptive =
          facts?.adaptiveThinking ??
          (facts?.provider === "anthropic" &&
            levels.length > 0 &&
            !facts.budgetThinking);
        const enabled = adaptive ? { thinking: { type: "adaptive" } } : {};
        if (adaptive) intents.set("auto", enabled);
        addLevels((effort) => ({ ...enabled, output_config: { effort } }));
        budget(1024, (budget_tokens) => ({
          thinking: { type: "enabled", budget_tokens },
        }));
        break;
      }
    }
  for (const value of facts?.rejectedEfforts ?? [])
    if (isLevel(value)) intents.delete(value);
  const reasoning: ReasoningControl = {
    kind: range
      ? "budget"
      : intents.size === 1
        ? "none"
        : [...intents.keys()].some(isLevel)
          ? "levels"
          : "toggle",
    options: [...intents.keys()].map((value) => ({ value })),
    ...range,
  };
  const choice = c.effort || "none";
  const tokens = budgetValue(choice);
  const minOutput = tokens === undefined ? undefined : tokens + 1;
  function check() {
    if (acceptsReasoning(reasoning, choice)) return;
    if (facts?.rejectedEfforts?.includes(choice))
      throw new Error("服务已拒绝这个思考档位，请重新选择或重置思考设置。");
    if (tokens !== undefined && range)
      throw new Error(
        `思考预算需在 ${range.min} 到 ${range.max} token 之间，请调整预算或输出上限。`,
      );
    throw new Error("当前模型无法使用已选的思考设置，请重新选择或重置。");
  }
  function apply(payload: Payload) {
    check();
    if (
      tokens !== undefined &&
      payload.max_tokens != null &&
      tokens >= payload.max_tokens
    )
      throw new Error("思考预算已占满本次输出，请减小预算或整理上下文。");
    const fields =
      tokens !== undefined ? budgetField!(tokens) : intents.get(choice)!;
    const next = { ...payload };
    // Pi can turn absence into an explicit 'disabled', or manufacture a budget
    // from a level. Keep non-reasoning settings such as structured output.
    for (const key of [
      "reasoning",
      "reasoning_effort",
      "thinking",
      "enable_thinking",
      "thinking_budget",
    ])
      delete next[key];
    if (next.output_config?.effort !== undefined) {
      next.output_config = { ...next.output_config };
      delete next.output_config.effort;
      if (!Object.keys(next.output_config).length) delete next.output_config;
    }
    Object.assign(next, fields);
    if (fields.output_config)
      next.output_config = {
        ...payload.output_config,
        ...fields.output_config,
      };
    if (
      fields.thinking?.type === "enabled" ||
      fields.thinking?.type === "adaptive"
    )
      delete next.temperature;
    return next;
  }
  return {
    ...limits,
    reasoning,
    minOutput,
    check,
    apply,
    thinkingLevel: hint(choice),
    tools: facts?.toolCall !== false,
  };
}
