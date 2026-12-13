import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const pin = (label: string, x: number, y: number, output = false) =>
  `<comp name="Pin" lib="0" loc="(${x},${y})"><a name="label" val="${label}"/><a name="tristate" val="false"/>${output ? '<a name="output" val="true"/><a name="facing" val="west"/>' : ""}</comp>`;
const sheet = (name: string, parts: string) =>
  `<circuit name="${name}">${parts}</circuit>`;
const project = (circuits: string) =>
  `<project source="2.16.2.2" version="1.0"><lib name="0" desc="#Wiring"/><lib name="1" desc="#Gates"/><main name="main"/><options/><mappings/><toolbar/>${circuits}</project>`;

/** Verify the editor and tool boundary against real native files in an auto-save folder. */
export async function verifyLogic(post: (request: any) => Promise<any>) {
  const { folder } = await post({ op: "status", summary: true });
  async function load(name: string, xml: string, circuit = "main") {
    const file = path.join(folder.path, "logic-" + name + ".circ");
    await writeFile(file, xml);
    const { id, revision } = await post({ op: "open", path: file });
    return {
      call: (op: string, args = {}) =>
        post({ op, id, revision, circuit, ...args }),
      unchanged: async () => {
        assert.equal((await post({ op: "read", id })).revision, revision);
        assert.equal(await readFile(file, "utf8"), xml);
      },
    };
  }
  // Button labels must survive as a single operand or output column.
  for (const [name, extra] of [
    ["operator", pin("A+B", 100, 260)],
    ["separator", pin("Y Z", 500, 260, true)],
  ] as const) {
    const board = await load(
      name,
      project(
        sheet(
          "main",
          pin("A", 100, 100) +
            pin("B", 100, 180) +
            pin("Y", 500, 100, true) +
            pin("Z", 500, 180, true) +
            extra,
        ),
      ),
    );
    await assert.rejects(board.call("logicRead"), /名称/);
    await board.unchanged();
  }

  // Only the first or last letters distinguish these labels. The image
  // used on first opening must include them, including text outside x=0.
  const wide = await load(
    "wide",
    project(
      sheet(
        "main",
        pin("PrimaryRequestValid", 40, 80) +
          pin("SecondaryRequestValid", 40, 160) +
          pin("RequestReadyA", 540, 80, true) +
          pin("RequestReadyB", 540, 160, true),
      ),
    ),
  );
  const { focus } = await wide.call("observe");
  const { viewport } = await wide.call("render");
  for (const { labelBounds: b } of focus.components) {
    assert(b.width > 35 && b.height > 0);
    assert(b.x >= viewport.x && b.y >= viewport.y);
    assert(
      b.x + b.width <= viewport.x + viewport.width &&
        b.y + b.height <= viewport.y + viewport.height,
    );
  }
  await wide.unchanged();

  const wire = (a: string, b: string) => `<wire from="(${a})" to="(${b})"/>`;
  // A requirement may describe an independent function even if the open
  // page contains unnamed pins or already drives all of its outputs.
  for (const wired of [false, true]) {
    const source = sheet(
      "main",
      pin("", 100, 100) +
        pin("", 520, 100, true) +
        (wired ? wire("100,100", "520,100") : ""),
    ).replaceAll('<a name="label" val=""/>', "");
    const board = await load("subpage-" + wired, project(source));
    const original = await board.call("read");
    const inputs = ["A", "D", "R", "U"];
    const vectors = Array.from({ length: 16 }, (_, n) => {
      const [A, D, R, U] = inputs.map((_, i) => (n >> (3 - i)) & 1);
      return { inputs: { A, D, R, U }, expected: { C: A | (D & R & (1 - U)) } };
    });
    const column = vectors.map((v) => v.expected.C).join("");
    const draft = {
      inputs,
      outputs: [
        wired
          ? { name: "C", column }
          : { name: "C", expression: "A | D & R & !U" },
      ],
    };
    const new_circuit = "组合逻辑";
    await assert.rejects(
      board.call("logicPreview", { draft, new_circuit: "main" }),
      /已存在/,
    );
    await assert.rejects(
      board.call("logicPreview", {
        draft,
        new_circuit,
        pin_names: { c0: "A" },
      }),
      /不能更改原图/,
    );
    const preview = await board.call("logicPreview", { draft, new_circuit });
    assert.equal(preview.previousImage, null);
    assert.equal(preview.check.rows, 16);
    assert.equal(preview.functions[0].column, column);
    assert.notEqual(
      await board.call("logicRender", {
        preview_id: preview.previewId,
        row: 15,
        before: false,
      }),
      preview.image,
    );
    await board.unchanged();
    await assert.rejects(
      board.call("logicApply", {
        circuit: new_circuit,
        preview_id: preview.previewId,
      }),
      /预览/,
    );
    const applied = await board.call("logicApply", {
      preview_id: preview.previewId,
    });
    assert.equal(applied.circuit, new_circuit);
    assert.deepEqual(applied.changedCircuits, [new_circuit]);
    const after = await board.call("read");
    assert.deepEqual(after.circuits[0], original.circuits[0]);
    assert.equal(after.main, "main");
    assert.equal(after.circuits[1].name, new_circuit);
    const saved = await readFile(after.path, "utf8");
    assert(saved.includes(source));
    const loaded = await load("reopened-subpage-" + wired, saved, new_circuit);
    const { focus } = await loaded.call("observe");
    assertClearLabels(focus);
    if (!wired) {
      // No crossings are needed for a tree whose leaves are already in
      // input order. Do not pin the layout to any specific coordinates.
      const inside = (v: number, a: number, b: number) =>
        Math.min(a, b) < v && v < Math.max(a, b);
      for (const { from: a, to: b } of focus.wires) {
        if (a.y !== b.y) continue;
        for (const { from: p, to: q } of focus.wires)
          assert(
            p.x !== q.x || !inside(p.x, a.x, b.x) || !inside(a.y, p.y, q.y),
          );
      }
    }
    const test = await loaded.call("simulate", {
      vectors,
      engine: "compatibility",
    });
    assert.equal(test.passed, 16);
    await board.call("undo", { revision: applied.revision });
    await board.unchanged();
  }
  console.log(
    "PASS: independent synthesis from equations and tables leaves the source unchanged, reopens and undoes in one edit",
  );
  // Desktop tools may address unlabelled pins without editing the source.
  // A generated patch can add those labels only on explicit application.
  {
    const unnamed = await load(
      "fresh",
      project(
        sheet(
          "main",
          pin("", 100, 100) +
            pin("", 100, 260) +
            pin("Old", 520, 100, true) +
            wire("100,100", "520,100") +
            pin("", 520, 260, true),
        ),
      ).replaceAll('<a name="label" val=""/>', ""),
    );
    const { circuits, revision } = await unnamed.call("read");
    const key = (x: number, y: number) =>
      circuits[0].components.find(
        (c: { location: { x: number; y: number } }) =>
          c.location.x === x && c.location.y === y,
      ).id;
    const pin_names = {
      [key(100, 100)]: "A",
      [key(100, 260)]: "B",
      [key(520, 260)]: "Y",
    };
    await assert.rejects(unnamed.call("logicRead"), /命名/);
    for (const bad of [
      { ...pin_names, [key(520, 100)]: "Q" },
      { ...pin_names, [key(100, 100)]: "Old" },
      { ...pin_names, stale: "Q" },
    ])
      await assert.rejects(
        unnamed.call("logicRead", { pin_names: bad }),
        /标签|改变/,
      );
    const pins = await unnamed.call("logicRead", { pin_names });
    assert.deepEqual(pins.inputs, ["A", "B"]);
    assert.deepEqual(pins.outputs, ["Y"]);
    assert.deepEqual(pins.connected, ["Old"]);
    const named = await unnamed.call("render", { pin_names });
    assert.notEqual(named.image, (await unnamed.call("render")).image);
    const vectors = [0, 1, 2, 3].map((i) => ({
      inputs: { A: i >> 1, B: i & 1 },
      expected: { Old: i >> 1 },
    }));
    for (const engine of ["auto", "compatibility"]) {
      const result = await unnamed.call("simulate", {
        engine,
        pin_names,
        vectors,
      });
      assert.equal(result.engine, engine === "auto" ? "rust" : "compatibility");
      assert.equal(result.revision, revision);
      assert.equal(result.passed, 4);
      assert.equal(result.rows[0].outputs.Y.bits, "x");
      const trace = await unnamed.call("trace", {
        engine,
        pin_names,
        ticks: 1,
        inputs: { A: 0, B: 0 },
        events: [{ input: "A", tick: 1, value: 1 }],
        watches: [{ component: key(520, 100), port: 0, name: "Old" }],
      });
      assert.equal(trace.engine, engine === "auto" ? "rust" : "compatibility");
      assert.equal(trace.revision, revision);
      assert.equal(trace.completed, true);
      assert.equal(trace.samples[1].signals.Old.bits, "1");
    }
    const expected = await unnamed.call("logicCompare", {
      pin_names,
      draft: { inputs: ["A"], outputs: [{ name: "Old", expression: "A" }] },
    });
    assert.deepEqual(expected.failures, []);
    const preview = await unnamed.call("logicPreview", {
      pin_names,
      draft: {
        inputs: ["A", "B"],
        outputs: [{ name: "Y", expression: "A ^ B" }],
      },
    });
    assert.deepEqual(preview.check.preserved, ["Old"]);
    for (const before of [true, false]) {
      const image = await unnamed.call("logicRender", {
        preview_id: preview.previewId,
        before,
        row: 3,
      });
      assert.match(image, /^data:image\/png;base64,/);
    }
    await unnamed.unchanged();
    const applied = await unnamed.call("logicApply", {
      preview_id: preview.previewId,
    });
    const checked = await unnamed.call("simulate", {
      revision: applied.revision,
      vectors: vectors.map(({ inputs, expected }) => ({
        inputs,
        expected: { ...expected, Y: inputs.A ^ inputs.B },
      })),
    });
    assert.equal(checked.passed, 4);
    await unnamed.call("undo", { revision: applied.revision });
    await unnamed.unchanged();
    console.log(
      "PASS: unnamed pins support isolated vectors, timing, comparison, generation and single-step undo",
    );
  }
  {
    const tunnel = (name: string, point: string) =>
      `<comp name="Tunnel" lib="0" loc="(${point})"><a name="label" val="${name}"/></comp>`;
    // The renderer can draw these labels identically. Never strip
    // formatting and connect to an old, electrically different net.
    for (const [file, tail] of [
      ["spaced", "\u00a0"],
      ["zero-width", "\u200b"],
      ["bom", "\ufeff"],
    ]) {
      const copy = await load(
        file,
        project(
          sheet(
            "main",
            pin("A", 160, 120) +
              pin("B", 160, 400) +
              pin("Permit", 720, 120, true) +
              pin("Grant", 720, 260, true) +
              pin("Old", 720, 400, true) +
              wire("160,400", "350,400") +
              tunnel("Permit" + tail, "350,400") +
              wire("350,400", "720,400"),
          ),
        ),
      );
      const outputs = [
        { name: "Permit", expression: "A" },
        { name: "Grant", expression: "Permit" },
      ];
      await assert.rejects(
        copy.call("logicPreview", { draft: { inputs: ["A"], outputs } }),
        /350,400.*不可见.*Permit/,
      );
      const separate = await copy.call("logicPreview", {
        draft: { inputs: ["A"], outputs: [{ name: "Grant", expression: "A" }] },
      });
      assert.deepEqual(separate.check.preserved, ["Old"]);
      await copy.unchanged();
    }
    const linked = await load(
      "linked",
      project(
        sheet(
          "main",
          pin("A", 100, 100) +
            wire("100,100", "200,100") +
            tunnel("S", "200,100") +
            wire("200,100", "450,100") +
            pin("Y", 450, 100, true) +
            pin("Z", 450, 240, true),
        ),
      ),
    );
    const linkedSpec = (name: string, column: string) => ({
      draft: {
        inputs: ["S", "A"],
        outputs: [{ name, column }],
      },
    });
    const partial = await linked.call("logicCompare", linkedSpec("Y", "01Xx"));
    assert.equal(partial.outputs[0].checked, 1);
    assert.deepEqual(partial.failures, []);
    assert.deepEqual(partial.unreached, { Y: 1 });
    assert.deepEqual(partial.unconstrained, { Y: 2 });
    const preview = await linked.call("logicPreview", linkedSpec("Z", "01x1"));
    assert.deepEqual(preview.check.unreached, { Z: 1 });
    assert.deepEqual(preview.check.unconstrained, { Z: 1 });
    await assert.rejects(
      linked.call("logicPreview", linkedSpec("Z", "x10x")),
      /触发/,
    );
    await linked.unchanged();

    // Fresh state and a live run can disagree on the same binary assignment.
    // A settled feedback signal cannot establish combinational equivalence.
    const loop = await load(
      "feedback",
      project(
        sheet(
          "main",
          pin("A", 100, 100) +
            wire("100,100", "230,100") +
            '<comp name="AND Gate" lib="1" loc="(260,110)"><a name="inputs" val="2"/><a name="size" val="30"/></comp>' +
            wire("260,110", "310,110") +
            tunnel("M", "310,110") +
            tunnel("M", "180,120") +
            wire("180,120", "230,120") +
            wire("310,110", "420,110") +
            pin("Q", 420, 110, true) +
            pin("Z", 420, 220, true),
        ),
      ),
    );
    assert.equal((await loop.call("logicRead")).feedback, true);
    const result = await loop.call("logicCompare", {
      draft: { inputs: [], outputs: [{ name: "Q", expression: "0" }] },
    });
    assert.equal(result.feedback, true);
    assert.deepEqual(result.failures, [1]);
    await assert.rejects(
      loop.call("logicPreview", {
        draft: { inputs: ["A"], outputs: [{ name: "Z", expression: "A" }] },
      }),
      /反馈/,
    );
    await loop.unchanged();
  }

  function assertClearLabels({ components, wires }: any) {
    for (const c of components) {
      const b = c.factoryName === "Tunnel" ? c.bounds : c.labelBounds;
      if (!b) continue;
      for (const { from: a, to: z } of wires) {
        assert(
          Math.max(a.x, z.x) <= b.x + 2 ||
            Math.min(a.x, z.x) >= b.x + b.width - 2 ||
            Math.max(a.y, z.y) <= b.y + 2 ||
            Math.min(a.y, z.y) >= b.y + b.height - 2,
        );
      }
    }
  }

  // Expanding the empty sheet must make room on both sides of
  // long labels. Even a wire that touches no port can obscure a name.
  {
    const empty = await load("leads", project(sheet("main", "")));
    const input = "条件".repeat(14),
      shared = "结果".repeat(15);
    const draft = {
      inputs: ["A", input],
      outputs: [
        { name: shared, expression: "A & " + input },
        { name: "Y", expression: shared + " | A" },
      ],
    };
    const p = await empty.call("logicPreview", { draft });
    const { revision } = await empty.call("logicApply", {
      preview_id: p.previewId,
    });
    const { focus } = await empty.call("observe", { revision });
    assertClearLabels(focus);
    await empty.call("undo", { revision });
    await empty.unchanged();
  }

  // One package can contain several independent gates. Check the
  // factory and native pinout, including cross-gate links and supplies.
  {
    const ttl = (model: string, body: string, powered = false) =>
      project(
        sheet(
          "main",
          `<comp name="${model}" lib="7" loc="(220,160)">${powered ? '<a name="VccGndPorts" val="true"/>' : ""}</comp>` +
            body,
        ),
      ).replace("<main ", '<lib name="7" desc="#TTL"/><main ');
    const inputs =
      pin("A", 90, 260) +
      pin("B", 90, 320) +
      wire("90,260", "230,260") +
      wire("230,260", "230,190") +
      wire("90,320", "250,320") +
      wire("250,320", "250,190");
    const outputs = pin("Y", 430, 260, true) + pin("Z", 650, 380, true);
    const pins =
      inputs +
      outputs +
      wire("270,190", "270,260") +
      wire("270,260", "430,260");
    const draft = { inputs: ["Y"], outputs: [{ name: "Z", expression: "!Y" }] };
    for (const [model, expression, column] of [
      ["7400", "!(A & B)", "1110"],
      ["7408", "A & B", "0001"],
      ["7432", "A | B", "0111"],
      ["7486", "A ^ B", "0110"],
      ["747266", "!(A ^ B)", "1001"],
      ["7404", "!A", "10"],
    ]) {
      const inverter = model === "7404";
      const body = inverter
        ? pin("A", 90, 260) +
          wire("90,260", "230,260") +
          wire("230,260", "230,190") +
          outputs +
          wire("250,190", "250,260") +
          wire("250,260", "430,260")
        : pins;
      const board = await load(model, ttl(model, body));
      const cmp = await board.call("logicCompare", {
        draft: {
          inputs: inverter ? ["A"] : ["A", "B"],
          outputs: [{ name: "Y", expression }],
        },
      });
      assert.deepEqual(cmp.failures, []);
      assert.equal(cmp.outputs[0].actual, column);
      const p = await board.call("logicPreview", { draft });
      assert.deepEqual(p.check.preserved, ["Y"]);
      const { revision } = await board.call("logicApply", {
        preview_id: p.previewId,
      });
      const check = await board.call("logicCompare", { revision, draft });
      assert.deepEqual(check.failures, []);
      assert.equal(
        check.outputs[0].actual,
        [...column].map((v) => 1 - Number(v)).join(""),
      );
      await board.call("undo", { revision });
      await board.unchanged();
    }
    const linked = await load(
      "same-package",
      ttl(
        "7400",
        inputs +
          wire("270,190", "270,220") +
          wire("270,220", "290,220") +
          wire("290,220", "290,190") +
          wire("290,220", "310,220") +
          wire("310,220", "310,190") +
          wire("330,190", "330,260") +
          wire("330,260", "430,260") +
          outputs,
      ),
    );
    assert.equal((await linked.call("logicRead")).feedback, false);
    const chained = await linked.call("logicCompare", {
      draft: {
        inputs: ["A", "B"],
        outputs: [{ name: "Y", expression: "A & B" }],
      },
    });
    assert.deepEqual(chained.failures, []);
    assert.equal((await linked.call("logicPreview", { draft })).check.rows, 4);
    await linked.unchanged();
    // Equal values do not establish that an output has a single source.
    const drivers = await load(
      "agreeing",
      ttl(
        "7400",
        pins +
          wire("230,260", "230,410") +
          wire("230,410", "290,410") +
          wire("290,410", "290,190") +
          wire("250,320", "310,320") +
          wire("310,320", "310,190") +
          wire("270,260", "270,290") +
          wire("270,290", "330,290") +
          wire("330,290", "330,190"),
      ),
    );
    const info = await drivers.call("logicRead");
    assert(info.connected.includes("Y") && !info.signals.includes("Y"));
    const match = await drivers.call("logicCompare", {
      draft: {
        inputs: ["A", "B"],
        outputs: [{ name: "Y", expression: "!(A & B)" }],
      },
    });
    assert.deepEqual(match.failures, []);
    await assert.rejects(drivers.call("logicPreview", { draft }), /单驱动/);
    await drivers.unchanged();
    const loop = await load(
      "loop",
      ttl(
        "7400",
        wire("230,190", "230,230") +
          wire("230,230", "270,230") +
          wire("270,230", "270,190"),
      ),
    );
    assert.equal((await loop.call("logicRead")).feedback, true);
    await assert.rejects(loop.call("logicPreview", { draft }), /反馈/);
    const powered = await load(
      "supply",
      ttl(
        "7400",
        pins +
          pin("VCC", 230, 80) +
          pin("GND", 350, 230) +
          wire("230,80", "230,130") +
          wire("350,190", "350,230"),
        true,
      ),
    );
    const nand = {
      inputs: ["A", "B"],
      outputs: [{ name: "Y", expression: "!(A & B)" }],
    };
    const source = await powered.call("logicCompare", { draft: nand });
    assert.equal(source.outputs[0].actual, "xxxxxxxx1110xxxx");
    assert.equal(source.failures.length, 12);
    await assert.rejects(powered.call("logicPreview", { draft }), /供电/);
    await powered.unchanged();
    const minimal = await load(
      "minimal",
      ttl("7400", pins).replace('<lib name="1" desc="#Gates"/>', ""),
    );
    assert.deepEqual(
      (await minimal.call("logicCompare", { draft: nand })).failures,
      [],
    );
    await assert.rejects(minimal.call("logicPreview", { draft }), /Gates/);
    await minimal.unchanged();
    for (const chip of ["7402", "74165"]) {
      const unsupported = await load(chip, ttl(chip, ""));
      await assert.rejects(
        unsupported.call("logicRead"),
        chip === "7402" ? /2\.15.*2\.16/ : /74165/,
      );
      // This page cannot be checked as combinational logic, but a new
      // independent circuit in the same file can still be synthesized.
      const generated = await unsupported.call("logicPreview", {
        new_circuit: "独立验证",
        draft: nand,
      });
      assert.equal(generated.check.rows, 4);
      await unsupported.unchanged();
    }
  }

  // Opposing tunnel labels fill the straight routes between fixed pins.
  // A short bend into the adjacent lane keeps both terminals in place.
  {
    const a = "MemoryWriteBackRegisterEnable";
    const b = "MemoryWriteBackRegisterSelect";
    const shared = "WriteMemoryWordWhenModeWritable";
    const low = "WriteMemoryWordWhenModeDisabled";
    const prior = "WriteMemoryWordWhenModePrevious";
    const board = await load(
      "opposing",
      project(
        sheet(
          "main",
          pin(a, 160, 120) +
            pin(b, 160, 180) +
            pin(shared, 820, 120, true) +
            pin(low, 820, 180, true) +
            pin(prior, 820, 240, true),
        ),
      ),
    );
    const preview = await board.call("logicPreview", {
      draft: {
        inputs: [a, b],
        outputs: [
          { name: shared, expression: a + " & " + b },
          { name: low, expression: shared + " & " + a },
          { name: prior, expression: shared + " | " + b },
        ],
      },
    });
    const { revision } = await board.call("logicApply", {
      preview_id: preview.previewId,
    });
    const { focus } = await board.call("observe", { revision });
    assertClearLabels(focus);
    const result = await board.call("simulate", {
      revision,
      vectors: [0, 1, 2, 3].map((row) => {
        const x = row >> 1,
          y = row & 1;
        return {
          inputs: { [a]: x, [b]: y },
          expected: { [shared]: x & y, [low]: x & y, [prior]: y },
        };
      }),
    });
    assert.equal(result.passed, 4);
    await board.call("undo", { revision });
    await board.unchanged();
  }

  // Each retained wire already occupies the facing side of an output.
  // An elbow below the pin fits between rows, without crossing the next
  // label or splitting the conductor. Reject when the text closes the gap.
  for (const pitch of [50, 40]) {
    const invert = (input: string, output: string, y: number) =>
      pin(input, 100, y) +
      wire("100," + y, "220," + y) +
      `<comp name="NOT Gate" lib="1" loc="(250,${y})"><a name="size" val="30"/></comp>` +
      wire("250," + y, "280," + y) +
      pin(output, 280, y, true);
    const board = await load(
      "inverter-bank-" + pitch,
      project(
        sheet(
          "main",
          invert("A", "Left", 100) +
            invert("B", "Right", 100 + pitch) +
            pin("Unused", 280, 100 + 2 * pitch, true) +
            pin("Parity", 610, 340, true),
        ),
      ),
    );
    const draft = {
      inputs: ["Left", "Right"],
      outputs: [{ name: "Parity", expression: "Left ^ Right" }],
    };
    if (pitch === 40) {
      await assert.rejects(
        board.call("logicPreview", { draft }),
        /放置隧道的空间/,
      );
      await board.unchanged();
      continue;
    }
    const review = await board.call("logicPreview", { draft });
    assert.deepEqual(review.check.preserved, ["Left", "Right"]);
    const { revision } = await board.call("logicApply", {
      preview_id: review.previewId,
    });
    const { focus } = await board.call("observe", { revision });
    assertClearLabels(focus);
    for (const y of [100, 150]) {
      assert(
        focus.wires.some(
          ({ from, to }: any) =>
            from.x === 250 && to.x === 280 && from.y === y && to.y === y,
        ),
      );
    }
    const result = await board.call("simulate", {
      revision,
      vectors: [0, 1, 2, 3].map((row) => {
        const A = row >> 1,
          B = row & 1;
        return {
          inputs: { A, B },
          expected: { Left: 1 - A, Right: 1 - B, Parity: A ^ B },
        };
      }),
    });
    assert.equal(result.passed, 4);
    await board.call("undo", { revision });
    await board.unchanged();
  }

  // Both ends of a retained wire are candidates, but neither the
  // conductor nor the text above the source may be cut to add a tap.
  const simple = await load(
    "source",
    project(
      sheet(
        "main",
        pin("Ready", 160, 120) +
          pin("Valid", 160, 170) +
          pin("Copy", 400, 120, true) +
          wire("160,120", "400,120") +
          pin("Accept", 680, 220, true) +
          pin("Wait", 680, 350, true),
      ),
    ),
  );
  const fill = async (
    revision: string | undefined,
    name: string,
    inputs: string[],
    expression: string,
  ) => {
    const scope = revision ? { revision } : {};
    const p = await simple.call("logicPreview", {
      ...scope,
      draft: { inputs, outputs: [{ name, expression }] },
    });
    const change = await simple.call("logicApply", {
      ...scope,
      preview_id: p.previewId,
    });
    return change.revision as string;
  };
  const added = await fill(
    undefined,
    "Accept",
    ["Ready", "Valid"],
    "Ready & Valid",
  );
  const observed = (await simple.call("observe", { revision: added })).focus;
  const source = observed.components.find(
    (c: any) => c.selector.label === "Ready" && c.factoryName === "Pin",
  );
  const label = source.labelBounds;
  for (const { from, to } of observed.wires) {
    assert(
      Math.min(from.x, to.x) > label.x + label.width ||
        Math.max(from.x, to.x) < label.x ||
        Math.min(from.y, to.y) > label.y + label.height ||
        Math.max(from.y, to.y) < label.y,
    );
  }
  const available = await simple.call("logicRead", { revision: added });
  assert(
    available.signals.includes("Accept") && available.signals.includes("Copy"),
  );
  assert(
    !observed.components.some(
      (c: any) => c.factoryName === "Tunnel" && c.selector.label === "Accept",
    ),
  );
  const reused = await fill(
    added,
    "Wait",
    ["Accept", "Valid"],
    "Valid & !Accept",
  );
  const verified = await simple.call("simulate", {
    revision: reused,
    vectors: Array.from({ length: 4 }, (_, v) => {
      const Ready = v >> 1,
        Valid = v & 1;
      return {
        inputs: { Ready, Valid },
        expected: {
          Copy: Ready,
          Accept: Ready & Valid,
          Wait: Valid & (1 - Ready),
        },
      };
    }),
  });
  assert.equal(verified.passed, 4);
  assert.equal(
    (await simple.call("undo", { revision: reused })).revision,
    added,
  );
  await simple.call("undo", { revision: added });
  await simple.unchanged();

  // A chain shares an actual net. A wrong upstream expectation must
  // also fail its consumers, even if they agree with the actual source.
  const chain = (condition: string) => ({
    inputs: ["Ready", "Valid"],
    outputs: [
      { name: "Accept", expression: condition },
      { name: "Wait", expression: "Valid & !Accept" },
    ],
  });
  const request = chain("Ready & Valid");
  await assert.rejects(
    simple.call("logicPreview", {
      draft: { ...request, outputs: [...request.outputs].reverse() },
    }),
    /引用.*Accept/,
  );
  const joined = await simple.call("logicPreview", { draft: request });
  assert.deepEqual(joined.sharedOutputs, ["Accept"]);
  assert.equal(joined.inputAreas.length, 2);
  const render = (row: number, before = false) =>
    simple.call("logicRender", {
      preview_id: joined.previewId,
      row,
      before,
    });
  assert.equal(await render(0, true), joined.previousImage);
  assert.equal(await render(0), joined.image);
  const switched = await render(3);
  assert.match(switched, /^data:image\/png;base64,/);
  assert.notEqual(switched, joined.image);
  assert.notEqual(await render(3, true), joined.previousImage);
  assert.equal(await render(0), joined.image);
  await assert.rejects(render(4), /超出/);
  await simple.unchanged();
  const { revision } = await simple.call("logicApply", {
    preview_id: joined.previewId,
  });
  const compare = await simple.call("logicCompare", {
    revision,
    draft: chain("Ready | Valid"),
  });
  assert.deepEqual(
    compare.outputs.map((o: any) => [o.name, o.mismatches]),
    [
      ["Accept", 2],
      ["Wait", 1],
    ],
  );
  await simple.call("undo", { revision });
  await simple.unchanged();
  await assert.rejects(render(0), /预览/);

  // An open output of the edited sheet can already be tied to an active
  // source one or more levels above it. Check callers before auto-save.
  const leaf = sheet(
    "leaf",
    pin("A", 100, 100) + pin("B", 100, 180) + pin("Y", 500, 120, true),
  );
  const instance = (name: string) =>
    `<comp name="${name}" loc="(300,100)"/>` +
    pin("A", 60, 100) +
    pin("B", 60, 170) +
    wire("60,100", "120,100") +
    wire("120,100", "270,100") +
    wire("60,170", "160,170") +
    wire("160,170", "160,110") +
    wire("160,110", "270,110") +
    wire("300,100", "500,100") +
    pin("Result", 500, 100, true);
  const pass = sheet("stage", instance("leaf"));
  const top =
    instance("stage") + pin("Copy", 500, 40, true) + wire("120,100", "120,40");
  const draft = {
    inputs: ["A", "B"],
    outputs: [{ name: "Y", expression: "A & B" }],
  };
  const tied = await load(
    "tied",
    project(
      sheet(
        "main",
        top +
          wire("120,40", "300,40") +
          wire("300,40", "500,40") +
          wire("300,40", "300,100"),
      ) +
        pass +
        leaf,
    ),
    "leaf",
  );
  await assert.rejects(tied.call("logicPreview", { draft }), /main.*驱动/);
  await tied.unchanged();
  const safe = await load(
    "nested",
    project(sheet("main", top + wire("120,40", "500,40")) + pass + leaf),
    "leaf",
  );
  assert.deepEqual((await safe.call("logicRead")).parents, ["stage", "main"]);
  // Changing where an edit would be written requires a fresh approval.
  const old = await safe.call("logicPreview", { draft });
  await post({ op: "setAutoSave", mode: "off" });
  await assert.rejects(
    safe.call("logicApply", { preview_id: old.previewId }),
    /重新预览/,
  );
  assert.equal((await safe.call("logicPreview", { draft })).autoSave, false);
  await safe.unchanged();
  await post({ op: "setAutoSave", mode: "project" });
  const preview = await safe.call("logicPreview", { draft });
  const open = await safe.call("logicCompare", { draft });
  assert.deepEqual(open.failures, [0, 1, 2, 3]);
  assert.equal(open.outputs[0].actual, "xxxx");
  assert.equal(open.previewId, undefined);
  await safe.unchanged();
  assert.deepEqual(
    preview.check.parents,
    ["stage", "main"].map((circuit) => ({
      circuit,
      rows: 4,
      resolved: ["Result"],
    })),
  );
  assert.equal(preview.autoSave, true);
  const applied = await safe.call("logicApply", {
    preview_id: preview.previewId,
  });
  const vectors = Array.from({ length: 4 }, (_, i) => ({
    inputs: { A: i >> 1, B: i & 1 },
    expected: { Result: Number(i === 3), Copy: i >> 1 },
  }));
  const result = await safe.call("simulate", {
    revision: applied.revision,
    circuit: "main",
    vectors,
  });
  assert.equal(result.passed, 4);
  const current = await safe.call("logicCompare", {
    revision: applied.revision,
    draft: {
      inputs: ["B", "A"],
      outputs: [{ name: "Y", column: "xx01" }],
    },
  });
  assert.deepEqual(current.selectedRows, [0, 2, 1, 3]);
  assert.equal(current.outputs[0].expected, "x0x1");
  assert.equal(current.outputs[0].checked, 2);
  assert.deepEqual(current.failures, []);
  await safe.call("undo", { revision: applied.revision });
  await safe.unchanged();
  console.log(
    "Verified label fit and routing, feedback and partial coverage, connected output reuse, parent driver conflicts, nested output checks, auto-save and undo.",
  );
}
