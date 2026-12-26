import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const sdk = join(import.meta.dirname, "..");
const python = join(sdk, "../python");
const skip =
  !existsSync(join(sdk, "dist/node.js")) &&
  "Build the Node package to run its examples";

for (const name of ["peripherals", "ram"]) {
  test(
    `Python can repeat the Node ${name} example on its saved file`,
    { skip },
    async (t) => {
      const cwd = await mkdtemp(join(tmpdir(), "sdk-examples-"));
      t.after(() => rm(cwd, { recursive: true, force: true }));
      const file = join(cwd, "example.circ");
      const flags = name === "peripherals" ? ["--on-change"] : [];
      const { stdout } = await run(
        process.execPath,
        [join(sdk, "examples", name + ".mjs"), ...flags, file],
        { cwd },
      );
      if (name === "peripherals") {
        assert.match(stdout, /live Mark=1 pin X=310 received X=310/);
        assert.match(stdout, /onChange Mark=1 pin X=310 received X=300/);
        assert.match(stdout, /onChange Mark=0 pin X=310 received X=310/);
      } else {
        assert.ok(stdout.includes("T1 A[2..4]=(0, 165, 0) B[2..4]=(0, 0, 0)"));
      }
      const result = await run(
        process.platform === "win32" ? "python" : "python3",
        [
          "-IBS",
          "-c",
          `
import runpy, sys
sys.path.insert(0, sys.argv[1])
check = runpy.run_path(sys.argv[2])["check"]
if "--on-change" in sys.argv:
    check(sys.argv[3], on_change=True)
else:
    check(sys.argv[3])
`,
          python,
          join(python, "examples", name + ".py"),
          file,
          ...flags,
        ],
        { cwd },
      );
      const lines = (text: string) => text.trim().split(/\r?\n/);
      const expected = lines(stdout).filter(
        (line) => !line.startsWith("live "),
      );
      assert.deepEqual(lines(result.stdout), expected);
    },
  );
}
