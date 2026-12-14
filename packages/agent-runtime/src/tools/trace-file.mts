/** A script can generate a large check in the open project. A file supplies
 * stimulus and expectations only, never a target, a command or another path. */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import type { ToolContext } from "./context.mts";
import { CircuitToolError } from "./errors.mts";
import { strictTrace } from "./trace-history.mts";

const MAX_BYTES = 1024 * 1024;
const FIELDS = new Set([
  "ticks",
  "inputs",
  "inputClocks",
  "inputEvents",
  "outputPins",
  "expected",
]);

function invalid(message: string): never {
  throw new CircuitToolError("INVALID_ARGUMENT", message);
}

async function readPlan(context: ToolContext, name: string) {
  const folder = context.folder;
  if (!folder || !name || path.isAbsolute(name))
    invalid("traceFile 需要工程文件夹中的相对路径。");
  try {
    const root = await fs.realpath(folder.path);
    const file = await fs.realpath(context.absolute(name));
    const relative = path.relative(root, file);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative)
    )
      invalid("traceFile 必须位于当前工程文件夹中。");
    if (!(await fs.stat(file)).isFile()) invalid("traceFile 必须是普通文件。");
    const handle = await fs.open(
      file,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > MAX_BYTES)
        invalid("traceFile 需要不超过 1 MiB 的非空普通文件。");
      const bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
        );
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) invalid("读取时 traceFile 已改变。");
      return bytes.subarray(0, offset);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof CircuitToolError) throw error;
    invalid("无法读取 traceFile，请检查工程内的路径。");
  }
}

export async function readTraceFile(
  context: ToolContext,
  args: Record<string, any>,
  previousHash?: string,
) {
  if (
    Object.keys(args).some(
      (k) =>
        !["path", "circuit", "traceFile", "rowStart", "rowLimit"].includes(k),
    )
  )
    invalid("traceFile 只能另给 path、circuit 和分页参数。");
  const bytes = await readPlan(context, args.traceFile);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (previousHash && previousHash !== sha256)
    invalid("traceFile 已改变，不能与原结果比较。请恢复原文件或发起新检查。");
  let plan: Record<string, unknown>;
  try {
    plan = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    invalid("traceFile 应是 UTF-8 JSON 文件。");
  }
  if (
    !plan?.ticks ||
    !plan.outputPins ||
    !plan.expected ||
    Object.keys(plan).some((k) => !FIELDS.has(k)) ||
    !strictTrace.check(plan)
  )
    invalid(
      "traceFile 必须包含有效的 ticks、outputPins、expected，可另给 inputs、inputClocks、inputEvents。",
    );
  return { plan, sha256 };
}
