import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import {
  mkdir,
  writeFile,
  cp,
  chmod,
  rm,
  readFile,
  readdir,
  access,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  packageCache as cache,
  portableExtension,
  releaseStem,
  standalone,
} from "./package-layout.mts";
import { installPythonCommand, verifyPythonBundle } from "./bundle-python.mts";
import { verifyTypeScriptBundle } from "./bundle-typescript.mts";
import { verifyJavaRelocation } from "./verify-java.mts";
const root = path.resolve(import.meta.dirname, "../..");
const workbench = path.join(root, "apps/workbench");
// Resolve from the workspace that declares the CLI, even when npm hoists it.
const tauriCli = createRequire(path.join(workbench, "package.json")).resolve(
  "@tauri-apps/cli/tauri.js",
);
async function verifySDKs(resources: string) {
  await verifyPythonBundle(resources);
  await verifyTypeScriptBundle(resources);
}
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const tar = windows
  ? path.join(process.env.SystemRoot || "C:\\Windows", "System32/tar.exe")
  : "tar";
const target = `${process.platform}-${process.arch}`;
if (!["linux-x64", "win32-x64", "darwin-arm64", "darwin-x64"].includes(target))
  throw new Error("Unsupported package target: " + target);
const { version, productName } = JSON.parse(
  await readFile(
    path.join(root, "apps/workbench/src-tauri/tauri.conf.json"),
    "utf8",
  ),
);
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version))
  throw new Error("Invalid desktop package version");
if (
  process.env.GITHUB_REF_TYPE === "tag" &&
  process.env.GITHUB_REF_NAME !== `v${version}`
)
  throw new Error("Release tag must match the desktop package version");
// CI builds a lower-version installer from the same source to test NSIS upgrades.
const baseline = process.argv.includes("--upgrade-baseline");
if (baseline && !windows)
  throw new Error("NSIS upgrade baseline requires Windows");
