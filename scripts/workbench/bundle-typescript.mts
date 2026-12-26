import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";

const directory = "sdk/typescript";
const entry = directory + "/dist/node.js";
const parser = "dist/node/display-parser.js";
const metadata = [
  "package.json",
  "README.md",
  "projects.md",
  "timing.md",
  "api.md",
  "host-api.md",
  "examples/register.circ",
  "examples/rows.mjs",
  "examples/clock.mjs",
  "examples/inverter.circ",
  "examples/peripherals.mjs",
  "examples/ram.mjs",
  "desktop.md",
  "simulation.md",
  "structure.md",
];
const required = [
  ...metadata,
  "dist/index.js",
  "dist/index.d.ts",
  "dist/node.js",
  "dist/node.d.ts",
  parser,
];

// Relative links to implementation files should open the installed modules.
// Tests and application sources outside the package are only in a checkout.
function guide(text: string) {
  return text.replace(
    /\[([^\]\n]+)\]\(([^\s)#:]+\.m?ts)\)/g,
    (_, label, source) =>
      /^(?:\.\/)?[\w-]+\.ts$/.test(source)
        ? "[" + label + "](dist/" + path.posix.basename(source, ".ts") + ".js)"
        : label,
  );
}

// Only inspect regular files under the fixed install path. Manifest keys are
// compared with the resulting inventory and never used as filesystem paths.
async function inventory(target: string) {
  if ((await realpath(target)) !== target)
    throw new Error("Unexpected TypeScript SDK location");
  const members: Record<string, string> = {};
  const entries = await readdir(target, {
    recursive: true,
    withFileTypes: true,
  });
  for (const item of entries) {
    const file = path.join(item.parentPath, item.name);
    const name = path.relative(target, file).split(path.sep).join("/");
    if (
      item.isDirectory() &&
      (name === "examples" || /^dist(?:\/[\w-]+)*$/.test(name))
    )
      continue;
    if (
      !item.isFile() ||
      (!metadata.includes(name) &&
        !/^dist\/(?:[\w-]+\/)*[\w-]+\.(?:d\.ts|js)$/.test(name))
    )
      throw new Error("Unexpected TypeScript SDK file: " + name);
    members[name] = createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
  }
  for (const name of required)
    if (!Object.hasOwn(members, name))
      throw new Error("Missing TypeScript SDK file: " + name);
  return Object.fromEntries(
    Object.entries(members).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export async function bundleTypeScript(root: string, stage: string) {
  const base = await realpath(root);
  const source = path.join(base, directory);
  await mkdir(stage, { recursive: true });
  const target = path.join(await realpath(stage), directory);
  const parent = path.dirname(target);
  await mkdir(parent, { recursive: true });
  if (
    (await realpath(parent)) !== parent ||
    (await realpath(source)) !== source
  )
    throw new Error("Unexpected TypeScript SDK location");
  // Build from the two public entry points into an empty directory. A local
  // dist may be stale or contain unrelated scripts left by development.
  await mkdir(target);
  await promisify(execFile)(
    process.execPath,
    [
      path.join(base, "node_modules/typescript/bin/tsc"),
      "-p",
      path.join(source, "tsconfig.build.json"),
      "--noEmitOnError",
      "--outDir",
      path.join(target, "dist"),
    ],
    { cwd: base, windowsHide: true },
  ).catch((error) => {
    throw new Error(
      "Failed to build TypeScript SDK: " + (error.stdout || error.message),
      { cause: error },
    );
  });
  // The display language belongs to the workbench. A standalone Node package
  // needs the same validator without the source tree or a sibling Python SDK.
  await build({
    absWorkingDir: base,
    entryPoints: ["apps/workbench/src/display/studio/definition.ts"],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    outfile: path.join(target, parser),
  });
  await mkdir(path.join(target, "examples"));
  for (const name of metadata) {
    const file = path.join(source, name);
    if (!(await lstat(file)).isFile() || (await realpath(file)) !== file)
      throw new Error("Expected a regular TypeScript SDK source file: " + name);
    const text = await readFile(file, "utf8");
    await writeFile(
      path.join(target, name),
      name.endsWith(".md") ? guide(text) : text,
      { flag: "wx" },
    );
  }
  return { entry, members: await inventory(target) };
}

export async function verifyTypeScriptBundle(resources: string) {
  const base = await realpath(resources);
  const { typescript } = JSON.parse(
    await readFile(path.join(base, "product.json"), "utf8"),
  );
  if (
    typescript?.entry !== entry ||
    !typescript.members ||
    typeof typescript.members !== "object" ||
    Array.isArray(typescript.members)
  )
    throw new Error("Incomplete TypeScript SDK manifest");
  const members = await inventory(path.join(base, directory));
  for (const [name, hash] of Object.entries(members)) {
    if (typescript.members[name] !== hash)
      throw new Error(
        "Missing, unexpected or changed TypeScript SDK file: " + name,
      );
  }
  if (Object.keys(typescript.members).length !== Object.keys(members).length)
    throw new Error("Missing TypeScript SDK files");
}
