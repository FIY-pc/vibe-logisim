/** Launch the actual desktop from its archive, outside the checkout. */
import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkDesktop, cleanupDesktop, run } from "./desktop-check.mts";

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
const reportName = `desktop-${target}${extension ? "-" + extension : ""}`;
const base = `Vibe-Logisim-${target}`;
const directory = await mkdtemp(
  path.join(tmpdir(), "Vibe desktop 安装 check "),
);
let failure: unknown;
try {
  const archive = path.join(
    root,
    ".workbench-cache",
    `${base}.${windows || mac ? "zip" : "tar.gz"}`,
  );
  const installer = async () => {
    return path.join(
      root,
      ".workbench-cache/release",
      `vibe-logisim-${version}-${target}.${extension}`,
    );
  };
  if (deb) {
    // Exercise Tauri's usr/bin -> usr/lib lookup with the packaged tree.
    // Extraction needs no root access and runs no maintainer scripts.
    await run("dpkg-deb", ["-x", await installer(), directory]);
  } else if (windows) {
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
    await run("tar", ["-xf", archive, "-C", directory]);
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
  const reports = path.join(root, ".workbench-cache/checks");
  await mkdir(reports, { recursive: true });
  const options = {
    binary: path.join(app, layout.binary),
    resources: path.join(app, layout.resources),
    portable: layout.portable,
    state: path.join(directory, "isolated-state"),
    report: path.join(reports, `${reportName}-first.json`),
  };
  const previous = await checkDesktop(options);
  await checkDesktop({
    ...options,
    previous,
    report: path.join(reports, `${reportName}-restart.json`),
  });
  console.log(
    `${deb ? "Debian package" : dmg ? "DMG-installed" : "Archived"} desktop passed: mounted frontend and IPC, bundled Java simulation, bundled Node startup, and draft recovery after restart. No system runtime PATH.`,
  );
} catch (error) {
  failure = error;
  throw error;
} finally {
  await cleanupDesktop(directory, failure);
}
