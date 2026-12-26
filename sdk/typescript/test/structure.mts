import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Project, Vectors } from "../node.ts";

test("a saved splitter tap keeps its actual bit mapping through undo and reopen", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "vibe-branch-"));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const path = join(folder, "branch.circ");
  using project = await Project.new();
  using d = await project.edit();
  const c = d.main;
  const source = await c.input("A", [60, 100], { width: 2 });
  const split = await c.place("Splitter", [200, 100], {
    library: "#Wiring",
    attributes: {
      appear: "center",
      fanout: 2,
      incoming: 2,
      facing: "east",
      bit0: 1,
      bit1: 0,
    },
  });
  const hi = await split.branch(0);
  const y = await c.output("Y", [370, hi.location.y]);
  await c.wire(source.location, (await split.port("trunk")).location);
  await c.wire(hi.location, y.location);
  assert.equal(await c.signal("Y"), hi);
  assert.deepEqual(
    (await y.drivers).map((d) => d.bits),
    [[[0, 1]]],
  );
  await assert.rejects(y.source, { code: "UNRESOLVED" });
  assert.equal(await y.bit(0).netId, await source.bit(1).netId);
  const copy = await c.output("Copy", [370, 200]);
  await c.connect(hi, copy, { tapX: 300 });
  assert.ok(await c.sameNet(y, copy));
  assert.ok((await hi.wires).length >= 3);
  assert.equal(project.main.components.length, 0);
  const preview = await d.source();
  await project.apply(d);
  assert.equal(await project.source(), preview);
  await project.undo();
  assert.equal(project.main.components.length, 0);
  await project.redo();
  await project.save(path);
  assert.equal(await readFile(path, "utf8"), preview);
  using reopened = await Project.open(path);
  const page = reopened.main;
  const copied = await page.pin("Copy").port(0);
  assert.equal((await copied.drivers)[0].port, await page.pin("A").out);
  assert.deepEqual((await copied.drivers)[0].bits, [[0, 1]]);
  const xy = copied.component.location;
  xy.x = 999;
  assert.equal(page.pin("Copy").location.x, 370);
  assert.equal(await page.pin("Copy").port(0), copied);
});

test("only the indicated private branch may lose copper or change driver", async () => {
  using p = await Project.new();
  using d = await p.edit();
  const c = d.main;
  const a = await c.input("A", [60, 100]);
  const y = await c.output("Y", [340, 100]);
  await c.connect(a, y);
  const original = await c.snapshot();
  const tap = await c.output("Tap", [340, 20]);
  await c.connect(a, tap, { tap: [120, 100], via: [[120, 20]] });
  const before = await c.snapshot();
  await original.assertPreserved(before);
  assert.deepEqual(before.branch(y), [
    [
      { x: 340, y: 100 },
      { x: 120, y: 100 },
    ],
  ]);
  const gate = await c.insertBefore(y, "NOT Gate", [240, 100], {
    library: "#Gates",
    entry: 1,
    output: 0,
    attributes: { size: 20 },
  });
  const change = await before.diff(c);
  assert.deepEqual(change.removedWires, [
    [
      { x: 220, y: 100 },
      { x: 240, y: 100 },
    ],
  ]);
  assert.equal(change.splits.length, 1);
  assert.deepEqual(
    change.driverChanges.map((v) => v.receiver),
    [[y.component.id, 0]],
  );
  assert.equal(await y.source, await gate.out);
  assert.equal(await tap.source, a);
  change.assertPreserved({ rewire: y });
  for (const o of [{}, { reroute: y }, { rewire: tap }])
    assert.throws(() => change.assertPreserved(o), { code: "NOT_PRESERVED" });
});

