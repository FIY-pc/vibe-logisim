import { isLevel } from "./choice.mts";

// Scope by the account inventory and public snapshot objects. Refreshing
// either replaces its object. Never store service errors, prompts or keys.
type Rejection = { snapshot: object; until: number };
const refused = new WeakMap<object, Map<string, Map<string, Rejection>>>();

export function rejectedLevels(list: object, snapshot: object, model: string) {
  const levels = refused.get(list)?.get(model);
  if (!levels) return;
  const current = [];
  for (const [value, entry] of levels)
    if (entry.snapshot === snapshot && entry.until > Date.now())
      current.push(value);
    else levels.delete(value);
  return current.length ? current : undefined;
}

// Only a schema-level refusal naming this exact value is attributable. Keep
// the original response intact for Pi, including when the error is malformed.
export function observeLevel(
  request: typeof fetch,
  list: object,
  snapshot: object,
  model: string,
  value: string,
  fields: Record<string, any>,
  changed: () => void,
): typeof fetch {
  if (!isLevel(value)) return request;
  const param =
    fields.reasoning_effort === value
      ? "reasoning_effort"
      : fields.reasoning?.effort === value
        ? "reasoning.effort"
        : fields.output_config?.effort === value
          ? "output_config.effort"
          : undefined;
  if (!param) return request;
  return async (input, init) => {
    const response = await request(input, init);
    if (response.status !== 400 && response.status !== 422) return response;
    if (!response.headers.get("content-type")?.includes("application/json"))
      return response;
    const reader = response.clone().body?.getReader();
    if (!reader) return response;
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 32768) {
          void reader.cancel().catch(() => {});
          return response;
        }
        chunks.push(chunk.value);
      }
      const error = JSON.parse(Buffer.concat(chunks).toString())?.error;
      if (
        error?.code === "unsupported_value" &&
        error.param === param &&
        error.value === value
      ) {
        const models = refused.get(list) ?? new Map();
        const levels = models.get(model) ?? new Map();
        levels.set(value, { snapshot, until: Date.now() + 15 * 60000 });
        models.set(model, levels);
        refused.set(list, models);
        changed();
      }
    } catch {
      /* keep the original SDK error */
    }
    return response;
  };
}
