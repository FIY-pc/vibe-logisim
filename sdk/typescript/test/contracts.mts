import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import * as sdk from "../node.ts";
import { testEnv } from "./environment.ts";
import { operations, version, type Operation } from "../generated/service.ts";
import { Pipe } from "../node/pipe.ts";

const python = process.platform === "win32" ? "python" : "python3";
const base = resolve(import.meta.dirname, "../../python");
const invoke = (code: string, ...args: string[]) =>
  promisify(execFile)(python, [
    "-IBS",
    "-c",
    "import sys\nsys.path.insert(0,sys.argv[1])\n" + code,
    base,
    ...args,
  ]);

// Each new operation must be reachable from both public APIs. One operation
// can have several projections (notably per-bit analysis and bulk routing).
const paths: Record<Operation, string> = {
  open: "Project.open",
  new: "Project.new",
  newFromCircuit: "Project.newFromCircuit",
  inspect: "Project.inspect",
  save: "Project.save",
  export: "Project.export",
  undo: "Project.undo",
  redo: "Project.redo",
  windows: "Client.windows",
  attach: "Client.attach",
  reference: "Client.reference",
  change: "Client.change",
  show: "Client.show",
  location: "Client.location",
  signals: "AttachedProject.signals",
  replace: "AttachedProject.replace",
  outline: "AttachedProject.outline",
  source: "Project.source",
  fork: "Project.edit",
  apply: "Project.apply",
  discard: "Draft.discard/close",
  draftSource: "Draft.source",
  draftPicture: "Draft.picture",
  picture: "Project.picture",
  render: "Project.render",
  renderRun: "Simulation.render",
  edit: "Circuit.place",
  draw: "Circuit.draw",
  route: "Circuit.route",
  observe: "Port.source",
  definitionHashes: "Circuit.snapshot",
  symbol: "Circuit.symbol",
  setSymbol: "Circuit.setSymbol",
  fragment: "Circuit.fragment",
  extract: "Fragment.extract",
  importCircuit: "Draft.importCircuit",
  insertAfter: "Circuit.insertAfter",
  insertBefore: "Circuit.insertBefore",
  specialize: "Component.specialize",
  specializePath: "Component.specialize",
  properties: "Component.properties",
  romWords: "Component.words",
  loadRom: "Component.load",
  importImage: "Peripherals.importImage",
  start: "Project.simulate",
  read: "Simulation.read",
  device: "Simulation.memory",
  set: "Simulation.set",
  tick: "Simulation.tick",
  reset: "Simulation.reset",
  until: "Simulation.untilChange",
  stop: "Simulation.close",
};
test("both bindings expose each public operation in the generated contract", async () => {
  assert.deepEqual(Object.keys(paths).sort(), Object.keys(operations).sort());
  const publicPaths = [
    ...Object.values(paths),
    "Desktop.connect",
    "Desktop.inspect",
    "Desktop.snapshot",
    "DesktopPage.preview",
    "DesktopPage.propose",
    "DesktopCandidate.propose",
    "Sequence.run",
    "Record.check",
    "Failure.replay",
    "Vectors.check",
    "Simulation.respond",
    "Simulation.nextEvent",
    "Simulation.nextEdge",
    "Draft.render",
    "Circuit.render",
    "Draft.renameCircuit",
    "Draft.deleteCircuit",
    "Draft.setMain",
    "Draft.addLibrary",
    "Draft.linkLibrary",
    "AttachedProject.sample",
    "Circuit.move",
    "Component.move",
    "Simulation.received",
    "Simulation.registers",
    "Simulation.matrix",
    "Mouse.attach",
    "Display.updateLayer",
  ];
  const py: string[] = [];
  for (const path of publicPaths) {
    const [role, names] = path.split("."),
      [ts, other] = names.split("/");
    const ctor = Reflect.get(sdk, role);
    assert.ok(ctor && (ts in ctor || ts in ctor.prototype), path);
    py.push(
      role +
        "." +
        (other ?? ts.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())),
    );
  }
  const data = await invoke(
    `
import json
from vibelogisim import *
from vibelogisim.live import AttachedProject
from vibelogisim.fragment import Fragment
from vibelogisim.peripherals import Peripherals, Mouse, Display
from vibelogisim.desktop import DesktopPage
from vibelogisim._snapshot import DesktopCandidate
from vibelogisim._contract import OPERATIONS, VERSION
for path in sys.argv[2:]:
    cls, member = path.split(".")
    assert hasattr(globals()[cls], member), path
print(json.dumps([VERSION,OPERATIONS]))
`,
    ...py,
  );
  assert.deepEqual(JSON.parse(data.stdout), [version, operations]);
});

test(
  "both real transports refuse skew, malformed responses and missing fields without replay",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "peer-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const peer = join(dir, "peer.mjs");
    testEnv(t, { VIBE_SDK_APP: peer, MODE: undefined, CALLS: undefined });
    await writeFile(
      peer,
      `#!/usr/bin/env node
import {createInterface} from "node:readline";
import {appendFileSync} from "node:fs";
for await(const line of createInterface({input:process.stdin})){
 const req=JSON.parse(line);
 appendFileSync(process.env.CALLS,req.op+"\\n");
 if(process.env.MODE==="eof")process.exit(0);
 const result=process.env.MODE==="skew"?"original":{};
 console.log(process.env.MODE==="json"?"[":JSON.stringify({result,sdkVersion:req.sdkVersion+(process.env.MODE==="skew"?1:0)}));
}`,
      { mode: 0o700 },
    );
    for (const mode of ["skew", "json", "missing", "eof"]) {
      const expected = mode === "eof" ? "BACKEND" : "PROTOCOL";
      const calls = join(dir, mode);
      process.env.MODE = mode;
      process.env.CALLS = calls;
      const pipe = new Pipe(false);
      try {
        await assert.rejects(pipe.request("tick", { run: "1" }), {
          code: "INVALID_REQUEST",
        });
        await assert.rejects(pipe.request("source", { revision: "r" }), {
          code: expected,
        });
      } finally {
        pipe.close();
      }
      const py = await invoke(`
from vibelogisim import SDKError
from vibelogisim._transport import Pipe
p=Pipe()
for op,args in [("tick",dict(run="1")),("source",dict(revision="r"))]:
    try:
        p.request(op,**args)
    except SDKError as e:
        print(e.code)
p.close()
`);
      assert.deepEqual(py.stdout.trim().split(/\r?\n/), [
        "INVALID_REQUEST",
        expected,
      ]);
      assert.equal(await readFile(calls, "utf8"), "source\nsource\n");
    }
  },
);
