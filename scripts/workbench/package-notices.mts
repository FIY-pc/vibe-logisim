import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Published npm archives omit these upstream files. Match only the releases
// checked against the lockfile. Packaging must also work without network access.
const notices = new Map<string, string>([
  // https://github.com/earendil-works/pi/blob/f9a26365568127461c47a07a37dcb42c140a3ac5/LICENSE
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
    `@earendil-works/pi-${name}@1.5.0`,
    "config/licenses/pi.txt",
  ]),
  // https://github.com/standard-webhooks/standard-webhooks/blob/b4d2c14fc5b4ccff3ff271e3b087dff812254c59/libraries/LICENSE
  ["standardwebhooks@1.1.1", "config/licenses/standardwebhooks.txt"],
  // https://github.com/lukasbach/headless-tree/blob/8a96358a139c4793f8e572201fd714d1a2d26e83/LICENSE
  ["@headless-tree/core@1.8.0", "config/licenses/headless-tree.txt"],
  ["@headless-tree/react@1.8.0", "config/licenses/headless-tree.txt"],
  // https://github.com/nodable/val-parsers/blob/ac48e7ea591da372be023a481875c747535812b3/LICENSE
  ["@nodable/entities@3.1.0", "config/licenses/nodable-entities.txt"],
  // https://github.com/lit/lit/blob/20afabd3c5bfd49fdcdf1b8518e05c7f99a46db6/LICENSE
  ["@lit-labs/ssr-dom-shim@1.6.0", "config/licenses/lit.txt"],
  // These bindings and their wrapper come from the same release.
  // https://github.com/Brooooooklyn/canvas/blob/adce718ec8ff82f9e896875752fd621c46b1c04e/LICENSE
  ...[
    "darwin-arm64",
    "darwin-x64",
    "linux-x64-gnu",
    "linux-x64-musl",
    "win32-x64-msvc",
  ].map((target): [string, string] => [
    `@napi-rs/canvas-${target}@1.0.11`,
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
    key === "@earendil-works/pi-tui@1.5.0"
      ? ["oklab", "stdin-buffer"]
      : key === "@earendil-works/pi-coding-agent@1.5.0"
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
