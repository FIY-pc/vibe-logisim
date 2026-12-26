import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Client, Project } from "../node.ts";

const python = resolve(import.meta.dirname, "../../python");
const inverter = join(python, "examples/inverter.circ");

test(
  "both bindings point to the same output and wire through the real file service",
  { timeout: 45000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "sdk-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "file.png"),
      second = join(dir, "python.png");
    const project = await Project.open(inverter);
    t.after(() => project.close());
    const client = new Client();
    t.after(() => client.close());
    const page = project.main;
    const gate = page.one("NOT Gate");
    const out = await gate.out;
    assert.deepEqual(out.location, { x: 200, y: 100 });
    assert.equal((await gate.port(0)).index, out.index);
    assert.equal(page.pin("A").id, "c80_100");
    const wire = page.wire("w1");
    await assert.rejects(client.location(wire), { code: "REFERENCE" });
    client.close();
    const result = await page.picture(file, {
      highlight: [wire, wire, out],
      mark: out,
    });
    assert.deepEqual(
      result.focus?.items.map((i) => [i.kind, i.id, i.mark]),
      [
        ["wire", "w1", undefined],
        ["port", gate.id, true],
      ],
    );
    const other = await Project.open(inverter);
    t.after(() => other.close());
    await assert.rejects(page.picture(file, { mark: other.main.wires[0] }), {
      code: "REFERENCE",
    });
    await assert.rejects(page.picture(file, { mark: out }), { code: "EEXIST" });
    const { stdout } = await promisify(execFile)(
      process.platform === "win32" ? "python" : "python3",
      [
        "-I",
        "-B",
        "-S",
        "-c",
        `
import sys, json
sys.path.insert(0,sys.argv[1])
from vibelogisim import Project
with Project.open(sys.argv[2]) as project:
    page=project.main
    output=page.one("NOT Gate").out
    print(json.dumps(page.picture(sys.argv[3],highlight=page.wires[1],mark=output)))
`,
        python,
        inverter,
        second,
      ],
      { timeout: 25000 },
    );
    assert.deepEqual(result, JSON.parse(stdout));
    assert.deepEqual(await readFile(file), await readFile(second));
    project.close();
    await assert.rejects(page.picture(second, { mark: out }), {
      code: "CLOSED",
    });
    await assert.rejects(gate.ports, { code: "CLOSED" });
  },
);

test("ambiguity, changed identities and closed clients fail before opening a pipe", async () => {
  const client = new Client();
  const key = "VL#c0ffee123abc";
  await assert.rejects(client.reference(key + "d"), { code: "REFERENCE" });
  await assert.rejects(client.attach({ reference: key + " 和 " + key }), {
    code: "AMBIGUOUS",
  });
  await assert.rejects(
    client.attach({ reference: key, path: inverter }),
    TypeError,
  );
  const original = process.env.VIBE_SDK_BIN;
  try {
    process.env.VIBE_SDK_BIN = join(import.meta.dirname, "missing");
    await assert.rejects(client.windows(), { code: "STALE_WORKSPACE" });
    await assert.rejects(Project.open(inverter), { code: "BACKEND" });
  } finally {
    if (original === undefined) delete process.env.VIBE_SDK_BIN;
    else process.env.VIBE_SDK_BIN = original;
    client.close();
  }
  await assert.rejects(client.windows(), { code: "CLOSED" });
});
