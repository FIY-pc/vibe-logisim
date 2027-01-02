import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyCircuitNotices } from "./package-notices.mts";
import { verifyPythonInstallation } from "./verify-python.mts";
import { verifyTypeScriptInstallation } from "./verify-typescript.mts";
import { retryWindowsFileOperation } from "./windows-file-operation.mts";

export type SimulationEngine = "rust" | "compatibility";
export type DesktopReport = {
  schema: number;
  version: string;
  resources: string;
  frontend: boolean;
  nativeSimulation: boolean;
  simulationEngine?: SimulationEngine;
  builtinRuntime: boolean;
  recovered: boolean;
  documentId: string;
  revision: string;
  stage?: string;
  error?: string;
};

export async function cleanupDesktop(
  directory: string,
  priorFailure?: unknown,
) {
  try {
    await retryWindowsFileOperation(() =>
      // A WebKit helper can still write cache entries as the window closes.
      // Retry transient ENOTEMPTY without hiding persistent cleanup failures.
      rm(directory, {
        recursive: true,
        force: true,
        maxRetries: process.platform === "win32" ? 0 : 3,
      }),
    );
  } catch (error) {
    if (priorFailure === undefined) throw error;
    // Do not replace the original application failure with a WebView2 lock.
    const code = (error as NodeJS.ErrnoException).code;
    console.error(
      `Temporary desktop cleanup also failed (${["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(code || "") ? code : "filesystem-error"}); the original check failure is retained.`,
    );
  }
}

async function deadline<T>(operation: Promise<T>, message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function run(
  binary: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeout?: number;
    windowsVerbatimArguments?: boolean;
  } = {},
) {
  await new Promise<void>((resolve, reject) => {
    // spawn's own timeout kills only the parent. Keep a single deadline that
    // terminates the whole tree before the caller removes its installation.
    const { timeout = 150_000, ...spawnOptions } = options;
    const child = spawn(binary, args, {
      stdio: "inherit",
      detached: process.platform !== "win32",
      ...spawnOptions,
    });
    let timedOut = false;
    const closed = new Promise<void>((resolve) =>
      child.once("close", () => resolve()),
    );
    const timer = setTimeout(() => {
      timedOut = true;
      const terminate = async () => {
        if (process.platform === "win32" && child.pid) {
          const killer = spawn(
            path.join(
              process.env.SystemRoot || "C:\\Windows",
              "System32/taskkill.exe",
            ),
            ["/PID", String(child.pid), "/T", "/F"],
            { stdio: "ignore", windowsHide: true },
          );
          try {
            await deadline(
              new Promise<void>((resolve, reject) => {
                killer.once("error", reject);
                killer.once("close", (code) => {
                  if (
                    code === 0 ||
                    child.exitCode !== null ||
                    child.signalCode !== null
                  )
                    resolve();
                  else
                    reject(
                      new Error(
                        `Windows process tree termination exited ${code}`,
                      ),
                    );
                });
              }),
              "Windows process tree termination did not finish",
            );
          } finally {
            if (killer.exitCode === null && killer.signalCode === null)
              killer.kill();
          }
        } else if (child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        }
        await deadline(closed, "Timed-out desktop process did not close");
      };
      void terminate().then(
        () => reject(new Error(`${path.basename(binary)} timed out`)),
        reject,
      );
    }, timeout);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) return;
      code === 0
        ? resolve()
        : reject(
            new Error(`${path.basename(binary)} exited ${code ?? signal}`),
          );
    });
  });
}

// Verify the installed runtime and its corresponding source archive.
async function checkCompatibilityFiles(resources: string) {
  const product = JSON.parse(
    await readFile(path.join(resources, "product.json"), "utf8"),
  );
  const runtime = "native/Logisim-ITA.jar";
  const source = "third-party/logisim/source.tar.gz";
  const peripherals = "native/vibe-peripherals.jar";
  const folder = product.standalone
    ? path.join(resources, "compatibility")
    : resources;
  const files = product.standalone
    ? JSON.parse(
        await readFile(path.join(folder, "compatibility.json"), "utf8"),
      ).members
    : {
        [runtime]: product.logisim,
        [source]: product.source,
        [peripherals]: { sha256: product.peripheralsJarSha256 },
      };
  for (const name of [runtime, source, peripherals]) {
    const bytes = await readFile(path.join(folder, name));
    assert(bytes.length > 0, `Empty installed file: ${name}`);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      files[name]?.sha256,
      `Installed file differs from its manifest: ${name}`,
    );
  }
}

