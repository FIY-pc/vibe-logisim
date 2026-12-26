/** Only display and capability data cross this boundary. No URLs, headers or
 * compatibility code from a model listing are used by the transport. */
import type { ProtocolObject } from "../protocol/types.mts";
import { hasCredential } from "./public-fields.mts";
import { isModelId } from "./validate.mts";

export const URL = "https://models.dev/api.json";
export const VERSION = 3;
const ENDPOINTS: Record<string, string> = {
  "https://api.openai.com/v1": "openai",
  "https://api.anthropic.com": "anthropic",
  "https://api.anthropic.com/v1": "anthropic",
  "https://api.deepseek.com": "deepseek",
  "https://api.deepseek.com/v1": "deepseek",
  "https://openrouter.ai/api/v1": "openrouter",
  "https://api.moonshot.ai/v1": "moonshotai",
  "https://api.moonshot.cn/v1": "moonshotai-cn",
  "https://dashscope-intl.aliyuncs.com/compatible-mode/v1": "alibaba",
  "https://dashscope.aliyuncs.com/compatible-mode/v1": "alibaba-cn",
  "https://api.z.ai/api/paas/v4": "zai",
  "https://open.bigmodel.cn/api/paas/v4": "zhipuai",
  "https://api.minimax.io/anthropic": "minimax",
  "https://api.minimaxi.com/anthropic": "minimax-cn",
};

export function providerFor(c?: { baseUrl?: string } | null) {
  const base = c?.baseUrl?.replace(/\/+$/, "") ?? "";
  return Object.hasOwn(ENDPOINTS, base) ? ENDPOINTS[base] : null;
}

export interface Metadata {
  id: string;
  name: string;
  contextWindow: number | null;
  maxInput: number | null;
  maxOutput: number | null;
  vision: boolean | null;
  reasoning: boolean | null;
  toolCall: boolean | null;
  efforts?: string[];
  budgetThinking: boolean;
  budgetMin?: number;
  budgetMax?: number;
  toggleThinking: boolean;
  adaptiveThinking?: boolean;
  mandatoryThinking?: boolean;
  status: string | null;
  provider: string | null;
  source: string;
  rejectedEfforts?: string[];
}

// Keep omitted fields distinct from explicit false, null and empty lists
// until the public and account declarations are resolved for a model.
export type Declaration = Partial<
  Omit<Metadata, "id" | "source" | "provider" | "rejectedEfforts">
>;
export type Declarations = Record<string, Declaration>;
export type MetadataCatalog = Record<string, Declarations>;

const levels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export const positive = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0;
export const displayName = (name: unknown, secret?: string): name is string =>
  typeof name === "string" &&
  name.length > 0 &&
  name.length <= 160 &&
  !/[\u0000-\u001f]/.test(name) &&
  !hasCredential(name, secret);
export function effortValues(values: unknown, secret?: string) {
  if (!Array.isArray(values)) return [];
  const accepted = new Set<string>(
    values.filter(
      (v) =>
        typeof v === "string" &&
        /^[a-z][a-z0-9_-]{0,31}$/.test(v) &&
        !hasCredential(v, secret),
    ),
  );
  return [
    ...levels.filter((v) => accepted.delete(v)),
    ...Array.from(accepted).sort().slice(0, 16),
  ];
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("模型资料格式无效");
}
function object(item: unknown): item is ProtocolObject {
  return !!item && typeof item === "object" && !Array.isArray(item);
}
export function reasoningOptions(list: unknown): Declaration {
  check(Array.isArray(list) && list.length <= 32);
  const next: Declaration = {
    efforts: [],
    toggleThinking: false,
    budgetThinking: false,
  };
  for (const option of list) {
    check(object(option) && typeof option.type === "string");
    if (option.type === "toggle") next.toggleThinking = true;
    if (option.type === "effort") {
      check(
        Array.isArray(option.values) &&
          option.values.every((v: unknown) => typeof v === "string"),
      );
      next.efforts = effortValues(option.values);
    }
    if (option.type === "budget_tokens") {
      next.budgetThinking = true;
      const { min, max } = option;
      if (min != null) {
        check(min === 0 || positive(min));
        next.budgetMin = min;
      }
      if (max != null) {
        check(positive(max) && max >= (min ?? 0));
        next.budgetMax = max;
      }
    }
  }
  return next;
}

