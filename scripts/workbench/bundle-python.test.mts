import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  bundlePython,
  installPythonCommand,
  verifyPythonBundle,
} from "./bundle-python.mts";

const root = path.resolve(import.meta.dirname, "../..");

async function temporary(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "SDK 移动 "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("SDK archive stays self-contained and within the portable extraction budget", async (t) => {
  const dir = await temporary(t);
  const resources = path.join(dir, "resources/workbench");
  const python = await bundlePython(root, resources);
  await writeFile(
    path.join(resources, "product.json"),
    JSON.stringify({ python }),
  );
  await verifyPythonBundle(resources);
  const files = Object.keys(python.members);
  for (const name of [
    "README.md",
    "vibe.py",
    "console.mjs",
    "vibelogisim/py.typed",
    "vibelogisim/project.pyi",
    "vibelogisim/circuit.pyi",
    "vibelogisim/_render.py",
    "examples/register.circ",
    "examples/rows.py",
    "examples/clock.py",
    "examples/inverter.circ",
    "examples/inverter.py",
    "examples/peripherals.py",
    "examples/ram.py",
    "agent.md",
    "zh/agent.md",
    "projects.md",
    "components.md",
    "timing.md",
    "api.md",
    "display/studio/README.md",
  ])
    assert(files.includes(name), name);
  const topics = files.filter(
    (name) =>
      /^[a-z]+\.md$/.test(name) && !["api.md", "protocol.md"].includes(name),
  );
  assert.equal(topics.length, 16);
  assert.deepEqual(
    files.filter((name) => name.startsWith("zh/")).sort(),
    topics.map((name) => "zh/" + name).sort(),
  );
  const modules = (await readdir(path.join(root, "sdk/python/vibelogisim")))
    .filter((name) => name === "py.typed" || /\.pyi?$/.test(name))
    .map((name) => "vibelogisim/" + name);
  assert.deepEqual(
    files.filter((name) => name.startsWith("vibelogisim/")).sort(),
    modules.sort(),
  );
  for (const name of files) {
    if (name !== "vibelogisim/py.typed" && name !== "README.zh.md")
      assert.match(name, /^[A-Za-z0-9_/]+\.(?:pyi?|circ|md|mjs)$/);
    assert(!/^(?:tests\/|install\.py$)/.test(name));
    assert(
      ("Vibe-Logisim-win32-x64/resources/workbench/sdk/python/" + name)
        .length <= 140,
    );
    if (name.endsWith(".md")) {
      const doc = await readFile(
        path.join(resources, "sdk/python", name),
        "utf8",
      );
      for (const [, file] of doc.matchAll(/\]\(([^):#\s]+)(?:#[^)]*)?\)/g))
        assert(
          files.includes(path.posix.join(path.posix.dirname(name), file)),
          name + " -> " + file,
        );
    }
  }
  await installPythonCommand(dir, true);
  const cmd = await readFile(path.join(dir, "vibelogisim.cmd"), "utf8");
  assert.match(cmd, /DisableDelayedExpansion/);
  assert.match(
    cmd,
    /-I -B -S "%~dp0resources\\workbench\\sdk\\python\\vibe\.py" %\*/,
  );
  assert(!cmd.includes("\nset PATH"));
  for (const action of ["", "inspect", "--help", "-h"]) {
    const branch = cmd.indexOf('if "%~1"=="' + action + '" goto native');
    assert(branch >= 0 && branch < cmd.indexOf("in (py.exe)"));
  }
  assert(
    cmd.includes(
      'runtimes\\node\\node.exe" "%~dp0resources\\workbench\\sdk\\python\\console.mjs" %*',
    ),
  );
});

test("SDK refuses missing, replaced or unrelated files and forged member names", async (t) => {
  const dir = await temporary(t);
  const python = await bundlePython(root, dir);
  const write = () =>
    writeFile(path.join(dir, "product.json"), JSON.stringify({ python }));
  await write();
  const sdk = path.join(dir, "sdk/python");
  const skill = "skills/vibe-logisim/SKILL.md";
  const file = path.join(dir, "plugins/codex", skill);
  const original = await readFile(file);
  await writeFile(file, "changed");
  await assert.rejects(verifyPythonBundle(dir), /changed Codex skill/);
  await writeFile(file, original);
  python.skill["unrelated.py"] = "unexpected";
  await write();
  await assert.rejects(verifyPythonBundle(dir), /manifest/);
  delete python.skill["unrelated.py"];
  await write();
  await verifyPythonBundle(dir);
  const extra = path.join(sdk, "private.circ");
  await writeFile(extra, "private");
  await assert.rejects(verifyPythonBundle(dir), /Unexpected/);
  await rm(extra);
  const member = path.join(sdk, "examples/inverter.circ");
  await writeFile(member, "replacement");
  await assert.rejects(verifyPythonBundle(dir), /changed/);
  await rm(member);
  await assert.rejects(verifyPythonBundle(dir), /Missing/);
  python.members["../outside.py"] = "bad";
  await write();
  await assert.rejects(verifyPythonBundle(dir), /manifest/);
});

test(
  "a link in the allowlist cannot add a local file to the distribution",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await temporary(t);
    const sdk = path.join(dir, "sdk/python");
    await mkdir(sdk, { recursive: true });
    const source = path.join(dir, "private");
    await writeFile(source, "private");
    await symlink(source, path.join(sdk, "vibe.py"));
    await assert.rejects(
      bundlePython(dir, path.join(dir, "output")),
      /regular SDK source/,
    );
  },
);

test(
  "portable help and inspect preserve arguments, output and exit status without Python",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await temporary(t);
    const app = path.join(dir, "应用 '甲' & 100%!");
    const resources = path.join(app, "resources/workbench");
    await bundlePython(root, resources);
    await installPythonCommand(app, false);
    const probe =
      "#!/bin/sh\nprintf '%s\\n' \"$@\"\nprintf '诊断\\n' >&2\nexit 7\n";
    for (const name of ["vibe-logisim", "vibe-logisim.exe"])
      await writeFile(path.join(app, name), probe, { mode: 0o755 });
    const label = "甲 乙' & ${name} 100%!";
    const args = ["inspect", label + ".circ", "--circuit", label, "--json"];
    const script = path.join(app, "vibelogisim");
    const bridge = path.join(resources, "sdk/python/console.mjs");
    const run = (binary: string, argv: string[], search = "") =>
      spawnSync(binary, argv, {
        cwd: dir,
        env: { PATH: search },
        encoding: "utf8",
        timeout: 10_000,
      });
    for (const argv of [[], ["-h"], ["--help"], args]) {
      // Also exercise the Windows stdio bridge with a stand-in executable.
      for (const result of [
        run(script, argv),
        run(process.execPath, [bridge, ...argv]),
      ]) {
        assert.equal(result.status, 7, result.stderr);
        assert.equal(result.stdout, ["--sdk", ...argv, ""].join("\n"));
        assert.equal(result.stderr, "诊断\n");
      }
    }
    assert.equal(run(script, ["run", "task.py"]).status, 2);
    await writeFile(path.join(dir, "python3"), probe, { mode: 0o755 });
    for (const command of ["run", "connect", "open"]) {
      const result = run(script, [command, label], dir);
      assert.equal(result.status, 7);
      assert.equal(
        result.stdout,
        [
          "-I",
          "-B",
          "-S",
          path.join(resources, "sdk/python/vibe.py"),
          command,
          label,
          "",
        ].join("\n"),
      );
    }
  },
);