test("unchanged components retain identity across an edit, stale ports never resurrect", async () => {
  using p = await Project.new();
  using d = await p.edit();
  const c = d.main;
  const a = await c.input("A", [50, 100]);
  const other = await d.addCircuit("Cell");
  await other.input("D", [50, 70]);
  const unit = await c.place(other, [500, 300]);
  const first = await unit.port("D");
  const before = await c.snapshot({ otherDefinitions: true });
  await other.pin("D").update({ label: "Enable" });
  await assert.rejects(first.netIds, { code: "STALE_REVISION" });
  assert.equal((await unit.port("Enable")).width, 1);
  await assert.rejects(before.assertPreserved(c), { code: "NOT_PRESERVED" });
  await a.component.update({ label: "Data" });
  assert.equal(c.pin("Data"), a.component);
  await assert.rejects(a.netIds, { code: "STALE_REVISION" });
  await c.remove(a.component);
  const fresh = await c.input("A", [50, 100]);
  assert.notEqual(fresh.component, a.component);
  await assert.rejects(a.component.ports, { code: "STALE_REVISION" });
  await assert.rejects(c.remove(a.component), { code: "STALE_REVISION" });
});
test("batch placement, explicit symbol and isolation preserve the other instance", async () => {
  using p = await Project.new();
  using d = await p.edit();
  const cell = await d.addCircuit("Cell");
  await cell.draw((batch) => {
    batch.input("D", [70, 120], { width: 4 });
    batch.output("Q", [220, 120], { width: 4 });
    batch.connect([70, 120], [220, 120]);
  });
  await cell.setSymbol({
    anchor: [100, 140],
    ports: { D: [100, 140], Q: [220, 140] },
    shapes: [
      {
        tag: "rect",
        x: 100,
        y: 100,
        width: 120,
        height: 80,
        stroke: "#254378",
        fill: "#eff4fa",
      },
      {
        tag: "text",
        x: 160,
        y: 144,
        text: "A & B",
        "font-size": 13,
        "text-anchor": "middle",
      },
    ],
  });
  const shape = await cell.symbol;
  assert.deepEqual(shape.anchor, { x: 100, y: 140 });
  assert.equal(shape.shapes[1].text, "A & B");
  const left = await d.main.place(cell, [300, 200]);
  const right = await d.main.place(cell, [300, 400]);
  assert.deepEqual((await left.port("Q")).location, { x: 420, y: 200 });
  assert.notEqual(left.inside, right.inside);
  assert.equal(left.definition, right.definition);
  const copy = await left.specialize("Private");
  assert.equal(copy.definition, d.circuit("Private"));
  assert.equal(right.definition, cell);
  assert.throws(() => left.inside, { code: "STALE_REVISION" });
});

test("cutting a fragment keeps each internal terminal and permits isolated trials and extraction", async () => {
  using p = await Project.new();
  using d = await p.edit();
  const c = d.main;
  const a = await c.place("NOT Gate", [160, 120], {
    library: "#Gates",
    attributes: { size: 20 },
  });
  const b = await c.place("NOT Gate", [280, 120], {
    library: "#Gates",
    attributes: { size: 20 },
  });
  await c.wire([160, 120], [260, 120]);
  await c.input("U", [180, 40]);
  await c.output("V", [180, 180]);
  await c.wire([180, 40], [180, 180]);
  const version = d.revision;
  const part = await c.fragment([a, b]);
  assert.equal(part.wires.length, 1);
  assert.equal(part.inputs.length, 1);
  assert.equal(part.outputs.length, 1);
  assert.equal(part.net((await a.out).bit(0)).direction, "internal");
  const input = (await a.inputs)[0],
    output = await b.out;
  await assert.rejects(
    part.simulate({ drives: { K: (await b.inputs)[0] }, observe: {} }),
    { code: "DRIVER" },
  );
  await using run = await part.simulate({
    drives: { I: input },
    observe: { O: output },
  });
  for (const I of [0, 1]) assert.equal((await run.set({ I })).read("O"), I);
  assert.equal(d.revision, version);
  const copy = await part.extract("Cell", {
    inputs: { I: [input, [60, 120]] },
    outputs: { O: [output, [350, 120]] },
  });
  assert.equal(copy.find("NOT Gate").length, 2);
  assert.equal(
    await copy.signal("O"),
    await copy.one("NOT Gate", { at: [280, 120] }).out,
  );
  assert.throws(() => part.net(input.bit(0)), { code: "STALE_REVISION" });
});

test("a real measured row renders only the corresponding draft, never a sibling", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vibe-row-"));
  t.after(() => rm(dir, { force: true, recursive: true }));

  using p = await Project.open(
    join(import.meta.dirname, "../../python/examples/inverter.circ"),
  );
  using d = await p.edit();
  using sibling = await p.edit();
  const row = (
    await new Vectors([{ inputs: { A: 1 }, expected: { Y: 0 } }]).check(d.main)
  ).rows[0];
  assert.equal(row.status, "passed");
  const path = join(dir, "preview.png");
  await assert.rejects(sibling.picture(path, { row }), {
    code: "STALE_REVISION",
  });
  const picture = await d.picture(path, { row });
  assert.equal(picture.revision, d.revision);
  assert.ok((await readFile(path)).length > 8);
});

