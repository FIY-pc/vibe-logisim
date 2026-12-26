/** Check the installed bindings with the shipped Node and desktop executable. */
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { verifyTypeScriptBundle } from "./bundle-typescript.mts";

// Run outside the development checkout, where TypeScript and node_modules
// cannot hide a missing file in the installed package.
const example = `
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const sdk = pathToFileURL(process.argv[2] + "/");
const { createClient } = await import(new URL("index.js", sdk));
const { Project, Client, Desktop } = await import(new URL("node.js", sdk));
assert.equal(typeof createClient, "function");
assert.equal(typeof Client.prototype.attach, "function");
assert.equal(typeof Desktop.connect, "function");
const doc = await Project.open("反相器.circ");
try {
  const sim = await doc.simulate({ initial: { A: 0 } });
  try {
    assert.equal(sim.read("Y"), 1);
    assert.equal((await sim.set({ A: 1 })).read("Y"), 0);
  } finally {
    await sim.close();
  }
} finally {
  doc.close();
}
`;

export async function verifyTypeScriptInstallation(
  { resources }: { resources: string },
  run: typeof import("./desktop-check.mts").run,
) {
  await verifyTypeScriptBundle(resources);
  const cwd = await mkdtemp(path.join(tmpdir(), "Vibe Node SDK 电路 "));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(env))
      if (/^(?:VIBE_|NODE_|JAVA_|_JAVA_|JDK_|PATH$)/i.test(key))
        delete env[key];
    // In particular, do not supply a backend or resource path. The installed
    // SDK must locate its own executable even with no system Node on PATH.
    env.PATH = path.join(cwd, "no-system-runtimes");
    env.VIBE_WORKBENCH_STATE = path.join(cwd, "state");
    env.VIBE_SDK_CACHE = path.join(cwd, "cache");
    await copyFile(
      path.join(resources, "sdk/python/examples/inverter.circ"),
      path.join(cwd, "反相器.circ"),
    );
    await writeFile(path.join(cwd, "check.mjs"), example);
    const node = path.join(
      resources,
      "runtimes/node",
      process.platform === "win32" ? "node.exe" : "node",
    );
    const sdk = path.join(resources, "sdk/typescript");
    await run(node, ["check.mjs", path.join(sdk, "dist")], { cwd, env });
    for (const name of ["rows", "clock"])
      await run(node, [path.join(sdk, "examples", name + ".mjs")], {
        cwd,
        env,
      });
    await verifyTypeScriptBundle(resources);
    return "inverter";
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}
