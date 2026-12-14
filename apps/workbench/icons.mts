import { readFileSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { desktopIconSet } from "./brand.ts";
import config from "./src-tauri/tauri.conf.json" with { type: "json" };

const source = path.resolve(import.meta.dirname, desktopIconSet);
const native = path.join(import.meta.dirname, "src-tauri");

function png(size: number) {
  const file = source + "-" + size + ".png";
  const bytes = readFileSync(file);
  if (
    bytes.length < 24 ||
    bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
    bytes.readUInt32BE(16) !== size ||
    bytes.readUInt32BE(20) !== size
  )
    throw new Error(`Expected a ${size} × ${size} PNG in ${file}`);
  return bytes;
}

// ICNS records include their eight-byte header in the big-endian length.
// Pack the supplied PNGs verbatim so builds never depend on native resampling.
function record(type: string, payload: Buffer) {
  const header = Buffer.alloc(8);
  header.write(type, 0, 4, "ascii");
  header.writeUInt32BE(payload.length + 8, 4);
  return Buffer.concat([header, payload]);
}

const slots = {
  icp4: 16,
  icp5: 32,
  icp6: 64,
  ic07: 128,
  ic08: 256,
  ic09: 512,
  // Retina variants of 16, 32, 128, 256 and 512 pt.
  ic11: 32,
  ic12: 64,
  ic13: 256,
  ic14: 512,
  ic10: 1024,
};
const entries = Object.entries(slots).map(([type, size]) =>
  record(type, png(size)),
);
const desktop = new Map([
  ["icons/icon.icns", record("icns", Buffer.concat(entries))],
  ["icons/icon.ico", readFileSync(source + ".ico")],
  ["icons/icon.png", png(512)],
  ["icons/32x32.png", png(32)],
  ["icons/64x64.png", png(64)],
  ["icons/128x128.png", png(128)],
  ["icons/128x128@2x.png", png(256)],
]);

for (const file of config.bundle.icon) {
  if (!desktop.has(file)) throw new Error(`Missing icon mapping for ${file}`);
}

if (process.argv.includes("--check")) {
  for (const [file, expected] of desktop) {
    const actual = await readFile(path.join(native, file)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      },
    );
    if (!actual?.equals(expected))
      throw new Error(`Outdated ${file}. Run npm run icons in apps/workbench.`);
  }
} else {
  // Keep Tauri's supplementary platform assets when regenerating the kit.
  const { run } = await import("@tauri-apps/cli");
  const output = await mkdtemp(path.join(tmpdir(), "workbench-icons-"));
  try {
    await run(["icon", source + "-1024.png", "--output", output]);
    for (const [file, bytes] of desktop)
      await writeFile(path.join(output, path.basename(file)), bytes);
    await cp(output, path.join(native, "icons"), { recursive: true });
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}