test("placement geometry is reused until a real network or layout is needed", async (t) => {
  using project = await Project.new();
  using draft = await project.edit();
  const request = t.mock.method(draft, "request");
  const c = draft.main;
  const a = await c.input("A", [80, 100], { width: 8 });
  const reg = await c.place("Register", [300, 100], {
    library: "#Memory",
    attributes: { width: 8 },
  });
  const pin = await reg.port("d");
  assert.deepEqual(pin.location, { x: 270, y: 100 });
  await c.connect(a.location, pin.location);
  assert.equal(
    request.mock.calls.filter((call) => call.arguments[0] === "observe").length,
    0,
  );
  assert.ok(await c.sameNet(a, pin));
  assert.ok((await reg.bounds).width > 0);
  assert.ok(await c.sameNet(a, pin));
  assert.deepEqual(
    request.mock.calls
      .filter((call) => call.arguments[0] === "observe")
      .map((call) => (call.arguments[1] as { mode: string }).mode),
    ["electrical", "layout"],
  );
  await reg.update({ width: 4 });
  assert.equal((await reg.port("d")).width, 4);
  await assert.rejects(pin.netIds, { code: "STALE_REVISION" });
});

test("refusing an invalid mixed routing batch leaves the previous branch intact", async () => {
  using p = await Project.new();
  using d = await p.edit();
  const c = d.main;
  const a = await c.input("A", [80, 80]),
    b = await c.input("B", [80, 160]);
  const y = await c.output("Y", [280, 80]),
    q = await c.output("Q", [280, 160]);
  const wide = await c.input("W", [80, 240], { width: 4 });
  const bad = await c.output("Bad", [280, 240]);
  await c.connect(a, y);
  await c.wire(wide.location, bad.location);
  assert.equal((await c.widthErrors).length, 1);
  const revision = d.revision,
    xml = await d.source();
  await assert.rejects(
    c.route((batch) => {
      batch.replaceInput(y, b);
      batch.replaceInput(bad, a);
    }),
    { code: "REWIRE" },
  );
  assert.equal(d.revision, revision);
  assert.equal(await d.source(), xml);
  assert.ok(await c.sameNet(y, a));
  await c.route((batch) => {
    batch.replaceInput(y, b);
    batch.connect(a, q);
  });
  assert.ok(await c.sameNet(y, b));
  assert.ok(await c.sameNet(q, a));
  assert.equal((await c.widthErrors).length, 1);
  await assert.rejects(c.snapshot(), { code: "UNRESOLVED" });
});

test("file-only inspection, import, save guards and export keep unrelated files intact", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-doc-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const path = join(root, "missing.circ");
  const xml =
    '<project source="2.16.2.2" version="1.0"><lib name="ext" desc="file#absent.circ"/><main name="main"/><circuit name="main"><comp lib="ext" name="Cell" loc="(40,40)"/></circuit></project>';
  await writeFile(path, xml);
  using inspection = await Project.inspect(path);
  assert.equal(inspection.main.one("Cell").origin, "library");
  await assert.rejects(inspection.main.one("Cell").ports, {
    code: "STRUCTURE_ONLY",
  });
  await assert.rejects(Project.open(path), { code: "UNTRUSTED_LIBRARY" });
  const inverter = join(
    import.meta.dirname,
    "../../python/examples/inverter.circ",
  );
  using source = await Project.newFromCircuit(inverter, { name: "Invert" });
  const copy = join(root, "copy.circ");
  await source.save(copy);
  using dest = await Project.open(inverter);
  using d = await dest.edit();
  const cell = await d.importCircuit(source.main);
  assert.equal(cell.name, "Invert");
  const unit = await d.main.place(cell, [500, 200]);
  assert.equal(unit.inside.one("NOT Gate").kind, "NOT Gate");
  await dest.apply(d);
  const archive = join(root, "saved.zip");
  const zip = await dest.export(archive);
  assert.equal(zip.sourceRevision, dest.revision);
  assert.equal(zip.bytes, (await readFile(archive)).length);
  await assert.rejects(dest.export(archive), { code: "ALREADY_EXISTS" });
  await assert.rejects(source.save(path), { code: "EXTERNAL_CHANGE" });
  const changed = (await readFile(copy, "utf8")) + "\n";
  await writeFile(copy, changed);
  await assert.rejects(source.save(), { code: "EXTERNAL_CHANGE" });
  assert.equal(await readFile(path, "utf8"), xml);
  assert.equal(await readFile(copy, "utf8"), changed);
});

