import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { resetReview } from "../../../apps/workbench/src/app/router";
import { handleShortcuts } from "../../../apps/workbench/src/app/keyboard";
import { readingOnly } from "../../../apps/workbench/src/workspace/filesStore";
import { useView } from "../../../apps/workbench/src/app/hooks";
import { CircuitWorkspace } from "../../../apps/workbench/src/editor/CircuitWorkspace";
import { usePlacement } from "../../../apps/workbench/src/editor/usePlacement";
import {
  onePage,
  placePage,
} from "../../../apps/workbench/src/editor/circuitPages";
import { standalone } from "../../../apps/workbench/src/editor/circuitPath";
import { FileTitle } from "../../../apps/workbench/src/workspace/FileTitle";
import { FileMenu } from "../../../apps/workbench/src/workspace/FileMenu";
import { openMenu } from "./workbench";
import {
  DocumentWorkspace,
  DocumentPanes,
} from "../../../apps/workbench/src/workspace/DocumentWorkspace";

function Drawing() {
  const { doc, circuit } = useView();
  const placement = usePlacement(doc, circuit, null);
  return doc && circuit ? (
    <main className="editor">
      <div className="canvas-surface">
        <CircuitWorkspace placement={placement} />
      </div>
    </main>
  ) : null;
}

