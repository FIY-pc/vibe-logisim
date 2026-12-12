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
}
