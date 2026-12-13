import assert from "node:assert/strict";
import { verifyLogicEntry } from "./logic-entry";
import { act } from "react";
import { createRoot } from "./themed-root";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import {
  coverage,
  pastedColumns,
  tableDiffers,
  tableValues,
} from "../../../apps/workbench/src/editor/logicTableDraft";
import {
  emptyLogic,
  tableDraft,
} from "../../../apps/workbench/src/editor/logicDraft";
import { Notice } from "../../../apps/workbench/src/shell/Notices";
import { currentView } from "../../../apps/workbench/src/app/view";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { LogicComparePanel } from "../../../apps/workbench/src/editor/LogicComparePanel";
import { LogicDialogRegion } from "../../../apps/workbench/src/editor/LogicDialog";
import type { LogicPreview } from "../../../apps/workbench/src/generated/LogicPreview";
import type { Document } from "../../../apps/workbench/src/shared/types";

/** Draft changes invalidate previous previews, including a pending response. */
export async function verifyLogicDialog() {
  const paste = (text: string, col = 0) =>
    pastedColumns(text, 4, ["Sum", "Carry"], col);
  assert.deepEqual(paste("0 1 1 0"), [["Sum", "0110"]]);
  assert.deepEqual(paste("0\n0\n0\n1\n", 1), [["Carry", "0001"]]);
  const both = paste("0\t0\r\n1\t0\r\n1\t0\r\n0\t1\r\n");
  assert.deepEqual(both, [
    ["Sum", "0110"],
    ["Carry", "0001"],
  ]);
  for (const invalid of [
    "0\t0\n1\t0",
    "0\t0\n1\t0\n1\t0\n0\t",
    "0\t0\n1\t0\n1\n0\t1",
    "0\t0\n1\t0\n1\t0\n0\t2",
    "0\t0\n1\t0\n1\t0\n0\t1\n1\t0",
  ])
    assert.throws(() => paste(invalid));
  assert.throws(() => paste("0\t0\n1\t0\n1\t0\n0\t1", 1));
  const partial = tableDraft({
    ...emptyLogic,
    inputs: "A B",
    outputs: "Sum Carry",
    columns: tableValues(
      emptyLogic,
      ["A", "B"],
      paste("x\tx\n1\tx\n1\tx\nx\t1"),
    ),
  });
  assert.deepEqual(coverage(partial), { specified: 3, total: 8, free: 5 });
  const complete = tableDraft({
    ...emptyLogic,
    inputs: "A B",
    outputs: "Sum Carry",
    columns: tableValues(emptyLogic, ["A", "B"], both),
  });
  const functions = [
    { name: "Sum", column: "0110", expression: "A ^ B" },
    { name: "Carry", column: "0001", expression: "A & B" },
  ];
  assert(!tableDiffers(complete, ["A", "B"], functions));
  assert(tableDiffers(complete, ["B", "A"], functions));
  assert(tableDiffers(partial, ["A", "B"], functions));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const app = createWorkbench();
  const { stores } = app;
  const target = { id: "example", revision: "r1", circuit: "main", path: null };
  const doc = {
    ...target,
    name: "example.circ",
    main: "main",
    libraries: [],
    circuits: [{ name: "main", attributes: {}, components: [], wires: [] }],
  } as Document;
  verifyLogicEntry(doc);
  const globals = globalThis as any;
  const saved = globals.__command;
  const originalMedia = window.matchMedia;
  const previews: any[] = [];
  let reply!: (value: LogicPreview) => void;
  const preview: LogicPreview = {
    previewId: "first",
    autoSave: false,
    sharedOutputs: ["合"],
    functions: [
      { name: "合", expression: "A & B", column: "0001" },
      { name: "Y", expression: "!合", column: "1110" },
    ],
    gates: 2,
    tunnels: 2,
    components: 8,
    wires: 7,
    highlights: [],
    inputAreas: [],
    image: "data:,",
    previousImage: null,
    check: {
      inputPins: ["A", "B"],
      preserved: [],
      rows: 4,
      parents: [],
      reachableRows: 4,
      unreached: {},
      unconstrained: {},
    },
    samples: { selectedRows: [0, 1, 2, 3], preservedColumns: [] },
  };
  try {
    stores.documents.setState({ docs: [doc], active: doc.id });
    stores.editor.getState().setLogicTarget(target);
    window.matchMedia ??= () => ({ matches: false }) as MediaQueryList;
    globals.__command = async (request: any) => {
      if (request.op === "logicRead")
        return {
          blank: true,
          feedback: false,
          inputs: [],
          outputs: [],
          connected: [],
          signals: [],
          parents: [],
          comparable: [],
        };
      assert.equal(request.op, "logicPreview");
      previews.push(request);
      if (previews.length === 1)
        return new Promise<LogicPreview>((resolve) => (reply = resolve));
      return { ...preview, previewId: "second" };
    };
    await act(async () =>
      root.render(
        <WorkbenchProvider value={app}>
          <LogicDialogRegion />
          <Notice />
        </WorkbenchProvider>,
      ),
    );
    const area = document.querySelector<HTMLTextAreaElement>(
      ".logic-dialog textarea",
    )!;
    assert(area);
    const change = async (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )!.set!.call(area, text);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const check = async () =>
      act(async () => {
        area.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    const message = () => document.querySelector(".logic-checked")?.textContent;
    const text = "合 ＝ A & B\nY = !合";
    await change(text);
    await check();
    assert.deepEqual(previews[0].draft.inputs, ["A", "B"]);
    assert.deepEqual(previews[0].draft.outputs, [
      { name: "合", expression: "A & B" },
      { name: "Y", expression: "!合" },
    ]);
    await change("Z = A");
    await act(async () => reply(preview));
    assert.equal(message(), undefined);
    await change(text);
    await check();
    assert.match(message()!, /共用输出 合/);
    const apply = () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(".logic-dialog button"),
      ].find((b) => b.textContent?.includes("应用到电路"));
    assert.equal(apply()?.disabled, false);
    await change("合 = A | B");
    assert.equal(message(), undefined);
    assert.equal(apply()?.disabled, true);
    assert.equal(stores.documents.getState().docs[0].revision, target.revision);
    const click = async (scope: string, name: string) => {
      const button = [
        ...document.querySelectorAll<HTMLButtonElement>(scope + " button"),
      ].find(
        (el) =>
          el.getAttribute("aria-label") === name ||
          el.textContent?.startsWith(name),
      );
      assert(button, name);
      await act(async () => button.click());
    };
    await change(text);
    await check();
    await click(".logic-settings", "真值表");
    assert(
      !document.querySelector(".logic-output button"),
      "Changing editors cannot flatten shared nets",
    );
    await click(".logic-settings", "表达式");
    const field = document.querySelector<HTMLTextAreaElement>(
      ".logic-dialog textarea",
    )!;
    assert.equal(field.value, text);
    const previewAgain = async () => click(".logic-dialog", "预览并验证");
    await previewAgain();
    await click(".logic-panel", "真值表");
    await click(".logic-panel", "用真值表修改");
    await click(".logic-panel", "合 在 00 时为 0");
    assert(document.querySelector('[aria-label="合 在 00 时为 x"]'));
    await click(".logic-panel", "将 x 全填 0");
    assert(document.querySelector('[aria-label="合 在 00 时为 0"]'));
    await click(".logic-panel", "撤销表格修改");
    await click(".logic-settings", "表达式");
    await previewAgain();
    assert.match(message()!, /真值表草稿不同/);
    await click(".logic-settings", "真值表");
    assert(document.querySelector('[aria-label="合 在 00 时为 x"]'));
    await previewAgain();
    assert.match(message()!, /7 \/ 8/);
    assert(!document.querySelector(".logic-success"));
    await act(async () => {
      stores.editor.getState().setLogicTarget(null);
      stores.notices
        .getState()
        .setNotice("Undo edit", currentView(stores).scope);
    });
    assert.match(container.textContent || "", /Undo edit/);
    await act(async () =>
      stores.documents.getState().setDocs([{ ...doc, revision: "r2" }]),
    );
    assert.equal(stores.notices.getState().notice, "");
    await act(async () =>
      stores.notices
        .getState()
        .setNotice("Undo edit", currentView(stores).scope),
    );
    await act(async () => stores.documents.getState().setActive(null));
    assert.equal(stores.notices.getState().notice, "");
    await act(async () => stores.notices.getState().setNotice("Save failed"));
    await act(async () => stores.documents.getState().setActive(doc.id));
    assert.equal(stores.notices.getState().notice, "Save failed");
    // S mirrors A. Both external assignments match, while rows 01 and 10
    // of the selected signals have been left free.
    const compare = async (free: number) =>
      act(async () =>
        root.render(
          <LogicComparePanel
            inputs={["A", "S"]}
            playing={false}
            replayHint=""
            comparison={{
              inputPins: ["A"],
              inputComponents: ["in"],
              selectedRows: [0, 3],
              failures: [],
              reachableRows: 2,
              unreached: free ? {} : { Y: 2 },
              unconstrained: free ? { Y: free } : {},
              feedback: false,
              outputs: [
                {
                  name: "Y",
                  component: "out",
                  expected: "01",
                  actual: "01",
                  checked: 2,
                  mismatches: 0,
                },
              ],
            }}
          />,
        ),
      );
    await compare(2);
    assert.match(container.textContent!, /2 个 x/);
    assert(!container.querySelector(".logic-success"));
    await compare(0);
    assert.match(container.textContent!, /Y 2 项/);
    assert(!container.querySelector(".logic-success"));
    assert(!container.textContent!.includes("个 x"));
    console.log(
      "PASS: shared operands, separate table drafts, rectangular paste, partial coverage, invalidation and scoped undo hints",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    globals.__command = saved;
    window.matchMedia = originalMedia;
  }
}
