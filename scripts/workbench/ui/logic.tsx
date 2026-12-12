import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { Notice } from "../../../apps/workbench/src/shell/Notices";
import { currentView } from "../../../apps/workbench/src/app/view";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { LogicDialogRegion } from "../../../apps/workbench/src/editor/LogicDialog";
import type { LogicPreview } from "../../../apps/workbench/src/generated/LogicPreview";
import type { Document } from "../../../apps/workbench/src/shared/types";

/** Draft changes invalidate previous previews, including a pending response. */
export async function verifyLogicDialog() {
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
    console.log(
      "PASS: shared operands, late preview cancellation edit invalidation and scoped undo hints",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    globals.__command = saved;
    window.matchMedia = originalMedia;
  }
}
