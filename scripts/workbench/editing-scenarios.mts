import assert from "node:assert/strict";
import { installedSources } from "./runtime-scenarios.mts";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DocumentView as Document } from "../../sdk/typescript/index.ts";
import { courseSizeProject } from "./fixtures/course-size.mts";
import { simulationClient, type Stream } from "./simulation-client.mts";
import { documentViews } from "./document-views.mts";
import { verifyNativeComponents } from "./native-component-scenarios.mts";
type Command = (request: any) => Promise<any>;
/** Edits, undo and redo answer with what they changed; scripts work with whole views. */
const documentOf = documentViews();

// Independently constructed circuits. Expected behavior is checked through real native stimuli.
export async function verifyEditing(command: Command, stream: Stream) {
  await verifyNativeComponents(command);
  const client = simulationClient(command, stream);
  const project = (body: string) =>
    `<?xml version="1.0"?><project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/><main name="main"/><options/><mappings/><toolbar/><circuit name="main">${body}</circuit></project>`;
  const pin = (
    label: string,
    x: number,
    y: number,
    output = false,
    width = 1,
    facing = "east",
  ) =>
    `<comp lib="0" name="Pin" loc="(${x},${y})"><a name="label" val="${label}"/><a name="output" val="${output}"/><a name="width" val="${width}"/>${facing === "east" ? "" : `<a name="facing" val="${facing}"/>`}</comp>`;
  const wire = (x1: number, y1: number, x2: number, y2: number) =>
    `<wire from="(${x1},${y1})" to="(${x2},${y2})"/>`;
  const open = (body: string): Promise<Document> =>
    command({ op: "import", name: "routing.circ", xml: project(body) });
  const move = (
    doc: Document,
    ids: string[],
    x: number,
    y: number,
    detach?: boolean,
  ): Promise<Document> =>
    command({
      op: "edit",
      id: doc.id,
      revision: doc.revision,
      circuit: "main",
      edit: { kind: "move", ids, delta: { x, y }, detach },
    }).then(documentOf);
  const component = (doc: Document, label: string) =>
    doc.circuits[0].components.find((c) => c.attributes.label === label)!.id;
  const signal = async (
    doc: Document,
    input: string,
    bits: string,
    outputs: string[],
  ) => {
    const run = client.mirror().run;
    if (run?.documentId !== doc.id || run.revision !== doc.revision)
      await client.start(doc, "main");
    await client.act({
      kind: "input",
      componentId: component(doc, input),
      bits,
    });
    assert.deepEqual(
      outputs.map((label) => client.bits(component(doc, label))),
      outputs.map(() => bits),
      "Moving changed the circuit behavior",
    );
  };
  // A move crosses both axes. The original wire must still carry each change.
  for (const version of await installedSources(
    command,
    "2.16.2.2",
    "2.15.0.2",
  )) {
    const body =
      pin("a", 100, 100) +
      pin("out", 300, 100, true) +
      wire(100, 100, 300, 100);
    const start = await command({
      op: "import",
      name: "crossing.circ",
      xml: project(body).replace("2.7.1", version),
    });
    const moved = await move(start, [component(start, "a")], -160, -160);
    assert.equal(component(moved, "a"), "cm60_m60");
    assert.equal(component(moved, "out"), component(start, "out"));
    await signal(moved, "a", "1", ["out"]);
    await signal(moved, "a", "0", ["out"]);
    const restored = documentOf(
      await command({ op: "undo", id: moved.id, revision: moved.revision }),
    );
    assert.equal(restored.revision, start.revision);

    // Moving up past a third terminal must route around it on either side of zero.
    for (const x of [-100, 100]) {
      const crossing = project(
        pin("A", x, 100, false, 1, "south") +
          pin("Y", x, 300, true, 1, "north") +
          pin("M", x, 0, true, 1, "west") +
          wire(x, 100, x, 300),
      ).replace("2.7.1", version);
      const doc = await command({
        op: "import",
        name: "detour.circ",
        xml: crossing,
      });
      const routed = await move(doc, [component(doc, "A")], 0, -200);
      const { focus } = await command({
        op: "observe",
        id: routed.id,
        revision: routed.revision,
        circuit: "main",
      });
      const net = (name: string) =>
        focus.components.find(
          (part: { componentId: string }) =>
            part.componentId === component(routed, name),
        ).ends[0].netBits[0].netId;
      assert(net("A"));
      assert.equal(net("A"), net("Y"));
      assert.notEqual(net("M"), net("A"));
    }
  }
  let fanout = await open(
    pin("input", 100, 100, false, 4) +
      pin("out", 300, 100, true, 4) +
      pin("branch", 200, 200, true, 4) +
      wire(100, 100, 300, 100) +
      wire(200, 100, 200, 200),
  );
  await signal(fanout, "input", "1010", ["out", "branch"]);
  const original = fanout.revision;
  fanout = await move(fanout, [component(fanout, "input")], 0, 60);
  await signal(fanout, "input", "0101", ["out", "branch"]);
  fanout = documentOf(
    await command({
      op: "undo",
      id: fanout.id,
      revision: fanout.revision,
    }),
  );
  assert.equal(fanout.revision, original, "Move must be one undo step");
  fanout = await move(fanout, [component(fanout, "branch")], 60, 0);
  await signal(fanout, "input", "1100", ["out", "branch"]);

  // Ports that touch with no wire between them: the gesture draws one.
  let touching = await open(
    pin("input", 100, 100) +
      `<comp lib="0" name="Pin" loc="(100,100)"><a name="facing" val="west"/><a name="output" val="true"/><a name="label" val="out"/></comp>`,
  );
  touching = await move(touching, [component(touching, "out")], 60, 40);
  await signal(touching, "input", "1", ["out"]);

  let floating = await open(
    '<comp lib="0" name="Probe" loc="(100,100)"><a name="label" val="floating"/></comp>',
  );
  floating = await move(floating, [component(floating, "floating")], 50, 40);
  assert.deepEqual(floating.circuits[0].components[0].location, {
    x: 150,
    y: 140,
  });

  let wireOnly = await open(
    pin("input", 100, 100) +
      pin("out", 300, 100, true) +
      wire(100, 100, 300, 100),
  );
  wireOnly = await move(wireOnly, [wireOnly.circuits[0].wires[0].id], 0, 80);
  await signal(wireOnly, "input", "1", ["out"]);

  // A part dropped onto a wire connects there, as in Logisim, and undo
  // gives back the file byte for byte.
  const loose = await open(
    pin("a", 100, 100) +
      pin("outA", 200, 100, true) +
      pin("loose", 300, 200, true) +
      wire(100, 100, 200, 100),
  );
  const source = async (doc: Document) =>
    (await command({ op: "source", id: doc.id, revision: doc.revision })).xml;
  const before = await source(loose);
  const dropped = await move(loose, [component(loose, "loose")], -150, -100);
  await signal(dropped, "a", "1", ["outA", "loose"]);
  const restored = documentOf(
    await command({ op: "undo", id: dropped.id, revision: dropped.revision }),
  );
  assert.equal(
    restored.revision,
    loose.revision,
    "Undo must restore the revision",
  );
  assert.equal(await source(restored), before, "Undo must restore the file");
  // Moves by different offsets are one change and one undo step.
  const moves = (doc: Document, edits: [string, number, number][]) =>
    command({
      op: "edit",
      id: doc.id,
      revision: doc.revision,
      circuit: "main",
      edit: {
        kind: "batch",
        edits: edits.map(([id, x, y]) => ({
          kind: "move",
          ids: [id],
          delta: { x, y },
        })),
      },
    }).then(documentOf);
  const two = await open(
    pin("a", 100, 100) +
      pin("outA", 200, 100, true) +
      pin("b", 100, 140) +
      pin("outB", 200, 140, true) +
      wire(100, 100, 200, 100) +
      wire(100, 140, 200, 140),
  );
  const spread = await moves(two, [
    [component(two, "outA"), 40, 0],
    [component(two, "outB"), 60, 0],
  ]);
  await signal(spread, "b", "1", ["outB"]);
  assert.equal(
    documentOf(
      await command({ op: "undo", id: spread.id, revision: spread.revision }),
    ).revision,
    two.revision,
    "Moves of one call must be one undo step",
  );

  let crossing = await open(
    pin("a", 100, 100) +
      pin("outA", 300, 100, true) +
      pin("b", 200, 50) +
      pin("outB", 200, 150, true) +
      wire(100, 100, 300, 100) +
      wire(200, 50, 200, 150),
  );
  crossing = await move(
    crossing,
    [...crossing.circuits[0].components, ...crossing.circuits[0].wires].map(
      (c) => c.id,
    ),
    40,
    30,
  );
  await signal(crossing, "a", "1", ["outA"]);
  await signal(crossing, "b", "0", ["outB"]);
  await signal(crossing, "a", "1", ["outA"]);
  // A straight run may be two wire elements. Drag both pieces over
  // another intact run, and over the other run's own invisible break.
  for (const split of [false, true]) {
    const vertical = split
      ? wire(200, 50, 200, 160) + wire(200, 160, 200, 240)
      : wire(200, 50, 200, 240);
    const input = await open(
      pin("a", 100, 100) +
        pin("outA", 300, 100, true) +
        pin("b", 200, 50) +
        pin("outB", 200, 240, true) +
        wire(100, 100, 200, 100) +
        wire(300, 100, 200, 100) +
        vertical,
    );
    const initial = await source(input);
    const moved = await move(input, ["w0", "w1"], 0, 60);
    await signal(moved, "a", "1", ["outA"]);
    await signal(moved, "b", "0", ["outB"]);
    await signal(moved, "a", "0", ["outA"]);
    await signal(moved, "b", "1", ["outB"]);
    await signal(moved, "a", "0", ["outA"]);
    assert.ok(
      (await source(moved)).includes(vertical),
      "The unmoved wire changed",
    );
    const back = documentOf(
      await command({ op: "undo", id: moved.id, revision: moved.revision }),
    );
    assert.equal(await source(back), initial);
  }

  // A real port at the new position keeps the four ends selectable.
  // Include a gate whose input is not at the component's anchor.
  for (const gate of [false, true]) {
    const tap = await command({
      op: "import",
      name: "port.circ",
      xml: project(
        pin("a", 100, 100) +
          pin("outA", 300, 100, true) +
          pin("top", 200, 50, true) +
          pin("bottom", 200, 240, true) +
          (gate
            ? '<comp lib="1" name="AND Gate" loc="(230,170)"><a name="inputs" val="2"/><a name="size" val="30"/></comp>'
            : pin("tap", 200, 160, true)) +
          wire(100, 100, 200, 100) +
          wire(200, 100, 300, 100) +
          wire(200, 50, 200, 160) +
          wire(200, 160, 200, 240),
      ).replace("<main ", '<lib desc="#Gates" name="1"/><main '),
    });
    const outputs = ["outA", "top", "bottom", ...(gate ? [] : ["tap"])];
    for (const detach of [false, true]) {
      const ids = ["w0", "w1"];
      if (detach) ids.push(component(tap, "a"), component(tap, "outA"));
      const landed = await move(tap, ids, 0, 60, detach);
      const atContact = landed.circuits[0].wires.filter(({ from, to }) =>
        [from, to].some(({ x, y }) => x === 200 && y === 160),
      );
      assert.equal(atContact.length, 4, gate ? "gate input" : "pin");
      await signal(landed, "a", "1", outputs);
      await signal(landed, "a", "0", outputs);
      const undo = documentOf(
        await command({ op: "undo", id: tap.id, revision: landed.revision }),
      );
      assert.equal(undo.revision, tap.revision);
    }
  }
  // The upper branch follows the run until a tip blocks its route.
  const tee = await open(
    pin("a", 100, 100) +
      pin("outA", 300, 100, true) +
      pin("top", 200, 40, true) +
      pin("bottom", 200, 240, true) +
      wire(100, 100, 200, 100) +
      wire(200, 100, 300, 100) +
      wire(200, 40, 200, 100) +
      wire(200, 160, 200, 240),
  );
  for (const y of [40, 60]) {
    const ids = ["w0", "w1"];
    const preview = await command({
      op: "movePreview",
      id: tee.id,
      revision: tee.revision,
      circuit: "main",
      ids,
      delta: { x: 0, y },
    });
    const joint = await move(tee, ids, 0, y);
    if (y === 40) {
      assert.deepEqual(preview.unconnected, []);
      await signal(joint, "a", "1", ["outA", "top"]);
      await signal(joint, "a", "0", ["outA", "top"]);
    } else {
      assert.deepEqual(preview.unconnected, [{ x: 200, y: 100 }]);
      await signal(joint, "a", "1", ["outA", "bottom"]);
      assert.equal(client.bits(component(joint, "top")), "x");
    }
    const undo = documentOf(
      await command({ op: "undo", id: tee.id, revision: joint.revision }),
    );
    assert.equal(undo.revision, tee.revision);
  }
  await client.stop();
  console.log(
    "Verified moves: multi-bit fanout and T junction; touching ports; moving a wire; ports on wire runs; independent crossings including file breaks; one-step undo.",
  );
}

