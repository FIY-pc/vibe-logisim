import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { desktopIconSet } from "../../apps/workbench/brand.ts";

const app = path.resolve(import.meta.dirname, "../../apps/workbench");
const icns = "src-tauri/icons/icon.icns";

test("macOS icons contain the original artwork at every scale", () => {
  const data = readFileSync(path.join(app, icns));
  assert.equal(data.toString("ascii", 0, 4), "icns");
  assert.equal(data.readUInt32BE(4), data.length);
  const remaining = new Map(
    Object.entries({
      icp4: 16,
      icp5: 32,
      icp6: 64,
      ic07: 128,
      ic08: 256,
      ic09: 512,
      ic10: 1024,
      ic11: 32,
      ic12: 64,
      ic13: 256,
      ic14: 512,
    }),
  );
  for (let offset = 8; offset < data.length;) {
    const type = data.toString("ascii", offset, offset + 4);
    const size = remaining.get(type);
    assert.ok(size, `Unexpected or repeated icon ${type}`);
    const end = offset + data.readUInt32BE(offset + 4);
    assert.ok(end > offset + 8 && end <= data.length);
    const png = readFileSync(path.join(app, `${desktopIconSet}-${size}.png`));
    assert.ok(data.subarray(offset + 8, end).equals(png), type);
    remaining.delete(type);
    offset = end;
  }
  assert.deepEqual([...remaining.keys()], []);
});

test("desktop check runs without a native CLI and rejects stale or missing assets", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "vibe-icons-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const file of [
    "icons.mts",
    "brand.ts",
    "brand/icons",
    "src-tauri/tauri.conf.json",
    "src-tauri/icons",
  ]) {
    cpSync(path.join(app, file), path.join(cwd, file), { recursive: true });
  }
  const check = () =>
    spawnSync(process.execPath, ["icons.mts", "--check"], {
      cwd,
      encoding: "utf8",
    });
  const first = check();
  assert.equal(first.status, 0, first.stderr);
  const current = path.join(cwd, icns);
  const bytes = readFileSync(current);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(current, bytes);
  const stale = check();
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /Outdated icons\/icon\.icns/);
  cpSync(path.join(app, icns), current);
  rmSync(path.join(cwd, "src-tauri/icons/64x64.png"));
  const missing = check();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Outdated icons\/64x64\.png/);
});
