import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileTools } from "../../packages/agent-runtime/src/tools/files.mts";

const root = await mkdtemp(path.join(tmpdir(), "vibe-write-safety-"));
try {
  const file = path.join(root, "work.circ");
  await writeFile(file, "original");
  const tools = fileTools({ root, assertCurrent() {} });
  const read = tools.find((t) => t.name === "read_file")!.execute;
  const write = tools.find((t) => t.name === "write_file")!.execute;
  const call = (fn: any, args: any, signal?: AbortSignal) =>
    fn("test", args, signal);
  await assert.rejects(
    call(write, { path: "work.circ", content: "unread" }),
    /重新读取/,
  );
  await call(read, { path: "work.circ" });
  await writeFile(file, "user's concurrent edit");
  await assert.rejects(
    call(write, { path: "work.circ", content: "stale" }),
    /重新读取/,
  );
  assert.equal(await readFile(file, "utf8"), "user's concurrent edit");
  await call(read, { path: "work.circ" });
  await call(write, { path: "work.circ", content: "accepted" });
  await call(write, { path: "work.circ", content: "second accepted" });
  assert.equal(await readFile(file, "utf8"), "second accepted");
  const controller = new AbortController();
  const cancelled = fileTools({
    root,
    assertCurrent() {
      queueMicrotask(() => controller.abort());
    },
  });
  const cancelWrite = cancelled.find((t) => t.name === "write_file")!.execute;
  await assert.rejects(
    call(
      cancelWrite,
      { path: "new.circ", content: "cancelled" },
      controller.signal,
    ),
  );
  assert.deepEqual(await readdir(root), ["work.circ"]);
  await call(write, { path: "new.circ", content: "new file" });
  assert.equal(await readFile(path.join(root, "new.circ"), "utf8"), "new file");

  // File writes are checked before publication. Shell writes operate in place.
  let validated = 0;
  const guarded = fileTools({
    root,
    assertCurrent() {},
    async validateCirc(relPath) {
      const content = await readFile(path.join(root, relPath), "utf8");
      validated++;
      if (content.includes("CONCURRENT"))
        await writeFile(file, "newer user edit");
      if (content.includes("BROKEN")) {
        throw new Error("Logisim load error: invalid circ-port");
      }
    },
  });
  const guardedRead = guarded.find((t) => t.name === "read_file")!.execute;
  const guardedWrite = guarded.find((t) => t.name === "write_file")!.execute;
  const guardedExec = guarded.find((t) => t.name === "exec_command")?.execute;
  await call(guardedRead, { path: "work.circ" });
  await assert.rejects(
    call(guardedWrite, { path: "work.circ", content: "BROKEN xml" }),
    /未写入.*Logisim load error/,
  );
  assert.equal(await readFile(file, "utf8"), "second accepted");
  await assert.rejects(
    call(guardedWrite, { path: "missing.circ", content: "BROKEN" }),
    /未写入/,
  );
  await assert.rejects(
    call(guardedWrite, { path: "work.circ", content: "CONCURRENT" }),
    /发生变化/,
  );
  assert.equal(await readFile(file, "utf8"), "newer user edit");
  assert.deepEqual((await readdir(root)).sort(), ["new.circ", "work.circ"]);
  if (guardedExec) {
    const big = "a".repeat(4 * 1024 * 1024 + 1);
    const script = async (data: string, target = "work.circ", fail = false) => {
      await writeFile(path.join(root, "payload"), data);
      const copy =
        process.platform === "win32"
          ? "Copy-Item -Force -LiteralPath payload -Destination "
          : "cp payload ";
      validated = 0;
      const value = await call(guardedExec, {
        command: copy + target + (fail ? "; exit 1" : ""),
      });
      const text = value.content.map((part: any) => part.text).join(" ");
      assert.equal(value.isError, true, text);
      assert.equal(validated, 1, text);
      assert.match(text, /invalid circ-port/);
      return text;
    };
    await writeFile(file, big);
    assert.match(await script("BROKEN"), /已自动恢复/);
    assert.equal(await readFile(file, "utf8"), big);
    await writeFile(file, "small");
    assert.match(await script("BROKEN" + big, "work.circ", true), /已自动恢复/);
    assert.equal(await readFile(file, "utf8"), "small");
    assert.match(await script("BROKEN", "created.CIRC"), /保留文件供修复/);
    assert.equal(
      await readFile(path.join(root, "created.CIRC"), "utf8"),
      "BROKEN",
    );
    const conflict = await script("BROKEN CONCURRENT");
    assert.match(conflict, /未自动恢复/);
    assert.equal(await readFile(file, "utf8"), "newer user edit");
    const saved = conflict.match(/原件副本：(.*)）/)?.[1];
    assert(saved);
    assert.equal(await readFile(saved, "utf8"), "small");
    const dir = path.dirname(saved);
    assert.equal(path.dirname(dir), path.resolve(tmpdir()));
    assert.match(path.basename(dir), /^vibe-circuits-/);
    await rm(dir, { recursive: true, force: true });
  }
  console.log(
    "Verified unread/stale writes, atomic replacement, repeated writes, cancellation and .circ rollback guards.",
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