/** Milliseconds per request of one repetition, by request, and derived columns. */
type Sample = Record<string, number>;
/** The requests a repetition sends; `total` adds these up. */
const REQUESTS = ["preview", "edit", "symbols", "observe", "connections"];
const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  ];
};
/** `p50/p95` of each column, one row per operation. */
export function latencyTable(rows: [string, Sample[]][], columns: string[]) {
  const cell = (samples: Sample[], column: string) => {
    const values = samples.map((s) =>
      column === "total"
        ? REQUESTS.reduce((sum, r) => sum + (s[r] ?? 0), 0)
        : s[column],
    );
    return values.some((v) => v === undefined || Number.isNaN(v))
      ? "-"
      : `${Math.round(percentile(values, 50))}/${Math.round(percentile(values, 95))}`;
  };
  const table = [
    ["operation", ...columns],
    ...rows.map(([name, samples]) => [
      name,
      ...columns.map((c) => cell(samples, c)),
    ]),
  ];
  const widths = table[0].map((_, i) =>
    Math.max(...table.map((row) => row[i].length)),
  );
  return table
    .map((row) => row.map((v, i) => v.padEnd(widths[i])).join("  "))
    .join("\n");
}

/**
 * Course-size editing latency, as the window sees it. Opens the synthetic
 * 1 MB project from a folder (so each edit also saves the file), asks for the
 * symbols of every kind on the page the way the canvas does when it opens a
 * circuit, and then repeats every edit the way the canvas issues it: the edit,
 * whose answer carries the page's width conflicts, then a `symbols` request
 * only when the new revision uses kinds the window does not have yet
 * (`kinds`; `requests` counts the round trips). Selecting a component reads
 * its connections (`select`: the first read of a revision, `reselect`: another
 * component of the same revision). Prints p50/p95 per request in
 * milliseconds; `drawn` is when the canvas can draw the new picture: the
 * edit's answer, plus the symbols' when a kind was missing. The picture is on
 * screen one animation frame later.
 */
