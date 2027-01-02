/** Exercise the installed SDK from a disposable directory, without a developer PATH. */
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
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
  const help = invoke("--help");
  if (!help.includes("inspect") || !help.includes("render"))
    throw new Error("Missing inspect or render command");
  if (!help.includes("vibelogisim guide agent"))
    throw new Error("Missing agent quick reference in the launcher help");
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
  return name;
}

async function verifyPeripheralExport(
  resources: string,
  python: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  run: typeof import("./desktop-check.mts").run,
) {
  const sender = path.join(cwd, "制作 甲");
  const recipient = path.join(cwd, "接收 乙");
  await mkdir(sender);
  await run(
    python,
    [
      ...isolated,
      "-X",
      "utf8",
      path.join(resources, "sdk/python/vibe.py"),
      "run",
      path.join(import.meta.dirname, "peripheral_project.py"),
      recipient,
    ],
    { cwd: sender, env },
  );
  await rm(sender, { recursive: true, maxRetries: 3 });
  const library = await readFile(
    path.join(recipient, "logisim/libraries/vibe-peripherals.jar"),
  );
  if (
    !library.equals(
      await readFile(path.join(resources, "native/vibe-peripherals.jar")),
    )
  )
    throw new Error(
      "Exported peripheral library differs from the installed one",
    );

  const java = path.join(resources, "runtimes/java/bin");
  const jar = path.join(resources, "native/Logisim-ITA.jar");
  const classes = path.join(cwd, "classes");
  const options = { cwd: recipient, env };
  await mkdir(classes);
  await run(
    path.join(java, windows ? "javac.exe" : "javac"),
    [
      "-proc:none",
      "-source",
      "8",
      "-target",
      "8",
      "-Xlint:-options",
      "-encoding",
      "UTF-8",
      "-cp",
      jar,
      "-d",
      classes,
      path.resolve(
        import.meta.dirname,
        "../../crates/logisim-runtime/java/tests/PeripheralExportTest.java",
      ),
    ],
    options,
  );
  // ITA must load the extension from the moved .circ, never the classpath.
  await run(
    path.join(java, windows ? "java.exe" : "java"),
    [
      "-Djava.awt.headless=true",
      `-Duser.home=${recipient}`,
      "-cp",
      [jar, classes].join(path.delimiter),
      "PeripheralExportTest",
      "logisim/main.circ",
    ],
    options,
  );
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
    const fixture = options.portable
      ? await inspectPortable(root, sdk, cwd, env)
      : path.join(sdk, "examples/inverter.circ");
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
    // Rendering goes through the installed Python launcher. Native help and
    // inspect above must also work when there is no interpreter on PATH.
    await invoke("render", fixture, "-o", "preview.svg", "--set", "A=1");
    const preview = await readFile(path.join(cwd, "preview.svg"), "utf8");
    if (!preview.startsWith("<svg ") || !preview.includes("<title>A</title>"))
      throw new Error("The installed CLI did not render the requested circuit");
    await invoke("guide", "agent");
    await invoke("guide", "agent", "--lang", "zh");
    await invoke("guide", "projects");
    await invoke("guide", "projects", "--lang", "zh");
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
    if (!manifest.standalone) {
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
      await verifyPeripheralExport(options.resources, python, cwd, env, run);
    }
    await verifyPythonBundle(options.resources);
    return "peripherals";
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}