export async function verifyDocumentWorkspace() {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const previous = (globalThis as any).__command;
  const workbench = createWorkbench();
  const { stores, actions } = workbench;
  const doc: any = {
    id: "document-tabs",
    name: "logic.circ",
    main: "main",
    revision: "r1",
    dirty: true,
    canUndo: false,
    canRedo: false,
    circuits: ["main", "ALU"].map((name) => ({
      name,
      components: [],
      wires: [],
      attributes: {},
    })),
  };
  const material = { name: "notes.md", path: "notes.md", text: "notes" };
  const second = {
    name: "reference.txt",
    path: "reference.txt",
    text: "reference",
  };
  stores.documents.getState().setDocs([doc]);
  stores.documents.getState().setActive(doc.id);
  stores.editor.getState().setCircuitName("ALU");
  let historyCalls = 0;
  const history = actions.editor.history;
  actions.editor.history = (...args) => {
    historyCalls++;
    return history(...args);
  };
  const stopReview = resetReview(stores);
  const stop = handleShortcuts(stores, actions);
  const click = async (label: string) => {
    const button = node.querySelector<HTMLButtonElement>(
      `[aria-label="${label}"]`,
    );
    assert(button, label);
    await act(async () => button.click());
  };
  const tab = (name: string) => {
    const result = [
      ...node.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ].find((item) => item.title === name);
    assert(result, name);
    return result;
  };
  const choose = async (name: string) => {
    await act(async () => {
      tab(name).focus();
      tab(name).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
  };
  const panels = () => [
    ...node.querySelectorAll<HTMLElement>('[role="tabpanel"]'),
  ];
  try {
    await act(async () =>
      root.render(
        <WorkbenchProvider value={workbench}>
          <DocumentWorkspace>
            <FileTitle />
            <FileMenu />
            <DocumentPanes>
              <Drawing />
            </DocumentPanes>
          </DocumentWorkspace>
        </WorkbenchProvider>,
      ),
    );
    await act(async () => {
      stores.shell.getState().setRight("changes");
      stores.shell.getState().setSide("review", true);
      stores.files.getState().setPreview(material);
    });
    assert.equal(readingOnly(stores.files.getState()), true);
    assert.equal(stores.shell.getState().visible.review, false);
    assert.equal(
      node.querySelector(
        '.document-tabs [aria-selected="true"] .document-tab-name',
      )?.textContent,
      "notes.md",
    );
    await openMenu("文件", node);
    const items = () =>
      [...document.querySelectorAll('[role="menuitem"]')].map(
        (item) => item.textContent,
      );
    assert(!items().some((text) => text?.includes("编辑源文件")));
    assert(items().some((text) => text?.includes("关闭「notes.md」")));
    const back = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((item) => item.textContent?.includes("返回电路"));
    assert(back);
    await act(async () => back.click());
    assert.equal(
      node.querySelector(
        '.document-tabs [aria-selected="true"] .document-tab-name',
      )?.textContent,
      "ALU",
      "the current document is represented by its active sheet",
    );
    await choose("notes.md");
    assert.equal(tab("notes.md").getAttribute("aria-selected"), "true");
    assert.equal(panels().filter((item) => !item.hidden).length, 1);
    const reader = node.querySelector(".document-reader");
    assert(reader);
    await choose("logic.circ");
    assert.equal(
      stores.editor.getState().circuitName,
      "ALU",
      "returning to a file retains its selected subcircuit",
    );
    assert.equal(
      node.querySelector(".document-reader"),
      reader,
      "switching to the circuit keeps the reader mounted",
    );
    await choose("notes.md");
    const otherDoc = { ...doc, id: "other-document", name: "other.circ" };
    const names = () =>
      [...node.querySelectorAll(".document-tab-name")].map(
        (tab) => tab.textContent,
      );
    await act(async () => stores.documents.getState().setDocs([doc, otherDoc]));
    assert.deepEqual(names(), ["ALU", "other.circ", "notes.md"]);
    await choose("other.circ");
    assert.deepEqual(names(), ["logic.circ", "main", "notes.md"]);
    assert(
      document.activeElement === tab("other.circ"),
      "keyboard focus follows the file's selected sheet",
    );
    await choose("logic.circ");
    assert.deepEqual(names(), ["ALU", "other.circ", "notes.md"]);
    await choose("notes.md");
    await act(async () => stores.documents.getState().setActive(otherDoc.id));
    await act(async () => {
      const quote = [
        ...node.querySelectorAll<HTMLButtonElement>("button"),
      ].find((button) => button.textContent?.trim() === "引用文件");
      assert(quote);
      quote.click();
    });
    assert.equal(
      stores.conversation.getState().quotations[0]?.documentId,
      otherDoc.id,
      "a retained reader sends its quotation to the newly active document",
    );
    await act(async () => {
      [...node.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "引用文件")!
        .click();
    });
    const conversation = stores.conversation.getState();
    assert.equal(
      conversation.quotations.length,
      2,
      "Two quotations survive a pending bind",
    );
    conversation.takeQuotation(conversation.quotations[0].id);
    assert.equal(
      stores.conversation.getState().quotations[0],
      conversation.quotations[1],
    );
    conversation.pruneQuotations("another-folder", [otherDoc.id]);
    assert.equal(stores.conversation.getState().quotations.length, 0);
    await act(async () => {
      stores.documents.getState().setActive(doc.id);
      stores.documents.getState().setDocs([doc]);
    });
    await click("并排查看电路与资料");
    assert.equal(readingOnly(stores.files.getState()), false);
    assert.equal(panels().filter((item) => !item.hidden).length, 2);
    await act(async () => {
      stores.shell.getState().setSide("rail", false);
      window.dispatchEvent(new Event("resize"));
    });
    assert.equal(stores.files.getState().readerMode, "split");
    await click("单栏查看");
    assert.equal(panels().filter((item) => !item.hidden).length, 1);
    const keyboard = async (key: string) =>
      act(async () =>
        tab("notes.md").dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
    await keyboard("z");
    assert.equal(
      historyCalls,
      0,
      "material commands do not act on the hidden circuit",
    );
    await keyboard("w");
    assert.equal(stores.files.getState().preview, null);
    assert.equal(
      stores.documents.getState().docs.length,
      1,
      "closing material does not close the circuit",
    );
    await act(async () => {
      stores.files.getState().setPreview(material);
      stores.files.getState().setPreview(second);
      stores.files.getState().setReaderMode("split");
    });
    await click("关闭文档 reference.txt");
    assert.equal(stores.files.getState().preview?.name, "notes.md");
    await click("关闭文档 logic.circ");
    assert.equal(
      stores.notices.getState().decision?.title,
      "关闭 logic.circ？",
      "dirty circuit close keeps the existing save decision",
    );
    assert.equal(stores.documents.getState().docs.length, 1);
    await act(async () => stores.notices.getState().setDecision(null));
    await click("关闭文档 notes.md");
    assert.equal(stores.files.getState().readerMode, "single");
    assert.equal(node.querySelectorAll(".document-tab").length, 1);
    assert.equal(node.querySelector(".file-title [role=tab]"), null);
    const paired = placePage(onePage("ALU"), standalone("main"), {
      side: "right",
    });
    await act(async () => {
      stores.editor.getState().setPages({ ...paired, focus: "left" });
      stores.shell.getState().setRight("changes");
      stores.shell.getState().setSide("review", true);
      stores.files.getState().setPreview(material);
    });
    assert.equal(stores.files.getState().readerMode, "pane");
    assert.equal(
      stores.shell.getState().visible.review,
      true,
      "the visible drawing keeps its inspector",
    );
    assert.equal(
      stores.editor.getState().circuitName,
      "main",
      "commands target the uncovered drawing",
    );
    assert.equal(node.querySelectorAll(".canvas").length, 1);
    assert(
      node.querySelector('.circuit-pane[data-side="left"] .document-reader'),
    );
    const rightCanvas = node.querySelector(
      '.circuit-pane[data-side="right"] .canvas',
    );
    assert(rightCanvas);
    await act(async () =>
      rightCanvas.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      ),
    );
    assert.equal(stores.files.getState().editorFocus, "circuit");
    assert.equal(stores.files.getState().readerMode, "pane");
    await choose("logic.circ");
    assert.equal(stores.editor.getState().circuitName, "ALU");
    assert.equal(stores.files.getState().readerMode, "single");
    assert.equal(node.querySelectorAll(".canvas").length, 2);
    assert(
      node.querySelector('.circuit-pane[data-side="right"] .canvas') ===
        rightCanvas,
    );
    await click("关闭文档 notes.md");
    await act(async () => stores.editor.getState().setPages(onePage("ALU")));
    // A tab follows its original material, including when it is hidden.
    const movedPath = "renamed.txt";
    let content = "first";
    let replaced = false;
    const opened = {
      name: "notes.txt",
      path: "notes.txt",
      fileId: "notes",
      folderId: "folder",
      revision: content,
      pathVersion: 2,
      text: content,
    };
    const button = (text: string) =>
      [...node.querySelectorAll<HTMLButtonElement>("button")].find(
        (item) => item.textContent?.trim() === text,
      )!;
    (globalThis as any).__command = async (request: any) => {
      assert.equal(request.op, "folderResolve");
      if (replaced) throw Error("文件身份已改变");
      return {
        path: movedPath,
        folderId: "folder",
        fileId: "notes",
        pathVersion: 3,
        revision: content,
        ...(request.read === "content" ? { text: content } : {}),
      };
    };
    await act(async () => {
      stores.files
        .getState()
        .setFolder({ id: "folder", path: "/docs", name: "docs" });
      stores.files.getState().setPreview(opened);
      stores.files.getState().showCircuit();
      await actions.workspace.checkReaders();
    });
    assert.equal(stores.files.getState().editorFocus, "circuit");
    assert.equal(stores.files.getState().readers[0].name, "renamed.txt");
    await choose("renamed.txt");
    await act(async () => button("引用文件").click());
    const quotation = stores.conversation.getState().quotations.at(-1)!;
    assert.equal((quotation.references?.[0] as any)?.path, "renamed.txt");
    assert.equal((quotation.references?.[0] as any)?.pathVersion, 3);
    await act(async () =>
      stores.conversation.getState().takeQuotation(quotation.id),
    );
    content = "second";
    await act(async () => button("引用文件").click());
    assert.equal(stores.conversation.getState().quotations.length, 0);
    assert.equal(button("引用文件").disabled, true);
    assert.equal(node.querySelector(".material-text")?.textContent, "first");
    await act(async () => button("载入新版").click());
    assert.equal(node.querySelector(".material-text")?.textContent, "second");
    replaced = true;
    await act(async () => actions.workspace.checkReaders());
    assert.match(
      node.querySelector(".reader-source-warning")!.textContent!,
      /身份已改变/,
    );
    assert.equal(button("引用文件").disabled, true);
    assert.equal(node.querySelector(".material-text")?.textContent, "second");
    replaced = false;
    await act(async () => button("重新检查").click());
    assert.equal(button("引用文件").disabled, false);
    let finish!: (value: unknown) => void;
    (globalThis as any).__command = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const checking = actions.workspace.checkReaders();
    await click("关闭文档 renamed.txt");
    await act(async () => {
      finish({ ...opened, path: "late.txt" });
      await checking;
      stores.files.getState().setFolder(null);
    });
    assert.equal(stores.files.getState().readers.length, 0);
    await act(async () => {
      stores.files.getState().setPreview(material);
      stores.files.getState().setReaderMode("split");
      stores.files.getState().showCircuit();
    });
    await act(async () => {
      stores.shell.setState({
        visible: { rail: true, review: true },
        narrow: true,
        right: "changes",
        drawer: "review",
      });
      stores.documents.getState().setDocs([]);
    });
    assert.equal(readingOnly(stores.files.getState()), true);
    assert.equal(tab("notes.md").getAttribute("aria-selected"), "true");
    assert.equal(node.querySelectorAll(".document-tabs").length, 1);
    assert.equal(stores.shell.getState().drawer, null);
    assert.equal(
      stores.shell.getState().visible.review,
      false,
      "Closing the last circuit on a narrow screen does not reveal chat after widening",
    );
    console.log(
      "PASS: peer document tabs retain the current subcircuit and reader; explicit split and close respect document state",
    );
  } finally {
    (globalThis as any).__command = previous;
    stopReview();
    stop();
    await act(async () => root.unmount());
    node.remove();
  }
}