test("specializing a nested instance isolates the entire selected path", async () => {
  using p = await Project.new();
  using d = await p.edit();
  const cell = await d.addCircuit("Cell");
  const input = await cell.input("D", [60, 100]);
  const output = await cell.output("Q", [200, 100]);
  await cell.connect(input, output);
  const board = await d.addCircuit("Board");
  await board.place(cell, [150, 100]);
  const first = await d.main.place(board, [160, 100], {
    attributes: { label: "First" },
  });
  const second = await d.main.place(board, [160, 200], {
    attributes: { label: "Second" },
  });
  const part = first.inside.one("Cell"),
    peer = second.inside.one("Cell");
  const version = d.revision;
  await assert.rejects(part.specialize(" Bad "));
  assert.equal(d.revision, version);
  const next = await part.specialize("Separate");
  assert.equal(next.definition.name, "Separate");
  assert.equal(peer.definition, cell);
  assert.equal(d.circuits.length, 5);
  await assert.rejects(part.ports, { code: "STALE_REVISION" });
  await p.apply(d);
  assert.equal(p.circuits.length, 5);
});

test("fragment boundary retains T contacts and separates ordinary crossings", async () => {
  using p = await Project.new();
  using d = await p.edit();
  const c = d.main;
  const opts = { library: "#Gates", attributes: { size: 20 } };
  const a = await c.place("NOT Gate", [160, 120], opts),
    b = await c.place("NOT Gate", [280, 120], opts);
  await c.wire([160, 120], [260, 120]);
  await c.input("U", [180, 40]);
  await c.output("V", [180, 180]);
  await c.wire([180, 40], [180, 180]);
  await c.output("Tap", [230, 200]);
  await c.wire([230, 120], [230, 200]);
  const part = await c.fragment([a, b], {
    wires: c.wires.filter((w) => w.start.y !== 200 && w.end.y !== 200),
  });
  assert.deepEqual(
    part.through.map((w) => [w.start, w.end]),
    [
      [
        { x: 180, y: 40 },
        { x: 180, y: 180 },
      ],
    ],
  );
  const net = part.net((await a.out).bit(0));
  assert.deepEqual(net.landings, [{ x: 230, y: 120 }]);
  assert.deepEqual(
    net.outside.map((bit) => bit.port.component.label),
    ["Tap"],
  );
  const oldWire = c.wires[0];
  await c.output("Other", [300, 300]);
  await assert.rejects(c.remove(oldWire), { code: "STALE_REVISION" });
});

test("applying one fork invalidates stale siblings without closing their parent", async () => {
  using p = await Project.new();
  using first = await p.edit();
  using other = await p.edit();
  await first.main.input("A", [50, 60]);
  await other.main.input("B", [50, 60]);
  await p.apply(first);
  await p.undo();
  await assert.rejects(p.apply(other), { code: "STALE_REVISION" });
  await other.discard();
  assert.equal(p.main.components.length, 0);
  await p.redo();
  assert.equal(p.main.pin("A").location.x, 50);
});

test("a draft picture identifies the exact instance and rejects old or foreign markers", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vibe-picture-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  using p = await Project.new();
  using d = await p.edit();
  const cell = await d.addCircuit("Unit");
  const a = await cell.input("A", [60, 80]);
  const y = await cell.output("Y", [280, 80]);
  await cell.connect(a, y);
  const left = (await d.main.place(cell, [200, 100])).inside;
  const second = await d.main.place(cell, [200, 200]);
  const right = second.inside;
  const [wire] = right.wires,
    pin = right.pin("A");
  const info = await right.picture(join(dir, "instance.png"), {
    highlight: [wire, pin, wire],
    mark: [pin, await pin.out],
  });
  assert.deepEqual(info.focus?.instance, [second.id]);
  assert.equal(info.focus?.root, "main");
  assert.equal(info.focus?.circuit, "Unit");
  assert.deepEqual(
    info.focus?.items.map((it) => [it.kind, it.mark]),
    [
      ["wire", undefined],
      ["component", true],
      ["port", true],
    ],
  );
  const path = join(dir, "rejected.png");
  for (const foreign of [left.wires[0], cell.pin("A"), await left.pin("A").out])
    await assert.rejects(
      right.picture(path, { highlight: wire, mark: foreign }),
      { code: "REFERENCE" },
    );
  await cell.pin("Y").update({ label: "Q" });
  await assert.rejects(right.picture(path, { highlight: wire }), {
    code: "STALE_REVISION",
  });
  await assert.rejects(readFile(path), { code: "ENOENT" });
  assert.equal(p.main.components.length, 0);
});

