/** Bundle the TypeScript runtime as a single ESM worker plus reference data. */
import { build } from "esbuild";
import {
  mkdir,
  readFile,
  writeFile,
  copyFile,
  readdir,
  rm,
  cp,
} from "node:fs/promises";
import path from "node:path";
import { copyPackageNotices } from "./package-notices.mts";
const root = path.resolve(import.meta.dirname, "../..");
const output = path.resolve(
  process.argv[2] || path.join(root, ".workbench-cache", "agent-product"),
);
if (!process.argv[2]) await rm(output, { recursive: true, force: true });
const copied = new Set<string>();
async function copy(relative: string) {
  if (copied.has(relative)) return;
  copied.add(relative);
  const source = path.join(root, relative),
    destination = path.join(output, relative);
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(source, destination);
}
for (const file of ["index.md", "digital-design.md", "java-runtime.md"])
  await copy("packages/agent-runtime/circuit-knowledge/" + file);
await copy("config/runtime-lock.json");
await copy("packages/agent-runtime/src/models/catalog.LICENSE");
const entries = [
  [
    "packages/agent-runtime/src/worker.mts",
    "packages/agent-runtime/src/worker.mjs",
  ],
  [
    "packages/agent-runtime/src/materials/worker.mts",
    "packages/agent-runtime/src/material-worker.mjs",
  ],
];
const inputs = new Set<string>();
for (const [entry, out] of entries) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile: path.join(output, out),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    minify: true,
    keepNames: true,
    metafile: true,
    legalComments: "inline",
    external: ["pdfjs-dist/*", "@napi-rs/canvas"],
    banner: {
      js: 'import {createRequire as __createRequire} from "node:module";const require=__createRequire(import.meta.url);',
    },
  });
  Object.keys(result.metafile!.inputs).forEach((file) => inputs.add(file));
}
const packages = new Set<string>(),
  index: unknown[] = [];
// The material worker imports the legacy Node build. It resolves the
// matching worker relative to that build and the data directories relative
// to package.json. Keep the license files inside those directories too.
const pdf = "pdfjs-dist";
const pdfRoot = path.join(root, "node_modules", pdf);
packages.add(pdfRoot);
for (const file of [
  "package.json",
  "LICENSE",
  "legacy/build/pdf.mjs",
  "legacy/build/pdf.worker.mjs",
  "cmaps",
  "iccs",
  "standard_fonts",
  "wasm",
])
  await cp(
    path.join(pdfRoot, file),
    path.join(output, "node_modules", pdf, file),
    {
      recursive: true,
      filter: (file) => !file.endsWith(".map"),
    },
  );

// The Linux desktop and its bundled Node both target glibc x64. npm may
// also install a second Skia binary for musl. Keep other targets unchanged.
const glibc =
  process.platform === "linux" &&
  process.arch === "x64" &&
  Boolean(
    (
      process.report.getReport() as {
        header?: { glibcVersionRuntime?: string };
      }
    ).header?.glibcVersionRuntime,
  );
const bindings = (
  await readdir(path.join(root, "node_modules/@napi-rs"))
).filter(
  (name) =>
    name.startsWith("canvas-") && !(glibc && name === "canvas-linux-x64-musl"),
);
for (const name of [
  "@napi-rs/canvas",
  ...bindings.map((name) => "@napi-rs/" + name),
]) {
  const directory = path.join(root, "node_modules", name);
  packages.add(directory);
  await cp(directory, path.join(output, "node_modules", name), {
    recursive: true,
    filter: (file) => !file.endsWith(".map"),
  });
}
for (const input of inputs) {
  // A package can have nested package.json files that only select ESM or
  // CommonJS. Use the installed package root for its identity and notices.
  const parts = input.split(/[\\/]/);
  const modules = parts.lastIndexOf("node_modules");
  if (modules < 0) continue;
  const end = modules + (parts[modules + 1]?.startsWith("@") ? 3 : 2);
  packages.add(path.resolve(root, parts.slice(0, end).join("/")));
}
for (const directory of packages) {
  const pkg = JSON.parse(
    await readFile(path.join(directory, "package.json"), "utf8"),
  );
  if (!pkg.name || !pkg.version)
    throw new Error("Missing package name or version in " + directory);
  index.push({
    name: pkg.name,
    version: pkg.version,
    license: pkg.license,
    repository: pkg.repository,
  });
  const destination = path.join(
    output,
    "third-party/node",
    pkg.name + "@" + pkg.version,
  );
  await mkdir(destination, { recursive: true });
  await copyPackageNotices(
    pkg.name + "@" + pkg.version,
    directory,
    destination,
  );
  for (const file of await readdir(directory, { withFileTypes: true })) {
    const source = path.join(directory, file.name);
    if (
      file.isDirectory() &&
      /^(licen[sc]es|third[-_]party[-_]notices)$/i.test(file.name)
    ) {
      // Keep the short directory name for Windows portable installs, including
      // Pi releases that renamed LICENSES to THIRD_PARTY_NOTICES.
      for (const entry of await readdir(source, { withFileTypes: true }))
        if (entry.isFile())
          await cp(
            path.join(source, entry.name),
            path.join(destination, "LICENSES", entry.name),
          );
    } else if (
      file.isFile() &&
      (/^(licen[sc]e|copying|notice)/i.test(file.name) ||
        (pkg.name === "data-uri-to-buffer" && file.name === "README.md"))
    )
      await copyFile(source, path.join(destination, file.name));
  }
}
await writeFile(
  path.join(output, "third-party/node/packages.json"),
  JSON.stringify(index, null, 2) + "\n",
);
console.log(
  `Agent product: ${copied.size} application files, ${packages.size} dependency notices. One bundled ESM runtime.`,
);
