import { providerFor, type Declarations } from "./catalog-data.mts";
import { accountDeclaration } from "./inventory.mts";
import { isModelId } from "./validate.mts";
import { hasCredential } from "./public-fields.mts";
import type { ProtocolObject } from "../protocol/types.mts";
interface ProbeOptions {
  baseUrl: string;
  apiKey: string;
  api?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  network?: ProtocolObject | null;
}
// Preflight for a user-supplied endpoint: GET {baseUrl}/models lists what it
// offers (null when it has no such list). It runs before anything is written
// to the profile, so a wrong key or an unreachable address is reported in the
// settings form. The connection test itself is one tiny turn through the SDK
// (TurnRunner.probeService). The caller supplies fetch on the same proxy route
// as the model runtime.

const DEFAULT_TIMEOUT_MS = 20000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_MODELS = 10000;
const MAX_PAGES = 100;

// Third-party name heuristics are only a fallback for unstructured lists.
const NON_CHAT_MODEL =
  /(^|[-_/:.])(embed|embedding|embeddings|tts|whisper|transcribe|transcription|dall-e|dalle|image|images|imagen|flux|stable-diffusion|sd3|sdxl|sora|veo|video|audio|realtime|rerank|reranker|moderation|guard|ocr|vision-embedding|voice|speech|music|clip|bge|e5|jina)([-_/:.]|$)/i;

class ProbeError extends Error {
  declare name: string;
  declare code: string;
  declare status: number | null;
  declare hint: string | null;

  constructor(
    code: string,
    message: string,
    {
      status = null,
      hint = null,
    }: { status?: number | null; hint?: string | null } = {},
  ) {
    super(message);
    this.name = "ProbeError";
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

function joinUrl(baseUrl: string, suffix: string) {
  return String(baseUrl).replace(/\/+$/, "") + suffix;
}

async function readBodyText(response: Response, limit = MAX_BODY_BYTES) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    chunks.push(value);
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new ProbeError("size", "模型列表过大");
    }
  }
  return Buffer.concat(chunks.map((chunk: any) => Buffer.from(chunk))).toString(
    "utf8",
  );
}

function parseJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Providers disagree about error envelopes; pull out whatever message exists.
function errorMessageOf(body: any, text: any) {
  const candidate =
    body?.error?.message ??
    body?.error ??
    body?.message ??
    body?.detail ??
    body?.msg;
  if (typeof candidate === "string" && candidate.trim())
    return candidate.trim().slice(0, 300);
  if (
    candidate &&
    typeof candidate === "object" &&
    typeof candidate.message === "string"
  )
    return candidate.message.trim().slice(0, 300);
  const plain = String(text || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain ? plain.slice(0, 200) : "";
}

function withTimeout<T>(
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return run(controller.signal).finally(() => clearTimeout(timer));
}

// One sentence about the route, appended to network-level hints.
function routeHint(network: any) {
  if (!network) return "";
  if (network.unsupported) return `${network.unsupported}，这次是直接连接的。`;
  if (network.proxyUrl)
    return `这次通过${network.source === "env" ? "环境变量里的代理" : "系统代理"} ${network.hostPort} 连接；确认代理软件在运行、节点可用。`;
  return "这次是直接连接（未检测到系统代理）；如果这个接口需要代理，先在代理软件里开启「系统代理」再试。";
}

function networkError(error: any, seconds: any, network: any = null) {
  const route = routeHint(network);
  const name = error?.name || "";
  const cause = error?.cause || error;
  const code = String(cause?.code || "");
  const text = `${code} ${error?.message || ""} ${cause?.message || ""}`;
  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    /ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT|ETIMEDOUT/.test(text)
  ) {
    return new ProbeError("timeout", `接口 ${seconds} 秒没有响应`, {
      hint: `检查地址是否正确、网络是否可达。${route}`.trim(),
    });
  }
  if (
    /ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_AUTH|ERR_MANDATORY_PROXY|ERR_NO_SUPPORTED_PROXIES|ERR_PROXY_CERTIFICATE_INVALID/.test(
      text,
    )
  ) {
    const where = network?.hostPort ? ` ${network.hostPort}` : "";
    if (/ERR_PROXY_AUTH/.test(text))
      return new ProbeError("proxy", `代理${where} 要求账号密码`, {
        hint: "保存前的检测不能带代理账号；可以「跳过检测直接保存」，AI 运行时会使用环境变量里的完整代理地址。",
      });
    return new ProbeError("proxy", `连不上代理${where}`, {
      hint: "代理软件没有运行、端口不对，或节点不可用。修好后重试；不需要代理时在代理软件里关闭「系统代理」。",
    });
  }
  if (
    /ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED/.test(
      text,
    )
  )
    return new ProbeError("network", "找不到这个域名", {
      hint: `检查接口地址是否拼写正确。${network?.proxyUrl ? "" : route}`.trim(),
    });
  if (/ECONNREFUSED|ERR_CONNECTION_REFUSED|ERR_UNSAFE_PORT/.test(text))
    return new ProbeError("network", "连接被拒绝", {
      hint: `端口或地址不对，或者服务没有启动。${network?.proxyUrl ? route : ""}`.trim(),
    });
  if (
    /ECONNRESET|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_EMPTY_RESPONSE|ERR_CONNECTION_ABORTED/.test(
      text,
    )
  )
    return new ProbeError("network", "连接被中断", {
      hint: `接口在响应前断开了连接。${route}`.trim(),
    });
  if (/CERT|ERR_SSL|SSL|TLS|self.signed|UNABLE_TO_VERIFY/i.test(text)) {
    return new ProbeError("network", "HTTPS 连接失败（证书或协议）", {
      hint: "接口证书不可信，或地址写了 https 但服务只有 http；可以换成官方域名或联系接口提供方。",
    });
  }
  if (
    /ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_ADDRESS_UNREACHABLE|ENETUNREACH|EHOSTUNREACH/.test(
      text,
    )
  )
    return new ProbeError("network", "网络不可达", {
      hint: `检查本机网络连接。${route}`.trim(),
    });
  const detail = String(cause?.message || error?.message || "")
    .replace(/^net::/, "")
    .slice(0, 160);
  return new ProbeError(
    "network",
    "无法连接到接口" + (detail ? `：${detail}` : ""),
    { hint: `检查网络和接口地址。${route}`.trim() },
  );
}

