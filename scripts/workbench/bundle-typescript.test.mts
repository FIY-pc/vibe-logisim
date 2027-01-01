import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  access,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { bundlePython } from "./bundle-python.mts";
import {
  bundleTypeScript,
  verifyTypeScriptBundle,
} from "./bundle-typescript.mts";

const root = path.resolve(import.meta.dirname, "../..");
async function temporary(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), "Vibe SDK 移动 "));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));
  return directory;
}

test("the private desktop SDK supplies both ESM exports outside the checkout", async (t) => {
  const temp = await temporary(t);
  const resources = path.join(temp, "resources/workbench");
  const typescript = await bundleTypeScript(root, resources);
  const python = await bundlePython(root, resources);
  await writeFile(
    path.join(resources, "product.json"),
    JSON.stringify({ python, typescript }),
  );
  await verifyTypeScriptBundle(resources);
  const sdk = path.join(resources, "sdk/typescript");
  const manifest = JSON.parse(
    await readFile(path.join(sdk, "package.json"), "utf8"),
  );
  assert.equal(manifest.private, true);
  assert.equal(manifest.version, undefined);
  const node = await import(
    pathToFileURL(path.join(resources, typescript.entry)).href
  );
  assert.equal(typeof node.Project.open, "function");
  assert.equal(typeof node.Desktop.connect, "function");
  for (const name of [
    "examples/ram.mjs",
    "examples/register.circ",
    "examples/rows.mjs",
    "examples/clock.mjs",
    "examples/inverter.circ",
    "examples/peripherals.mjs",
    "projects.md",
    "timing.md",
    "api.md",
    "host-api.md",
  ])
    assert.ok(Object.hasOwn(typescript.members, name), name);
  for (const name of Object.keys(typescript.members)) {
    assert(
      ("Vibe-Logisim-win32-x64/resources/workbench/sdk/typescript/" + name)
        .length <= 140,
      name,
    );
    if (!name.endsWith(".md")) continue;
    const text = await readFile(path.join(sdk, name), "utf8");
    for (const [, link] of text.matchAll(/\]\(([^):#\s$`]+)(?:#[^)]*)?\)/g)) {
      await access(path.join(sdk, link));
    }
  }
  // Copy, rather than link, so package exports and runtime imports cannot
  // accidentally resolve back to source files or checkout dependencies.
  const consumer = path.join(temp, "consumer");
  await cp(sdk, path.join(consumer, "node_modules/@vibe-logisim/sdk"), {
    recursive: true,
  });
  const source = `
    import { createClient } from "@vibe-logisim/sdk";
    import { Project, Client, Vectors, Desktop } from "@vibe-logisim/sdk/node";
    if (![createClient, Project.open, Client.prototype.attach, Vectors, Desktop.connect].every(v => typeof v === "function")) throw new Error("missing SDK export");
  `;
  await writeFile(path.join(consumer, "check.mts"), source);
  // The examples can also be pasted into a strict TypeScript ESM project.
  for (const name of ["rows", "clock"])
    await copyFile(
      path.join(sdk, "examples", name + ".mjs"),
      path.join(consumer, name + ".mts"),
    );
  const run = promisify(execFile);
  await run(
    process.execPath,
    [
      path.join(root, "node_modules/typescript/bin/tsc"),
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "--lib",
      "ES2024",
      "--strict",
      "--typeRoots",
      path.join(root, "node_modules/@types"),
      "--types",
      "node",
      "check.mts",
      "rows.mts",
      "clock.mts",
    ],
    { cwd: consumer },
  ).catch((e) => assert.fail(e.stdout || e.message));
  await run(process.execPath, ["check.mjs"], { cwd: consumer });
  const { parseDisplay } = await import(
    pathToFileURL(
      path.join(
        consumer,
        "node_modules/@vibe-logisim/sdk/dist/node/display-parser.js",
      ),
    ).href
  );
  const screen = {
    version: 1,
    size: [320, 180],
    inputs: [{ name: "A", width: 1 }],
    update: "live",
    layers: [],
  };
  assert.deepEqual(parseDisplay(JSON.stringify(screen)), screen);
  assert.throws(() =>
    parseDisplay(
      JSON.stringify({ ...screen, update: { onChange: "missing" } }),
    ),
  );
});

test("a fresh build ignores stale output and unrelated files and detects tampering", async (t) => {
  const temp = await temporary(t);
  const source = path.join(temp, "sdk/typescript");
  await symlink(
    path.join(root, "node_modules"),
    path.join(temp, "node_modules"),
    "junction",
  );
  await mkdir(path.join(source, "dist"), { recursive: true });
  const studio = path.join(temp, "apps/workbench/src/display/studio");
  await mkdir(studio, { recursive: true });
  await writeFile(
    path.join(studio, "definition.ts"),
    "export function parseDisplay(text:string){return JSON.parse(text);}",
  );
  for (const name of [
    "package.json",
    "tsconfig.json",
    "tsconfig.build.json",
    "README.md",
    "projects.md",
    "timing.md",
    "api.md",
    "host-api.md",
    "desktop.md",
    "simulation.md",
    "structure.md",
  ])
    await copyFile(
      path.join(root, "sdk/typescript", name),
      path.join(source, name),
    );
  await cp(
    path.join(root, "sdk/typescript/examples"),
    path.join(source, "examples"),
    { recursive: true },
  );
  await writeFile(path.join(source, "dist/node.js"), 'throw Error("stale");');
  await writeFile(path.join(source, "dist/extra.js"), "throw Error();");
  await writeFile(path.join(source, "personal.ts"), "throw Error();");
  await writeFile(path.join(source, "node.ts"), "export const current = 42;");
  await writeFile(path.join(source, "index.ts"), "export const host = true;");
  const resources = path.join(temp, "stage");
  const typescript = await bundleTypeScript(temp, resources);
  const write = () =>
    writeFile(
      path.join(resources, "product.json"),
      JSON.stringify({ typescript }),
    );
  await write();
  await verifyTypeScriptBundle(resources);
  const modules = Object.keys(typescript.members).filter((name) =>
    name.startsWith("dist/"),
  );
  assert.deepEqual(modules, [
    "dist/index.d.ts",
    "dist/index.js",
    "dist/node.d.ts",
    "dist/node.js",
    "dist/node/display-parser.js",
  ]);
  const file = path.join(resources, typescript.entry);
  assert.equal((await import(pathToFileURL(file).href)).current, 42);
  await assert.rejects(bundleTypeScript(temp, resources), { code: "EEXIST" });
  typescript.members["../../arbitrary"] = "forged";
  await write();
  await assert.rejects(verifyTypeScriptBundle(resources), /Missing/);
  delete typescript.members["../../arbitrary"];
  await write();
  const extra = path.join(path.dirname(file), "extra.js");
  await writeFile(extra, "throw Error();");
  await assert.rejects(verifyTypeScriptBundle(resources), /unexpected/);
  await rm(extra);
  await writeFile(file, "changed");
  await assert.rejects(verifyTypeScriptBundle(resources), /changed/);
  await rm(file);
  await assert.rejects(verifyTypeScriptBundle(resources), /Missing/);
  if (process.platform !== "win32") {
    await symlink(path.join(source, "dist/node.js"), file);
    await assert.rejects(verifyTypeScriptBundle(resources), /Unexpected/);
  }
});
