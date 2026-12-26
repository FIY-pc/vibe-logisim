/** One transient invitation. The desktop adapter exchanges only one tool call
 * at a time. No discovery, no background reconnect, no replay on failure. */
import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { SDKError } from "./pipe.ts";

const protocol = "2025-11-25";
const pending = "请先在工作台的外部连接中确认本次请求。";
const stale = "电路或视图已改变，请重新调用 inspect_circuit。";
const disconnected = new Set([
  "文件、工程或依赖已改变，连接已关闭。",
  "连接已关闭，请从工作台重新连接。",
]);
export function invalid(): never {
  throw new SDKError("PROTOCOL", "无法核对工作台响应，请检查版本。");
}
function closed() {
  return new SDKError("DISCONNECTED", "工作台连接中断或未获批准，请重新连接。");
}
function toolError(message: unknown): never {
  if (typeof message !== "string") invalid();
  if (message === stale)
    throw new SDKError(
      "STALE",
      "电路或视图已改变，请重新调用 desk.inspect()。",
    );
  throw new SDKError(
    message === pending
      ? "APPROVAL_PENDING"
      : disconnected.has(message)
        ? "DISCONNECTED"
        : "DESKTOP_REJECTED",
    message,
  );
}
type Reply = {
  protocolVersion?: string;
  isError?: boolean;
  content?: { text: string }[];
  structuredContent?: unknown;
};
type Request = Record<string, unknown>;

export class Session {
  #child;
  #closed = false;
  #serial = 0;
  #tail = Promise.resolve();
  #pending?: {
    id: number;
    resolve: (result: Reply) => void;
    reject: (error: Error) => void;
  };
  constructor(executable: string, invitation: string) {
    if (
      !isAbsolute(executable) ||
      (process.platform === "win32" && !/\.exe$/i.test(executable))
    )
      throw new SDKError(
        "INVALID_ARGUMENT",
        "请提供可信桌面应用的可执行文件绝对路径。",
      );
    if (
      typeof invitation !== "string" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(invitation)
    )
      throw new SDKError("INVALID_ARGUMENT", "请使用本次连接的一次性邀请。");
    const child = (this.#child = spawn(executable, ["--mcp", invitation], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    }));
    child.once("error", () =>
      this.#stop(
        new SDKError("DESKTOP_START", "无法启动工作台连接，请检查应用路径。"),
      ),
    );
    const lost = () => this.close();
    child.stdin.on("error", lost);
    child.stdout.on("error", lost);
    child.stdout.on("end", lost);
    child.once("close", lost);
    let input = Buffer.alloc(0);
    child.stdout.on("data", (chunk: Buffer) => {
      if (this.closed) return;
      input = Buffer.concat([input, chunk]);
      const newline = input.indexOf(10);
      try {
        if (input.length > 512 * 1024) invalid();
        if (newline < 0) return;
        const waiting = this.#pending;
        if (!waiting || newline !== input.length - 1) invalid();
        const reply = JSON.parse(input.toString("utf8"));
        input = Buffer.alloc(0);
        if (reply?.jsonrpc !== "2.0" || reply.id !== waiting.id) invalid();
        if (reply.error)
          waiting.reject(
            new SDKError(
              "REQUEST_REJECTED",
              "工作台拒绝了请求，请检查参数与版本。",
            ),
          );
        else if (
          !reply.result ||
          typeof reply.result !== "object" ||
          Array.isArray(reply.result)
        )
          invalid();
        else waiting.resolve(reply.result);
        this.#pending = undefined;
      } catch {
        this.#stop(
          new SDKError("PROTOCOL", "工作台响应格式不符，请检查软件版本。"),
        );
      }
    });
  }
  get closed() {
    return this.#closed;
  }
  close() {
    this.#stop(closed());
  }
  #stop(error: SDKError) {
    if (this.#closed) return;
    this.#closed = true;
    this.#pending?.reject(error);
    this.#pending = undefined;
    this.#child.stdin.destroy();
    this.#child.stdout.destroy();
    this.#child.kill();
  }

  async initialize() {
    const info = await this.#exchange("initialize", {
      protocolVersion: protocol,
      capabilities: {},
      clientInfo: { name: "Vibe Logisim TypeScript SDK", version: "1" },
    });
    if (info.protocolVersion !== protocol) invalid();
    await this.#exchange("notifications/initialized", {}, true);
  }
  #exchange(method: string, params: Request, notification = false) {
    const send = async () => {
      if (this.closed) throw closed();
      const id = notification ? undefined : ++this.#serial;
      let line: string;
      try {
        line = JSON.stringify(
          { jsonrpc: "2.0", method, params, id },
          (_, value) => {
            if (typeof value === "number" && !Number.isFinite(value))
              throw RangeError();
            return value;
          },
        );
      } catch {
        throw new SDKError("INVALID_ARGUMENT", "请传入可编码为 JSON 的参数。");
      }
      if (Buffer.byteLength(line) >= 128 * 1024)
        throw new SDKError("INVALID_ARGUMENT", "请求过大，请拆分后再试。");
      const watchdog = setTimeout(() => this.close(), 35000);
      try {
        return await new Promise<Reply>((resolve, reject) => {
          if (id !== undefined) this.#pending = { id, resolve, reject };
          this.#child.stdin.write(line + "\n", (error) => {
            if (error) reject(closed());
            else if (notification) resolve({});
          });
        });
      } finally {
        clearTimeout(watchdog);
      }
    };
    const result = this.#tail.then(send);
    this.#tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async call<T>(name: string, args: Request): Promise<T> {
    const result = await this.#exchange("tools/call", {
      name,
      arguments: args,
    });
    if (result.isError) toolError(result.content?.[0]?.text);
    const data = result.structuredContent as Request;
    if (!data || typeof data !== "object" || Array.isArray(data)) invalid();
    if (
      name !== "propose_edits" &&
      args.snapshot !== undefined &&
      data.snapshot !== args.snapshot
    )
      invalid();
    if (args.circuit !== undefined && data.circuit !== args.circuit) invalid();
    return data as T;
  }
}
