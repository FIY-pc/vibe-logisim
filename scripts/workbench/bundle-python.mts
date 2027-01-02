import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

// A development checkout may contain student projects, tests, local scripts,
// credentials and virtual environments. Only ship these specific files.
const directory = "sdk/python";
const stubModules = [
  "__main__",
  "_drawing",
  "_preserve",
  "_routing",
  "_snapshot",
  "_terminals",
  "capture",
  "cases",
  "circuit",
  "components",
  "desktop",
  "evidence",
  "fragment",
  "live",
  "memory",
  "peripherals",
  "project",
  "sequence",
  "simulation",
  "vectors",
];
const modules = [
  "__init__",
  "_check",
  "_contract",
  "_coverage",
  "_display",
  "_display_formula",
  "_fragment_nets",
  "_guide",
  "_render",
  "_reuse",
  "_symbol",
  "_transport",
  "errors",
  ...stubModules,
];
const guides = [
  "agent.md",
  "changes.md",
  "components.md",
  "construction.md",
  "continuity.md",
  "desktop.md",
  "events.md",
  "evidence.md",
  "export.md",
  "fragments.md",
  "partial.md",
  "peripherals.md",
  "projects.md",
  "reuse.md",
  "sequence.md",
  "timing.md",
];
const files: Record<string, string> = {};
for (const name of [
  "vibe.py",
  "console.mjs",
  "vibelogisim/py.typed",
  ...modules.map((name) => "vibelogisim/" + name + ".py"),
  ...stubModules.map((name) => "vibelogisim/" + name + ".pyi"),
  "README.md",
  "api.md",
  ...guides,
  ...guides.map((name) => "zh/" + name),
  "examples/batch.py",
  "examples/continuity.py",
  "examples/handshake.py",
  "examples/register.circ",
  "examples/rows.py",
  "examples/clock.py",
  "examples/inverter.circ",
  "examples/inverter.py",
  "examples/peripherals.py",
  "examples/ram.py",
  "examples/register_bank.py",
  "examples/repair.py",
  "examples/reuse.py",
])
  files[name] = directory + "/" + name;
if (existsSync(new URL("../../sdk/python/README.zh.md", import.meta.url)))
  files["README.zh.md"] = directory + "/README.zh.md";
files["display/studio/README.md"] =
  "apps/workbench/src/display/studio/README.md";
files["protocol.md"] = "apps/workbench/src-tauri/src/external/protocol.md";

// Relocate local documentation links from the source tree with their targets.
function guide(name: string, contents: string) {
  return contents.replace(/\]\(([^)\s#:]+)(#[^)]*)?\)/g, (_, file, anchor) => {
    const source = path.posix.join(path.posix.dirname(files[name]), file);
    const link = Object.keys(files).find((key) => files[key] === source);
    if (!link)
      throw new Error(`Missing bundled documentation link in ${name}: ${file}`);
    return (
      "](" +
      path.posix.relative(path.posix.dirname(name), link) +
      (anchor ?? "") +
      ")"
    );
  });
}

const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

const skillFiles = [
  "install.py",
  "skills/vibe-logisim/SKILL.md",
  "skills/vibe-logisim/agents/openai.yaml",
  "skills/vibe-logisim/scripts/vibe.py",
];
const skillDir = "plugins/codex";

export async function bundlePython(root: string, stage: string) {
  const base = await realpath(root);
  const target = path.join(stage, directory);
  const members: Record<string, string> = {};
  for (const [name, relative] of Object.entries(files)) {
    const source = path.join(base, relative);
    if (!(await lstat(source)).isFile() || (await realpath(source)) !== source)
      throw new Error("Expected a regular SDK source file: " + relative);
    let bytes = await readFile(source);
    if (name.endsWith(".md"))
      bytes = Buffer.from(guide(name, bytes.toString()));
    const destination = path.join(target, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes, { flag: "wx" });
    members[name] = digest(bytes);
  }
  const skill: Record<string, string> = {};
  for (const file of skillFiles) {
    const source = path.join(base, skillDir, file);
    if (!(await lstat(source)).isFile() || (await realpath(source)) !== source)
      throw new Error("Expected a regular skill source file: " + file);
    const bytes = await readFile(source);
    const dest = path.join(stage, skillDir, file);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, bytes, { flag: "wx" });
    skill[file] = digest(bytes);
  }
  return { entry: directory + "/vibe.py", minimum: "3.10", members, skill };
}

