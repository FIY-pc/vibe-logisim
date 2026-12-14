import { verifyTableImport } from "./logic-import";
import assert from "node:assert/strict";
import { verifyDiagnosticOffsets } from "./logic-diagnostics";
import { verifyEditableTable } from "./logic-table";
import { verifyLogicEntry } from "./logic-entry";
import { act } from "react";
import { EditorView } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import {
  insertName,
  assignedEnd,
  availableReferences,
  lineAt,
} from "../../../apps/workbench/src/editor/logicInsertion";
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
  verifyDiagnosticOffsets();
  verifyTableImport();
  const paste = (text: string, col = 0) =>
    pastedColumns(text, ["A", "B"], ["Sum", "Carry"], col);
  assert.deepEqual(paste("0 1 1 0"), [["Sum", "0110"]]);
  assert.deepEqual(paste("0\n0\n0\n1\n", 1), [["Carry", "0001"]]);
  const both = paste("0\t0\r\n1\t0\r\n1\t0\r\n0\t1\r\n");
  assert.deepEqual(both, [
    ["Sum", "0110"],
    ["Carry", "0001"],
  ]);
  const csv = "Sum,Carry\r\n0,0\r\n1,0\r\n1,0\r\n0,1\r\n";
  assert.deepEqual(paste(csv), both);
  assert.deepEqual(paste("0,0\n1,0\n1,0\n0,1"), both);
  const sorted =
    '\uFEFF"A","B","Sum","Carry"\r\n1,1,0,1\r\n0,1,1,0\r\n1,0,1,0\r\n0,0,"0","0"';
  assert.deepEqual(paste(sorted), both);
  assert.deepEqual(paste(sorted.replaceAll(",", "\t")), both);
  assert.deepEqual(paste('Carry\n0\n"X"\n1\n1', 1), [["Carry", "0x11"]]);
  assert.deepEqual(pastedColumns("0,1", [], ["S", "C"], 0), [
    ["S", "0"],
    ["C", "1"],
  ]);
  assert.throws(() => paste(sorted.replace("0,1,1,0", "1,1,1,0")), /重复/);
  assert.throws(() => paste(sorted.replace("1,1,0,1", "1,x,0,1")), /输入/);
  assert.throws(
    () => paste(sorted.replace("1,1,0,1", "1,1,?,1")),
    /第 1 行「Sum」，输入 11/,
  );
  assert.throws(() => paste(csv.replace("Sum,Carry", "Carry,Sum")), /表头/);
  assert.throws(() => paste(csv, 1));
  for (const invalid of [
    "0,0\n1,0\n1,\n0,1",
    "0,0\n1,0\n1\n0,1",
    "0,0\n1,0\n1,0\n0,=1",
    '0,0\n1,0\n1,0\n0,"1',
    "0,1,1,0",
  ])
    assert.throws(() => paste(invalid));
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
    previousImage: "data:,",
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
    window.matchMedia ??= () =>
      ({
        matches: false,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList;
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
    const area = () =>
      document.querySelector<HTMLElement>(".logic-dialog .cm-content");
    const editor = () => EditorView.findFromDOM(area()!)!;
    assert(area());
    const change = async (text: string) =>
      act(async () => {
        editor().dispatch({
          changes: { from: 0, to: editor().state.doc.length, insert: text },
          selection: { anchor: text.length },
        });
      });
    const check = async () =>
      act(async () => {
        (area() ?? document.querySelector(".logic-dialog")!).dispatchEvent(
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
    assert(!document.querySelector(".logic-settings"));
    await check();
    assert.equal(previews.length, 2);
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
    const back = () => click(".logic-dialog", "返回修改");
    const details = () => click(".logic-panel", "详情与试算");
    assert.equal(apply()?.disabled, false);
    await details();
    await click(".logic-panel", "原图");
    assert.equal(apply()?.disabled, true);
    await click(".logic-dialog", "返回生成图");
    assert(message());
    assert.equal(apply()?.disabled, false);
    await back();
    await change("合 = A | B");
    assert.equal(message(), undefined);
    assert.equal(apply(), undefined);
    assert.equal(stores.documents.getState().docs[0].revision, target.revision);
    await change(text);
    await check();
    await back();
    await click(".logic-settings", "真值表");
    assert(
      !document.querySelector(".logic-output button"),
      "Changing editors cannot flatten shared nets",
    );
    await click(".logic-settings", "表达式");
    assert.equal(editor().state.sliceDoc(), text);
    await click(".logic-operators", "^ 异或");
    assert.equal(editor().state.sliceDoc(), text + " ^ ");
    await check();
    await back();
    await act(async () => {
      assert(undo(editor()));
    });
    assert.equal(editor().state.sliceDoc(), text);
    await act(async () => {
      assert(redo(editor()));
      assert(undo(editor()));
    });
    await change("0".repeat(8193));
    assert.equal(editor().state.sliceDoc(), text);
    await check();
    assert(!message());
    await click(".logic-dialog", "沿用原式");
    const input = "S = A\n\nC = A & B";
    assert.equal(assignedEnd(input, "S"), 5);
    assert.deepEqual(lineAt(input, { from: 6, to: 6 }), {
      line: "",
      start: 6,
      end: 6,
    });
    assert.deepEqual(availableReferences(input, 7), ["S"]);
    assert.deepEqual(insertName(input, { from: 6, to: 6 }, "Z", true), {
      from: 6,
      to: 6,
      insert: "Z = ",
    });
    assert.equal(
      insertName(input, { from: 5, to: 5 }, "B", false).insert,
      " & B",
    );
    assert.equal(
      insertName("S = A ? B", { from: 6, to: 7 }, " ^ ", false).insert,
      "^",
    );
    const previewAgain = async () => click(".logic-dialog", "预览并验证");
    const previewButton = [
      ...document.querySelectorAll<HTMLButtonElement>(".logic-dialog button"),
    ].find((b) => b.textContent?.includes("预览并验证"))!;
    const pointer = (button: HTMLButtonElement) =>
      act(async () => {
        button.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            detail: 1,
            clientX: 614,
            clientY: 402,
          }),
        );
      });
    await pointer(previewButton);
    await pointer(apply()!);
    assert(message(), "a repeated press at the preview location cannot apply");
    await details();
    await click(".logic-panel", "真值表");
    await click(".logic-panel", "用真值表修改");
    await verifyEditableTable(click, check);
    await click(".logic-panel", "合 在 00 时为 0");
    assert(document.querySelector('[aria-label="合 在 00 时为 x"]'));
    await click(".logic-panel", "将 x 全填 0");
    assert(document.querySelector('[aria-label="合 在 00 时为 0"]'));
    await click(".logic-panel", "撤销表格修改");
    await click(".logic-settings", "表达式");
    await previewAgain();
    assert.match(message()!, /真值表草稿不同/);
    await back();
    await click(".logic-settings", "真值表");
    assert(document.querySelector('[aria-label="合 在 00 时为 x"]'));
    await previewAgain();
    assert.match(message()!, /7 \/ 8/);
    assert(!document.querySelector(".logic-success"));
    await back();
    preview.autoSave = true;
    preview.check = {
      ...preview.check,
      parents: [{ circuit: "top", rows: 4, resolved: ["Z"] }],
      unreached: { 合: 1 },
      reachableRows: 3,
    };
    await previewAgain();
    assert.match(message()!, /未触发/);
    assert.match(message()!, /上层 top 的 Z/);
    assert.match(
      document.querySelector(".logic-dialog")!.textContent!,
      /应用并保存/,
    );
    assert(!apply());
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
    // A clean synthesis requires no pre-placed matching pins. Switching
    // between destinations and reopening a draft must preserve the input.
    let free = true;
    const opened = stores.documents.getState().opening(doc.id);
    const generate = () =>
      act(async () => {
        stores.editor.getState().setLogicTarget({
          ...target,
          revision: "r2",
          opening: opened,
          intent: "generate",
        });
      });
    const previousCommand = globals.__command;
    globals.__command = async (request: any) => {
      if (request.op !== "logicRead") return previousCommand(request);
      return {
        blank: false,
        feedback: false,
        inputs: ["A"],
        signals: [],
        outputs: free ? ["Y"] : [],
        connected: free ? [] : ["Y"],
        comparable: ["Y"],
        parents: [],
      };
    };
    await generate();
    const hint = () => area()?.querySelector(".cm-placeholder")?.textContent;
    assert.match(hint()!, /S = A/);
    await click(".logic-settings", "接到现有引脚");
    assert.match(hint()!, /输出名/);
    await click(".logic-settings", "新建子电路");
    assert.match(hint()!, /S = A/);
    const equation = "C = A | D & R & !U";
    await change(equation);
    await click(".logic-settings", "接到现有引脚");
    assert.equal(editor().state.sliceDoc(), equation);
    await click(".logic-settings", "新建子电路");
    assert.equal(editor().state.sliceDoc(), equation);
    await previewAgain();
    assert.equal(previews.at(-1).new_circuit, "组合逻辑");
    assert.deepEqual(previews.at(-1).draft.inputs, ["A", "D", "R", "U"]);
    assert.equal(previews.at(-1).pin_names, undefined);
    await back();
    await click(".logic-dialog", "取消");
    free = false;
    await generate();
    assert.equal(editor().state.sliceDoc(), equation);
    assert(!document.querySelector('[aria-label="生成位置"]'));
    await previewAgain();
    assert.equal(previews.at(-1).new_circuit, "组合逻辑");
    await back();
    await click(".logic-dialog", "取消");
    // A matching draft supplies the expression, not a different destination.
    free = true;
    await generate();
    await change("Y = A");
    await click(".logic-dialog", "取消");
    const selectY = () =>
      act(async () => {
        stores.editor.getState().setLogicTarget({
          ...target,
          revision: "r2",
          opening: opened,
          outputs: ["Y"],
        });
      });
    await selectY();
    assert.equal(editor().state.sliceDoc(), "Y = A");
    await previewAgain();
    assert.equal(previews.at(-1).new_circuit, undefined);
    assert.deepEqual(previews.at(-1).draft.outputs, [
      { name: "Y", expression: "A" },
    ]);
    await back();
    await click(".logic-dialog", "取消");
    globals.__command = async () => {
      throw new Error("当前页含有寄存器");
    };
    await selectY();
    assert.match(
      document.querySelector(".logic-read-error")?.textContent ?? "",
      /当前页含有寄存器/,
    );
    assert(!area());
    await click(".logic-dialog", "返回电路");
    await generate();
    assert(document.querySelector('[aria-label="子电路名称"]'));
    await click(".logic-dialog", "取消");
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
