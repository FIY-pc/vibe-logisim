/** Exercise the installed SDK from a disposable directory, without a developer PATH. */
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { verifyPythonBundle } from "./bundle-python.mts";

const windows = process.platform === "win32";
const isolated = ["-I", "-B", "-S"];

function interpreter() {
  const candidates = windows
    ? [["py.exe", "-3"], ["python.exe"]]
    : [["python3"]];
  for (const [launcher, ...args] of candidates) {
    const check = spawnSync(
      launcher,
      [
        ...args,
        ...isolated,
        "-c",
        'import sys; print(sys.executable.encode("utf-8").hex()) if sys.version_info >= (3, 10) else sys.exit(1)',
      ],
      { encoding: "utf8", windowsHide: true, timeout: 10_000 },
    );
    if (check.status === 0 && /^[0-9a-f]+$/.test(check.stdout.trim())) {
      const command = Buffer.from(check.stdout.trim(), "hex").toString("utf8");
      if (path.isAbsolute(command)) return command;
    }
  }
}

// Quote each argument just once at the cmd.exe boundary, including the
// launcher's own path. Never splice user paths into a command string.
function portableCommand(root: string, args: string[], env: NodeJS.ProcessEnv) {
  if (!windows) return { binary: path.join(root, "vibelogisim"), args, env };
  const variables = { ...env };
  const parts = [path.join(root, "vibelogisim.cmd"), ...args].map(
    (arg, index) => {
      const key = "VL_SDK_ARG" + index;
      variables[key] = arg;
      return `"%${key}%"`;
    },
  );
  return {
    binary: path.join(process.env.SystemRoot!, "System32/cmd.exe"),
    args: ["/d", "/v:off", "/s", "/c", `"${parts.join(" ")}"`],
    env: variables,
  };
}

async function inspectPortable(
  root: string,
  sdk: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  const invoke = (...args: string[]) => {
    const cmd = portableCommand(root, args, env);
    const result = spawnSync(cmd.binary, cmd.args, {
      cwd,
      env: cmd.env,
      encoding: "utf8",
      windowsHide: true,
      windowsVerbatimArguments: windows,
      timeout: 20_000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(
        `Portable CLI failed (${result.status}): ${result.stderr}`,
      );
    return result.stdout;
  };
  if (!invoke("--help").includes("inspect"))
    throw new Error("Missing built-in inspect command");
  const circuit = "主图 甲";
  const name = "电路 '甲' & 100%! (1).circ";
  const sample = await readFile(
    path.join(sdk, "examples/inverter.circ"),
    "utf8",
  );
  await writeFile(
    path.join(cwd, name),
    sample.replaceAll('name="main"', `name="${circuit}"`),
  );
  const report = JSON.parse(
    invoke("inspect", name, "--circuit", circuit, "--json"),
  );
  if (report.main !== circuit || report.circuits?.[0]?.parts?.length !== 3)
    throw new Error("The installed CLI did not inspect the requested circuit");
}

export async function verifyPythonInstallation(
  options: {
    resources: string;
    portable?: boolean;
    expectedEngine: "compatibility" | "rust";
  },
  run: typeof import("./desktop-check.mts").run,
) {
  await verifyPythonBundle(options.resources);
  const cwd = await mkdtemp(path.join(tmpdir(), "Vibe SDK 电路 "));
  try {
    const sdk = path.join(options.resources, "sdk/python");
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(env))
      if (/^(?:VIBE_|PYTHON|NODE_|JAVA_|_JAVA_|JDK_|PATH$)/i.test(key))
        delete env[key];
    env.VIBE_SDK_CACHE = path.join(cwd, "cache");
    env.PATH = path.join(cwd, "no-system-runtimes");
    await writeFile(
      path.join(cwd, "vibelogisim.py"),
      'raise RuntimeError("unexpected import from cwd")',
    );
    const root = path.dirname(path.dirname(options.resources));
    if (options.portable) await inspectPortable(root, sdk, cwd, env);
    const python = interpreter();
    if (!python) {
      console.log(
        "Python 3.10 or later was unavailable. Skipped Python examples.",
      );
      return options.portable ? "inspect" : "manifest";
    }
    const invoke = async (...args: string[]) => {
      if (!options.portable) {
        await run(python, [...isolated, path.join(sdk, "vibe.py"), ...args], {
          cwd,
          env,
        });
      } else {
        const cmd = portableCommand(root, args, env);
        await run(cmd.binary, cmd.args, {
          cwd,
          env: cmd.env,
          windowsVerbatimArguments: windows,
        });
      }
    };
    if (options.portable) {
      if (windows) {
        env.PATH = path.dirname(python);
      } else {
        await symlink(python, path.join(cwd, "python3"));
        env.PATH = cwd;
      }
    }
    await invoke("run", path.join(sdk, "examples/inverter.py"));
    for (const name of ["rows", "clock"])
      await invoke("run", "--example", name);
    await run(
      python,
      [
        ...isolated,
        path.join(sdk, "vibe.py"),
        "inspect",
        path.join(sdk, "examples/inverter.circ"),
      ],
      { cwd, env },
    );
    // Exercise ordinary routing and display validation even without Java.
    await invoke(
      "run",
      path.join(sdk, "examples/repair.py"),
      "接线 '甲' & 100%!.circ",
    );
    const output = "测试 pad.circ";
    await invoke("run", path.join(sdk, "examples/peripherals.py"), output);
    if (
      !(await readFile(path.join(cwd, output), "utf8")).includes(
        "displayDefinition",
      )
    )
      throw new Error("Expected the SDK example to save a display");
    // A standalone build has no bundled toolchain, even while using a separate
    // compatibility pack for simulation. Only full installations build JARs.
    const manifest = JSON.parse(
      await readFile(path.join(options.resources, "product.json"), "utf8"),
    );
    if (!manifest.standalone)
      await run(
        python,
        [
          ...isolated,
          "-X",
          "utf8",
          path.join(import.meta.dirname, "portable_components.py"),
          path.join(sdk, "vibe.py"),
        ],
        { cwd, env },
      );
    await verifyPythonBundle(options.resources);
    return "peripherals";
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}