// Check the actual installed tree, including byte identity, without requiring
// Python to build the desktop. Never use paths supplied by the manifest for I/O.
export async function verifyPythonBundle(resources: string) {
  const { python } = JSON.parse(
    await readFile(path.join(resources, "product.json"), "utf8"),
  );
  const target = path.join(resources, directory);
  const expected = Object.keys(files).sort().join("\n");
  if (
    python?.entry !== directory + "/vibe.py" ||
    python.minimum !== "3.10" ||
    Object.keys(python.members ?? {})
      .sort()
      .join("\n") !== expected ||
    Object.keys(python.skill ?? {})
      .sort()
      .join("\n") !== [...skillFiles].sort().join("\n")
  )
    throw new Error("Incomplete Python SDK manifest");
  const plugin = path.join(resources, skillDir);
  const seen = new Set(skillFiles);
  for (const item of await readdir(plugin, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (item.isDirectory()) continue;
    const file = path.join(item.parentPath, item.name);
    const name = path.relative(plugin, file).split(path.sep).join("/");
    if (
      !item.isFile() ||
      !seen.delete(name) ||
      digest(await readFile(file)) !== python.skill?.[name]
    )
      throw new Error("Unexpected or changed Codex skill file: " + name);
  }
  if (seen.size) throw new Error("Missing Codex skill files");
  const actual: string[] = [];
  for (const item of await readdir(target, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (item.isDirectory()) continue;
    const file = path.join(item.parentPath, item.name);
    const name = path.relative(target, file).split(path.sep).join("/");
    if (!item.isFile() || !Object.hasOwn(files, name))
      throw new Error("Unexpected Python SDK file: " + name);
    if (digest(await readFile(file)) !== python.members[name])
      throw new Error("Python SDK file changed: " + name);
    actual.push(name);
  }
  if (actual.sort().join("\n") !== expected)
    throw new Error("Missing Python SDK files");
}

export async function installPythonCommand(portable: string, windows: boolean) {
  if (windows) {
    const script = [
      "@echo off",
      "setlocal DisableDelayedExpansion",
      'if "%~1"=="" goto native',
      'if "%~1"=="inspect" goto native',
      'if "%~1"=="--help" goto native',
      'if "%~1"=="-h" goto native',
      'for %%P in (py.exe) do set "launcher=%%~$PATH:P"',
      "if defined launcher goto launch",
      'for %%P in (python.exe) do set "launcher=%%~$PATH:P"',
      "if not defined launcher goto missing",
      '"%launcher%" -I -B -S "%~dp0resources\\workbench\\sdk\\python\\vibe.py" %*',
      "exit /b %errorlevel%",
      ":launch",
      '"%launcher%" -3 -I -B -S "%~dp0resources\\workbench\\sdk\\python\\vibe.py" %*',
      "exit /b %errorlevel%",
      ":missing",
      "echo This command requires Python 3.10 or later. 1>&2",
      "exit /b 2",
      ":native",
      'set "NODE_OPTIONS="',
      'set "NODE_PATH="',
      '"%~dp0resources\\workbench\\runtimes\\node\\node.exe" "%~dp0resources\\workbench\\sdk\\python\\console.mjs" %*',
      "exit /b %errorlevel%",
      "",
    ].join("\r\n");
    await writeFile(path.join(portable, "vibelogisim.cmd"), script);
  } else {
    const script = [
      "#!/bin/sh",
      "set -eu",
      'app=$(CDPATH="" cd -P -- "${0%/*}" && pwd)',
      'case "${1-}" in',
      '  ""|inspect|--help|-h) exec "$app/vibe-logisim" --sdk "$@" ;;',
      "esac",
      'command -v python3 >/dev/null || { echo "This command requires Python 3.10 or later." >&2; exit 2; }',
      'exec python3 -I -B -S "$app/resources/workbench/sdk/python/vibe.py" "$@"',
      "",
    ].join("\n");
    const file = path.join(portable, "vibelogisim");
    await writeFile(file, script);
    await chmod(file, 0o755);
  }
}
