import { run } from "@tauri-apps/cli";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { desktopIconSet } from "./brand.ts";
import config from "./src-tauri/tauri.conf.json" with { type: "json" };

// Tauri can emit the same ICNS entries in a different order on each run.
// Compare complete, typed entries so even a single stale size is detected.
function sortedEntries(data: Buffer) {
  const entries: Buffer[] = [];
  if (
    data.length < 8 ||
    data.toString("ascii", 0, 4) !== "icns" ||
    data.readUInt32BE(4) !== data.length
  )
    return data;
  for (let offset = 8; offset < data.length;) {
    if (offset + 8 > data.length) return data;
    const size = data.readUInt32BE(offset + 4);
    if (size < 8 || offset + size > data.length) return data;
    entries.push(data.subarray(offset, offset + size));
    offset += size;
  }
  return Buffer.concat(entries.sort(Buffer.compare));
}

async function changed(generated: string, current: string) {
  const expected = await readFile(generated);
  const actual = await readFile(current).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    },
  );
  if (!actual) return true;
  return current.endsWith(".icns")
    ? !sortedEntries(actual).equals(sortedEntries(expected))
    : !actual.equals(expected);
}

const source = path.resolve(import.meta.dirname, desktopIconSet);
const native = path.join(import.meta.dirname, "src-tauri");
const output = await mkdtemp(path.join(tmpdir(), "workbench-icons-"));
try {
  // Generate ICNS and platform-specific sizes. Preserve all hand-tuned
  // exports where the brand kit already supplies the exact target size.
  await run(["icon", source + "-1024.png", "--output", output]);
  await cp(source + ".ico", path.join(output, "icon.ico"));
  const pngSizes = {
    "32x32": 32,
    "64x64": 64,
    "128x128": 128,
    "128x128@2x": 256,
    icon: 512,
  };
  for (const [name, size] of Object.entries(pngSizes)) {
    await cp(source + "-" + size + ".png", path.join(output, name + ".png"));
  }
  if (process.argv.includes("--check")) {
    const targets = new Set(config.bundle.icon);
    for (const name of Object.keys(pngSizes)) targets.add(`icons/${name}.png`);
    for (const file of targets) {
      const current = path.join(native, file);
      if (await changed(path.join(output, path.basename(file)), current))
        throw new Error(
          `Outdated ${file}. Run npm run icons in apps/workbench.`,
        );
    }
  } else {
    await cp(output, path.join(native, "icons"), {
      recursive: true,
      filter: (from, to) => !from.endsWith(".icns") || changed(from, to),
    });
  }
} finally {
  await rm(output, { recursive: true, force: true });
}
