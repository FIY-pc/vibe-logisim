import { resolveCapabilities, type ModelFacts } from "./capabilities.mts";
import { generationPayload } from "./generation.mts";
import { modelFor } from "./services.mts";
import type { ServiceConfig } from "./types.mts";

// Freeze the connection and its evidence once for the whole turn. Recompute
// only the remaining room as tools, summaries and attachments change the input.
export function modelRequest(
  config: Omit<ServiceConfig, "id"> & { id?: string },
  facts: ModelFacts | null,
) {
  const capability = resolveCapabilities(config, facts);
  capability.check();
  const { minOutput, thinkingLevel } = capability;
  if (!config.auth) generationPayload(config, facts, { minOutput });
  const model = modelFor(config, facts);
  return {
    model,
    capability,
    thinkingLevel,
    payload(
      payload: Record<string, any>,
      inputTokens: number,
      requestedOutput?: number,
    ) {
      const bounded = config.auth
        ? payload
        : generationPayload(config, facts, {
            inputTokens,
            minOutput,
            requestedOutput,
          })(payload);
      return capability.apply(bounded);
    },
  };
}
