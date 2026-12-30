import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { PaletteRegion } from "../../../apps/workbench/src/editor/PaletteRegion";
import type { Document, Edit } from "../../../apps/workbench/src/shared/types";

export async function verifyJarLibraries(source: Document) {
  const workbench = createWorkbench();
  const { documents, editor } = workbench.stores;
  const doc = {
    ...source,
    id: "jar-project",
    path: "main.circ",
    libraries: [{ id: "0", descriptor: "#Wiring" }],
  };
  documents.getState().setDocs([doc]);
  documents.getState().setActive(doc.id);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const host = globalThis as any;
  const previous = host.__command;
  const prompt = window.prompt;
  const edits: Edit[] = [];
  const changed = "JAR 文件已改变，请重新选择并确认来源";
  let path = "普通电路.circ";
  const button = (label: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    );
    assert(found, label);
    return found;
  };
  async function click(label: string) {
    await act(async () => button(label).click());
    await act(async () => new Promise((done) => setTimeout(done, 0)));
  }
  const dialog = () => document.querySelector<HTMLElement>(".dialog-frame");
  window.prompt = () => path;
  host.__command = (request: any) => {
    if (request.op !== "jarInfo") return previous(request);
    assert.deepEqual(request, {
      op: "jarInfo",
      id: doc.id,
      revision: doc.revision,
      path,
    });
    return {
      sha256: path === "普通电路.circ" ? null : "expected",
      class:
        path.endsWith(".jar") && path !== "无入口.jar" ? "sample.Old" : null,
    };
  };
  workbench.actions.editor.edit = async (_view, edit) => {
    edits.push(edit);
    if (edit.kind !== "addJarLibrary") return;
    if (edit.path === "已替换.jar") throw new Error(changed);
    if (edit.class !== "sample.Library")
      throw new Error("组件库不可用: jar#demo.jar#sample.Old");
    documents.getState().setDocs([
      {
        ...doc,
        paletteIdentity: "with-library",
        libraries: [
          ...doc.libraries,
          { id: "7", descriptor: "jar#demo.jar#sample.Library" },
        ],
      },
    ]);
  };
  try {
    await act(async () =>
      root.render(
        <WorkbenchProvider value={workbench}>
          <PaletteRegion />
        </WorkbenchProvider>,
      ),
    );
    await click("添加元件库…");
    assert.equal(dialog(), null);
    assert.deepEqual(edits.shift(), { kind: "addCircuitLibrary", path });
    path = "引用库.circ";
    await click("添加元件库…");
    assert.match(dialog()!.textContent!, /引用了 JAR/);
    assert(!dialog()!.querySelector("input"));
    await click("取消");
    assert.equal(edits.length, 0);
    await click("添加元件库…");
    await click("信任并添加");
    assert.deepEqual(edits.shift(), {
      kind: "addCircuitLibrary",
      path,
      sha256: "expected",
    });

    path = "无入口.jar";
    await click("添加元件库…");
    assert.equal(dialog()!.querySelector("input")!.value, "");
    assert(button("信任并添加").disabled);
    await click("取消");
    path = "已替换.jar";
    await click("添加元件库…");
    await click("信任并添加");
    assert.equal(
      dialog()!.querySelector('[role="alert"]')!.textContent,
      changed,
    );
    assert(!dialog()!.querySelector("input"));
    await click("取消");
    assert.equal(edits.shift()?.kind, "addJarLibrary");
    path = "demo.jar";
    await click("添加元件库…");
    assert(!dialog()!.querySelector("input"));
    await click("取消");
    assert.equal(edits.length, 0);
    await click("添加元件库…");
    await click("信任并添加");
    const expected = { kind: "addJarLibrary", path, sha256: "expected" };
    assert.deepEqual(edits.shift(), { ...expected, class: "sample.Old" });
    assert.doesNotMatch(dialog()!.textContent!, /jar#/);
    assert.match(
      dialog()!.querySelector('[role="alert"]')!.textContent!,
      /入口类/,
    );
    const field = dialog()!.querySelector("input")!;
    assert.equal(document.activeElement, field);
    assert.equal(field.value, "sample.Old");
    const type = async (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value",
        )!.set!.call(field, text);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type(" ");
    assert(button("信任并添加").disabled);
    await type(" sample.Library ");
    await click("信任并添加");
    assert.deepEqual(edits.shift(), { ...expected, class: "sample.Library" });
    assert.equal(dialog(), null);

    // The native palette arrives after the edit, even after the dialog has closed.
    const groups = [
      {
        id: "7",
        label: "Sample",
        tools: [{ library: "7", name: "DemoNot", label: "反相器" }],
      },
    ];
    await act(async () => editor.getState().setCatalog(groups));
    const group = container
      .querySelector('.palette [aria-label="反相器"]')!
      .closest("details")!;
    assert(group.open);
    assert(group.textContent?.includes("反相器"));
    await act(async () => new Promise((done) => setTimeout(done, 0)));
    await act(async () => group.querySelector("summary")!.click());
    await act(async () => new Promise((done) => setTimeout(done, 0)));
    await act(async () => editor.getState().setCatalog([...groups]));
    assert(
      !group.open,
      "a refresh must respect a group the user has collapsed",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    window.prompt = prompt;
    host.__command = previous;
  }
}