export async function checkDesktop(options: {
  binary: string;
  state: string;
  report: string;
  resources: string;
  expectedEngine: SimulationEngine;
  portable?: boolean;
  previous?: DesktopReport;
  legacyBaseline?: "26.11.4";
}): Promise<DesktopReport> {
  await mkdir(options.state, { recursive: true });
  await mkdir(path.dirname(options.report), { recursive: true });
  await rm(options.report, { force: true });
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key.toLowerCase() === "path" ||
      key.startsWith("VIBE_LOGISIM_") ||
      [
        "VIBE_WORKBENCH_RESOURCES",
        "VIBE_VERIFY_HOST",
        "NODE_PATH",
        "NODE_OPTIONS",
        "JAVA_HOME",
        "JAVA_TOOL_OPTIONS",
        "_JAVA_OPTIONS",
      ].includes(key)
    )
      delete env[key];
  }
  Object.assign(env, {
    PATH: path.join(options.state, "no-system-runtimes"),
    VIBE_WORKBENCH_STATE: options.state,
    VIBE_WORKBENCH_INSTALL_CHECK: options.report,
    VIBE_LOGISIM_NO_UPDATE_CHECK: "1",
  });
  if (options.portable) env.VIBE_WORKBENCH_RESOURCES = options.resources;
  let failure: unknown;
  try {
    // macOS tmpdir starts with /var -> /private/var. Tauri deliberately refuses
    // executable paths containing symlinks; launch the real bundle path.
    const binary =
      process.platform === "darwin"
        ? await realpath(options.binary)
        : options.binary;
    await run(binary, [], { cwd: options.state, env });
  } catch (error) {
    failure = error;
  }
  let report: DesktopReport;
  try {
    report = JSON.parse(await readFile(options.report, "utf8"));
  } catch {
    throw (
      failure ||
      new Error("Desktop did not write its installation check report")
    );
  }
  // CI artifacts describe synthetic checks, without machine paths or document identifiers.
  const artifact = {
    schema: report.schema,
    version: report.version,
    frontend: report.frontend === true,
    nativeSimulation: report.nativeSimulation === true,
    simulationEngine:
      report.simulationEngine === "rust" ||
      report.simulationEngine === "compatibility"
        ? report.simulationEngine
        : undefined,
    builtinRuntime: report.builtinRuntime === true,
    recovered: report.recovered === true,
    stage: [
      "frontend",
      "recovery",
      "import",
      "simulation",
      "runtime",
      "shutdown",
      "complete",
    ].includes(report.stage || "")
      ? report.stage
      : "unknown",
    success: false,
  };
  await writeFile(options.report, JSON.stringify(artifact, null, 2) + "\n");
  assert(!report.error, `Installed desktop ${artifact.stage}: ${report.error}`);
  if (failure) throw failure;
  assert.equal(report.schema, 1);
  if (!options.legacyBaseline)
    assert.equal(
      report.stage,
      "complete",
      "Installed desktop did not finish shutdown",
    );
  assert.equal(
    report.frontend,
    true,
    "Packaged frontend must mount and complete IPC",
  );
  assert.equal(
    report.nativeSimulation,
    true,
    "Installed simulator must evaluate both NOT vectors",
  );
  if (options.legacyBaseline) {
    // This release predates engine selection and bundled SDKs. Its native
    // simulation and runtime still have to pass before we can test migration.
    assert.equal(options.previous, undefined);
    assert.equal(report.version, options.legacyBaseline);
    assert.equal(report.simulationEngine, undefined);
  } else {
    assert.equal(
      report.simulationEngine,
      options.expectedEngine,
      "Installed simulation must use the expected engine",
    );
  }
  assert.equal(
    report.builtinRuntime,
    true,
    "Bundled Node must start the runtime",
  );
  const canonical = async (file: string) => {
    const resolved = await realpath(file);
    return path.toNamespacedPath(resolved);
  };
  assert.equal(
    await canonical(report.resources),
    await canonical(options.resources),
    "Desktop resolved resources outside its installed package",
  );
  assert.equal(report.recovered, Boolean(options.previous));
  assert.match(report.documentId, /\S/);
  assert.match(report.revision, /\S/);
  if (options.previous) {
    assert.equal(
      report.documentId,
      options.previous.documentId,
      "Restart/upgrade changed draft identity",
    );
    assert.equal(
      report.revision,
      options.previous.revision,
      "Restart/upgrade changed draft source",
    );
  }
  const restarted =
    options.previous?.version === report.version &&
    options.previous.simulationEngine === options.expectedEngine;
  if (!options.legacyBaseline && !restarted) {
    await verifyCircuitNotices(report.resources);
    if (options.expectedEngine === "compatibility")
      await checkCompatibilityFiles(report.resources);
  }
  const python =
    options.legacyBaseline || restarted
      ? undefined
      : await verifyPythonInstallation(options, run);
  const typescript =
    options.legacyBaseline || restarted
      ? undefined
      : await verifyTypeScriptInstallation(options, run);
  await writeFile(
    options.report,
    JSON.stringify(
      { ...artifact, python, typescript, success: true },
      null,
      2,
    ) + "\n",
  );
  return report;
}
