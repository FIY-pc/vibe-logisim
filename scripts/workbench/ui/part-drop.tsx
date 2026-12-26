import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { useEditor, useView } from "../../../apps/workbench/src/app/hooks";
import { handleShortcuts } from "../../../apps/workbench/src/app/keyboard";
import { currentView } from "../../../apps/workbench/src/app/view";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { CanvasRegion } from "../../../apps/workbench/src/editor/CanvasRegion";
import { PaletteRegion } from "../../../apps/workbench/src/editor/PaletteRegion";
import { usePlacement } from "../../../apps/workbench/src/editor/usePlacement";
import type {
  CatalogGroup,
  Document,
  Edit,
} from "../../../apps/workbench/src/shared/types";

export async function verifyPartDrop(source: Document, wiring: CatalogGroup) {
  const workbench = createWorkbench();
  const { documents, editor } = workbench.stores;
  const doc = {
    ...source,
    id: "part-drop",
    libraries: [
      { id: wiring.id, descriptor: "#Wiring" },
      { id: "5", descriptor: "#TTL" },
    ],
    circuits: [{ ...source.circuits[0], components: [], wires: [] }],
  };
  documents.getState().setDocs([doc]);
  documents.getState().setActive(doc.id);
  editor.getState().setCatalog([wiring]);
  editor.getState().setSearch("output");
  const edits: Edit[] = [];
  const bases: string[] = [];
  const singles: boolean[] = [];
  workbench.actions.editor.placeDrawing = async (
    _doc,
    _name,
    revision,
    edit,
    before,
    single,
  ) => {
    singles.push(Boolean(single));
    edits.push(edit);
    bases.push(revision);
    const next = "next-" + edits.length;
    before(next);
    documents.getState().setDocs([{ ...doc, revision: next }]);
    return { revision: next } as any;
  };
  function Sheet() {
    const { doc, circuit } = useView();
    const placement = usePlacement(
      doc,
      circuit,
      useEditor((s) => s.place),
    );
    return (
      <div className="workspace">
        <PaletteRegion />
        <CanvasRegion placement={placement} />
      </div>
    );
  }
  const stop = handleShortcuts(workbench.stores, workbench.actions);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const hit = document.elementFromPoint;
  const host = (globalThis as any).__command;
  let gate = Promise.withResolvers<void>();
  (globalThis as any).__command = async (request: any) => {
    if (request.op === "builtinCatalog" && request.library === "I/O")
      return {
        tag: "group",
        attributes: { id: "6", label: "I/O" },
        children: [
          {
            tag: "tool",
            attributes: { name: "Button", label: "Button" },
            children: [],
          },
        ],
      };
    if (request.op === "template") await gate.promise;
    return host(request);
  };
  const pointer = async (target: Element, type: string, x: number) => {
    await act(async () => {
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          buttons: type === "pointerup" ? 0 : 1,
          pointerId: 1,
          isPrimary: true,
          clientX: x,
          clientY: 160,
        }),
      );
    });
  };
  try {
    await act(async () =>
      root.render(
        <WorkbenchProvider value={workbench}>
          <Sheet />
        </WorkbenchProvider>,
      ),
    );
    let canvas = container.querySelector<HTMLElement>(".canvas")!;
    const button = () =>
      container.querySelector<HTMLButtonElement>(
        '.palette [aria-label="输出引脚"]',
      )!;
    document.elementFromPoint = (x) => (x > 80 ? canvas : button());
    const begin = async () => {
      await pointer(button(), "pointerdown", 22);
      await pointer(button(), "pointermove", 35);
      await pointer(canvas, "pointermove", 188);
      assert.equal(editor.getState().place?.pinRole, "output");
    };
    await begin();
    await pointer(canvas, "pointerup", 227);
    assert.equal(edits.length, 0);
    // Release a different part before the first native template is ready.
    // The second must use the revision accepted for the first.
    await act(async () => editor.getState().setSearch("input"));
    const input = container.querySelector<HTMLButtonElement>(
      '.palette [aria-label="输入引脚"]',
    )!;
    await pointer(input, "pointerdown", 22);
    await pointer(input, "pointermove", 209);
    await pointer(canvas, "pointerup", 146);
    assert.equal(edits.length, 0);
    await act(async () => gate.resolve());
    assert.deepEqual(bases, [doc.revision, "next-1"]);
    assert.deepEqual(edits, [
      {
        kind: "place",
        name: "Pin",
        library: wiring.id,
        location: { x: 190, y: 120 },
        attributes: { facing: "west", output: "true" },
      },
      {
        kind: "place",
        name: "Pin",
        library: wiring.id,
        location: { x: 110, y: 120 },
        attributes: { facing: "east", output: "false" },
      },
    ]);
    await act(async () => editor.getState().setSearch("output"));
    assert.equal(editor.getState().place, null);
    await begin();
    await pointer(canvas, "pointerup", 20);
    assert.equal(editor.getState().place, null);
    await begin();
    await act(async () => {
      canvas.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
      );
    });
    await pointer(canvas, "pointerup", 320);
    assert.equal(edits.length, 2);
    await begin();
    await act(async () =>
      documents.getState().setDocs([{ ...doc, revision: "remote-edit" }]),
    );
    await pointer(canvas, "pointerup", 370);
    assert.equal(edits.length, 2);
    await act(async () => {
      canvas.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: 354,
          clientY: 191,
        }),
      );
    });
    const command = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((item) => item.textContent?.includes("在此添加元件"));
    assert.ok(command);
    assert.equal(editor.getState().canvasBusy, true);
    await act(async () => command.click());
    const field = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input[aria-label="搜索元件"]',
    )!;
    assert.ok(field && field === document.activeElement);
    assert.equal(editor.getState().canvasBusy, true);
    const query = async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    // Compact files can find the native button before declaring I/O.
    await query("按钮");
    const picker = field.closest('[role="dialog"]')!;
    assert.match(picker.textContent!, /输入.输出/);
    assert.equal(
      picker.querySelectorAll('button[aria-label="按钮"]').length,
      2,
    );
    assert.match(picker.textContent!, /外设/);
    assert.equal(edits.length, 2);
    await query("missing-part");
    assert.match(field.closest('[role="dialog"]')!.textContent!, /找不到/);
    await query("input");
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key: "Enter",
          cancelable: true,
        }),
      );
    });
    assert.equal(editor.getState().search, "output");
    assert.equal(editor.getState().canvasBusy, false);
    assert.equal(edits.length, 3);
    assert.deepEqual(edits[2], {
      kind: "place",
      name: "Pin",
      library: wiring.id,
      location: { x: 310, y: 150 },
      attributes: { facing: "east", output: "false" },
    });
    // Same path as the first pin offered by batch simulation on a new file.
    await act(async () =>
      root.render(
        <WorkbenchProvider value={workbench}>
          <Sheet key="new" />
        </WorkbenchProvider>,
      ),
    );
    canvas = container.querySelector<HTMLElement>(".canvas")!;
    const startPin = (role: "input" | "output") =>
      act(async () =>
        workbench.actions.editor.startPlacing(currentView(workbench.stores), {
          ...wiring.tools.find((t) => t.pinRole === role)!,
          quick: true,
        }),
      );
    const pending = () =>
      canvas.querySelectorAll('[data-placement-state="pending"]').length;
    gate = Promise.withResolvers<void>();
    await startPin("output");
    await pointer(canvas, "pointerdown", 359);
    assert.equal(pending(), 0);
    await pointer(canvas, "pointerup", 404);
    assert.equal(editor.getState().place, null);
    assert.equal(pending(), 1, "pending at " + edits.length);
    assert.equal(edits.length, 3);
    // Rapid click placement from the rail keeps repeat mode and ordering.
    await act(async () => button().click());
    await pointer(canvas, "pointerdown", 467);
    await pointer(canvas, "pointerup", 467);
    await pointer(canvas, "pointerdown", 529);
    await pointer(canvas, "pointerup", 529);
    assert.equal(pending(), 3);
    assert.equal(edits.length, 3);
    await act(async () => gate.resolve());
    assert.equal(pending(), 0);
    assert.deepEqual(singles, [true, true, true, true, false, false]);
    assert.deepEqual(bases.slice(-3), ["next-3", "next-4", "next-5"]);
    assert.deepEqual(
      edits.slice(-3),
      [360, 430, 490].map((x) => ({
        kind: "place",
        name: "Pin",
        library: wiring.id,
        location: { x, y: 120 },
        attributes: { facing: "west", output: "true" },
      })),
    );
    // A stale template must not start an edit on the replacement revision.
    gate = Promise.withResolvers<void>();
    await act(async () => editor.getState().setPlace(null));
    await startPin("input");
    await pointer(canvas, "pointerdown", 579);
    await pointer(canvas, "pointerup", 579);
    assert.equal(pending(), 1, "pending at " + edits.length);
    await act(async () =>
      documents.getState().setDocs([{ ...doc, revision: "foreign" }]),
    );
    await act(async () => gate.resolve());
    assert.equal(pending(), 0);
    assert.equal(edits.length, 6);
    console.log(
      "PASS: cold and rapid clicks queue once per placement and reject stale templates; palette drops use the release point once, respect cancellation and late templates; context search inserts at the menu point",
    );
  } finally {
    stop();
    await act(async () => root.unmount());
    container.remove();
    (globalThis as any).__command = host;
    document.elementFromPoint = hit;
  }
}
