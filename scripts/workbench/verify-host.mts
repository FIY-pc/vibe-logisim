import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import path from "node:path";

/** Always try each cleanup. Preserve the original assertion and its stack. */
export async function runAndCleanUp(
  run: () => Promise<unknown>,
  ...cleanup: (() => Promise<unknown> | undefined)[]
) {
  const failures: unknown[] = [];
  for (const step of [run, ...cleanup]) {
    try {
      await step();
    } catch (error) {
      // Startup and stop can observe the same spawn error.
      if (!failures.includes(error)) failures.push(error);
    }
  }
  if (failures.length > 1)
    throw new AggregateError(failures, "Verification and cleanup failed", {
      cause: failures[0],
    });
  if (failures.length) throw failures[0];
}

function exited(child: ChildProcess) {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitUntil<T>(
  child: ChildProcess,
  result: Promise<T>,
  deadline: number,
  name: string,
) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${name}`)),
          deadline - performance.now(),
        );
      }),
    ]);
  } catch (error) {
    // A hung helper or inherited pipe must not hold the test runner open.
    child.stdout?.destroy();
    child.stderr?.destroy();
    if (child.pid && !exited(child)) {
      child.unref();
      try {
        if (!child.kill("SIGKILL") && !exited(child))
          throw new Error(`Could not force stop ${name}`);
      } catch (killError) {
        throw new AggregateError([error, killError], "Forced stop failed", {
          cause: error,
        });
      }
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Attach before startup. A host's inherited pipes can outlive its exit event. */
export function watchHost(
  child: ChildProcess,
  {
    windows = process.platform === "win32",
    timeoutMs = 10_000,
    taskkill = (file: string, args: string[]): ChildProcess =>
      spawn(file, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      }),
  } = {},
) {
  let failure: Error | undefined;
  child.on("error", (error) => (failure ??= error));
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  function check(logs = "") {
    if (exited(child))
      failure ??= new Error(
        `Unexpected host exit (${child.exitCode ?? child.signalCode}) ${logs}`,
      );
    if (failure) throw failure;
  }
  async function stop() {
    const deadline = performance.now() + timeoutMs;
    await runAndCleanUp(
      async () => {
        check();
        if (!child.pid) throw new Error("Host did not start");
        if (!windows) {
          if (!child.kill()) throw failure ?? new Error("Could not stop host");
          return;
        }
        const killer = taskkill(
          path.join(
            process.env.SystemRoot || "C:\\Windows",
            "System32/taskkill.exe",
          ),
          ["/PID", String(child.pid), "/T", "/F"],
        );
        let output = "";
        const collect = (chunk: Buffer) => {
          output = (output + chunk.toString()).slice(-2048);
        };
        killer.stdout?.on("data", collect);
        killer.stderr?.on("data", collect);
        const [code, signal] = await waitUntil(
          killer,
          once(killer, "close"),
          deadline,
          "taskkill",
        );
        if (code !== 0)
          throw new Error(
            `taskkill exited ${code ?? signal}: ${output.trim()}`,
          );
      },
      async () => {
        // A failed taskkill can still be followed by a delayed host exit.
        await waitUntil(child, closed, deadline, "host exit and pipe closure");
        if (failure) throw failure;
        if (!exited(child))
          throw new Error("Host closed without an exit status");
      },
    );
  }
  let stopping: Promise<void> | undefined;
  return { check, stop: () => (stopping ??= stop()) };
}