test("document pictures defer to the attached sheet while explicit choices remain fixed", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "vibe-current-"));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const { Drawing } = await import("../node.ts");
  const requests: (string | null)[] = [];
  class WindowDrawing extends Drawing {
    constructor() {
      super(
        {
          closed: false,
          close() {},
          async request<T>(op: string, args?: object) {
            assert.equal(op, "picture");
            const { circuit } = args as { circuit: string | null };
            requests.push(circuit);
            return {
              png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
              revision: "r",
              circuit: circuit ?? "Unit",
            } as T;
          },
        },
        {
          id: "d",
          document: "attached",
          revision: "r",
          dependencies: "lib",
          path: null,
          main: "main",
          dirty: true,
          circuits: ["main", "Unit"].map((name) => ({
            name,
            components: [],
            wires: [],
          })),
        },
      );
    }
  }
  using doc = new WindowDrawing();
  assert.equal((await doc.picture(join(folder, "here.png"))).circuit, "Unit");
  assert.equal(
    (await doc.picture(join(folder, "root.png"), { circuit: doc.main }))
      .circuit,
    "main",
  );
  assert.deepEqual(requests, [null, "main"]);
});

test("checked attributes and retained-wire moves are atomic", async () => {
  using p = await Project.new();
  using d = await p.edit();
  const c = d.main;
  const x = await c.input("A", [50, 100]);
  const y = await c.output("Y", [360, 100]);
  const gate = await c.place("NOT Gate", [220, 100], { library: "#Gates" });
  await c.connect(x, (await gate.inputs)[0]);
  await c.connect(await gate.out, y);
  const start = await d.source();
  const fields = await gate.properties();
  assert.equal(fields.width.value, "1");
  assert.ok(fields.width.editable && fields.width.choices.includes("5"));
  assert.equal(await d.source(), start);
  await assert.rejects(gate.update({ widht: 5 }), /widht/);
  await assert.rejects(
    c.draw((drawing) => {
      drawing.input("Unused", [100, 300]);
      drawing.place("Register", [250, 300], {
        library: "#Memory",
        attributes: { widht: 4 },
      });
    }),
    /widht/,
  );
  await assert.rejects(gate.move([160, 0]), { code: "REWIRE" });
  assert.equal(await d.source(), start);
  const moved = await gate.move([0, 60]);
  assert.ok(await c.sameNet((await moved.inputs)[0], x));
  assert.ok(await c.sameNet(await moved.out, y));
  await c.move([moved, x.component], [0, 60]);
  assert.deepEqual(c.one("NOT Gate").location, { x: 220, y: 220 });
  assert.ok(await c.sameNet(await c.one("NOT Gate").out, y));
  await p.apply(d);
  await p.undo();
  assert.equal(p.main.components.length, 0);
});

test("a symbol edit reattaches its instance and rejects a body collision", async () => {
  using p = await Project.new();
  using draft = await p.edit();
  const cell = await draft.addCircuit("Link");
  await cell.connect(
    await cell.input("D", [70, 120]),
    await cell.output("Q", [220, 120]),
  );
  const resize = (x: number, height: number) =>
    cell.setSymbol({
      ports: { D: [100, 140], Q: [x, 140] },
      anchor: [100, 140],
      shapes: [{ tag: "rect", x: 100, y: 100, width: 120, height }],
    });
  await resize(220, 80);
  const c = draft.main;
  const inst = await c.place(cell, [300, 200]);
  const y = await c.output("Y", [540, 200]);
  await c.connect(await inst.port("Q"), y);
  await c.place("Register", [380, 320], { library: "#Memory" });
  const before = await draft.source();
  await assert.rejects(resize(220, 200), { code: "INTERFACE" });
  assert.equal(await draft.source(), before);
  await resize(210, 80);
  assert.deepEqual((await inst.port("Q")).location, { x: 410, y: 200 });
  assert.ok(await c.sameNet(await inst.port("Q"), y));
});
