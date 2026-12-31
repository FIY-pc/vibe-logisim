/** Compare opt-in calculations with both independent expectations and the
 * unchanged verifier. Use real revisions and a paused interactive run. */
import assert from "node:assert/strict";
import { installedSources } from "./runtime-scenarios.mts";
import { readFile } from "node:fs/promises";
import type { DocumentView } from "../../sdk/typescript/index.ts";
import type { Transport, simulationClient } from "./simulation-client.mts";

type Open = (name: string, xml: string) => Promise<DocumentView>;
const pin = (pos: string, name: string, out = false, bits = 1) =>
  `<comp lib="0" name="Pin" loc="(${pos})"><a name="label" val="${name}"/><a name="width" val="${bits}"/>${out ? '<a name="output" val="true"/><a name="facing" val="west"/>' : ""}</comp>`;
const wire = (from: string, to: string) =>
  `<wire from="(${from})" to="(${to})"/>`;
const project = (src: string, parts: string) =>
  `<project source="${src}" version="1.0"><lib name="0" desc="#Wiring"/><lib name="1" desc="#Gates"/><lib name="2" desc="#Plexers"/><lib name="3" desc="#Arithmetic"/><main name="main"/><options/><mappings/><toolbar/><circuit name="main">${parts}</circuit></project>`;
const scope = ({ id, revision }: DocumentView) => ({
  id,
  revision,
  circuit: "main",
});

