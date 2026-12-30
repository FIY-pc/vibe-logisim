/** Read the native memory model, including unsaved revisions and releases
 * of a three-state address bus. Test the installed document runtimes. */
import assert from "node:assert/strict";
import { installedSources } from "./runtime-scenarios.mts";
import { readFile } from "node:fs/promises";
import type { DocumentView } from "../../sdk/typescript/index.ts";
import type { Transport } from "./simulation-client.mts";

const pin = (x: number, y: number, label: string, width: number) =>
  `<comp lib="0" name="Pin" loc="(${x},${y})"><a name="label" val="${label}"/><a name="width" val="${width}"/></comp>`;
const address = pin(160, 300, "A", 2);
const output =
  '<wire from="(300,300)" to="(410,300)"/><comp lib="0" name="Pin" loc="(410,300)"><a name="label" val="Y"/><a name="output" val="true"/><a name="width" val="32"/><a name="facing" val="west"/></comp>';
const contents =
  '<a name="contents">addr/data: 2 32\n80000000 2*ffffffff 55\n</a>';
const rom = (data = contents, bits = 2) =>
  `<comp lib="2" name="ROM" loc="(300,300)"><a name="Select" val="high"/><a name="addrWidth" val="${bits}"/><a name="dataWidth" val="32"/>${data}</comp>`;
const scope = (doc: DocumentView) => ({
  id: doc.id,
  revision: doc.revision,
  circuit: "main",
});
const close = (doc: DocumentView) => ({
  op: "close",
  id: doc.id,
  revision: doc.revision,
  discard: true,
});

export async function verifyRom(
  command: Transport,
  open: (name: string, xml: string) => Promise<DocumentView>,
) {
  for (const version of await installedSources(command)) {
    const project = (body: string) =>
      `<project source="${version}" version="1.0"><lib name="0" desc="#Wiring"/><lib name="1" desc="#Gates"/><lib name="2" desc="#Memory"/><main name="main"/><circuit name="main">${body}${output}</circuit></project>`;
    const xml = project(address + rom() + pin(210, 340, "CS", 1));
    let doc = await open("rom-" + version + ".circ", xml);
    const component = doc.circuits[0].components.find(
      (c) => c.name === "ROM",
    )!.id;
    const check = async (word: number) => {
      const request = {
        op: "simulate",
        ...scope(doc),
        vectors: [3, 0, 1, 2, 1, 0].map((A, i) => ({
          inputs: { A, CS: Number(i !== 4) },
        })),
      };
      const result = await command({ ...request, engine: "auto" });
      assert.equal(result.engine, "rust", result.fallbackReason);
      assert.deepEqual(result.rows, (await command(request)).rows);
      assert.deepEqual(
        result.rows.map((r: any) => r.outputs.Y.value),
        [0x55, 0x80000000, word, 0xffffffff, null, 0x80000000],
      );
      assert.equal(
        result.rows[4].outputs.Y.bits.replaceAll(" ", ""),
        "x".repeat(32),
      );
      assert.equal(await readFile(doc.path!, "utf8"), xml);
    };
    await check(0xffffffff);
    const change = {
      op: "memoryWrite",
      ...scope(doc),
      component,
      address: 1,
      expected: "ffffffff",
      value: "a5",
    };
    doc = await command(change);
    await assert.rejects(() => command(change));
    await check(0xa5);
    // Concurrent programs share the revision, never their words. Omitting
    // the program still reads the unsaved edit, even after a failed load.
    const traceImage = async (words?: number[]) => {
      const request = {
        op: "trace",
        ...scope(doc),
        ticks: 3,
        inputs: { A: 0, CS: 1 },
        watches: [{ component, port: 0, name: "data" }],
        events: [1, 2, 3].map((tick) => ({ tick, input: "A", value: tick })),
        ...(words ? { program: { component, words } } : {}),
      };
      const actual = await command({ ...request, engine: "auto" });
      assert.equal(actual.engine, "rust", actual.fallbackReason);
      assert.deepEqual(actual.samples, (await command(request)).samples);
      return actual.samples.map((s: any) => s.signals.data.value);
    };
    const draft = [0x80000000, 0xa5, 0xffffffff, 0x55];
    assert.deepEqual(
      await Promise.all([
        traceImage([]),
        traceImage([7, 0xffffffff]),
        traceImage(),
      ]),
      [[0, 0, 0, 0], [7, 0xffffffff, 0, 0], draft],
    );
    await assert.rejects(traceImage([1, 2, 3, 4, 5]), /ROM/);
    assert.deepEqual(await traceImage(), draft);
    await check(0xa5);
    await command({ op: "undo", id: doc.id, revision: doc.revision });
    doc = await command({ op: "read", id: doc.id });
    await check(0xffffffff);
    await command(close(doc));

    // ITA keeps the last word when an address becomes unknown. Floating
    // select, in contrast, leaves the ROM active.
    const buffer =
      '<comp lib="1" name="Controlled Buffer" loc="(160,300)"><a name="width" val="2"/></comp>';
    const held = await open(
      "held-" + version + ".circ",
      project(rom() + buffer + pin(140, 300, "A", 2) + pin(150, 310, "EN", 1)),
    );
    const request = {
      op: "trace",
      ...scope(held),
      ticks: 3,
      inputs: { A: 0, EN: 1 },
      events: [
        { tick: 1, input: "EN", value: 0 },
        { tick: 2, input: "A", value: 3 },
        { tick: 3, input: "EN", value: 1 },
      ],
      watches: [
        {
          component: held.circuits[0].components.find((c) => c.name === "ROM")!
            .id,
          port: 0,
          name: "word",
        },
      ],
    };
    const trace = await command({ ...request, engine: "auto" });
    assert.equal(trace.engine, "compatibility");
    assert.deepEqual(trace.samples, (await command(request)).samples);
    assert.deepEqual(
      trace.samples.map((s: any) => s.signals.word.value),
      [0x80000000, 0x80000000, 0x80000000, 0x55],
    );
    await command(close(held));

    // A missing image can retain its original 8-bit geometry even when
    // the terminals say otherwise. Bound work before reading a large image.
    for (const [bits, data] of [
      [2, ""],
      [17, '<a name="contents">addr/data: 17 32\n1\n</a>'],
    ] as const) {
      const rejected = await open(
        `wide-${bits}-${version}.circ`,
        project(pin(160, 300, "A", bits) + rom(data, bits)),
      );
      const args = {
        op: "simulate",
        ...scope(rejected),
        vectors: [{ inputs: { A: 0 } }],
      };
      const actual = await command({ ...args, engine: "auto" });
      assert.equal(actual.engine, "compatibility");
      assert.match(actual.fallbackReason, /ROM/);
      assert.deepEqual(actual.rows, (await command(args)).rows);
      await command(close(rejected));
    }
  }
}
