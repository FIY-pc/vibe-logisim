import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { mock, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runAndCleanUp, watchHost } from "./verify-host.mts";

function fixture(timeoutMs = 2_000) {
  const processDouble = (pid: number) =>
    Object.assign(new ChildProcess(), {
      pid,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: mock.fn((_signal?: NodeJS.Signals) => true),
      unref: mock.fn(),
    });
  const host = processDouble(137),
    killer = processDouble(138);
  const taskkill = mock.fn((_file: string, _args: string[]) => killer);
  const { check, stop } = watchHost(host, {
    windows: true,
    timeoutMs,
    taskkill,
  });
  return { host, killer, check, stop, taskkill };
}

function close(child: ChildProcess, code: number) {
  Object.assign(child, { exitCode: code });
  child.emit("exit", code, null);
  child.emit("close", code, null);
}

test("one tree kill waits for both taskkill and host pipe closure", async () => {
  const { host, killer, taskkill, stop } = fixture();
  const pending = stop();
  assert.equal(stop(), pending);
  const [binary, args] = taskkill.mock.calls[0].arguments;
  assert.match(binary, /System32[/\\]taskkill[.]exe$/i);
  assert.deepEqual(args, ["/PID", "137", "/T", "/F"]);
  let settled = false;
  const done = pending.then(() => (settled = true));
  close(killer, 0);
  Object.assign(host, { exitCode: 1 });
  host.emit("exit", 1, null);
  await setImmediate();
  assert.equal(settled, false);
  host.emit("close", 1, null);
  await done;
  assert.equal(taskkill.mock.callCount(), 1);
});

test("a delayed host exit cannot turn a failed tree kill into a pass or a second kill", async () => {
  for (const code of [1, 128]) {
    const { host, killer, taskkill, stop } = fixture();
    const pending = stop();
    killer.stdout.write("details ");
    killer.stderr.write("denied");
    close(killer, code);
    setImmediate().then(() => close(host, 1));
    await assert.rejects(
      pending,
      new RegExp(`taskkill exited ${code}: details denied`),
    );
    assert.equal(stop(), pending);
    assert.equal(host.exitCode, 1);
    assert.equal(taskkill.mock.callCount(), 1);
  }
});

test("taskkill success alone cannot satisfy the host deadline", async () => {
  const { host, killer, stop } = fixture(30);
  const pending = stop();
  close(killer, 0);
  await assert.rejects(pending, /Timed out waiting for host exit/);
  assert.deepEqual(host.kill.mock.calls[0].arguments, ["SIGKILL"]);
});

test("a tree failure and a host timeout are both visible, in order", async () => {
  const { host, killer, stop } = fixture(30);
  const pending = stop();
  close(killer, 1);
  await assert.rejects(pending, (error) => {
    assert(error instanceof AggregateError);
    assert.match(error.errors[0].message, /taskkill exited 1/);
    assert.match(error.errors[1].message, /Timed out waiting for host exit/);
    return true;
  });
  assert.equal(host.kill.mock.callCount(), 1);
});

test("a stuck taskkill is bounded even after the host closes", async () => {
  const { host, killer, stop } = fixture(30);
  const pending = stop();
  close(host, 1);
  await assert.rejects(pending, /Timed out waiting for taskkill/);
  assert.deepEqual(killer.kill.mock.calls[0].arguments, ["SIGKILL"]);
  assert.equal(host.kill.mock.callCount(), 0);
});

test("startup and teardown report one failed launch without targeting an old PID", async () => {
  const { host, check, stop, taskkill } = fixture();
  const failure = new Error("spawn failed");
  host.emit("error", failure);
  close(host, 1);
  await assert.rejects(
    runAndCleanUp(async () => check(), stop),
    (error) => error === failure,
  );
  assert.equal(taskkill.mock.callCount(), 0);
});

test("a missing taskkill reports the launch failure even if the host exits", async () => {
  const { host, killer, stop } = fixture();
  const pending = stop();
  close(host, 1);
  Object.assign(killer, { pid: undefined });
  killer.emit("error", new Error("taskkill unavailable"));
  await assert.rejects(pending, /taskkill unavailable/);
});

test("the first failure survives cleanup and all cleanups run", async () => {
  const first = new Error("scenario"),
    second = new Error("cleanup");
  const last = mock.fn(async () => {});
  await assert.rejects(
    runAndCleanUp(
      async () => {
        throw first;
      },
      async () => {
        throw second;
      },
      last,
    ),
    (error) => {
      assert(error instanceof AggregateError);
      assert.equal(error.cause, first);
      assert.deepEqual(error.errors, [first, second]);
      return true;
    },
  );
  assert.equal(last.mock.callCount(), 1);
});

test("stop closes a real host tree with a descendant holding its stderr", async () => {
  const descendant =
    'process.stderr.write("ready"); setTimeout(() => {}, 20000)';
  const script = `
    const child = require("node:child_process").spawn(
      process.execPath, ["-e", ${JSON.stringify(descendant)}],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    process.on("SIGTERM", () => child.kill());
  `;
  const host = spawn(process.execPath, ["-e", script], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  const { stop } = watchHost(host);
  await runAndCleanUp(async () => {
    const [ready] = await once(host.stderr, "data", {
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(ready.toString(), "ready");
  }, stop);
  assert(host.exitCode !== null || host.signalCode !== null);
});
