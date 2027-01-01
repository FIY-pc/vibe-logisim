/** Assemble explicitly selected runtime resources. No user profiles or development modules. */
import {
  cp,
  mkdir,
  readFile,
  writeFile,
  rm,
  rename,
  readdir,
  stat,
  mkdtemp,
  chmod,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { zipSync } from "fflate";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream, createReadStream } from "node:fs";
import path from "node:path";
import { copyPackageNotices } from "./package-notices.mts";
import { bundlePython, verifyPythonBundle } from "./bundle-python.mts";
import {
  bundleTypeScript,
  verifyTypeScriptBundle,
} from "./bundle-typescript.mts";
import { builtinCatalog } from "./builtin-catalog.mts";
import { verifyJavaRelocation } from "./verify-java.mts";
import { verifyNodeRelocation } from "./verify-node.mts";
import {
  downloads,
  packageCache as cache,
  standalone,
} from "./package-layout.mts";
import { patchWindowsJava } from "./windows-java-utf8.mts";
import { retryWindowsFileOperation } from "./windows-file-operation.mts";
import { signMacosRuntimes } from "./sign-macos.mts";
const root = path.resolve(import.meta.dirname, "../..");
const target = `${process.platform}-${process.arch}`;
if (!["linux-x64", "win32-x64", "darwin-arm64", "darwin-x64"].includes(target))
  throw new Error("Unsupported resource target: " + target);
const windows = process.platform === "win32";
const tar = windows
  ? path.join(process.env.SystemRoot || "C:\\Windows", "System32/tar.exe")
  : "tar";
const executable = (name: string) => name + (windows ? ".exe" : "");

await mkdir(cache, { recursive: true });
const output = path.join(cache, "product");
const bundledSource = "third-party/logisim/source.tar.gz";
const compatibilityOnly = process.argv.includes("--compatibility-only");
if (compatibilityOnly && standalone) throw new Error("Choose one package type");
const work = await mkdtemp(path.join(cache, "product-stage-"));
const stage = compatibilityOnly ? path.join(work, "compatibility") : work;

