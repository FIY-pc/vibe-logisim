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
  {
    const tunnel = (name: string, point: string) =>
      `<comp name="Tunnel" lib="0" loc="(${point})"><a name="label" val="${name}"/></comp>`;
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
    const partial = await linked.call("logicCompare", linkedSpec("Y", "01xx"));
    assert.equal(partial.outputs[0].checked, 1);
    assert.deepEqual(partial.failures, []);
    assert.deepEqual(partial.unreached, { Y: 1 });
    const preview = await linked.call("logicPreview", linkedSpec("Z", "01x1"));
    assert.deepEqual(preview.check.unreached, { Z: 1 });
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
    "Verified synthesis names, parent driver conflict, nested output checks, auto-save and undo.",
  );
}