export async function verifyEvaluation(
  command: Transport,
  open: Open,
  client: ReturnType<typeof simulationClient>,
) {
  const { runtime } = await command({ op: "status", summary: true });
  const compare = async (
    doc: DocumentView,
    vectors: {
      inputs: Record<string, number>;
      expected?: Record<string, number>;
    }[],
    expectedEngine = "rust",
    failures = 0,
    builtin = false,
  ) => {
    const check = { op: "simulate", ...scope(doc), vectors };
    const result = await command({ ...check, engine: "auto" });
    assert.equal(
      result.engine,
      expectedEngine,
      result.fallbackReason ?? doc.name,
    );
    assert.equal(Boolean(result.fallbackReason), expectedEngine !== "rust");
    assert.equal(result.isolated, true);
    assert.equal(result.revision, doc.revision);
    assert.equal(result.failed, failures, doc.name);
    const original = await command({ ...check, engine: "compatibility" });
    assert.equal(original.engine, "compatibility");
    assert.equal(original.fallbackReason, undefined);
    assert.deepEqual(result.rows, original.rows);
    assert.deepEqual(
      result.runtime,
      builtin && runtime.builtinEditor
        ? { runtimeVersion: "logisim-rs" }
        : original.runtime,
    );
    const backwards = await command({
      ...check,
      engine: "auto",
      vectors: vectors.toReversed(),
    });
    assert.deepEqual(
      backwards.rows.map((r: any) => r.outputs).reverse(),
      original.rows.map((r: any) => r.outputs),
    );
    return result.rows;
  };
  const close = (doc: DocumentView) =>
    command({ op: "close", id: doc.id, revision: doc.revision, discard: true });
  for (const version of await installedSources(command)) {
    // Independent gates share a package, not their data nets. The first
    // NAND drives both inputs of the next one, returning A & B.
    const chip = (name: string, wiring: string, powered = false) =>
      project(
        version,
        `<comp lib="7" name="${name}" loc="(220,160)">${powered ? '<a name="VccGndPorts" val="true"/>' : ""}</comp>` +
          wiring,
      ).replace("<main ", '<lib name="7" desc="#TTL"/><main ');
    const data = pin("230,190", "A") + pin("250,190", "B");
    const chain = await open(
      "nand-chain.circ",
      chip(
        "7400",
        data +
          wire("270,190", "270,240") +
          wire("270,240", "290,240") +
          wire("290,190", "290,240") +
          wire("290,240", "310,240") +
          wire("310,190", "310,240") +
          pin("330,190", "Y", true),
      ),
    );
    await compare(
      chain,
      Array.from({ length: 4 }, (_, i) => ({
        inputs: { A: i & 1, B: i >> 1 },
        expected: { Y: Number(i === 3) },
      })),
    );
    await close(chain);

    // All four supply combinations, with explicit x rather than zero
    // when the package is off. No undriven spare input may become a pin.
    const powered = data + pin("230,130", "VCC") + pin("350,190", "GND");
    const supply = await open(
      "powered.circ",
      chip("7400", powered + pin("270,190", "Y", true), true),
    );
    const powerVectors = Array.from({ length: 16 }, (_, i) => ({
      inputs: { A: i & 1, B: (i >> 1) & 1, VCC: (i >> 2) & 1, GND: i >> 3 },
    }));
    const samples = await compare(supply, powerVectors);
    assert.deepEqual(
      samples.map((r: any) => r.outputs.Y),
      Array.from({ length: 16 }, (_, i) =>
        i < 4 || i >= 8
          ? { bits: "x", value: null }
          : { bits: i === 7 ? "0" : "1", value: Number(i !== 7) },
      ),
    );
    await close(supply);
    const load = await open(
      "tristate-load.circ",
      chip(
        "7400",
        powered +
          wire("270,190", "270,260") +
          wire("270,260", "370,260") +
          '<comp lib="1" name="NOT Gate" loc="(400,260)"/>' +
          pin("400,260", "Y", true),
        true,
      ),
    );
    await compare(load, powerVectors, "compatibility");
    await close(load);
    // An unused gate can be omitted only while it has no connected pins.
    const partial = await open(
      "ttl-floating.circ",
      chip("7400", pin("230,190", "A") + pin("270,190", "Y", true)),
    );
    await compare(
      partial,
      [{ inputs: { A: 0 } }, { inputs: { A: 1 } }],
      "compatibility",
    );
    await close(partial);
    // A 16-pin package with hidden GND and VCC. Logical pin order wraps
    // around the right side of the part, and need not match bus order.
    const package16 = (name: string, terminals: string[], outputs: string[]) =>
      chip(
        name,
        terminals
          .map((label, i) =>
            pin(
              i < 7 ? `${230 + 20 * i},190` : `${370 - 20 * (i - 7)},130`,
              label,
              outputs.includes(label),
            ),
          )
          .join(""),
      );
    const word = (prefix: string, value: number) =>
      Object.fromEntries(
        Array.from({ length: 4 }, (_, i) => [prefix + i, (value >> i) & 1]),
      );
    const carry = await open(
      "carry.circ",
      package16(
        "74283",
        "S1 B1 A1 S0 A0 B0 cin cout S3 B3 A3 S2 A2 B2".split(" "),
        ["S0", "S1", "S2", "S3", "cout"],
      ),
    );
    await compare(
      carry,
      [
        [0, 0, 0],
        [0, 15, 1],
        [15, 15, 1],
        [5, 6, 0],
        [8, 0, 1],
      ].map(([a, b, cin]) => ({
        inputs: { ...word("A", a), ...word("B", b), cin },
        expected: { ...word("S", a + b + cin), cout: (a + b + cin) >> 4 },
      })),
    );
    await close(carry);

    const cascadedComparator = await open(
      "cascadedComparator.circ",
      package16(
        "7485",
        "B3 less equal greater GT EQ LT B0 A0 B1 A1 A2 B2 A3".split(" "),
        ["GT", "EQ", "LT"],
      ),
    );
    // The two strict outputs can both be asserted, or both be off.
    await compare(
      cascadedComparator,
      [
        [15, 0, 1, 0, 0, 1, 0, 0],
        [0, 8, 0, 0, 1, 0, 0, 1],
        [5, 5, 0, 0, 0, 1, 0, 1],
        [5, 5, 1, 0, 1, 0, 0, 0],
        [5, 5, 1, 0, 0, 0, 0, 1],
        [5, 5, 0, 0, 1, 1, 0, 0],
        [5, 5, 1, 1, 1, 0, 1, 0],
      ].map(([a, b, less, equal, greater, GT, EQ, LT]) => ({
        inputs: { ...word("A", a), ...word("B", b), less, equal, greater },
        expected: { GT, EQ, LT },
      })),
    );
    await close(cascadedComparator);
    // 7402 has different output positions across the bundled runtimes.
    const shifted = await open(
      "nor-pins.circ",
      chip("7402", data + pin("270,190", "Y", true)),
    );
    await compare(shifted, [{ inputs: { A: 1, B: 1 } }], "compatibility");
    await close(shifted);

    // Three ones distinguish odd parity from an exactly-one XOR.
    for (const mode of ["Odd", "Even"]) {
      const parity = await open(
        "parity.circ",
        project(
          version,
          '<comp lib="1" name="' +
            mode +
            ' Parity" loc="(300,300)"><a name="inputs" val="3"/></comp>' +
            pin("270,290", "A") +
            pin("270,300", "B") +
            pin("270,310", "C") +
            pin("300,300", "Y", true),
        ),
      );
      await compare(
        parity,
        Array.from({ length: 8 }, (_, i) => {
          const A = i & 1,
            B = (i >> 1) & 1,
            C = i >> 2;
          return {
            inputs: { A, B, C },
            expected: { Y: A ^ B ^ C ^ Number(mode === "Even") },
          };
        }),
      );
      await close(parity);
    }

    // Both controlled tools share a Java class. Check their distinct
    // behavior with active-low enable, including the released bus.
    for (const kind of ["Buffer", "Inverter"]) {
      const tri = await open(
        "controlled.circ",
        project(
          version,
          '<comp lib="1" name="Controlled ' +
            kind +
            '" loc="(300,300)"><a name="width" val="4"/><a name="negatecontrol" val="true"/></comp>' +
            pin("280,300", "D", false, 4) +
            pin("290,310", "EN") +
            pin("300,300", "Y", true, 4),
        ),
      );
      const rows = await compare(tri, [
        {
          inputs: { D: 5, EN: 0 },
          expected: { Y: kind === "Buffer" ? 5 : 10 },
        },
        { inputs: { D: 9, EN: 1 } },
      ]);
      assert.deepEqual(rows[1].outputs.Y, { bits: "xxxx", value: null });
      await close(tri);
    }

    // Acyclic does not imply that the original propagation completes.
    // With 998 inverters even the correct final bit can accompany a failed row.
    for (const count of [32, 998]) {
      const last = 100 + count * 20;
      const chain = Array.from(
        { length: count },
        (_, i) =>
          `<comp lib="1" name="NOT Gate" loc="(${120 + i * 20},100)"><a name="size" val="20"/></comp>`,
      ).join("");
      const doc = await open(
        `chain-${count}-${version}.circ`,
        project(
          version,
          pin("100,100", "A") +
            chain +
            wire(`${last},100`, `${last + 30},100`) +
            pin(`${last + 30},100`, "Y", true),
        ),
      );
      const rows = await compare(
        doc,
        [{ inputs: { A: 0 }, expected: { Y: 0 } }],
        count === 32 ? "rust" : "compatibility",
        count === 998 ? 1 : 0,
        count === 32,
      );
      assert.equal(rows[0].oscillating, count === 998);
      assert.equal(rows[0].status, count === 998 ? "failed" : "passed");
      await close(doc);
    }
    // Even this 77-gate path can exceed the original step limit.
    // Each adder advances 18 time units and the side branches fill the
    // intervening time steps, exhausting the same queue limit.
    let cascade = pin("160,90", "A", false, 16);
    for (let i = 0; i < 60; i++) {
      const y = 100 + i * 100;
      cascade +=
        `<comp lib="3" name="Adder" loc="(200,${y})"><a name="width" val="16"/></comp>` +
        `<comp lib="0" name="Constant" loc="(160,${y + 10})"><a name="width" val="16"/><a name="value" val="0x0"/></comp>`;
      for (let j = 1; j <= 17; j++)
        cascade += `<comp lib="1" name="NOT Gate" loc="(${200 + j * 20},${y})"><a name="width" val="16"/><a name="size" val="20"/></comp>`;
      cascade += wire(`200,${y}`, `200,${y + 50}`);
      if (i < 59)
        cascade +=
          wire(`200,${y + 50}`, `160,${y + 50}`) +
          wire(`160,${y + 50}`, `160,${y + 90}`);
      else cascade += pin(`200,${y + 50}`, "Y", true, 16);
    }
    const wide = await open(
      `cascade-${version}.circ`,
      project(version, cascade),
    );
    const delayed = await compare(
      wide,
      [{ inputs: { A: 65533 }, expected: { Y: 65533 } }],
      "compatibility",
      1,
    );
    assert.equal(delayed[0].oscillating, true);
    await close(wide);
    const noise = await open(
      `random-delay-${version}.circ`,
      project(
        version,
        pin("100,100", "A") +
          wire("100,100", "200,100") +
          pin("200,100", "Y", true),
      ).replace("<options/>", '<options><a name="simrand" val="4"/></options>'),
    );
    await compare(
      noise,
      [{ inputs: { A: 1 }, expected: { Y: 1 } }],
      "compatibility",
    );
    await close(noise);
    for (const both of [false, true]) {
      const xml = project(
        version,
        [
          pin("100,200", "A"),
          pin("200,100", "B"),
          pin("300,200", "X", true),
          pin("200,300", "Y", true),
          pin("400,300", "Z", true),
          wire("100,200", "200,200"),
          wire("200,200", "300,200"),
          both
            ? wire("200,100", "200,200") + wire("200,200", "200,300")
            : wire("200,100", "200,300"),
        ].join(""),
      );
      const doc = await open(`cross-${version}-${both}.circ`, xml);
      const rows = await compare(
        doc,
        [0, 1, 2, 3].map((i) => ({
          inputs: { A: i & 1, B: i >> 1 },
          expected: both ? undefined : { X: i & 1, Y: i >> 1 },
        })),
        "rust",
        0,
        true,
      );
      assert.deepEqual(rows[1].outputs.Z, { bits: "x", value: null });
      if (both) assert.deepEqual(rows[1].outputs.X, { bits: "E", value: null });
      assert.deepEqual(await command({ op: "read", id: doc.id }), doc);
      assert.equal(await readFile(doc.path!, "utf8"), xml);
      await close(doc);
    }
    // The probes see the resolved bus, including driver-side probes.
    // Requested input values remain separate from the wire reading.
    const shared =
      [300, 380]
        .map(
          (y, i) =>
            `<comp lib="1" name="Controlled Buffer" loc="(300,${y})"><a name="width" val="4"/></comp>` +
            pin(`280,${y}`, "D" + i, false, 4) +
            pin(`290,${y + 10}`, "EN" + i),
        )
        .join("") +
      wire("300,300", "300,380") +
      wire("300,300", "360,300") +
      pin("360,300", "Y", true, 4);
    const drivers = await open("shared.circ", project(version, shared));
    const busRows = [0, 1, 3, 2, 0].map((mask) => ({
      inputs: { D0: 10, D1: 12, EN0: mask & 1, EN1: mask >> 1 },
    }));
    const signals = ["xxxx", "1010", "1EE0", "1100", "xxxx"];
    const measured = await compare(drivers, busRows);
    assert.deepEqual(
      measured.map((r: any) => r.outputs.Y.bits),
      signals,
    );
    assert.equal(measured[2].outputs.Y.value, null);
    const watch = drivers.circuits[0].components.find(
      (c) => c.name === "Controlled Buffer",
    )!;
    const program = {
      op: "trace",
      ...scope(drivers),
      inputs: busRows[0].inputs,
      ticks: busRows.length - 1,
      watches: [{ component: watch.id, port: 0, name: "wire" }],
      events: busRows.flatMap(({ inputs }, tick) =>
        (["EN0", "EN1"] as const).map((input) => ({
          input,
          tick,
          value: inputs[input],
        })),
      ),
    };
    const automatic = await command({ ...program, engine: "auto" });
    assert.equal(automatic.engine, "rust", automatic.fallbackReason);
    assert.deepEqual(
      automatic.samples.map((s: any) => s.signals.wire.bits),
      signals,
    );
    assert.deepEqual(
      automatic.samples,
      (await command({ ...program, engine: "compatibility" })).samples,
    );
    await close(drivers);
    const usingShared = await open(
      "shared-load.circ",
      project(
        version,
        shared +
          '<comp lib="1" name="NOT Gate" loc="(390,300)"><a name="width" val="4"/></comp>' +
          pin("390,300", "inverted", true, 4),
      ),
    );
    await compare(usingShared, busRows, "compatibility");
    await close(usingShared);
    // Co-located pins also exercise bare end connections. Compare signed
    // and unsigned order across the high bit; GT and LT both drive a port.
    for (const mode of ["unsigned", "twosComplement"]) {
      const doc = await open(
        `relation-${mode}-${version}.circ`,
        project(
          version,
          [
            `<comp lib="3" name="Comparator" loc="(200,100)"><a name="mode" val="${mode}"/></comp>`,
            pin("160,90", "A", false, 8),
            pin("160,110", "B", false, 8),
            pin("200,90", "gt", true),
            pin("200,100", "eq", true),
            pin("200,110", "lt", true),
          ].join(""),
        ),
      );
      if (version.startsWith("2.16")) {
        const { focus } = await command({ op: "observe", ...scope(doc) });
        const cmp = focus.components.find(
          (c: any) => c.factoryName === "Comparator",
        );
        assert.deepEqual(
          cmp.ends.slice(2).map((end: any) => end.semanticRole),
          ["greater", "equal", "less"],
        );
      }
      const order = (n: number) =>
        mode === "unsigned" || n < 128 ? n : n - 256;
      const values = [0, 1, 127, 128, 255];
      await compare(
        doc,
        values.flatMap((A) =>
          values.map((B) => ({
            inputs: { A, B },
            expected: {
              gt: Number(order(A) > order(B)),
              eq: Number(A === B),
              lt: Number(order(A) < order(B)),
            },
          })),
        ),
      );
      await close(doc);
    }

    const arithmetic = await open(
      `carry-${version}.circ`,
      project(
        version,
        [
          '<comp lib="3" name="Adder" loc="(200,100)"/>',
          pin("160,90", "A", false, 8),
          pin("160,110", "B", false, 8),
          pin("200,100", "sum", true, 8),
          pin("180,120", "carry", true),
          '<comp lib="2" name="Multiplexer" loc="(400,200)"><a name="enable" val="false"/><a name="width" val="8"/></comp>',
          pin("370,190", "D0", false, 8),
          pin("370,210", "D1", false, 8),
          pin("380,220", "S"),
          pin("400,200", "Y", true, 8),
        ].join(""),
      ),
    );
    await compare(
      arithmetic,
      [0, 1, 127, 128, 255].flatMap((A) =>
        [0, 1].map((S) => ({
          inputs: { A, B: 128, D0: A, D1: 255 - A, S },
          expected: {
            sum: (A + 128) & 255,
            carry: (A + 128) >> 8,
            Y: S ? 255 - A : A,
          },
        })),
      ),
    );
    await close(arithmetic);
    const not = await open(
      `bus-${version}.circ`,
      project(
        version,
        [
          pin("100,100", "I", false, 8),
          wire("100,100", "180,100"),
          '<comp lib="1" name="NOT Gate" loc="(200,100)"><a name="size" val="20"/><a name="width" val="8"/></comp>',
          wire("200,100", "300,100"),
          pin("300,100", "O", true, 8),
        ].join(""),
      ),
    );
    const input = not.circuits[0].components.find(
      (c) => c.attributes.label === "I",
    )!;
    const output = not.circuits[0].components.find(
      (c) => c.attributes.label === "O",
    )!;
    const run = await client.start(not, "main");
    await client.act({
      kind: "input",
      componentId: input.id,
      bits: "01010101",
    });
    const frame = structuredClone(client.mirror().frame);
    const vectors = [0, 1, 16, 255, 128, 0].map((I) => ({
      inputs: { I },
      expected: { O: 255 - I },
    }));
    const rows = await compare(not, vectors);
    assert.equal(rows[1].outputs.O.bits, "1111 1110");
    const original = await command({ op: "simulate", ...scope(not), vectors });
    assert.equal(original.engine, undefined);
    assert.deepEqual(original.rows, rows);
    assert.equal(client.mirror().run?.startedAt, run.startedAt);
    assert.deepEqual(client.mirror().frame, frame);
    assert.equal(client.bits(output.id), "10101010");
    await client.stop();
    await client.ended();
    const invalid = (inputs: Record<string, number>) =>
      command({
        op: "simulate",
        ...scope(not),
        vectors: [...vectors, { inputs }],
        engine: "auto",
      });
    await assert.rejects(invalid({ I: 256 }), /8-bit/);
    await assert.rejects(invalid({}), /Missing input/);
    await assert.rejects(invalid({ I: 0, J: 0 }), /Invalid input/);
    await command({
      op: "edit",
      ...scope(not),
      edit: { kind: "attributes", id: output.id, values: { label: "Q" } },
    });
    const changed = await command({ op: "read", id: not.id });
    assert.notEqual(changed.revision, not.revision);
    await assert.rejects(
      command({ op: "simulate", ...scope(not), vectors, engine: "auto" }),
    );
    await compare(changed, [{ inputs: { I: 0 }, expected: { Q: 255 } }]);
    assert.equal(changed.dirty, true);
    await close(changed);
  }
  const floating = await open(
    "floating.circ",
    project(
      "2.16.2.2.jar",
      '<comp lib="1" name="NOT Gate" loc="(200,100)"/>' +
        wire("200,100", "300,100") +
        pin("300,100", "O", true),
    ),
  );
  await compare(floating, [{ inputs: {} }], "compatibility");
  await close(floating);
}