export async function measureEditing(
  command: Command,
  rounds = 5,
  circuit = "main",
) {
  const folder = await mkdtemp(path.join(tmpdir(), "vibe-latency-"));
  const file = path.join(folder, "course-size.circ");
  const sources = await installedSources(command);
  await writeFile(file, courseSizeProject({ source: sources.at(-1) }).xml);
  const timed = async (request: any) => {
    const start = performance.now();
    const result = await command(request);
    return [result, performance.now() - start] as const;
  };
  await command({ op: "folderOpen", path: folder });
  const [opened, open] = await timed({ op: "open", path: file });
  let doc: Document = documentOf(opened);
  const scope = () => ({ id: doc.id, revision: doc.revision, circuit });
  const page = () => doc.circuits.find((c) => c.name === circuit)!;
  /** The window's symbol cache: kind → the subcircuit it was drawn from. */
  const known = new Map<string, unknown>();
  const kindOf = (c: Document["circuits"][number]["components"][number]) =>
    JSON.stringify([
      c.library || "",
      c.name,
      Object.keys(c.attributes)
        .sort()
        .map((name) => [name, c.attributes[name]]),
    ]);
  const definition = (c: { library?: string | null; name: string }) =>
    c.library ? null : (doc.circuits.find((d) => d.name === c.name) ?? null);
  /** Asks for the kinds of the page the cache lacks, like the canvas; `all`
   * asks for every kind, as when the canvas opens the page. */
  const symbols = async (sample: Sample, all = false) => {
    const missing = new Map<string, any>();
    for (const c of page().components) {
      const kind = kindOf(c);
      if (missing.has(kind)) continue;
      if (!all && known.has(kind) && known.get(kind) === definition(c))
        continue;
      missing.set(kind, c);
    }
    sample.kinds = missing.size;
    if (!missing.size && !all) {
      sample.symbols = 0;
      return null;
    }
    const [reply, ms] = await timed({
      op: "symbols",
      ...scope(),
      symbols: [...missing.values()].map((c) => ({
        library: c.library || undefined,
        name: c.name,
        attributes: c.attributes,
      })),
    });
    [...missing].forEach(([kind, c], i) => {
      assert(
        reply.symbols[i]?.ops,
        `No symbol for ${c.name}: ${reply.symbols[i]?.error}`,
      );
      known.set(kind, definition(c));
    });
    sample.symbols = ms;
    sample.KB = Buffer.byteLength(JSON.stringify(reply)) / 1024;
    return reply;
  };
  const first: Sample = {};
  await symbols(first, true);
  const [observed, firstObserve] = await timed({ op: "observe", ...scope() });
  const bounds = observed.focus.bounds;
  const free = { x: bounds.x + bounds.width + 100, y: bounds.y + 40 };
  const gates = page().components.filter((c) => c.name === "AND Gate");
  let moving = gates[0].location;
  const labelled = gates[1].location;
  const find = (at: { x: number; y: number }) =>
    page().components.find(
      (c) =>
        c.name === "AND Gate" && c.location.x === at.x && c.location.y === at.y,
    )!.id;
  /** Applies an edit, then asks for the kinds it brought, like the canvas. */
  const edit = async (change: any, sample: Sample) => {
    const [result, ms] = await timed({ op: "edit", ...scope(), edit: change });
    assert(
      Array.isArray(result.change.widthErrors?.[circuit]),
      "An edit must answer with the width conflicts of the page it changed",
    );
    doc = documentOf(result);
    sample.edit = ms;
    await symbols(sample);
    sample.requests = sample.kinds ? 2 : 1;
    sample.drawn = sample.edit + (sample.kinds ? sample.symbols : 0);
    return result;
  };
  /** Selects a component: the connection panel reads its nets. */
  const select = async (at: { x: number; y: number }) => {
    const [reply, ms] = await timed({
      op: "connections",
      ...scope(),
      components: [find(at)],
      wires: [],
    });
    assert(
      reply.focus.components.some((c: any) => !c.partial),
      "The selected component must be read whole",
    );
    return {
      connections: ms,
      KB: Buffer.byteLength(JSON.stringify(reply)) / 1024,
    };
  };
  const rows: Record<string, Sample[]> = {
    page: [],
    observe: [],
    select: [],
    reselect: [],
    drag: [],
    move: [],
    wire: [],
    place: [],
    delete: [],
    attributes: [],
  };
  for (let round = 0; round < rounds; round++) {
    const opening: Sample = {};
    await symbols(opening, true);
    rows.page.push(opening);
    rows.observe.push({
      observe: (await timed({ op: "observe", ...scope() }))[1],
    });
    rows.select.push(await select(moving));
    rows.reselect.push(await select(labelled));
    const delta = { x: round % 2 ? -10 : 10, y: 0 };
    // A drag draws the wires of its offset; the release is one edit.
    rows.drag.push({
      preview: (
        await timed({
          op: "movePreview",
          ...scope(),
          ids: [find(moving)],
          delta: { x: delta.x, y: 10 },
        })
      )[1],
    });
    const move: Sample = {};
    await edit({ kind: "move", ids: [find(moving)], delta }, move);
    moving = { x: moving.x + delta.x, y: moving.y + delta.y };
    rows.move.push(move);
    const y = free.y + 40 * round;
    const wire: Sample = {};
    await edit(
      {
        kind: "wire",
        points: [
          { x: free.x, y },
          { x: free.x + 40, y },
        ],
      },
      wire,
    );
    rows.wire.push(wire);
    const place: Sample = {};
    const placed = await edit(
      {
        kind: "place",
        name: "AND Gate",
        library: "1",
        location: { x: free.x + 200, y },
        attributes: {},
      },
      place,
    );
    rows.place.push(place);
    const remove: Sample = {};
    await edit({ kind: "delete", ids: placed.selection.components }, remove);
    rows.delete.push(remove);
    const attributes: Sample = {};
    await edit(
      {
        kind: "attributes",
        id: find(labelled),
        values: { label: `g${round}` },
      },
      attributes,
    );
    rows.attributes.push(attributes);
  }
  console.log(
    `Course-size editing: ${(await command({ op: "source", id: doc.id, revision: doc.revision })).xml.length} bytes, ` +
      `"${circuit}" ${page().components.length} components and ${page().wires.length} wires; ` +
      `open ${Math.round(open)} ms, first symbols ${Math.round(first.symbols)} ms, first observe ${Math.round(firstObserve)} ms; ` +
      `${rounds} rounds, ms p50/p95 (page = the symbols of every kind on it, as when the canvas opens it):`,
  );
  console.log(
    latencyTable(Object.entries(rows), [
      "preview",
      "edit",
      "symbols",
      "kinds",
      "requests",
      "KB",
      "drawn",
      "observe",
      "connections",
      "total",
    ]),
  );
  return { rows, folder };
}
