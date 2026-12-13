/** Bundle the TypeScript runtime as a single ESM worker plus reference data. */
import { build } from "esbuild";
import {
  mkdir,
  readFile,
  writeFile,
  copyFile,
  readdir,
  stat,
  rm,
  cp,
} from "node:fs/promises";
import path from "node:path";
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
  if (!input.includes("node_modules/")) continue;
  let directory = path.dirname(path.resolve(root, input));
  for (;;) {
    try {
      await stat(path.join(directory, "package.json"));
      break;
    } catch {}
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error("Package metadata unavailable");
    directory = parent;
  }
  packages.add(directory);
}
for (const directory of packages) {
  const pkg = JSON.parse(
    await readFile(path.join(directory, "package.json"), "utf8"),
  );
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
  for (const file of await readdir(directory))
    if (
      /^(licen[sc]e|copying|notice)/i.test(file) &&
      (await stat(path.join(directory, file))).isFile()
    )
      await copyFile(path.join(directory, file), path.join(destination, file));
}
await writeFile(
  path.join(output, "third-party/node/packages.json"),
  JSON.stringify(index, null, 2) + "\n",
);
console.log(
  `Agent product: ${copied.size} application files, ${packages.size} dependency notices. One bundled ESM runtime.`,
);
