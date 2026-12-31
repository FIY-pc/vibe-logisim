/** Launch the actual desktop from its archive, outside the checkout. */
import assert from "node:assert/strict";
import {
  packageCache,
  portableExtension,
  releaseStem,
  standalone,
} from "./package-layout.mts";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  checkDesktop,
  cleanupDesktop,
  run,
  type SimulationEngine,
} from "./desktop-check.mts";

const root = path.resolve(import.meta.dirname, "../..");
const { productName, version } = JSON.parse(
  await readFile(
    path.join(root, "apps/workbench/src-tauri/tauri.conf.json"),
    "utf8",
  ),
);
const macBundle = `${productName}.app`;
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const dmg = process.argv.includes("--dmg");
const deb = process.argv.includes("--deb");
if (deb && process.platform !== "linux")
  throw new Error("Debian package checks require Linux");
if (dmg && !mac) throw new Error("DMG installation checks require macOS");
const target = `${process.platform}-${process.arch}`;
const extension = deb ? "deb" : dmg ? "dmg" : null;
const withPack = process.argv.includes("--compatibility-pack");
if (withPack && (!standalone || mac || deb || dmg))
  throw new Error(
    "Use a standalone Windows or Linux portable package with --compatibility-pack",
  );
async function extract(archive: string, directory: string) {
  if (windows) {
    // Windows tar's narrow-character path handling loses the Unicode test
    // directory. .NET receives the original paths through Unicode environment
    // variables; neither path is interpolated into PowerShell source.
    await run(
      path.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      ),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:VIBE_DESKTOP_CHECK_ARCHIVE, $env:VIBE_DESKTOP_CHECK_DESTINATION)",
      ],
      {
        env: {
          ...process.env,
          VIBE_DESKTOP_CHECK_ARCHIVE: archive,
          VIBE_DESKTOP_CHECK_DESTINATION: directory,
        },
      },
    );
  } else {
    await run("tar", ["-xf", archive, "-C", directory]);
  }
}
const reportName = `desktop-${target}${extension ? "-" + extension : ""}`;
const base = `Vibe-Logisim-${target}`;
const directory = await mkdtemp(
  path.join(tmpdir(), "Vibe desktop 安装 check "),
);
let failure: unknown;
try {
  const archive = path.join(packageCache, `${base}.${portableExtension}`);
  const installer = async () => {
    return path.join(
      packageCache,
      "release",
      `${releaseStem(version, target)}.${extension}`,
    );
  };
  if (deb) {
    // Exercise Tauri's usr/bin -> usr/lib lookup with the packaged tree.
    // Extraction needs no root access and runs no maintainer scripts.
    await run("dpkg-deb", ["-x", await installer(), directory]);
  } else if (dmg) {
    const mount = path.join(directory, "mounted-image");
    await mkdir(mount);
    await run("/usr/bin/hdiutil", [
      "attach",
      "-readonly",
      "-nobrowse",
      "-mountpoint",
      mount,
      await installer(),
    ]);
    try {
      await run("/usr/bin/ditto", [
        path.join(mount, macBundle),
        path.join(directory, macBundle),
      ]);
    } finally {
      await run("/usr/bin/hdiutil", ["detach", mount]);
    }
  } else if (mac) {
    await run("/usr/bin/ditto", ["-x", "-k", archive, directory]);
  } else {
    await extract(archive, directory);
  }
  const layout = deb
    ? {
        folder: "usr",
        binary: "bin/vibe-logisim-app",
        resources: path.join("lib", productName, "workbench"),
        portable: false,
      }
    : mac
      ? {
          folder: macBundle,
          binary: "Contents/MacOS/vibe-logisim-app",
          resources: "Contents/Resources/workbench",
          portable: false,
        }
      : {
          folder: base,
          binary: `vibe-logisim${windows ? ".exe" : ""}`,
          resources: "resources/workbench",
          portable: true,
        };
  const app = path.join(directory, layout.folder);
  if (mac)
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  const reports = path.join(packageCache, "checks");
  await mkdir(reports, { recursive: true });
  const options = {
    binary: path.join(app, layout.binary),
    resources: path.join(app, layout.resources),
    portable: layout.portable,
    state: path.join(directory, "isolated-state"),
    report: path.join(reports, `${reportName}-first.json`),
    expectedEngine: standalone ? "rust" : "compatibility",
  } as const;
  const manifest = JSON.parse(
    await readFile(path.join(options.resources, "product.json"), "utf8"),
  );
  assert.equal(manifest.standalone === true, standalone);
  if (standalone) {
    const files = await readdir(options.resources, { recursive: true });
    assert(
      !files.some((file) =>
        /^(?:native|runtimes[\\/]java)(?:[\\/]|$)|\.(?:jar|class)$/i.test(file),
      ),
      "Standalone package contains Java resources",
    );
  }
  const previous = await checkDesktop(options);
  const restarted = await checkDesktop({
    ...options,
    previous,
    report: path.join(reports, `${reportName}-restart.json`),
  });
  console.log(
    `${deb ? "Debian package" : dmg ? "DMG-installed" : "Archived"} desktop passed: mounted frontend and IPC, ${standalone ? "built-in" : "bundled Java"} simulation, bundled Node startup, and draft recovery after restart. No system runtime PATH.`,
  );
  if (withPack) {
    assert.equal(manifest.compatibilityPack, 1);
    const pack = path.join(
      root,
      ".workbench-cache/compatibility/release",
      `vibe-logisim-${version}-${target}-compatibility.${windows ? "zip" : "tar.gz"}`,
    );
    const dir = path.join(options.resources, "compatibility");
    const launch = (stage: string, expectedEngine: SimulationEngine) =>
      checkDesktop({
        ...options,
        previous: restarted,
        expectedEngine,
        report: path.join(reports, `${reportName}-${stage}.json`),
      });
    await extract(pack, options.resources);
    await launch("installed", "compatibility");
    // Keep the same draft and empty system PATH for all transitions.
    const index = path.join(dir, "compatibility.json");
    const text = await readFile(index, "utf8");
    await writeFile(
      index,
      JSON.stringify({ ...JSON.parse(text), version: "0.0.0" }),
    );
    await launch("mismatched", "rust");
    await writeFile(index, text);
    const runtime = path.join(dir, "native/Logisim-ITA.jar");
    await rename(runtime, runtime + ".disabled");
    await launch("incomplete", "rust");
    await rename(runtime + ".disabled", runtime);
    const hash = JSON.parse(text).members["native/Logisim-ITA.jar"].sha256;
    const bridge = path.join(dir, "native/classes", hash + ".jar");
    await rename(bridge, bridge + ".disabled");
    await launch("missing-bridge", "rust");
    await rename(bridge + ".disabled", bridge);
    const extension = path.join(dir, "native/vibe-peripherals.jar");
    const bytes = await readFile(extension);
    const altered = Buffer.from(bytes);
    altered[0] ^= 1;
    await writeFile(extension, altered);
    await launch("corrupt-peripherals", "rust");
    await writeFile(extension, bytes);
    await launch("repaired", "compatibility");
    await rename(dir, path.join(directory, "removed"));
    await launch("removed", "rust");
    console.log(
      "Verified the same desktop and draft across pack installation, mismatch, partial removal, repair and removal.",
    );
  }
} catch (error) {
  failure = error;
  throw error;
} finally {
  await cleanupDesktop(directory, failure);
}