async function run(command: string, args: string[], cwd = root) {
  await new Promise<void>((resolve, reject) => {
    const p = spawn(command, args, { cwd, stdio: "inherit" });
    p.on("error", reject);
    p.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`)),
    );
  });
}
const product = path.join(cache, "product");
const stem = releaseStem(version, target);
if (baseline) {
  // The current package must be built and checked first in this same CI job.
  // Only its version changes; reuse the already verified runtimes and frontend.
  const prepared = JSON.parse(
    await readFile(path.join(product, "product.json"), "utf8"),
  );
  if (prepared.schema !== 1 || prepared.platform !== target)
    throw new Error(
      "Build the current Windows package before its upgrade baseline",
    );
  await access(path.join(cache, "release", `${stem}-setup.exe`));
  await verifySDKs(product);
} else {
  await run(process.execPath, [
    "scripts/workbench/prepare-product.mts",
    ...(standalone ? ["--standalone"] : []),
  ]);
  if (!standalone)
    await verifyJavaRelocation(path.join(product, "runtimes/java"));
}
const config = path.join(cache, "tauri-package.json");
await writeFile(
  config,
  JSON.stringify(
    {
      ...(baseline ? { version: "0.0.0" } : {}),
      ...(baseline ? { build: { beforeBuildCommand: null } } : {}),
      bundle: {
        active: true,
        targets: mac ? ["app", "dmg"] : [windows ? "nsis" : "deb"],
        macOS: {
          minimumSystemVersion: "13.5",
          signingIdentity: process.env.APPLE_SIGNING_IDENTITY || "-",
        },
        windows: {
          nsis: {
            installMode: "currentUser",
            compression: "lzma",
            installerHooks: path.join(import.meta.dirname, "installer.nsh"),
            languages: ["SimpChinese", "English"],
            displayLanguageSelector: false,
          },
          webviewInstallMode: { type: "downloadBootstrapper", silent: true },
        },
        resources: { [product + "/"]: "workbench/" },
        category: "Education",
        shortDescription: "Digital circuit editor and simulation workspace",
        linux: {
          deb: {
            compression: { type: "xz", level: 6 },
            depends: [
              "libwebkit2gtk-4.1-0",
              "libgtk-3-0",
              "libayatana-appindicator3-1",
            ],
          },
        },
      },
    },
    null,
    2,
  ),
);
const stagedResources = path.join(root, "target/release/workbench");
try {
  const previous = JSON.parse(
    await readFile(path.join(stagedResources, "product.json"), "utf8"),
  );
  if (previous.schema !== 1) throw new Error("Unrecognized staged product");
  await rm(stagedResources, { recursive: true });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
await run(process.execPath, [tauriCli, "build", "--config", config], workbench);
if (baseline) {
  const directory = path.join(root, "target/release/bundle/nsis");
  const files = (await readdir(directory)).filter(
    (file) => file.includes("_0.0.0_") && file.endsWith(".exe"),
  );
  if (files.length !== 1)
    throw new Error("Expected exactly one baseline installer");
  await cp(
    path.join(directory, files[0]),
    path.join(cache, "upgrade-baseline.exe"),
  );
  await rm(path.join(directory, files[0]));
  console.log("Windows upgrade baseline ready.");
  process.exit(0);
}
const runtimeNote = standalone
  ? "Node.js and the built-in circuit engine are included. To add original Logisim support, close the app and extract the matching compatibility pack into resources/workbench before restarting."
  : "Node.js and Java are included.";
const portable = path.join(cache, `Vibe-Logisim-${target}`);
const portableArchive = `${portable}.${portableExtension}`;
if (mac) {
  await verifySDKs(
    path.join(
      root,
      "target/release/bundle/macos",
      `${productName}.app`,
      "Contents/Resources/workbench",
    ),
  );
  // Keep the actual application bundle intact, including its signature and modes.
  await run("/usr/bin/ditto", [
    "-c",
    "-k",
    "--sequesterRsrc",
    "--keepParent",
    path.join(root, "target/release/bundle/macos", `${productName}.app`),
    portableArchive,
  ]);
} else {
  await rm(portable, { recursive: true, force: true });
  await mkdir(path.join(portable, "resources"), { recursive: true });
  await cp(product, path.join(portable, "resources/workbench"), {
    recursive: true,
    dereference: true,
  });
  await cp(
    path.join(
      root,
      "target/release/vibe-logisim-app" + (windows ? ".exe" : ""),
    ),
    path.join(portable, "vibe-logisim" + (windows ? ".exe" : "")),
  );
  await verifySDKs(path.join(portable, "resources/workbench"));
  await installPythonCommand(portable, windows);
  const cli = windows ? ".\\vibelogisim.cmd" : "./vibelogisim";
  const sdk = windows
    ? ".\\resources\\workbench\\sdk\\python"
    : "./resources/workbench/sdk/python";
  const sep = windows ? "\\" : "/";
  const guide = [
    windows
      ? "Run start.cmd. Microsoft Edge WebView2 is required."
      : "Run ./start.sh. Linux requires WebKitGTK 4.1 and GTK 3.",
    runtimeNote,
    "",
    "From this folder, inspect a drawing without installing Python.",
    `  ${cli} --help`,
    `  ${cli} inspect ${sdk}${sep}examples${sep}inverter.circ`,
    "",
    `For task guides and API references, see ${sdk.replace(/python$/, "README.md")}.`,
    "To run a script, install Python 3.10 or later.",
    `  ${cli} guide`,
    `  ${cli} run ${sdk}${sep}examples${sep}inverter.py`,
    "Run the two clock examples. The first deliberately fails a check.",
    `  ${cli} run --example rows`,
    `  ${cli} run --example clock`,
    `See ${sdk}${sep}sequence.md to compare the readings.`,
    `See ${sdk}${sep}README.md for more examples.`,
    "",
    "For JavaScript and TypeScript, use the included Node.js runtime.",
    `See ${sdk.replace(/python$/, "typescript")}${sep}README.md for the Node SDK.`,
    `See ${sdk.replace(/python$/, "typescript")}${sep}simulation.md for the same clock experiment.`,
    "Only run scripts you trust. Open a circuit with inspect to list its libraries.",
    "",
  ];
  await writeFile(
    path.join(portable, "README.txt"),
    guide.join(windows ? "\r\n" : "\n"),
  );
  if (windows) {
    // Leave room for the destination directory added by Explorer's Extract All.
    const inspect = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) await inspect(file);
        else if (path.relative(cache, file).length > 140)
          throw new Error(
            `Portable path exceeds Windows extraction budget: ${path.relative(cache, file)}`,
          );
      }
    };
    await inspect(portable);
    await writeFile(
      path.join(portable, "start.cmd"),
      '@echo off\r\nset "VIBE_WORKBENCH_RESOURCES=%~dp0resources\\workbench"\r\nstart "" "%~dp0vibe-logisim.exe" %*\r\n',
    );
    await run(tar, [
      "-a",
      "-cf",
      portableArchive,
      "-C",
      cache,
      path.basename(portable),
    ]);
  } else {
    await writeFile(
      path.join(portable, "start.sh"),
      '#!/bin/sh\nset -eu\napp_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexport VIBE_WORKBENCH_RESOURCES="$app_dir/resources/workbench"\nexec "$app_dir/vibe-logisim" "$@"\n',
    );
    await chmod(path.join(portable, "start.sh"), 0o755);
    // Keep xz memory and block layout independent of the runner's core count.
    await run(tar, [
      "--use-compress-program=xz -6 -T1",
      "-cf",
      portableArchive,
      "-C",
      cache,
      path.basename(portable),
    ]);
  }
}
// Keep stable local paths for desktop checks and versioned copies for distribution.
const release = path.join(cache, "release");
await rm(release, { recursive: true, force: true });
await mkdir(release, { recursive: true });
const archive = `${stem}.${portableExtension}`;
await cp(portableArchive, path.join(release, archive));
const installers = path.join(
  root,
  "target/release/bundle",
  mac ? "dmg" : windows ? "nsis" : "deb",
);
const installerFiles = (await readdir(installers)).filter(
  (name) =>
    name.includes(`_${version}_`) &&
    name.endsWith(mac ? ".dmg" : windows ? ".exe" : ".deb"),
);
if (installerFiles.length !== 1)
  throw new Error("Expected one installer for the current version");
const installer = `${stem}${mac ? ".dmg" : windows ? "-setup.exe" : ".deb"}`;
await cp(
  path.join(installers, installerFiles[0]),
  path.join(release, installer),
);
const sums: string[] = [];
for (const name of [archive, installer].sort()) {
  const hash = createHash("sha256");
  const stream = createReadStream(path.join(release, name));
  for await (const chunk of stream) hash.update(chunk);
  console.log(`${name}: ${stream.bytesRead} bytes`);
  sums.push(`${hash.digest("hex")}  ${name}`);
}
await writeFile(
  path.join(release, `SHA256SUMS-${target}.txt`),
  sums.join("\n") + "\n",
);
console.log(
  `Desktop packages ready in target/release/bundle and ${path.relative(root, release)}.`,
);
