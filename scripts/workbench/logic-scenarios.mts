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

  // An open output of the edited sheet can already be tied to an active
  // source one or more levels above it. Check callers before auto-save.
  const wire = (a: string, b: string) => `<wire from="(${a})" to="(${b})"/>`;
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