export function normalize(data: ProtocolObject): MetadataCatalog {
  check(object(data));
  const providers: MetadataCatalog = {};
  for (const id of new Set(Object.values(ENDPOINTS))) {
    if (!Object.hasOwn(data, id)) continue;
    const source = data[id]?.models;
    check(object(source) && Object.keys(source).length <= 10000);
    const rows: Declarations = Object.create(null);
    for (const [key, m] of Object.entries(source)) {
      if (!isModelId(key) || hasCredential(key)) continue;
      check(object(m) && m.id === key);
      const row: Declaration = {};
      if (m.name !== undefined) {
        check(displayName(m.name));
        row.name = m.name;
      }
      if (m.limit != null) check(object(m.limit));
      for (const [field, value] of [
        ["contextWindow", m.limit?.context],
        ["maxInput", m.limit?.input],
        ["maxOutput", m.limit?.output],
      ] as const) {
        if (value === undefined) continue;
        check(value === null || value === 0 || positive(value));
        if (value !== 0) row[field] = value;
      }
      if (m.modalities?.input !== undefined) {
        const input = m.modalities.input;
        check(
          Array.isArray(input) &&
            input.every((v: unknown) => typeof v === "string"),
        );
        row.vision = input.includes("image");
      }
      for (const [field, value] of [
        ["reasoning", m.reasoning],
        ["toolCall", m.tool_call],
      ] as const) {
        if (value === undefined) continue;
        check(value === null || typeof value === "boolean");
        row[field] = value;
      }
      if (m.reasoning_options !== undefined || m.reasoning === false)
        Object.assign(
          row,
          reasoningOptions(
            m.reasoning === false ? [] : (m.reasoning_options ?? []),
          ),
        );
      if (m.status !== undefined) {
        check(m.status === null || typeof m.status === "string");
        row.status = ["deprecated", "retired"].includes(m.status)
          ? m.status
          : null;
      }
      if (Object.keys(row).length) rows[key] = row;
    }
    if (Object.keys(rows).length) providers[id] = rows;
  }
  if (!Object.keys(providers).length)
    throw new Error("模型目录没有可识别的数据");
  return providers;
}

// A list of reasoning controls is one declaration. Do not carry an obsolete
// token range or keep levels when the service now advertises only a toggle.
export function mergeDeclaration(
  previous: Declaration | undefined,
  patch: Declaration,
) {
  const result = { ...previous, ...patch };
  // A newly advertised control is positive evidence even if a prior
  // description said there was no reasoning. A denial in this patch wins.
  if (
    patch.reasoning == null &&
    result.reasoning === false &&
    (patch.efforts?.length ||
      patch.toggleThinking ||
      patch.budgetThinking ||
      patch.adaptiveThinking)
  )
    result.reasoning = true;
  if (patch.budgetThinking !== undefined) {
    result.budgetMin = patch.budgetMin;
    result.budgetMax = patch.budgetMax;
  }
  if (result.reasoning === false) {
    result.efforts = [];
    result.budgetThinking = result.toggleThinking = false;
    delete result.budgetMin;
    delete result.budgetMax;
    delete result.adaptiveThinking;
  }
  return result;
}
export function overlay(base: MetadataCatalog, patch: MetadataCatalog) {
  const result = { ...base };
  for (const [provider, additions] of Object.entries(patch)) {
    const rows: Declarations = Object.assign(
      Object.create(null),
      base[provider],
    );
    for (const [key, m] of Object.entries(additions))
      rows[key] = mergeDeclaration(rows[key], m);
    result[provider] = rows;
  }
  return result;
}

// Revalidate both new downloads and earlier local copies using the same schema.
export function toFeed(normalized: MetadataCatalog) {
  const providers: Record<string, ProtocolObject> = {};
  for (const [id, rows] of Object.entries(normalized))
    providers[id] = {
      models: Object.fromEntries(
        Object.entries(rows).map(([key, m]) => [
          key,
          {
            id: key,
            name: m.name,
            limit: {
              context: m.contextWindow,
              input: m.maxInput,
              output: m.maxOutput,
            },
            modalities:
              m.vision == null
                ? undefined
                : { input: m.vision ? ["text", "image"] : ["text"] },
            reasoning: m.reasoning,
            tool_call: m.toolCall,
            status: m.status,
            reasoning_options:
              m.efforts === undefined
                ? undefined
                : [
                    ...(m.toggleThinking ? [{ type: "toggle" }] : []),
                    ...(m.efforts.length
                      ? [{ type: "effort", values: m.efforts }]
                      : []),
                    ...(m.budgetThinking
                      ? [
                          {
                            type: "budget_tokens",
                            min: m.budgetMin,
                            max: m.budgetMax,
                          },
                        ]
                      : []),
                  ],
          },
        ]),
      ),
    };
  return providers;
}
export function compact(data: ProtocolObject) {
  return toFeed(normalize(data));
}
