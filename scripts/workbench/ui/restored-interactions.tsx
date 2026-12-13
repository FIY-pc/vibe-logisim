import assert from "node:assert/strict";
import { act, useState } from "react";
import { createRoot } from "./themed-root";
import { Chat } from "../../../apps/workbench/src/conversation/Chat";
import { Canvas } from "../../../apps/workbench/src/editor/Canvas";
import {
  WorkspaceRail,
  WorkspacePanels,
  useWorkspaceLayout,
} from "../../../apps/workbench/src/shell/WorkspaceLayout";
import { Workbench } from "./workbench";

export async function verifyRestoredInteractions() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const oldCommand = (globalThis as any).__command;
  const oldSubscribe = (globalThis as any).__subscribe;
  const oldClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const callbacks = new Set<(event: any) => void>();
  let copied = "",
    sequence = 0;
  const calls: any[] = [],
    errors: unknown[] = [];
  const component = {
    id: "pin",
    name: "Pin",
    library: "0",
    location: { x: 100, y: 100 },
    attributes: {},
  };
  const circuit = {
    name: "main",
    components: [component],
    wires: [],
    attributes: {},
  };
  const doc: any = {
    id: "restored",
    revision: "r1",
    name: "restored.circ",
    main: "main",
    path: null,
    dirty: false,
    canUndo: false,
    canRedo: false,
    circuits: [circuit],
  };
  const messages = [
    {
      id: "text",
      type: "assistant",
      text: "Example\n\n```js\nconst value = 1;\n```",
    },
  ];
  const conversations = [
    {
      id: "conversation",
      title: "当前对话",
      preview: "电路讨论",
      archived: false,
    },
    { id: "another", title: "另一会话", preview: "门电路", archived: false },
    { id: "archived", title: "旧对话", preview: "保留的内容", archived: true },
  ];
  (globalThis as any).__subscribe = (callback: any) => {
    callbacks.add(callback);
    return () => callbacks.delete(callback);
  };
  (globalThis as any).__command = async (request: any) => {
    calls.push(request);
    if (request.op === "agent") {
      if (request.method === "conversations") return { conversations };
      // History loading and the virtual list can outlive a single UI tick.
      if (request.method === "history")
        await new Promise((resolve) => setTimeout(resolve, 100));
      return {
        eventCursor: sequence,
        runtime: "builtin",
        status: "idle",
        available: true,
        busy: false,
        messages,
        model: "fixture",
        effort: "none",
        services: [{ id: "fixture" }],
        conversationId: "conversation",
      };
    }
    if (request.op === "observe" || request.op === "connections")
      return {
        focus: {
          components: [
            {
              componentId: "pin",
              factoryName: "Pin",
              location: component.location,
              bounds: { x: 90, y: 90, width: 20, height: 20 },
              ends: [],
            },
          ],
        },
      };
    if (request.op === "movePreview")
      return {
        removed: [],
        added: [
          {
            from: { x: request.delta.x, y: 20 },
            to: { x: request.delta.x + 30, y: 20 },
          },
        ],
        unconnected: [],
      };
    return null;
  };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied = text;
      },
    },
  });
  const render = async (element: React.ReactNode) =>
    act(async () => {
      root.render(element);
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  const click = async (selector: string) => {
    let button = container.querySelector<HTMLElement>(selector);
    for (let i = 0; !button && i < 100; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      button = container.querySelector<HTMLElement>(selector);
    }
    assert(button, `Timed out waiting for ${selector}`);
    await act(async () => button.click());
  };
  const input = async (selector: string, value: string) => {
    // Popovers mount on <body>, outside the rendered container.
    const element =
      container.querySelector<HTMLInputElement>(selector) ??
      document.querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const emit = async (event: any) =>
    act(async () => {
      for (const callback of callbacks)
        callback({ topic: "agent", data: { sequence: ++sequence, event } });
    });
  try {
    await render(
      <Workbench>
        <Chat
          visible
          doc={doc}
          circuit="main"
          folder={{ id: doc.id, path: "/fixture", name: "fixture" }}
          selection={[]}
          quotation={null}
          onQuoted={() => {}}
          onFilesChanged={async () => {}}
          onError={(error) => errors.push(error)}
        />
      </Workbench>,
    );
    await click('[aria-label="复制代码"]');
    assert.equal(copied, "const value = 1;");
    await click('[aria-label="复制消息"]');
    assert.equal(copied, messages[0].text);
    await emit({
      id: "tool",
      type: "activity",
      label: "检查输出",
      status: "completed",
      resultStatus: "failed",
      toolOutput: {
        type: "command",
        target: "fixture-command",
        text: "expected 1, observed 0",
        exitCode: 3,
        truncated: true,
      },
    });
    await emit({
      id: "tool",
      type: "activity",
      label: "检查输出",
      status: "completed",
    });
    await emit({
      id: "unknown",
      type: "activity",
      label: "检查未知",
      status: "completed",
      resultStatus: "unknown",
      detail: "没有观测值",
    });
    // The finished steps fold into one summary line; each opens to its output.
    assert.equal(container.querySelectorAll(".turn-summary").length, 1);
    await click(".turn-summary");
    await click('.turn-tool[data-state="failed"] > summary');
    assert.equal(
      container.querySelector('.turn-tool[data-state="failed"] summary small')
        ?.textContent,
      "失败",
    );
    assert.match(
      container.querySelector(
        '.turn-tool[data-state="failed"] .turn-tool-detail',
      )!.textContent!,
      /expected 1, observed 0.*退出码 3.*仅显示部分输出/,
    );
    await click('.turn-tool[data-state="unknown"] > summary');
    assert.equal(
      container.querySelector('.turn-tool[data-state="unknown"] summary small')
        ?.textContent,
      "结果未知",
    );
    assert.match(
      container.querySelector(
        '.turn-tool[data-state="unknown"] .turn-tool-detail',
      )!.textContent!,
      /没有观测值/,
    );
    await click(".conversation-picker");
    assert.equal(
      document.activeElement?.getAttribute("aria-label"),
      "查找会话",
      "Opening the conversation list puts the cursor in its search field",
    );
    await input('[aria-label="查找会话"]', "门电路");
    const options = () =>
      document.querySelectorAll('.conversation-list [role="option"]');
    assert.equal(options().length, 1);
    assert.match(options()[0].textContent!, /另一会话/);
    await input('[aria-label="查找会话"]', "");
    await act(async () =>
      document
        .querySelector<HTMLElement>('.conversation-archive [role="checkbox"]')!
        .click(),
    );
    assert.match(
      document.querySelector(".conversation-list")!.textContent!,
      /旧对话恢复/,
    );
    // Scroll anchoring requires actual layout; verify-conversation-browser covers
    // streaming both at the bottom and while reading virtualized history.
    assert(
      container.querySelector(
        ".conversation-messages [data-virtuoso-scroller]",
      ) ||
        container.querySelector(
          ".conversation-messages[data-virtuoso-scroller]",
        ),
    );
    console.log(
      "PASS: tool result/output survives terminal events; conversation/code copy, history search remain usable",
    );

    function LayoutHarness() {
      const layout = useWorkspaceLayout();
      const [tab, setTab] = useState<"files" | "components" | "circuits">(
        "circuits",
      );
      return (
        <>
          <button
            aria-label="项目开关"
            onClick={() => layout.setShowExplorer((old) => !old)}
          />
          <button
            aria-label="对话开关"
            onClick={() => layout.setShowRight((old) => !old)}
          />
          <WorkspacePanels
            layout={layout}
            rail={
              <WorkspaceRail
                layout={layout}
                hasCircuit
                hasInspector
                pageCount={1}
                resourceTab={tab}
                onResourceTab={setTab}
                files={<div>资料内容</div>}
                palette={<div>元件内容</div>}
                navigation={<div>当前图</div>}
                inspector={
                  <div>
                    属性内容
                    <input aria-label="编辑属性" />
                  </div>
                }
                navigatorActions={null}
                inspectorActions={null}
              />
            }
            review={
              <aside
                className="right-panel"
                style={{
                  display: layout.showRight ? undefined : "none",
                }}
              >
                持续对话
              </aside>
            }
          >
            <main>电路工作区</main>
          </WorkspacePanels>
        </>
      );
    }
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1600,
    });
    await render(
      <Workbench>
        <LayoutHarness />
      </Workbench>,
    );
    assert.match(
      container.querySelector(".rail-inspector")!.textContent!,
      /属性内容/,
    );
    assert.match(
      container.querySelector(".right-panel")!.textContent!,
      /持续对话/,
    );
    const separator = container.querySelector<HTMLElement>(
      '[aria-label="调整项目栏宽度"]',
    )!;
    assert.equal(separator.getAttribute("role"), "separator");
    assert.equal(separator.getAttribute("tabindex"), "0");
    // Resize geometry and the library's native keyboard listeners need a real
    // browser; jsdom checks the shell's business state and focusable controls.
    const field = container.querySelector<HTMLInputElement>(
      '[aria-label="编辑属性"]',
    )!;
    field.value = "未提交";
    const toggle = container.querySelector<HTMLElement>(
      ".rail-inspector .section-toggle",
    )!;
    toggle.focus();
    await click(".rail-inspector .section-toggle");
    assert(
      container.querySelector<HTMLElement>(
        ".rail-inspector .rail-section-content",
      )!.hidden,
    );
    await click(".rail-inspector .section-toggle");
    assert(
      !container.querySelector<HTMLElement>(
        ".rail-inspector .rail-section-content",
      )!.hidden,
    );
    assert.equal(
      container.querySelector<HTMLInputElement>('[aria-label="编辑属性"]')
        ?.value,
      "未提交",
    );
    assert.equal(document.activeElement, toggle);
    const tabs = container.querySelectorAll<HTMLElement>(
      '.resource-tabs [role="tab"]',
    );
    await act(async () => {
      tabs[0].focus();
      tabs[0].dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      // Radix moves roving focus in the next task.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");
    assert(
      !container.querySelector<HTMLElement>(
        '.resource-pane[data-state="active"]',
      )!.hidden,
    );
    assert.equal(document.activeElement, tabs[1]);
    await click('[aria-label="分栏显示电路列表"]');
    assert.equal(container.querySelectorAll(".resource-tabs button").length, 2);
    assert.match(
      container.querySelector(".rail-navigation")!.textContent!,
      /当前图/,
    );
    await click('[aria-label="分栏显示电路列表"]');
    assert.equal(container.querySelectorAll(".resource-tabs button").length, 3);
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 720,
    });
    await act(async () => window.dispatchEvent(new Event("resize")));
    await click('[aria-label="项目开关"]');
    assert.notEqual(
      container.querySelector<HTMLElement>(".workspace-rail")!.style.display,
      "none",
    );
    assert.equal(
      container.querySelector<HTMLElement>(".right-panel")!.style.display,
      "none",
    );
    await click('[aria-label="对话开关"]');
    assert.equal(
      container.querySelector<HTMLElement>(".workspace-rail")!.style.display,
      "none",
    );
    assert.notEqual(
      container.querySelector<HTMLElement>(".right-panel")!.style.display,
      "none",
    );
    console.log(
      "PASS: simultaneous inspector/chat, focusable separators, resource tabs, collapse and exclusive narrow drawers retain their work areas",
    );

    const noPlacement = {
      tool: null,
      template: null,
      attributes: {},
      loading: false,
      error: "",
      repeat: true,
      setRepeat: () => {},
      change: () => {},
      rotate: () => {},
    };
    const edits: any[] = [];
    function DragHarness() {
      const [selection, setSelection] = useState<string[]>([]);
      return (
        <Canvas
          doc={doc}
          circuit={circuit}
          tool="select"
          selection={selection}
          setSelection={setSelection}
          place={null}
          placement={noPlacement}
          onPlace={async () => doc}
          onCancelPlace={() => {}}
          edit={async (edit) => {
            edits.push(edit);
          }}
          run={null}
          live={null}
          pending={[]}
          pressed={null}
          onPoke={() => {}}
          onPress={() => {}}
          onRelease={() => {}}
          onError={(error) => errors.push(error)}
          fitToken={0}
          onOpenMemory={() => {}}
          onEnterCircuit={() => {}}
        />
      );
    }
    await render(<DragHarness />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 110));
    });
    const canvas = container.querySelector(".canvas")!;
    const [x, y, width] = container
      .querySelector("svg[viewBox]")!
      .getAttribute("viewBox")!
      .split(" ")
      .map(Number);
    const px = ((100 - x) * 600) / width,
      py = ((100 - y) * 600) / width;
    const pointer = async (type: string, dx: number) =>
      act(async () =>
        canvas.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            button: 0,
            clientX: px + dx,
            clientY: py,
          }),
        ),
      );
    const selected = () =>
      Number(
        container
          .querySelector('rect[fill="var(--selection-fill)"]')!
          .getAttribute("x"),
      );
    await pointer("pointerdown", 0);
    const before = selected();
    await pointer("pointermove", 30);
    assert(
      selected() > before,
      "The dragged selection follows the pointer before the host answers",
    );
    await pointer("pointermove", 70);
    assert.equal(edits.length, 0);
    await pointer("pointerup", 70);
    assert.equal(edits.length, 1, "Releasing a drag is one move");
    assert.equal(edits[0].kind, "move");
    assert(edits[0].delta.x > 0 && edits[0].delta.y === 0);
    assert.deepEqual(errors, []);
    console.log(
      "PASS: the selection and latest-only connected routing follow drag; geometry planning cannot write before pointer release",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    (globalThis as any).__command = oldCommand;
    (globalThis as any).__subscribe = oldSubscribe;
    if (oldClipboard)
      Object.defineProperty(navigator, "clipboard", oldClipboard);
    else delete (navigator as any).clipboard;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1024,
    });
    localStorage.removeItem("vibe.workspace.layout");
  }
}
