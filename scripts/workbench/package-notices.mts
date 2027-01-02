import { copyFile, cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The standalone and full desktops both ship the Rust circuit engine.
function circuitNotices(resources: string) {
  return [
    "logisim-rs",
    "zerocopy",
    "logisim-sim-dependencies",
    "circuit-rendering",
  ].map((name) => ({
    source: path.resolve(
      import.meta.dirname,
      "../../config/licenses",
      name + ".txt",
    ),
    installed: path.join(resources, "third-party", name, "LICENSE"),
  }));
}

export async function copyCircuitNotices(resources: string) {
  for (const { source, installed } of circuitNotices(resources))
    await cp(source, installed);
}

export async function verifyCircuitNotices(resources: string) {
  for (const { source, installed } of circuitNotices(resources)) {
    const expected = await readFile(source);
    const actual = await readFile(installed);
    if (!expected.length || !actual.equals(expected))
      throw new Error("Invalid circuit license file: " + installed);
  }
}

// Published npm archives omit these upstream files. Match only the releases
// checked against the lockfile. Packaging must also work without network access.
const piVersion = "1.12.0";
const notices = new Map<string, string>([
  // https://github.com/earendil-works/pi/blob/145f6b3a1f9239e82e587ad60a17290227ae1b55/LICENSE
  ...[
    "agent-core",
    "ai",
    "codemode",
    "coding-agent",
    "mcp",
    "schema",
    "telemetry",
    "tui",
  ].map((name): [string, string] => [
    `@earendil-works/pi-${name}@${piVersion}`,
    "config/licenses/pi.txt",
  ]),
  // https://github.com/lukasbach/headless-tree/blob/800f3a95b816af41dfa906d06e40e477da8e0345/LICENSE
  ["@headless-tree/core@1.8.1", "config/licenses/headless-tree.txt"],
  ["@headless-tree/react@1.8.1", "config/licenses/headless-tree.txt"],
  // https://github.com/nodable/val-parsers/blob/ac48e7ea591da372be023a481875c747535812b3/LICENSE
  ["@nodable/entities@3.1.0", "config/licenses/nodable-entities.txt"],
  // https://github.com/lit/lit/blob/20afabd3c5bfd49fdcdf1b8518e05c7f99a46db6/LICENSE
  ["@lit-labs/ssr-dom-shim@1.6.0", "config/licenses/lit.txt"],
  // These bindings and their wrapper come from the same release.
  // https://github.com/Brooooooklyn/canvas/blob/040880ce4d72e7353319657d816536878fd478f8/LICENSE
  ...[
    "darwin-arm64",
    "darwin-x64",
    "linux-x64-gnu",
    "linux-x64-musl",
    "win32-x64-msvc",
  ].map((target): [string, string] => [
    `@napi-rs/canvas-${target}@1.2.1`,
    "node_modules/@napi-rs/canvas/LICENSE",
  ]),
]);

export async function copyPackageNotices(
  key: string,
  directory: string,
  destination: string,
) {
  const source = notices.get(key);
  if (source)
    await copyFile(
      path.resolve(import.meta.dirname, "../..", source),
      path.join(destination, "LICENSE"),
    );

  // esbuild drops ordinary comments, including the attributions on this code.
  const files =
    key === `@earendil-works/pi-tui@${piVersion}`
      ? ["oklab", "stdin-buffer"]
      : key === `@earendil-works/pi-coding-agent@${piVersion}`
        ? ["utils/ansi"]
        : [];
  for (const file of files) {
    const text = await readFile(
      path.join(directory, "dist", file + ".js"),
      "utf8",
    );
    const header = text.match(/^\/\*[\s\S]*?\*\//)?.[0];
    if (!header?.includes("Copyright"))
      throw new Error("Missing notice in " + key + "/" + file);
    await writeFile(
      path.join(destination, "NOTICE-" + path.basename(file) + ".txt"),
      header + "\n",
    );
  }
}