await mkdir(downloads, { recursive: true });
const lock = JSON.parse(
  await readFile(path.join(root, "config/runtime-lock.json"), "utf8"),
);
const own = JSON.parse(
  await readFile(
    path.join(root, "scripts/workbench/runtime-lock.json"),
    "utf8",
  ),
);
async function run(command: string, args: string[]) {
  await new Promise<void>((resolve, reject) => {
    const p = spawn(command, args, { cwd: root, stdio: "inherit" });
    p.on("error", reject);
    p.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`)),
    );
  });
}
async function digest(file: string) {
  const h = createHash("sha256");
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest("hex");
}
async function acquire(name: string, spec: { url: string; sha256: string }) {
  const file = path.join(downloads, name);
  try {
    if ((await digest(file)) === spec.sha256) return file;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  console.log("Downloading " + name);
  const temp = file + "." + process.pid + ".tmp";
  try {
    const response = await fetch(spec.url, {
      signal: AbortSignal.timeout(300000),
    });
    if (!response.ok || !response.body)
      throw new Error(`${name}: HTTP ${response.status}`);
    await pipeline(
      Readable.fromWeb(response.body as any),
      createWriteStream(temp, { flags: "wx" }),
    );
    if ((await digest(temp)) !== spec.sha256)
      throw new Error("Checksum mismatch: " + name);
    await rename(temp, file);
    return file;
  } finally {
    await rm(temp, { force: true });
  }
}
async function files(dir: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await files(p)));
    else if (entry.isFile()) result.push(p);
  }
  return result;
}
async function copyFrontendNotices(destination: string) {
  const packages = new Map<
    string,
    { name: string; version: string; license?: string; repository?: unknown }
  >();
  async function visit(name: string, from: string, optional = false) {
    let directory = from;
    let packageRoot = "";
    while (true) {
      const probe = path.join(directory, "node_modules", name);
      try {
        await stat(path.join(probe, "package.json"));
        packageRoot = probe;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const parent = path.dirname(directory);
      if (parent === directory && optional) return;
      if (parent === directory)
        throw new Error("Missing frontend dependency: " + name);
      directory = parent;
    }
    const info = JSON.parse(
      await readFile(path.join(packageRoot, "package.json"), "utf8"),
    );
    const key = `${info.name}@${info.version}`;
    if (packages.has(key)) return;
    packages.set(key, {
      name: info.name,
      version: info.version,
      license: info.license,
      repository: info.repository,
    });
    const notices = path.join(destination, key);
    await mkdir(notices, { recursive: true });
    await copyPackageNotices(key, packageRoot, notices);
    for (const file of await readdir(packageRoot)) {
      if (
        (/^(licen[sc]e|copying|notice|third[-_]party[-_](?:licen[sc]es|notices))/i.test(
          file,
        ) ||
          // This package keeps its license in the README.
          (info.name === "isarray" && file === "README.md")) &&
        (await stat(path.join(packageRoot, file))).isFile()
      )
        await cp(path.join(packageRoot, file), path.join(notices, file));
    }
    for (const dependency of Object.keys(info.dependencies || {}))
      await visit(dependency, packageRoot);
    // Include peer dependencies resolved from each installed package.
    for (const peer of Object.keys(info.peerDependencies || {}))
      await visit(
        peer,
        packageRoot,
        !!info.peerDependenciesMeta?.[peer]?.optional,
      );
    for (const dependency of Object.keys(info.optionalDependencies || {}))
      await visit(dependency, packageRoot, true);
  }
  const frontend = path.join(root, "apps/workbench");
  const info = JSON.parse(
    await readFile(path.join(frontend, "package.json"), "utf8"),
  );
  for (const name of Object.keys(info.dependencies))
    await visit(name, frontend);
  await writeFile(
    path.join(destination, "packages.json"),
    JSON.stringify([...packages.values()], null, 2) + "\n",
  );
}
async function unpackArchive(name: string, archive: string) {
  const dir = path.join(stage, ".build", name);
  await mkdir(dir, { recursive: true });
  await run(tar, ["-xf", archive, "--strip-components=1", "-C", dir]);
}

// Exported copies run in stock Logisim-ITA. Never put the workbench bridge,
// test classes or project files on the library's compilation classpath.
async function buildPeripherals(jdk: string, unpack: string, jar: string) {
  const java = path.join(root, "crates/logisim-runtime/java");
  const classes = path.join(unpack, "peripherals");
  const javac = path.join(jdk, "bin", executable("javac"));
  const options = ["-proc:none", "--release", "8", "-encoding", "UTF-8"];
  const sources = [
    "Artwork",
    "Formula",
    "InputSurface",
    "Inputs",
    "Panel",
    "VramPanel",
    "PeripheralLibrary",
  ].map((name) => path.join(java, "extensions/peripherals", name + ".java"));
  sources.push(path.join(java, "native/vibe/peripherals/Vram.java"));
  await run(javac, [...options, "-cp", jar, "-d", classes, ...sources]);
  const entries: Record<string, Uint8Array> = {
    "META-INF/MANIFEST.MF": Buffer.from(
      "Manifest-Version: 1.0\r\nLibrary-Class: vibe.peripherals.PeripheralLibrary\r\n\r\n",
    ),
    "META-INF/LICENSE": await readFile(path.join(root, "LICENSE")),
    "META-INF/BUILD.txt": await readFile(
      path.join(java, "extensions/peripherals-build.txt"),
    ),
  };
  for (const source of sources)
    entries["META-INF/src/" + path.basename(source)] = await readFile(source);
  for (const file of (await files(classes)).sort()) {
    const name = path.relative(classes, file).split(path.sep).join("/");
    const bytes = await readFile(file);
    if (
      !/^vibe\/peripherals\/[\w$]+\.class$/.test(name) ||
      bytes.readUInt16BE(6) !== 52
    )
      throw new Error("Unexpected Java 8 peripheral class: " + name);
    entries[name] = bytes;
  }
  const output = path.join(stage, "native/vibe-peripherals.jar");
  await writeFile(output, zipSync(entries, { mtime: new Date(2000, 0, 1) }));
  // Load the final archive with the linked runtime, including on Windows.
  const tests = path.join(unpack, "peripheral-tests");
  const classpath = [output, jar].join(path.delimiter);
  await run(javac, [
    ...options,
    "-cp",
    classpath,
    "-d",
    tests,
    path.join(java, "tests/PeripheralLibraryTest.java"),
  ]);
  await run(path.join(stage, "runtimes/java/bin", executable("java")), [
    "-Djava.awt.headless=true",
    "-cp",
    [tests, classpath].join(path.delimiter),
    "vibe.peripherals.PeripheralLibraryTest",
  ]);
  return digest(output);
}

async function addCompatibility(unpack: string, runtime: string) {
  const [java, jar, source] = await Promise.all([
    acquire(
      `temurin-21-${target}.${windows ? "zip" : "tar.gz"}`,
      lock.targets[target].artifacts.java,
    ),
    acquire("Logisim-ITA.jar", lock.artifacts["logisim.jar"]),
    acquire("Logisim-source.tar.gz", lock.artifacts["logisim-source.tar.gz"]),
  ]);
  await unpackArchive("jdk", java);
  const jdk = path.join(
    unpack,
    "jdk",
    ...(process.platform === "darwin" ? ["Contents", "Home"] : []),
  );
  await run(path.join(jdk, "bin", executable("jlink")), [
    "--module-path",
    path.join(jdk, "jmods"),
    "--add-modules",
    "java.base,java.desktop,java.logging,java.prefs,java.sql,java.xml,jdk.compiler,jdk.zipfs,jdk.charsets,jdk.unsupported,jdk.localedata",
    "--strip-debug",
    "--no-header-files",
    "--no-man-pages",
    // Keep Chinese locale data for projects opened with a user-supplied runtime.
    "--include-locales=de,el,en,es,fr,it,pt,ru,zh",
    "--exclude-files",
    "**/ct.sym",
    "--compress",
    // With the pinned JDK 21, sharing strings leaves the outer installer
    // more redundancy than individually zipped classes. Recheck on JDK updates.
    process.platform === "darwin" ? "zip-6" : "1",
    "--output",
    path.join(runtime, "java"),
  ]);
  // The JDK 21 locale filter also removes this retained module's notices.
  await cp(
    path.join(jdk, "legal/jdk.localedata"),
    path.join(runtime, "java/legal/jdk.localedata"),
    { recursive: true, dereference: true },
  );
  const native = path.join(stage, "native");
  if (windows) await patchWindowsJava(path.join(runtime, "java"));
  await cp(jar, path.join(native, "Logisim-ITA.jar"));
  for (const directory of ["native", "observer/src"]) {
    const base = path.join(root, "crates/logisim-runtime/java", directory);
    for (const file of await files(base))
      if (file.endsWith(".java")) {
        const dest = path.join(native, "src", path.relative(base, file));
        await mkdir(path.dirname(dest), { recursive: true });
        await cp(file, dest);
      }
  }
  // User-supplied runtimes use the shipped sources and local compiler on first use.
  const bridgeClasses = path.join(unpack, "bridge");
  await run(path.join(jdk, "bin", executable("javac")), [
    "--release",
    "17",
    "-encoding",
    "UTF-8",
    "-cp",
    jar,
    "-d",
    bridgeClasses,
    ...(await files(path.join(native, "src"))),
  ]);
  await mkdir(path.join(native, "classes"), { recursive: true });
  const id = lock.artifacts["logisim.jar"].sha256;
  const classes = path.join(native, "classes", `${id}.jar`);
  await run(path.join(jdk, "bin", executable("jar")), [
    "--create",
    "--file",
    classes,
    "-C",
    bridgeClasses,
    ".",
  ]);
  await writeFile(
    path.join(native, "classes", `${id}.catalog.xml`),
    builtinCatalog(
      path.join(jdk, "bin", executable("java")),
      classes,
      jar,
      id,
      "2.16.2.2.jar",
      unpack,
    ),
  );
  await mkdir(path.join(stage, "third-party/logisim"), { recursive: true });
  await run(windows ? "python" : "python3", [
    "-I",
    "-B",
    "-S",
    "scripts/workbench/bundle-logisim-source.py",
    source,
    jar,
    path.join(stage, bundledSource),
  ]);
  return buildPeripherals(jdk, unpack, jar);
}

async function prepareProduct() {
  const node = await acquire(
    `node-${own.node.version}-${target}.${windows ? "zip" : "tar.xz"}`,
    own.node[target],
  );
  const unpack = path.join(stage, ".build");
  await unpackArchive("node", node);
  await run(process.execPath, ["scripts/workbench/bundle-agent.mts", stage]);
  const runtime = path.join(stage, "runtimes");
  await mkdir(path.join(runtime, "node"), { recursive: true });
  await cp(
    path.join(unpack, windows ? "node/node.exe" : "node/bin/node"),
    path.join(runtime, "node", executable("node")),
  );
  await cp(
    path.join(unpack, "node/LICENSE"),
    path.join(runtime, "node/LICENSE"),
  );
  const peripheralsJarSha256 = standalone
    ? undefined
    : await addCompatibility(unpack, runtime);
  for (const component of [
    "logisim-rs",
    "zerocopy",
    "logisim-sim-dependencies",
  ]) {
    await cp(
      path.join(root, "config/licenses", component + ".txt"),
      path.join(stage, "third-party", component, "LICENSE"),
    );
  }
  const python = await bundlePython(root, stage);
  for (const page of ["README.md", "workflows.md"])
    await cp(path.join(root, "sdk", page), path.join(stage, "sdk", page));
  const typescript = await bundleTypeScript(root, stage);
  await copyFrontendNotices(path.join(stage, "third-party/frontend"));
  await cp(path.join(root, "LICENSE"), path.join(stage, "LICENSE"));
  await cp(
    path.join(root, "THIRD_PARTY.md"),
    path.join(stage, "THIRD_PARTY.md"),
  );
  await writeFile(
    path.join(stage, "product.json"),
    JSON.stringify(
      {
        schema: 1,
        platform: target,
        node: own.node.version,
        python,
        typescript,
        ...(standalone
          ? {
              standalone: true,
              ...(process.platform !== "darwin"
                ? { compatibilityPack: 1 }
                : {}),
            }
          : {
              builtinEditor: true,
              java: lock.targets[target].artifacts.java.version,
              logisim: lock.artifacts["logisim.jar"],
              peripheralsJarSha256,
              source: {
                path: bundledSource,
                sha256: await digest(path.join(stage, bundledSource)),
                upstream: lock.artifacts["logisim-source.tar.gz"],
              },
            }),
      },
      null,
      2,
    ) + "\n",
  );
  await rm(unpack, { recursive: true });
  await signMacosRuntimes(stage);
  await verifyPythonBundle(stage);
  await verifyTypeScriptBundle(stage);
  await verifyNodeRelocation(stage, !standalone);
  // Tauri overwrites its staged resources on rebuild. Vendor notices may be read-only.
  for (const file of await files(stage))
    await chmod(file, (await stat(file)).mode | 0o200);
  // Only generated output under .workbench-cache is replaced.
  await rm(output, { recursive: true, force: true });
  await retryWindowsFileOperation(() => rename(stage, output));
  const size = (
    await Promise.all(
      (await files(output)).map(async (f) => (await stat(f)).size),
    )
  ).reduce((a, b) => a + b, 0);
  console.log(
    `Product resources: ${(size / 1024 / 1024).toFixed(1)} MiB at ${output}`,
  );
}

// A single removable directory below the portable application's resources.
// Build from the same pinned inputs as the full desktop, independent of the
// last desktop build and without bundling another copy of the host or Node.
async function prepareCompatibility() {
  if (target !== "win32-x64" && target !== "linux-x64") {
    throw new Error(
      "A separate compatibility pack requires Windows or Linux x64",
    );
  }
  const unpack = path.join(stage, ".build");
  await addCompatibility(unpack, path.join(stage, "runtimes"));
  await rm(unpack, { recursive: true });
  for (const member of [
    "LICENSE",
    "THIRD_PARTY.md",
    "config/runtime-lock.json",
  ]) {
    await cp(path.join(root, member), path.join(stage, member));
  }
  await verifyJavaRelocation(path.join(stage, "runtimes/java"));
  const { version } = JSON.parse(
    await readFile(path.join(root, "package.json"), "utf8"),
  );
  const members: Record<string, { size: number; sha256: string }> = {};
  for (const file of (await files(stage)).sort()) {
    const name = path.relative(stage, file).split(path.sep).join("/");
    if (windows && ("compatibility/" + name).length > 140) {
      throw new Error(
        "Compatibility pack exceeds Windows extraction budget: " + name,
      );
    }
    members[name] = {
      size: (await stat(file)).size,
      sha256: await digest(file),
    };
  }
  await writeFile(
    path.join(stage, "compatibility.json"),
    JSON.stringify(
      {
        schema: 1,
        platform: target,
        version,
        members,
      },
      null,
      2,
    ) + "\n",
  );
  const base = `vibe-logisim-${version}-${target}-compatibility`;
  const name = base + (windows ? ".zip" : ".tar.gz");
  const archive = path.join(work, name);
  await run(tar, [
    ...(windows ? ["-a", "-cf"] : ["-czf"]),
    archive,
    "-C",
    work,
    "compatibility",
  ]);
  const sha = await digest(archive);
  const release = path.join(cache, "compatibility", "release");
  await mkdir(release, { recursive: true });
  await retryWindowsFileOperation(() =>
    rename(archive, path.join(release, name)),
  );
  await writeFile(
    path.join(release, `SHA256SUMS-${target}.txt`),
    `${sha}  ${name}\n`,
  );
  console.log(
    "Compatibility pack ready at " +
      path.relative(root, path.join(release, name)),
  );
}

try {
  if (compatibilityOnly) await prepareCompatibility();
  else await prepareProduct();
} finally {
  await rm(work, { recursive: true, force: true });
}
