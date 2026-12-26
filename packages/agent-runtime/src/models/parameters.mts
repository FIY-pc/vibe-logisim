/** Only overrides belong to the service. A blank field follows future catalog updates. */
export interface ParameterOverrides {
  contextWindow?: number;
  maxOutput?: number;
  vision?: boolean;
}
export type ReasoningControl = {
  kind: "none" | "levels" | "toggle" | "budget";
  options: { value: string }[];
  min?: number;
  max?: number;
};
export type ModelSpecs = {
  [K in keyof ParameterOverrides]?: ParameterOverrides[K] | null;
} & {
  maxInput?: number | null;
  reasoningControl?: ReasoningControl;
  source?: string | null;
};

// Messages requires a number on every request, even for a private alias.
// This is a request default, never a model capability or a saved setting.
export const DEFAULT_MESSAGES_OUTPUT = 8192;
export const messagesDefaultOutput = (thinkingBudget = 0) =>
  Math.max(DEFAULT_MESSAGES_OUTPUT, thinkingBudget + 1024);

const ceiling = (user?: number, advertised?: number | null) =>
  user == null
    ? (advertised ?? undefined)
    : Math.min(user, advertised ?? Infinity);

/** Used by settings, attachment checks, compaction and generation. The local
 * budget is not a claim about the endpoint's capacity. A user may impose
 * stricter limits, but cannot lift the deployment's restrictions. */
export function resolveParameters(
  overrides: ParameterOverrides,
  specs?: ModelSpecs | null,
) {
  return {
    contextWindow:
      ceiling(overrides.contextWindow, specs?.contextWindow) ?? 256000,
    maxInput: specs?.maxInput ?? undefined,
    maxOutput: ceiling(overrides.maxOutput, specs?.maxOutput),
    // Unknown permits an explicit attachment, not automatic image collection.
    vision:
      specs?.vision === false
        ? false
        : (overrides.vision ?? specs?.vision ?? undefined),
  };
}

export function overridesFor(
  service: ParameterOverrides & { model: string },
  model: string,
): ParameterOverrides {
  const { contextWindow, maxOutput, vision } = service;
  return model === service.model
    ? { contextWindow, maxOutput, vision }
    : { contextWindow: undefined, maxOutput: undefined, vision: undefined };
}
