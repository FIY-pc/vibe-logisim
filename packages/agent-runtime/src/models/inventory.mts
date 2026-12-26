import type { ProtocolObject } from "../protocol/types.mts";
import {
  type Declaration,
  displayName,
  effortValues,
  positive,
  reasoningOptions,
} from "./catalog-data.mts";

const supported = (value: unknown): boolean | undefined => {
  if (typeof value === "boolean") return value;
  const flag = (value as { supported?: unknown })?.supported;
  return typeof flag === "boolean" ? flag : undefined;
};

function least(...limits: unknown[]) {
  const present = limits.filter(positive);
  return present.length ? Math.min(...present) : undefined;
}

// Never deserialize the entire model record. Validate the same whitelist on
// cache read so a malformed local file cannot inject request properties.
export function readDeclaration(
  raw: ProtocolObject,
  secret: string,
): Declaration {
  const result: Declaration = {};
  if (displayName(raw?.name, secret)) result.name = raw.name;
  for (const k of [
    "contextWindow",
    "maxInput",
    "maxOutput",
    "budgetMin",
    "budgetMax",
  ] as const)
    if (positive(raw?.[k]) || (k === "budgetMin" && raw?.[k] === 0))
      result[k] = raw[k];
  for (const k of [
    "vision",
    "reasoning",
    "toolCall",
    "toggleThinking",
    "budgetThinking",
    "adaptiveThinking",
    "mandatoryThinking",
  ] as const)
    if (typeof raw?.[k] === "boolean") result[k] = raw[k];
  if (Array.isArray(raw?.efforts))
    result.efforts = effortValues(raw.efforts, secret);
  return result;
}

export function accountDeclaration(
  m: ProtocolObject,
  api: string,
  provider: string | null,
  secret: string,
): Declaration {
  const caps = m.capabilities;
  const modalities =
    m.architecture?.input_modalities ??
    m.modalities?.input ??
    m.input_modalities;
  const parameters = Array.isArray(m.supported_parameters)
    ? m.supported_parameters
    : undefined;
  const top = provider === "openrouter" ? m.top_provider : undefined;
  const row: Declaration = {
    name: m.display_name ?? m.name,
    // An advertised route can have a smaller window than the overall model.
    contextWindow: least(
      m.context_length,
      m.context_window,
      m.limit?.context,
      top?.context_length,
    ),
    maxInput: least(
      m.max_input_tokens,
      m.limit?.input,
      m.per_request_limits?.prompt_tokens,
    ),
    maxOutput: least(
      m.max_output_tokens,
      m.max_completion_tokens,
      m.limit?.output,
      top?.max_completion_tokens,
      m.per_request_limits?.completion_tokens,
      api === "anthropic-messages" ? m.max_tokens : null,
    ),
    vision:
      supported(caps?.image_input) ??
      supported(m.vision) ??
      (Array.isArray(modalities) ? modalities.includes("image") : undefined),
    toolCall:
      supported(m.tool_call) ??
      supported(caps?.tool_call) ??
      parameters?.includes("tools"),
    reasoning: supported(m.reasoning),
  };

  if (Array.isArray(m.reasoning_options))
    Object.assign(row, reasoningOptions(m.reasoning_options));
  if (api === "anthropic-messages" && caps) {
    const { effort, thinking } = caps;
    const enabled = supported(thinking?.types?.enabled);
    const adaptive = supported(thinking?.types?.adaptive);
    row.reasoning = supported(thinking) ?? row.reasoning;
    if (enabled !== undefined) row.budgetThinking = enabled;
    row.adaptiveThinking = adaptive;
    if (effort)
      row.efforts =
        supported(effort) === false
          ? []
          : effortValues(
              Object.keys(effort).filter(
                (k) => k !== "supported" && supported(effort[k]) === true,
              ),
              secret,
            );
    // Support for adaptive thinking does not imply permission to disable it.
    const disabled = supported(thinking?.types?.disabled);
    if (disabled !== undefined) row.toggleThinking = disabled;
    else if (adaptive && !enabled) row.toggleThinking = false;
  }

  if (provider === "openrouter") {
    const r = m.reasoning;
    if (
      r &&
      typeof r === "object" &&
      !Array.isArray(r) &&
      (typeof r.mandatory === "boolean" ||
        Array.isArray(r.supported_efforts) ||
        typeof r.supports_max_tokens === "boolean")
    ) {
      row.reasoning = true;
      row.mandatoryThinking = r.mandatory === true;
      row.efforts = effortValues(r.supported_efforts, secret).filter(
        (v) => v !== "none" || !row.mandatoryThinking,
      );
      row.toggleThinking = r.mandatory === false;
      row.budgetThinking = r.supports_max_tokens === true;
    } else if (parameters && row.reasoning === undefined) {
      row.reasoning =
        parameters.includes("reasoning") ||
        parameters.includes("reasoning_effort");
    }
  }
  return readDeclaration(row, secret);
}
