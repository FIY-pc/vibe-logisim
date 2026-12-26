import {
  operations,
  results,
  version,
  type Operation,
} from "../generated/service.ts";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

/**
 * Node SDK failure with a machine-readable `code`. Inspect the code before retrying
 * an operation, especially after a workbench edit.
 */
export class SDKError extends Error {
  /** Reason such as `NOT_FOUND`, `AMBIGUOUS`, `STALE_REVISION` or `STALE_WORKSPACE`. */
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SDKError";
    this.code = code;
  }
}

function validReply(op: Operation, data: unknown) {
  const object = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  const kind = operations[op].result;
  switch (kind) {
    case "string":
      return typeof data === "string";
    case "array":
      return Array.isArray(data);
    case "object":
      return object(data);
    case "outline":
      return object(data) || typeof data === "string";
    case "null":
      return data === null;
    case "stopped":
      return data === true || (object(data) && data.stopped === true);
    case "commit":
      if (object(data) && data.detached === true) return object(data.receipt);
      return (
        object(data) &&
        results.document.every((key) => Object.hasOwn(data, key))
      );
    default:
      return (
        object(data) && results[kind].every((key) => Object.hasOwn(data, key))
      );
  }
}

// Resolve only the executable paired with this SDK. A caller selecting
// another binary explicitly owns its environment and resources.
function bundled() {
  if (process.env.VIBE_SDK_APP || process.env.VIBE_SDK_BIN) return;
  const dir = resolve(import.meta.dirname, "..");
  const pkg = basename(dir) === "dist" ? dirname(dir) : dir;
  if (basename(pkg) !== "typescript" || basename(dirname(pkg)) !== "sdk")
    return;
  const resources = resolve(pkg, "../..");
  if (!existsSync(resolve(resources, "product.json"))) {
    if (existsSync(resolve(resources, "sdk/python/display")))
      throw new SDKError("BACKEND", "缺少配套的桌面资源清单");
    return;
  }
  const parent = dirname(resources),
    portable = basename(parent) === "resources";
  let app: string;
  if (process.platform === "win32") {
    app = resolve(parent, "vibe-logisim-app.exe");
    if (portable && !existsSync(app))
      app = resolve(parent, "../vibe-logisim.exe");
  } else if (process.platform === "darwin")
    app = resolve(parent, "../MacOS/vibe-logisim-app");
  else
    app = resolve(
      parent,
      portable ? "../vibe-logisim" : "../../bin/vibe-logisim-app",
    );
  if (!existsSync(app))
    throw new SDKError(
      "BACKEND",
      "找不到配套的桌面程序，请保持完整的安装或解压目录",
    );
  return { app, resources };
}

function executable() {
  if (process.env.VIBE_SDK_BIN) return resolve(process.env.VIBE_SDK_BIN);
  const name = process.platform === "win32" ? "vibe-sdk.exe" : "vibe-sdk";
  const parent = resolve(import.meta.dirname, "..");
  const pkg = basename(parent) === "dist" ? dirname(parent) : parent;
  if (basename(pkg) !== "typescript" || basename(dirname(pkg)) !== "sdk")
    return name;
  for (const profile of ["debug", "release"]) {
    const file = resolve(pkg, "../..", "target", profile, name);
    if (existsSync(file)) return file;
  }
  return name;
}

// A pipe belongs to a single branch. The protocol is ordered and has no
// request IDs. Do not replay a request when the adapter goes away.
export class Pipe {
  #child;
  #queue: {
    op: Operation;
    resolve: (result: unknown) => void;
    reject: (error: Error) => void;
  }[] = [];
  #error?: SDKError;
  constructor(desktop: boolean) {
    const local = bundled();
    const app = process.env.VIBE_SDK_APP || local?.app;
    const child = (this.#child = spawn(
      app || executable(),
      desktop ? ["--workspace-stdio"] : app ? ["--sdk-stdio"] : [],
      {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
        env: local
          ? { ...process.env, VIBE_WORKBENCH_RESOURCES: local.resources }
          : process.env,
      },
    ));
    const failed = () =>
      this.#stop(
        new SDKError("BACKEND", "无法连接电路服务，请检查程序路径和连接。"),
      );
    child.on("error", failed);
    child.stdin.on("error", failed);
    child.stdout.on("error", failed);
    const lines = createInterface({ input: child.stdout });
    lines.on("close", failed);
    lines.on("error", failed);
    lines.on("line", (line) => {
      if (this.#error) return;
      try {
        const data = JSON.parse(line);
        if (data?.sdkVersion !== version) throw new Error();
        const pending = this.#queue[0];
        if (
          pending &&
          !Object.hasOwn(data, "result") &&
          typeof data?.error?.code === "string" &&
          typeof data.error.message === "string"
        ) {
          pending.reject(new SDKError(data.error.code, data.error.message));
        } else if (
          pending &&
          data &&
          typeof data === "object" &&
          "result" in data &&
          !("error" in data) &&
          validReply(pending.op, data.result)
        ) {
          pending.resolve(data.result);
        } else throw new Error();
        this.#queue.shift();
      } catch {
        this.#stop(new SDKError("PROTOCOL", "无法读取电路服务的答复。"));
      }
    });
  }
  get closed() {
    return !!this.#error;
  }
  request<T>(op: Operation, args: object = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.#error) return reject(this.#error);
      if (
        !Object.hasOwn(operations, op) ||
        !operations[op].required.every(
          (k) => Object.hasOwn(args, k) && Reflect.get(args, k) !== undefined,
        )
      ) {
        return reject(
          new SDKError("INVALID_REQUEST", "不完整的开发库请求 " + op),
        );
      }
      const line =
        JSON.stringify({ ...args, op, sdkVersion: version }, (_, v) => {
          if (typeof v === "number" && !Number.isFinite(v))
            throw new TypeError("数值必须有限");
          return v;
        }) + "\n";
      this.#queue.push({ op: op, resolve: (v) => resolve(v as T), reject });
      this.#child.stdin.write(line);
    });
  }
  #stop(error: SDKError) {
    if (this.#error) return;
    this.#error = error;
    for (const item of this.#queue.splice(0)) item.reject(error);
    this.#child.stdin.end();
    const proc = this.#child;
    if (proc.exitCode === null && proc.signalCode === null) {
      const timer = setTimeout(() => proc.kill(), 8000).unref();
      proc.once("close", () => clearTimeout(timer));
    }
  }
  close() {
    this.#stop(new SDKError("CLOSED", "连接已关闭"));
  }
}

export async function saveImage(path: string, png: string) {
  if (typeof png !== "string") throw new SDKError("PROTOCOL", "缺少图片数据");
  const bytes = Buffer.from(png, "base64");
  if (
    bytes.length < 8 ||
    bytes.toString("base64") !== png ||
    bytes.readUInt32BE(0) !== 0x89504e47 ||
    bytes.readUInt32BE(4) !== 0x0d0a1a0a
  )
    throw new SDKError("PROTOCOL", "无效的 PNG 数据");
  await writeFile(path, bytes, { flag: "wx" });
}
