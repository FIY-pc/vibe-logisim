/** Same-tick ordering, direct clocks, native port order and whole-trace fallback. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { DocumentView } from "../../apps/workbench/src/generated/DocumentView.ts";
import type { InputEvent } from "../../apps/workbench/src/generated/InputEvent.ts";
import type { Transport } from "./simulation-client.mts";

const pin = (at: string, label: string, width = 1) =>
  `<comp lib="0" name="Pin" loc="(${at})"><a name="label" val="${label}"/><a name="width" val="${width}"/></comp>`;
const project = (version: string, parts: string) =>
  `<project source="${version}" version="1.0"><lib name="0" desc="#Wiring"/><lib name="1" desc="#Memory"/><lib name="2" desc="#Gates"/><main name="main"/><options/><mappings/><toolbar/><circuit name="main">${parts}</circuit></project>`;
const event = (tick: number, input: string, value: number) => ({
  tick,
  input,
  value,
});

export async function verifyTraces(
  command: Transport,
  open: (name: string, xml: string) => Promise<DocumentView>,
) {
  for (const version of ["2.15.0.2.exe", "2.16.2.2.jar"]) {
    const check = async (
      name: string,
      parts: string,
      inputs: Record<string, number>,
      events: InputEvent[],
      ports: number[],
      expected: number[][],
      engine = "rust",
    ) => {
      const xml = project(version, parts);
      const doc = await open(`${name}-${version}.circ`, xml);
      const component = doc.circuits[0].components.find(
        (c) => c.library === "1",
      )!.id;
      const args = {
        op: "trace",
        id: doc.id,
        revision: doc.revision,
        circuit: "main",
        ticks: expected[0].length - 1,
        inputs,
        events,
        watches: ports.map((port) => ({ component, port, name: "p" + port })),
      };
      const original = await command(args);
      assert.equal(original.engine, undefined);
      const actual = await command({ ...args, engine: "auto" });
      assert.equal(actual.engine, engine, actual.fallbackReason ?? name);
      if (engine === "compatibility")
        assert.equal(typeof actual.fallbackReason, "string");
      else assert.equal(actual.fallbackReason, undefined);
      assert.equal(actual.completed, true);
      assert.equal(actual.isolated, true);
      assert.deepEqual(actual.samples, original.samples);
      assert.deepEqual(actual.runtime, original.runtime);
      for (const [i, port] of ports.entries()) {
        assert.deepEqual(
          actual.samples.map((sample: any) => sample.signals["p" + port].value),
          expected[i],
          name + " port " + port,
        );
      }
      const again = await command({ ...args, engine: "auto" });
      assert.deepEqual(again, actual);
      assert.deepEqual(await command({ op: "read", id: doc.id }), doc);
      assert.equal(await readFile(doc.path!, "utf8"), xml);
      await command({ op: "close", id: doc.id, revision: doc.revision });
    };
    const register =
      '<comp lib="1" name="Register" loc="(300,200)"/>' +
      pin("270,200", "D", 8);
    const clock = pin("280,220", "CLK");
    await check(
      "register",
      register + clock + pin("290,220", "CLR") + pin("270,210", "EN"),
      { D: 1, CLK: 0, CLR: 0, EN: 1 },
      [
        event(0, "D", 128),
        event(0, "CLK", 1),
        event(1, "CLK", 0),
        event(2, "CLK", 1),
        event(2, "D", 5),
        event(3, "CLK", 0),
        event(3, "CLK", 1),
        event(4, "EN", 0),
        event(4, "D", 11),
        event(4, "CLK", 0),
        event(4, "CLK", 1),
        event(5, "CLR", 1),
      ],
      [0, 1, 3, 4],
      [
        [128, 128, 128, 5, 5, 0],
        [128, 128, 5, 5, 11, 11],
        [0, 0, 0, 0, 0, 1],
        [1, 1, 1, 1, 0, 0],
      ],
    );
    // The automatic edge is before the events labelled with that tick.
    await check(
      "falling",
      register.replace(
        'name="Register" loc="(300,200)"/>',
        'name="Register" loc="(300,200)"><a name="trigger" val="falling"/></comp>',
      ) +
        '<comp lib="0" name="Clock" loc="(280,220)"><a name="highDuration" val="1"/><a name="lowDuration" val="2"/></comp>',
      { D: 7 },
      [event(3, "D", 31)],
      [0, 2],
      [
        [0, 0, 0, 7, 7, 7, 31],
        [0, 0, 1, 0, 0, 1, 0],
      ],
    );
    await check(
      "counter",
      '<comp lib="1" name="Counter" loc="(300,200)"><a name="width" val="2"/><a name="max" val="0x3"/></comp><comp lib="0" name="Clock" loc="(280,220)"/>',
      {},
      [],
      [0, 6],
      [
        [0, 1, 1, 2, 2, 3, 3, 0],
        [0, 0, 0, 0, 0, 1, 1, 0],
      ],
    );
    await check(
      "flip-flop",
      '<comp lib="1" name="D Flip-Flop" loc="(300,200)"/>' +
        pin("240,240", "D") +
        pin("240,200", "C"),
      { D: 1, C: 0 },
      [event(1, "C", 1), event(2, "D", 0), event(2, "C", 0), event(3, "C", 1)],
      [1, 2],
      [
        [0, 1, 1, 0],
        [1, 0, 0, 1],
      ],
    );
    await check(
      "inverted-clock",
      register +
        '<comp lib="2" name="NOT Gate" loc="(280,220)"><a name="size" val="20"/></comp>' +
        pin("260,220", "C"),
      { D: 11, C: 1 },
      [event(1, "C", 0)],
      [0],
      [[0, 11]],
      "compatibility",
    );
  }
}