function authError(status: any, body: any, text: any, secret: string) {
  const detail = errorMessageOf(body, text);
  return new ProbeError("auth", "API 密钥无效或没有权限", {
    status,
    hint:
      detail && !hasCredential(detail, secret)
        ? `接口返回：${detail}`
        : "重新复制一次密钥，注意不要带空格。",
  });
}

// Follow cursors on the configured endpoint only. A partial response must not
// replace a complete account inventory. One deadline covers every page/body.
async function discoverModels({
  baseUrl,
  apiKey,
  api = "openai-responses",
  fetch: fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  network = null,
}: ProbeOptions) {
  const anthropic = api === "anthropic-messages";
  const provider = providerFor({ baseUrl });
  const router = provider === "openrouter";
  const endpoint = joinUrl(
    baseUrl,
    router
      ? "/models/user"
      : anthropic && !/\/v1\/*$/.test(baseUrl)
        ? "/v1/models"
        : "/models",
  );
  const started = Date.now();
  const ids = new Set<string>();
  const details: Declarations = Object.create(null);
  const cursors = new Set<string>();
  const incomplete = () =>
    new ProbeError("incomplete", "模型列表不完整，仍使用上次的列表");
  let filtered = 0;
  try {
    return await withTimeout(timeoutMs, async (signal) => {
      let query = "";
      for (let page = 0; page < MAX_PAGES; page++) {
        const response = await fetchImpl(endpoint + query, {
          method: "GET",
          headers: anthropic
            ? {
                "x-api-key": apiKey,
                "anthropic-version": "2023-06-01",
                Accept: "application/json",
              }
            : { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
          redirect: "error",
          signal,
        });
        const text = await readBodyText(response);
        const body = parseJson(text);
        if (response.status === 401 || response.status === 403)
          throw authError(response.status, body, text, apiKey);
        if ([404, 405, 501].includes(response.status)) {
          if (page) throw incomplete();
          return null;
        }
        if (!response.ok)
          throw new ProbeError(
            response.status === 429 ? "rate-limit" : "server",
            `读取模型列表失败（HTTP ${response.status}）`,
            { status: response.status },
          );
        const raw = Array.isArray(body?.data)
          ? body.data
          : Array.isArray(body?.models)
            ? body.models
            : Array.isArray(body)
              ? body
              : null;
        if (!raw) {
          if (
            page ||
            text.trimStart().startsWith("[") ||
            text.trimStart().startsWith("{")
          )
            throw incomplete();
          return null;
        }
        let valid = 0;
        for (const item of raw) {
          const id =
            typeof item === "string"
              ? item
              : (item?.id ?? item?.model ?? item?.name);
          if (!isModelId(id) || hasCredential(id, apiKey)) continue;
          valid++;
          const outputs = item?.architecture?.output_modalities;
          if (
            router &&
            (id.endsWith(":batch") ||
              (Array.isArray(outputs) && !outputs.includes("text")))
          ) {
            filtered++;
            continue;
          }
          ids.add(id);
          if (ids.size > MAX_MODELS) throw incomplete();
          if (typeof item === "object") {
            const fields = accountDeclaration(item, api, provider, apiKey);
            if (Object.keys(fields).length) details[id] = fields;
          }
        }
        if (raw.length && !valid) throw incomplete();
        if (body.has_more === true || body.next_page_token) {
          const token = body.next_page_token ?? body.last_id ?? raw.at(-1)?.id;
          if (
            typeof token !== "string" ||
            !token ||
            token.length > 1024 ||
            cursors.has(token)
          )
            throw incomplete();
          cursors.add(token);
          const param = body.next_page_token
            ? "page_token"
            : anthropic
              ? "after_id"
              : "after";
          query = "?" + new URLSearchParams({ [param]: token });
          continue;
        }
        const all = [...ids].sort((a, b) => a.localeCompare(b, "en"));
        const chat = router
          ? all
          : all.filter((id) => !NON_CHAT_MODEL.test(id));
        const models = chat.length ? chat : all;
        return {
          models,
          details,
          filtered: filtered + all.length - models.length,
          elapsedMs: Date.now() - started,
        };
      }
      throw incomplete();
    });
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    throw networkError(error, Math.round(timeoutMs / 1000), network);
  }
}
export { discoverModels, ProbeError };
