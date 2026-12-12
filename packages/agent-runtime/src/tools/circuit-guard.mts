import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

export type ValidateCirc = (relativePath: string) => Promise<void>;
export const isCircPath = (file: string) =>
  file.toLowerCase().endsWith(".circ");

export async function digestFile(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function* circuits(
  directory: string,
  exclude: string,
): AsyncGenerator<string> {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const file = path.join(directory, entry.name);
    if (file === exclude) continue;
    if (entry.isDirectory()) yield* circuits(file, exclude);
    else if (entry.isFile() && isCircPath(file)) yield file;
  }
}

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const copy = (from: string, to: string) =>
  fs.copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);

// On volumes without hard links, keep exclusive creation semantics.
async function publish(from: string, to: string) {
  try {
    await fs.link(from, to);
  } catch (error: any) {
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error.code))
      throw error;
    await copy(from, to);
  }
}

// Recheck the rejected version after claiming it. Publish with link, never
// rename over a file another writer created in the meantime.
async function restore(file: string, rejected: string, backup: string) {
  if (!(await fs.lstat(file)).isFile() || (await digestFile(file)) !== rejected)
    throw new Error("校验期间文件又有改动，已保留当前版本");
  const staging = await fs.mkdtemp(
    path.join(path.dirname(file), ".vibe-file-"),
  );
  const previous = path.join(staging, "previous");
  const candidate = path.join(staging, "candidate");
  let claimed = false;
  try {
    await copy(backup, previous);
    await fs.rename(file, candidate);
    claimed = true;
    if (
      !(await fs.lstat(candidate)).isFile() ||
      (await digestFile(candidate)) !== rejected
    )
      throw new Error("文件又有改动，已保留当前版本");
    await publish(previous, file);
    claimed = false;
  } catch (error) {
    if (claimed) {
      try {
        await publish(candidate, file);
        claimed = false;
      } catch {
        throw new Error(`文件发生冲突，原版本和冲突内容保留在 ${staging}`);
      }
    }
    throw error;
  } finally {
    if (!claimed) await fs.rm(staging, { recursive: true, force: true });
  }
}

// A command may write any circuit in the folder. Keep private, independent
// copies off the JS heap. A failed preflight must not run the command.
export async function guardCircuitCommand<T>(
  root: string,
  validate: ValidateCirc,
  run: () => Promise<T>,
) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "vibe-circuits-"));
  const before = new Map<string, { backup: string; digest: string }>();
  const problems: string[] = [];
  let keep = false;
  const retained = new Set<string>();
  try {
    for await (const file of circuits(root, directory)) {
      const backup = path.join(directory, path.relative(root, file));
      await fs.mkdir(path.dirname(backup), { recursive: true });
      await copy(file, backup);
      before.set(file, { backup, digest: await digestFile(backup) });
    }
    const output = await run();
    try {
      for await (const file of circuits(root, directory)) {
        const relative = path.relative(root, file).split(path.sep).join("/");
        const original = before.get(file);
        const current = await digestFile(file);
        if (current === original?.digest) continue;
        try {
          await validate(relative);
        } catch (error) {
          let action = "缺少命令前的副本，保留文件供修复";
          if (original) {
            try {
              await restore(file, current, original.backup);
              action = "已自动恢复到命令执行前状态";
            } catch (conflict) {
              retained.add(original.backup);
              action = `未自动恢复：${reason(conflict)}。原件副本：${original.backup}`;
            }
          }
          problems.push(`${relative}：${reason(error)}（${action}）`);
        }
      }
    } catch (error) {
      keep = true;
      problems.push(
        `未能完成电路检查：${reason(error)}。命令前的副本保留在 ${directory}`,
      );
    }
    return { output, problems };
  } finally {
    if (!keep && !retained.size)
      await fs.rm(directory, { recursive: true, force: true });
    else if (!keep) {
      for (const { backup } of before.values()) {
        if (!retained.has(backup)) await fs.rm(backup, { force: true });
      }
    }
  }
}
