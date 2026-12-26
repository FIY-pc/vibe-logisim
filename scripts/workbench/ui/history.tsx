import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { DocumentHistory } from "../../../apps/workbench/src/history/DocumentHistory";
import { Workbench } from "./workbench";

export async function verifyDocumentHistory() {
  const globals = globalThis as any,
    previous = { command: globals.__command, subscribe: globals.__subscribe };
  const oldDesktop = globals.__desktop,
    oldInvoke = globals.__nativeInvoke;
  const oldClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const copied: string[] = [],
    quotes: any[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (value: string) => copied.push(value) },
  });
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const calls: any[] = [],
    documents: any[] = [];
  const doc: any = {
    id: "history-doc",
    revision: "r-current",
    main: "main",
    name: "history.circ",
    dirty: true,
    path: null,
    circuits: [{ name: "main", components: [], wires: [] }],
  };
  const entry: any = {
    id: "entry-old",
    kind: "edit",
    title: "修改输入标签",
    createdAt: 1234,
    beforeRevision: "r-open",
    revision: "r-old",
    baseline: false,
    saved: true,
  };
  const baseline = {
    ...entry,
    id: "entry-open",
    kind: "open",
    title: "打开工程",
    revision: "r-open",
    beforeRevision: null,
    baseline: true,
    saved: false,
  };
  const listeners = new Set<any>();
  globals.__subscribe = (listener: any) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  globals.__command = async (request: any) => {
    calls.push(request);
    if (request.op === "historyList")
      return {
        entries: [
          {
            ...entry,
            id: "entry-current",
            revision: doc.revision,
            saved: false,
          },
          entry,
          baseline,
        ],
        currentRevision: doc.revision,
        savedRevision: entry.revision,
      };
    throw new Error(`Unexpected history UI request ${request.op}`);
  };
  const settle = async () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  try {
    await act(async () =>
      root.render(
        <Workbench>
          <DocumentHistory
            doc={doc}
            circuit="main"
            visible
            onDocument={(next: any, base?: string) =>
              documents.push({ next, base })
            }
          />
        </Workbench>,
      ),
    );
    await settle();
    assert(node.textContent?.includes("已保存"));
    assert(node.textContent?.includes("打开时"));
    assert(
      !calls.some((call) => call.op === "historyRestore" || call.op === "edit"),
      "Opening immutable history never edits the document",
    );
    const [current, old, baselineRow] =
      node.querySelectorAll<HTMLButtonElement>(".history-entry");
    const copy = async (el: HTMLElement) => {
      const event = new window.KeyboardEvent("keydown", {
        key: "c",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      await act(async () => {
        el.dispatchEvent(event);
      });
      await settle();
      return event.defaultPrevented;
    };
    globals.__desktop = true;
    globals.__nativeInvoke = async (name: string, { data }: any) => {
      assert.equal(name, "copy_reference");
      quotes.push(data);
      return "abcd01234567";
    };
    assert(await copy(old));
    assert.deepEqual(quotes[0], {
      id: doc.id,
      revision: doc.revision,
      entry: entry.id,
      kind: "change",
      label: [
        doc.name,
        entry.title,
        new Date(entry.createdAt).toLocaleString(),
      ].join(" · "),
    });
    assert.match(copied[0], /VL#abcd01234567〕$/);
    await act(async () =>
      node.querySelector<HTMLButtonElement>(".history-copy")!.click(),
    );
    await settle();
    assert.equal(quotes[1].entry, "entry-current");
    const range = document.createRange();
    range.selectNodeContents(current);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    assert.equal(window.getSelection()!.isCollapsed, false);
    assert.equal(await copy(current), false);
    window.getSelection()!.removeAllRanges();
    assert.equal(copied.length, 2);
    globals.__desktop = false;
    assert(await copy(baselineRow));
    assert(copied[2].includes("打开文件") && !copied[2].includes("VL#"));
    assert.equal(documents.length, 0);
    console.log(
      "PASS: copying history by entry, preserving native text and offline labels",
    );
  } finally {
    await act(async () => root.unmount());
    node.remove();
    globals.__desktop = oldDesktop;
    globals.__nativeInvoke = oldInvoke;
    if (oldClipboard)
      Object.defineProperty(navigator, "clipboard", oldClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
    globals.__command = previous.command;
    globals.__subscribe = previous.subscribe;
  }
}
