import { verifyScreenLayout } from "./screen";
import { verifyMouseEditor } from "./mouse";
import { verifySimulationOrder } from "./simulation-order";
import { verifyExternal } from "./external";
import { verifyOpenFiles } from "./open-files";
import { verifyWelcome } from "./welcome";
import { verifyUpdates } from "./updates";
import { verifyDocumentWorkspace } from "./document-workspace";
import { verifyFilePreview } from "./file-preview";
import { verifyInstanceNavigation } from "./instance-navigation";
import { verifyPeripheralRecovery } from "./peripherals";
import { verifyMemory } from "./memory";
import { verifyPinPresets } from "./pin-presets";
import { verifyJarLibraries } from "./jar-libraries";
import { verifySearchControls } from "./search-controls";
import { verifyMenusUI } from "./menus";
import { verifyEditorRequestLifetimes } from "./editor-request-lifetimes";
import { verifyLogicDialog } from "./logic";
import { verifyDocumentLoadError } from "./document-load-error";
import { verifyCanvasTiming } from "./canvas-timing";
import { verifyCanvasReference } from "./canvas-reference";
import { verifyLocations } from "./locations";
import { verifyCanvasPaths } from "./canvas-paths";
import { createSettingsStore } from "../../../apps/workbench/src/shared/settings";
import { verifyStraightWires } from "./straight-wires";
import { verifyAISettings } from "./ai-settings";
import { verifyConversationSummaries } from "./conversation-summaries";
import { verifyConversationTurns } from "./conversation-turns";
import { verifyContextUsage } from "./context-usage";
import { verifyProjectInfoUI } from "./project-info";
import { verifyDialogFoundation } from "./dialog-foundation";
import { verifyDialogControls } from "./dialog-controls";
import { verifyDocumentHistory } from "./history";
import { verifyReferenceLinks } from "./reference-links";
import { verifyReferencesUI } from "./references";
import { verifyChatAttachments } from "./chat-attachments";
import { verifyCloseFolder } from "./close-folder";
import { verifyFilesUI } from "./files";
import { verifyFileClipboard } from "./file-clipboard";
import { verifyRestoredInteractions } from "./restored-interactions";
import assert from "node:assert/strict";
import { act, useEffect, useRef, useState } from "react";
import { createRoot } from "./themed-root";
import { Chat } from "../../../apps/workbench/src/conversation/Chat";
import { App } from "../../../apps/workbench/src/App";
import { pastedWires } from "../../../apps/workbench/src/editor/geometry";
import { Canvas } from "../../../apps/workbench/src/editor/Canvas";
import { recordWidthErrors } from "../../../apps/workbench/src/editor/symbols";
import { ProviderSettings } from "../../../apps/workbench/src/conversation/ProviderSettings";
import { ShortcutSettings } from "../../../apps/workbench/src/shell/ShortcutSettings";
import {
  bindingProblem,
  defaultBindings,
  eventBinding,
  loadBindings,
} from "../../../apps/workbench/src/shared/shortcuts";
let observedFocus: any = null;
let templateHandler: ((request: any) => any) | null = null;
import { usePlacement } from "../../../apps/workbench/src/editor/usePlacement";
import { PlacementInspector } from "../../../apps/workbench/src/editor/PlacementInspector";
import {
  clickMenuItem,
  menuItem,
  openMenu,
  pickOption,
  Workbench,
} from "./workbench";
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
const calls: any[] = [];
const subscribers = new Set<any>();
let sequence = 0,
  runtimeDoc = "A",
  askGate: any = null;
const defer = () => {
  let resolve: any;
  const promise = new Promise((r) => (resolve = r));
  return { resolve, promise };
};
const circuit = (name: string) => ({
  name,
  components: [],
  wires: [],
  attributes: {},
});
const doc = (id: string) => ({
  id,
  name: id + ".circ",
  revision: "r1",
  main: id === "B" ? "B-main" : "main",
  path: null,
  dirty: false,
  canUndo: false,
  canRedo: false,
  libraries: [],
  circuits:
    id === "B"
      ? [circuit("B-main"), circuit("ancestor")]
      : [circuit("main"), circuit("ancestor")],
});
/** What an edit of `d` from revision `base` reports: its fields, every
 * circuit name, and no changed circuit. */
const change = (d: any, base: string) => ({
  ...d,
  base,
  order: d.circuits.map((c: any) => c.name),
  circuits: [],
});
const state = () => ({
  eventCursor: sequence,
  runtime: "builtin",
  status: "idle",
  available: true,
  busy: false,
  messages: [],
  model: "fixture",
  effort: "none",
  services: [{ id: "service" }],
  customProvider: null,
  conversationId: "chat-" + runtimeDoc,
});
(globalThis as any).__subscribe = (fn: any) => {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
};
(globalThis as any).__command = async (request: any) => {
  if (request.op === "folderRecent") return [];
  if (request.op === "setAutoSave") return request.mode;
  calls.push(request);
  if (request.op === "agent") {
    if (request.method === "bind") runtimeDoc = request.args.documentId;
    if (request.method === "ask" && askGate) await askGate.promise;
    if (request.method === "conversations")
      return {
        conversations: [
          { id: "chat-" + runtimeDoc, title: runtimeDoc, archived: false },
        ],
      };
    return state();
  }
  if (
    ["feedbackStatus", "feedbackCheck", "feedbackPreference"].includes(
      request.op,
    )
  )
    return {
      enabled: false,
      forcedOff: false,
      current: "0.6.0-dev",
      development: true,
      latest: "0.5.0",
      url: null,
      lastCheckedAt: null,
      newer: false,
      available: false,
      error: null,
    };
  if (request.op === "diagnostics")
    return {
      schema: 1,
      appVersion: "0.6.0-dev",
      platform: "fixture",
      architecture: "fixture",
      nativeRuntimeAvailable: true,
      simulationActive: false,
      recoveryIssue: false,
    };
  if (request.op === "status")
    return {
      documents: [doc("A"), doc("B")],
      active: "A",
      folder: null,
      recoveryError: null,
    };
  if (request.op === "sourceStatus") return { state: "unchanged" };
  if (request.op === "read") return doc(request.id);
  if (request.op === "catalog") return { children: [] };
  if (request.op === "observe" || request.op === "connections")
    return { focus: observedFocus || { components: [] } };
  if (request.op === "template" && templateHandler)
    return templateHandler(request);
  if (request.op === "template")
    return {
      attributes: { facingAttribute: "facing" },
      children: [
        {
          tag: "attribute",
          attributes: {
            name: "facing",
            value: request.attributes?.facing || "east",
          },
        },
      ],
    };
  return null;
};
const emit = (event: any) => {
  for (const fn of subscribers) fn(event);
};
const agent = (event: any) =>
  emit({ topic: "agent", data: { sequence: ++sequence, event } });
/** A document change the host broadcast, as `router.ts` applies it. */
const hostChange = (change: any) => emit({ topic: "change", data: change });
let root = createRoot(document.getElementById("root")!);
const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};
const render = async (node: any) => {
  await act(async () => root.render(node));
  await settle();
};
const click = async (el: Element | null) => {
  assert.ok(el);
  await act(async () =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await settle();
};
const input = async (value: string) => {
  const el = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="消息"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const errors: any[] = [];
const chat = (d: any, visible = true, opened = true, folderOnly = false) => (
  <Workbench>
    <Chat
      visible={visible}
      doc={folderOnly ? null : d}
      circuit={folderOnly ? null : d.main}
      folder={
        opened ? { id: d.id, path: `/fixture/${d.id}`, name: d.id } : null
      }
      selection={[]}
      quotation={null}
      onQuoted={() => {}}
      onFilesChanged={async () => {}}
      onError={(e: any) => errors.push(e)}
    />
  </Workbench>
);
await render(chat(doc("A")));
assert.equal(
  document.querySelector<HTMLTextAreaElement>("textarea")!.disabled,
  false,
);
await input("submitted");
const beforeComposition = calls.filter((call) => call.method === "ask").length;
await act(async () => {
  const editor =
    document.querySelector<HTMLTextAreaElement>('[aria-label="消息"]')!;
  editor.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
    }),
  );
  editor.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
    }),
  );
});
assert.equal(
  calls.filter((call) => call.method === "ask").length,
  beforeComposition,
  "IME confirmation and Shift+Enter keep the draft without sending",
);
askGate = defer();
await click(document.querySelector('[aria-label="发送"]'));
await input("new draft while waiting");
await act(async () => {
  askGate.resolve();
  await askGate.promise;
});
askGate = null;
await settle();
assert.equal(
  document.querySelector<HTMLTextAreaElement>("textarea")!.value,
  "new draft while waiting",
);
assert.equal(
  localStorage.getItem("vibe.draft:A:chat-A"),
  "new draft while waiting",
);
console.log(
  "PASS: delayed send acknowledgement preserves subsequently typed draft",
);
localStorage.setItem("vibe.draft:B:chat-B", "B own draft");
await input("A to submit");
askGate = defer();
await click(document.querySelector('[aria-label="发送"]'));
await render(chat(doc("B")));
assert.equal(
  document.querySelector<HTMLTextAreaElement>("textarea")!.disabled,
  true,
);
await act(async () => {
  askGate.resolve();
  await askGate.promise;
});
askGate = null;
await settle();
await settle();
assert.equal(
  document.querySelector<HTMLTextAreaElement>("textarea")!.value,
  "B own draft",
);
assert.equal(
  document.querySelector<HTMLTextAreaElement>("textarea")!.disabled,
  false,
);
console.log(
  "PASS: document switch waits for binding, restores only matching conversation draft",
);
await render(chat(doc("B"), true, false));
assert(document.querySelector('[aria-label="消息编辑器"]'));
assert.equal(document.querySelector(".chat-empty h3")?.textContent, "B-main");
assert.equal(
  document.querySelector<HTMLTextAreaElement>("textarea")!.disabled,
  false,
);
assert.equal(
  document.querySelector<HTMLTextAreaElement>("textarea")!.value,
  "",
);
await input("standalone draft");
assert.equal(
  localStorage.getItem("vibe.draft:document:B:chat-B"),
  "standalone draft",
);
assert.equal(localStorage.getItem("vibe.draft:B:chat-B"), "B own draft");
await render(chat(doc("B")));
assert.equal(
  document.querySelector<HTMLTextAreaElement>("textarea")!.value,
  "B own draft",
);
const folderBinds = () =>
  calls.filter(
    (request) => request.method === "bind" && !request.args.documentId,
  ).length;
const beforeFolder = folderBinds();
await render(chat(doc("B"), true, true, true));
assert.equal(folderBinds(), beforeFolder + 1);
await input("folder-only draft");
await render(chat(doc("B"), false, false, true));
await render(chat(doc("B"), false, true, true));
assert.equal(
  folderBinds(),
  beforeFolder + 1,
  "Reopening a project does not wake a hidden chat",
);
await render(chat(doc("B"), true, true, true));
assert.equal(
  folderBinds(),
  beforeFolder + 2,
  "The same project is bound again on its next visit",
);
assert.equal(
  document.querySelector<HTMLTextAreaElement>("textarea")!.value,
  "folder-only draft",
);
await act(async () => root.unmount());
root = createRoot(document.getElementById("root")!);
subscribers.clear();
runtimeDoc = "A";
const agentCalls = () => calls.filter((call) => call.op === "agent");
const beforeManual = agentCalls().length;
// Public builds never resume a previously signed-in classroom or remove its data.
const savedClassroom = "vibe.classroom.session";
localStorage.setItem(savedClassroom, "preserved");
const readItem = window.Storage.prototype.getItem;
const classroomReads: string[] = [];
window.Storage.prototype.getItem = function (key) {
  if (key.startsWith("vibe.classroom.")) classroomReads.push(key);
  return readItem.call(this, key);
};
await render(<App />);
assert.equal(
  document.querySelector('[aria-label="助手"]')?.getAttribute("aria-expanded"),
  "false",
);
await click(document.querySelector('.titlebar [aria-label="改动"]'));

assert(
  document.querySelector('[aria-label="改动面板"] [aria-label="收起工作栏"]'),
);
assert.equal(document.querySelector(".panel-tabs"), null);
await openMenu("电路", document.querySelector(".titlebar")!);
await clickMenuItem("查看连接");
assert(document.querySelector('[aria-label="信号追踪面板"] .trace-heading'));
await act(async () =>
  hostChange(change({ ...doc("A"), revision: "r2", dirty: true }, "r1")),
);
assert.ok(document.querySelector(".file-title .dirty-dot"));
assert.ok(document.querySelector('.editor-toolbar [aria-label="撤销"]'));
assert.equal(document.querySelector('[aria-label="整理布局"]'), null);
assert.equal(
  agentCalls().length,
  beforeManual,
  "Manual work and changes never bind chat",
);
assert.equal(document.querySelector('[aria-label="消息"]'), null);
const binding = defer();
const initialTransport = (globalThis as any).__command;
(globalThis as any).__command = async (request: any) => {
  if (request.method === "bind") await binding.promise;
  return initialTransport(request);
};
await act(async () =>
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      ctrlKey: true,
      shiftKey: true,
      key: "o",
    }),
  ),
);
await settle();
await act(async () => emit({ topic: "resync", data: null }));
await act(async () => binding.resolve());
await settle();
(globalThis as any).__command = initialTransport;
const firstOpen = agentCalls().slice(beforeManual);
assert.equal(firstOpen.filter((call) => call.method === "bind").length, 1);
assert.equal(
  firstOpen.filter(
    (call) => call.method === "conversations" && call.args?.action === "new",
  ).length,
  1,
);
await input("working draft");
await click(document.querySelector('[aria-label="收起工作栏"]'));
await click(document.querySelector('[aria-label="助手"]'));
assert.equal(
  document.querySelector<HTMLTextAreaElement>('[aria-label="消息"]')?.value,
  "working draft",
);
assert.equal(
  agentCalls()
    .slice(beforeManual)
    .filter((call) => call.method === "bind").length,
  1,
);
console.log(
  "PASS: manual mode keeps host events without agent startup, first shortcut starts one conversation and collapsing preserves drafts",
);
const saveTransport = (globalThis as any).__command;
(globalThis as any).__command = async (request: any) =>
  request.op === "save"
    ? (calls.push(request),
      {
        ...doc("A"),
        revision: request.revision,
        path: request.path,
        dirty: false,
      })
    : saveTransport(request);
await act(async () =>
  hostChange(
    change(
      {
        ...doc("A"),
        revision: "r2",
        path: "/fixture/A.circ",
        dirty: true,
        saveError: "磁盘暂不可写",
      },
      "r1",
    ),
  ),
);
assert(
  document.body.textContent?.includes("修改已保留，写回文件失败：磁盘暂不可写"),
);
await click(
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "重试保存",
  )!,
);
assert.equal(calls.filter((call) => call.op === "save").at(-1).revision, "r2");
assert(!document.body.textContent?.includes("磁盘暂不可写"));
assert(!document.querySelector(".file-title .dirty-dot"));
(globalThis as any).__command = saveTransport;
console.log(
  "PASS: automatic save failure preserves the accepted revision and offers an exact-revision save retry",
);
const mutationGate = defer();
let mutationRefreshes = 0;
let documentReads = 0;
const latestMutationDocument = {
  ...doc("A"),
  path: "/fixture/A.circ",
  revision: "r3",
  dirty: true,
};
(globalThis as any).__command = async (request: any) => {
  if (request.op === "save") {
    calls.push(request);
    return mutationGate.promise;
  }
  if (request.op === "status") {
    mutationRefreshes++;
    return {
      documents: [latestMutationDocument, doc("B")],
      active: "A",
      folder: null,
      recoveryError: null,
    };
  }
  if (request.op === "read") {
    documentReads++;
    return { ...doc(request.id), revision: "r-delayed-agent" };
  }
  return saveTransport(request);
};
// Resource tabs can be rearranged and docked without opening preferences.
const railKey = async (tab: string, key: string) => {
  const el = document.querySelector<HTMLElement>(`[data-rail-tab="${tab}"]`)!;
  await act(async () =>
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key, altKey: true, bubbles: true }),
    ),
  );
  await settle();
};
await railKey("circuits", "ArrowRight");
assert.equal(
  document.querySelector(".resource-tabs button")!.textContent,
  "元件",
);
await railKey("circuits", "ArrowLeft");
for (const id of ["circuits", "files", "components"]) {
  await railKey(id, "ArrowDown");
  assert.equal(document.querySelectorAll(".resource-tabs button").length, 2);
  assert(document.querySelector(`.rail-docked [data-rail-tab="${id}"]`));
  if (id === "circuits")
    assert.match(document.querySelector(".rail-docked")!.textContent!, /main/);
  await railKey(id, "ArrowUp");
  assert.equal(document.querySelectorAll(".resource-tabs button").length, 3);
  assert.equal(document.querySelector(".rail-docked"), null);
}
const openPreferences = async () => {
  await click(document.querySelector('button[aria-label="设置"]'));
  assert(document.querySelector('[role=dialog][aria-label="设置"]'));
};
const preference = (name: string) =>
  document.querySelector(`.preferences [aria-label="${name}"]`)!;
await openPreferences();
window.Storage.prototype.getItem = readItem;
assert.deepEqual(classroomReads, []);
assert.equal(localStorage.getItem(savedClassroom), "preserved");
assert.equal(document.querySelector('[aria-label="课堂管理"]'), null);
localStorage.removeItem(savedClassroom);
assert.equal(preference("自动保存").getAttribute("aria-checked"), "true");
assert.match(preference("保存范围").textContent!, /仅项目文件夹内的电路/);
await pickOption("保存范围", "包括单独打开的电路");
await settle();
assert.equal(
  document.querySelector(".file-title .file-mode")?.textContent,
  "自动保存",
);
await click(preference("自动保存"));
assert.equal(preference("保存范围"), null);
assert.equal(
  document.querySelector(".file-title .file-mode")?.textContent,
  "手动保存",
);
await click(preference("自动保存"));
assert.match(preference("保存范围").textContent!, /仅项目文件夹内的电路/);
assert.equal(
  document.querySelector(".file-title .file-mode")?.textContent,
  "手动保存",
);
for (const enabled of [true, false]) {
  assert.equal(
    preference("加速画布绘制").getAttribute("aria-checked"),
    String(enabled),
  );
  await click(preference("加速画布绘制"));
  assert.equal(createSettingsStore().getState().accelerateCanvas, !enabled);
}
await click(preference("关闭"));
await openMenu("文件");
await clickMenuItem("保存");
await act(async () => hostChange(change(latestMutationDocument, "r2")));
await act(async () => {
  mutationGate.resolve({
    ...doc("A"),
    path: "/fixture/A.circ",
    revision: "r2",
    dirty: false,
  });
  await mutationGate.promise;
});
await settle();
assert.equal(
  mutationRefreshes,
  1,
  "A late mutation response must refresh current host state instead of replacing a later event",
);
assert(document.querySelector(".file-title .dirty-dot"));
// Icons follow the project's libraries, not its edits: a newer revision of the
// same project must not send the canvas back for a redraw.
assert.equal(
  calls.filter((call) => call.op === "catalog").at(-1).revision,
  "r1",
);
await act(async () =>
  hostChange(
    change({ ...doc("A"), revision: "r-delayed-agent", dirty: false }, "r2"),
  ),
);
await settle();
// The host's change is a change like the window's own: applied or, if this
// view is past its base, answered by reading that one document.
assert.equal(documentReads, 1, "A document is read on its own");
assert.equal(
  mutationRefreshes,
  1,
  "A host change whose base this view passed reads the document, not the workspace",
);
assert(!document.querySelector(".file-title .dirty-dot"));
(globalThis as any).__command = saveTransport;
await act(async () =>
  hostChange(change({ ...doc("A"), revision: "r2", dirty: true }, "r3")),
);
console.log(
  "PASS: a late save reply and a host change from a passed base refresh current state without overwriting newer document state",
);
const appKey = async (key: string, extra: KeyboardEventInit = {}) =>
  act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...extra }),
    ),
  );
const brand = document.querySelector<HTMLImageElement>(
  ".titlebar img.brand:first-child",
);
assert(brand?.alt && brand.src && !brand.draggable);
assert(!document.querySelector(".titlebar .project-toggle"));
const railVisible = () =>
  document.querySelector<HTMLElement>("#workspace-projects")!.style.display !==
  "none";
assert(railVisible());
await appKey("b", { ctrlKey: true });
await appKey("b", { ctrlKey: true, repeat: true });
assert(!railVisible());
await openPreferences();
assert.equal(preference("显示项目栏").getAttribute("aria-checked"), "false");
assert.match(
  preference("显示项目栏").closest("label")!.textContent!,
  /Ctrl\+B/,
);
await click(preference("显示项目栏"));
await click(preference("关闭"));
assert(railVisible());
await appKey("g");
assert.ok(document.querySelector("canvas.canvas-grid"));
await appKey("g");
assert.equal(document.querySelector(".canvas-grid"), null);
const wide = window.innerWidth;
Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
await appKey("/");
await act(async () => window.dispatchEvent(new Event("resize")));
assert.notEqual(
  document.querySelector<HTMLElement>(".workspace-rail")?.style.display,
  "none",
);
assert.ok(
  document.activeElement ===
    document.querySelector('input[aria-label="查找电路"]'),
  `focus is on ${document.activeElement?.outerHTML.slice(0, 120)}`,
);
const pageSearch = document.querySelector<HTMLInputElement>(
  'input[aria-label="查找电路"]',
)!;
const filterPages = async (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(pageSearch, text);
    pageSearch.dispatchEvent(new Event("input", { bubbles: true }));
  });
await filterPages("missing circuit");
assert.match(
  document.querySelector(".circuit-list")!.textContent!,
  /找不到匹配的电路/,
);
await filterPages("ANCEST");
const goToPage = (isComposing: boolean) =>
  act(async () =>
    pageSearch.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        isComposing,
      }),
    ),
  );
await goToPage(true);
assert.notEqual(
  document.querySelector(
    '.circuit-pane[data-active="true"] .circuit-tab [role="tab"][aria-selected="true"] span',
  )!.textContent,
  "ancestor",
);
await goToPage(false);
assert.equal(pageSearch.value, "");
assert.equal(
  document.querySelector<HTMLElement>(".workspace-rail")?.style.display,
  "none",
);
await appKey("b", { ctrlKey: true });
assert(document.querySelector(".workspace-center")?.closest("[inert]"));
assert(document.activeElement?.closest(".workspace-rail"));
await act(async () =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  ),
);
assert(!document.querySelector(".workspace-center")?.closest("[inert]"));
assert.equal(document.activeElement, document.querySelector(".canvas"));
Object.defineProperty(window, "innerWidth", {
  configurable: true,
  value: wide,
});
await act(async () => window.dispatchEvent(new Event("resize")));
assert.equal(
  document.querySelector(
    '.circuit-pane[data-active="true"] .circuit-tab [role="tab"][aria-selected="true"] span',
  )!.textContent,
  "ancestor",
);
await appKey("f", { ctrlKey: true });
assert.ok(document.querySelector('.find-dialog[role="dialog"]'));
await click(document.querySelector('.find-dialog [aria-label="关闭"]'));
console.log(
  "PASS: editor keyboard dispatch toggles grid and opens actionable circuit/component search",
);
const aboutAction = async (label: string) => {
  await openPreferences();
  await act(async () =>
    document
      .querySelector<HTMLElement>('.preferences [role="tab"]:last-child')!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
  );
  await click(
    [...document.querySelectorAll(".preferences button")].find(
      (b) => b.textContent === label,
    )!,
  );
};
await aboutAction("立即检查更新");
assert.match(document.querySelector(".capture-notice")!.textContent!, /开发版/);
assert.equal(document.querySelector(".error-bar")?.textContent ?? null, null);
await aboutAction("反馈问题…");
assert.ok(document.querySelector('[role="dialog"][aria-label="反馈问题"]'));
assert.match(
  document.querySelector<HTMLTextAreaElement>('[aria-label="诊断预览"]')!.value,
  /nativeRuntimeAvailable/,
);
await click(document.querySelector('[aria-label="关闭反馈"]'));
console.log(
  "PASS: existing menu exposes feedback preview and reports development update status without an error",
);
// A control action is a sequence of host commands; it must not wait on the
// queue those commands go through.
const beforeClock = calls.length;
await appKey("k", { ctrlKey: true });
await settle();
assert.ok(
  calls
    .slice(beforeClock)
    .some(
      (c) => c.op === "simulationStart" && c.circuit === doc(c.documentId).main,
    ),
);
console.log(
  "PASS: the clock shortcut starts the same machine from a different sheet",
);

await act(async () => root.unmount());
root = createRoot(document.getElementById("root")!);
// Whole-workspace snapshots must not roll back newer events or tab changes.
const originalHost = (globalThis as any).__command;
const auditFolder = { id: "folder:audit", path: "/fixture", name: "fixture" };
let auditDocs: any[] = [doc("A"), doc("B")];
let auditActive = "A";
let auditStatusGate: ReturnType<typeof defer> | null = defer();
const firstStatusGate = auditStatusGate;
let statusReads = 0;
const closeGates = new Map<string, ReturnType<typeof defer>>();
const auditSnapshot = () => ({
  documents: [...auditDocs],
  active: auditActive,
  folder: auditFolder,
  recoveryError: null,
});
(globalThis as any).__command = async (request: any) => {
  if (request.op === "status") {
    statusReads++;
    return auditStatusGate ? auditStatusGate.promise : auditSnapshot();
  }
  if (request.op === "new") {
    const created = doc("C");
    auditDocs = [...auditDocs, created];
    auditActive = created.id;
    return created;
  }
  if (request.op === "activate") {
    auditActive = request.id;
    return null;
  }
  if (request.op === "close") {
    const gate = closeGates.get(request.id);
    if (gate) await gate.promise;
    auditDocs = auditDocs.filter((d) => d.id !== request.id);
    if (auditActive === request.id) auditActive = auditDocs[0]?.id || "";
    return { closed: true };
  }
  if (request.op === "folderRecent") return [];
  if (request.op === "folderList")
    return {
      folder: auditFolder,
      entries: [{ name: "a.circ", path: "a.circ", directory: false, size: 20 }],
    };
  if (request.op === "folderRename") return {};
  return originalHost(request);
};
const startupSnapshot = auditSnapshot();
await render(<App />);
await openMenu("文件");
await clickMenuItem("新建电路");
assert.match(document.querySelector(".file-title")!.textContent!, /C.circ/);
auditStatusGate = null;
await act(async () => {
  firstStatusGate.resolve(startupSnapshot);
  await firstStatusGate.promise;
});
await settle();
assert.match(document.querySelector(".file-title")!.textContent!, /C.circ/);
assert.equal(document.querySelectorAll(".document-item").length, 3);
assert.equal(statusReads, 2);

const oldFileSnapshot = auditSnapshot();
auditStatusGate = defer();
const fileStatusGate = auditStatusGate;
await openMenu("a.circ 的操作");
await clickMenuItem("重命名…");
await act(async () => {
  const el = document.querySelector<HTMLInputElement>(
    'input[aria-label="重命名"]',
  )!;
  Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )!.set!.call(el, "b.circ");
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
await act(async () =>
  document
    .querySelector('[role="dialog"][aria-label="重命名"] form')!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
);
await settle();
assert.equal(statusReads, 3);
const changedC = { ...doc("C"), revision: "r-new", dirty: true };
auditDocs = auditDocs.map((d) => (d.id === "C" ? changedC : d));
await act(async () => hostChange(change(changedC, "r1")));
assert.ok(document.querySelector(".file-title .dirty-dot"));
auditStatusGate = null;
await act(async () => {
  fileStatusGate.resolve(oldFileSnapshot);
  await fileStatusGate.promise;
});
await settle();
assert.equal(statusReads, 4);
assert.ok(document.querySelector(".file-title .dirty-dot"));
assert.equal(
  document.querySelector('[role="dialog"][aria-label="重命名"]')?.textContent ??
    null,
  null,
);

// Keyboard close is allowed while another clean tab's close is pending.
closeGates.set("A", defer());
closeGates.set("B", defer());
const selectAuditDoc = (id: string) =>
  click(
    [...document.querySelectorAll(".document-item")].find((n) =>
      n.textContent?.includes(id + ".circ"),
    )!,
  );
await selectAuditDoc("A");
await appKey("w", { ctrlKey: true });
await selectAuditDoc("B");
await appKey("w", { ctrlKey: true });
await selectAuditDoc("A");
await act(async () => {
  closeGates.get("B")!.resolve();
  await closeGates.get("B")!.promise;
});
await act(async () => {
  closeGates.get("A")!.resolve();
  await closeGates.get("A")!.promise;
});
await settle();
assert.equal(document.querySelectorAll(".document-item").length, 1);
assert.match(document.querySelector(".file-title")!.textContent!, /C.circ/);
assert.ok(document.querySelector(".file-title .dirty-dot"));
console.log(
  "PASS: late workspace snapshots cannot erase new tabs or model changes; overlapping closes choose a still-open document",
);
await act(async () => root.unmount());
root = createRoot(document.getElementById("root")!);
(globalThis as any).__command = originalHost;

let edits: any[] = [];
const component = {
  id: "c0",
  name: "Pin",
  library: "0",
  location: { x: 100, y: 100 },
  attributes: {},
};
const cd = {
  ...doc("A"),
  circuits: [{ ...circuit("main"), components: [component] }],
};
let picked: string[] = [];
const canvas = (d: any, ids: string[] = [], duplicateRequest = 0) => (
  <Canvas
    doc={d}
    circuit={d.circuits[0]}
    tool="select"
    selection={ids}
    duplicateRequest={duplicateRequest}
    setSelection={(ids) => {
      picked = ids;
    }}
    place={null}
    placement={noPlacement}
    onPlace={async (_revision, edit) => {
      edits.push(edit);
      return d;
    }}
    onCancelPlace={() => {}}
    edit={async (e: any) => {
      edits.push(e);
    }}
    run={null}
    live={null}
    pending={[]}
    pressed={null}
    onPoke={() => {}}
    onPress={() => {}}
    onRelease={() => {}}
    onError={(e: any) => errors.push(e)}
    fitToken={0}
    onOpenMemory={() => {}}
    onEnterCircuit={() => {}}
  />
);
await render(canvas(cd));
// Points at circuit (x, 100) through the view the canvas shows (600px wide).
const pointer = async (type: string, x: number, shiftKey = false) => {
  const [vx, vy, vw] = document
    .querySelector(".canvas svg[viewBox]")!
    .getAttribute("viewBox")!
    .split(" ")
    .map(Number);
  const scale = 600 / vw;
  await act(async () =>
    document.querySelector(".canvas")!.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        button: 0,
        shiftKey,
        clientX: (x - vx) * scale,
        clientY: (100 - vy) * scale,
      }),
    ),
  );
};
await pointer("pointerdown", 100);
await pointer("pointermove", 120);
await pointer("pointerup", 120);
assert.equal(edits.length, 1);
assert.equal(edits[0].kind, "move");
edits = [];
await pointer("pointerdown", 100);
await pointer("pointermove", 120);
await render(canvas({ ...cd, revision: "r2" }));
await pointer("pointerup", 120);
assert.equal(edits.length, 0);
console.log(
  "PASS: revision change cancels in-flight canvas drag instead of editing new revision",
);

// Exercise a real port from the drawing, independently of component names.
const portBounds = { x: -20, y: -10, width: 20, height: 20 };
const portDoc = { ...cd, id: "terminals", paletteIdentity: "pins" };
(globalThis as any).__command = async (request: any) =>
  request.op === "symbols"
    ? {
        symbols: [
          {
            bounds: portBounds,
            ink: portBounds,
            ops: [],
            ports: [{ x: 0, y: 0, width: 1, index: 0, direction: "output" }],
          },
        ],
        widthErrors: [],
      }
    : originalHost(request);
await render(canvas(portDoc));
await pointer("pointermove", 100);
assert.ok(document.querySelector(".port-target"));
await pointer("pointerdown", 100);
await pointer("pointerup", 100);
assert.deepEqual(picked, ["c0"]);
assert.equal(edits.length, 0);
await pointer("pointerdown", 100);
await pointer("pointermove", 130);
await pointer("pointerup", 210);
assert.deepEqual(edits.pop(), {
  kind: "wire",
  points: [
    { x: 100, y: 100 },
    { x: 210, y: 100 },
  ],
});
const movingCanvas = document.querySelector<HTMLElement>(".canvas")!;
const beforeBounds = movingCanvas.getBoundingClientRect;
const initialBounds = beforeBounds.call(movingCanvas);
await pointer("pointerdown", 90);
movingCanvas.getBoundingClientRect = () => ({
  ...initialBounds,
  top: initialBounds.top + 32,
  left: initialBounds.left + 24,
});
await pointer("pointerup", 90);
assert.deepEqual(
  edits,
  [],
  "Revealing a context row during selection must never move the part",
);
movingCanvas.getBoundingClientRect = beforeBounds;
await pointer("pointerdown", 90);
movingCanvas.getBoundingClientRect = () => ({
  ...initialBounds,
  top: initialBounds.top + 32,
  left: initialBounds.left + 24,
});
await pointer("pointermove", 110);
await pointer("pointerup", 120);
movingCanvas.getBoundingClientRect = beforeBounds;
assert.deepEqual(edits.pop(), {
  kind: "move",
  ids: ["c0"],
  delta: { x: 30, y: 0 },
});
await pointer("pointerdown", 100, true);
await pointer("pointerup", 130, true);
assert.equal(edits.pop().detach, true);
await pointer("pointerdown", 100);
await pointer("pointermove", 140);
await pointer("pointercancel", 140);
await pointer("pointerup", 150);
await pointer("pointerdown", 100);
await render(canvas({ ...portDoc, revision: "new" }));
await pointer("pointerup", 150);
assert.deepEqual(edits, []);
(globalThis as any).__command = originalHost;
console.log(
  "PASS: terminal drag wires, click selects, body and Shift drag move at release, cancel and revision guard prevent stray edits",
);
// A batched trackpad gesture zooms in over one point and out over another.
// The scale returns to the starting value while the view moves by half the
// distance between the two anchors, measured in the starting coordinates.
const canvasBox = () =>
  document
    .querySelector(".canvas svg[viewBox]")!
    .getAttribute("viewBox")!
    .split(" ")
    .map(Number);
const [leftBefore, topBefore, widthBefore] = canvasBox();
const doubleStep = Math.log(2) / 0.002;
await act(async () => {
  for (const [clientX, clientY, deltaY] of [
    [120, 60, -doubleStep],
    [420, 300, doubleStep],
  ]) {
    document.querySelector(".canvas")!.dispatchEvent(
      new window.WheelEvent("wheel", {
        bubbles: true,
        clientX,
        clientY,
        deltaY,
      }),
    );
  }
});
const [leftAfter, topAfter, widthAfter] = canvasBox();
assert.ok(
  Math.abs(widthAfter - widthBefore) < 1e-7,
  "Batched wheel inputs lost a scale change",
);
assert.ok(Math.abs(leftAfter - leftBefore + (150 * widthBefore) / 600) < 1e-7);
assert.ok(Math.abs(topAfter - topBefore + (120 * widthBefore) / 600) < 1e-7);
assert.equal(edits.length, 0);
await verifyPinPresets(cd as any);
await verifyJarLibraries(cd as any);
await verifyMemory(cd as any);
verifyScreenLayout();
verifyMouseEditor(cd as any);
await verifyPeripheralRecovery(cd as any);
await verifyInstanceNavigation(cd as any);

// Native template requests and placement commits must carry the same facing.
let rotationReady = false;
function PlacementHarness({ token }: { token: number }) {
  const tool = { name: "Pin", library: "0", label: "Pin" };
  const placementState = usePlacement(cd as any, cd.circuits[0], tool);
  const lastToken = useRef(token);
  useEffect(() => {
    if (lastToken.current !== token) {
      lastToken.current = token;
      placementState.rotate();
    }
  }, [token]);
  rotationReady = Boolean(placementState.template?.attributes.facingAttribute);
  return (
    <Canvas
      doc={cd as any}
      circuit={cd.circuits[0]}
      tool="select"
      selection={[]}
      setSelection={() => {}}
      place={tool}
      placement={placementState}
      onPlace={async (_revision, edit) => {
        edits.push(edit);
        return { ...cd, revision: "placed" } as any;
      }}
      onCancelPlace={() => {}}
      edit={async (e) => {
        edits.push(e);
      }}
      run={null}
      live={null}
      pending={[]}
      pressed={null}
      onPoke={() => {}}
      onPress={() => {}}
      onRelease={() => {}}
      onError={(e) => errors.push(e)}
      fitToken={0}
      onOpenMemory={() => {}}
      onEnterCircuit={() => {}}
    />
  );
}
const placement = (token: number) => <PlacementHarness token={token} />;
await render(placement(0));
assert.equal(rotationReady, true);
await render(placement(1));
assert.equal(
  calls.filter((c) => c.op === "template").at(-1).attributes.facing,
  "south",
);
edits = [];
await pointer("pointerdown", 160);
assert.equal(edits.length, 0);
await pointer("pointerup", 200);
assert.equal(edits[0].attributes.facing, "south");
edits = [];
await act(async () =>
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
  ),
);
await pointer("pointerdown", 140);
await pointer("pointermove", 170);
await pointer("pointerup", 170);
await act(async () =>
  document.body.dispatchEvent(
    new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }),
  ),
);
assert.equal(edits.length, 0);
console.log(
  "PASS: rotation preview and placed facing match; Space temporarily pans without placement",
);

// The canvas clipboard freezes the selection, including the wire coordinates.
// Reusing an id after another edit must not redirect the copy.
{
  edits = [];
  const line = (
    id: string,
    x: number,
    y: number,
    right: number,
    bottom: number,
  ) => ({ id, from: { x, y }, to: { x: right, y: bottom } });
  const board = {
    ...doc("group"),
    libraries: [{ id: "0", descriptor: "#Wiring" }],
    circuits: [
      {
        name: "main",
        components: [
          {
            ...component,
            name: "Tunnel",
            attributes: { label: "Clock", width: "8" },
          },
          {
            ...component,
            id: "c1",
            name: "Buffer",
            library: "1",
            location: { x: 200, y: 100 },
            attributes: { width: "8" },
          },
        ],
        wires: [
          line("w0", 100, 100, 130, 100),
          line("w1", 130, 100, 180, 100),
          line("w2", 200, 100, 240, 100),
        ],
      },
    ],
  };
  const ids = ["c0", "c1", "w0", "w1"];
  const box = { x: -10, y: -10, width: 20, height: 20 };
  (globalThis as any).__command = async (request: any) =>
    request.op === "symbols"
      ? {
          symbols: request.symbols.map(() => ({
            bounds: box,
            ink: box,
            ops: [],
            ports: [],
          })),
          widthErrors: [],
        }
      : originalHost(request);
  await render(canvas(board, ids));
  const surface = document.querySelector<HTMLElement>(".canvas")!;
  const press = (key: string, ctrlKey = false) =>
    act(async () => {
      const event = new KeyboardEvent("keydown", {
        key,
        ctrlKey,
        bubbles: true,
        cancelable: true,
      });
      surface.dispatchEvent(event);
      assert(event.defaultPrevented);
    });
  await act(async () => surface.focus());
  await press("c", true);
  await press("v", true);
  await pointer("pointermove", 350);
  assert.match(surface.textContent!, /沿用信号 Clock/);
  assert(surface.querySelector(".copy-outline"));
  await press("Escape");
  assert(!surface.querySelector(".copy-outline"));
  await render(canvas(board, ids, 1));
  assert(surface.querySelector(".copy-outline"));
  const sheet = {
    ...board.circuits[0],
    wires: [line("w0", 210, 100, 240, 100)],
  };
  await render(canvas({ ...board, revision: "r2", circuits: [sheet] }, [], 1));
  assert(!surface.querySelector(".copy-outline"));
  assert.equal(edits.length, 0);
  await press("v", true);
  await pointer("pointerdown", 350);
  await pointer("pointerup", 350);
  assert.deepEqual(edits, [
    {
      kind: "batch",
      edits: [
        {
          kind: "place",
          name: "Tunnel",
          library: "0",
          location: { x: 300, y: 100 },
          attributes: { label: "Clock", width: "8" },
        },
        {
          kind: "place",
          name: "Buffer",
          library: "1",
          location: { x: 400, y: 100 },
          attributes: { width: "8" },
        },
        {
          kind: "wire",
          points: [
            { x: 300, y: 100 },
            { x: 330, y: 100 },
          ],
        },
        {
          kind: "wire",
          points: [
            { x: 330, y: 100 },
            { x: 380, y: 100 },
          ],
        },
      ],
    },
  ]);
  // Wire repair split an old vertical wire at the pasted endpoint.
  const repaired = {
    ...sheet,
    wires: [
      line("w0", 300, 0, 300, 100),
      line("w1", 300, 100, 300, 200),
      line("w2", 300, 100, 330, 100),
      line("w3", 330, 100, 380, 100),
    ],
  };
  assert.deepEqual(
    pastedWires(repaired, edits[0].edits, ["w0", "w1", "w2", "w3"]),
    ["w2", "w3"],
  );
  await act(async () =>
    surface.dispatchEvent(new Event("paste", { bubbles: true })),
  );
  assert(surface.querySelector(".copy-outline"));
  const field = document.createElement("input");
  document.body.append(field);
  await act(async () => field.focus());
  assert(!surface.querySelector(".copy-outline"));
  assert(
    field.dispatchEvent(
      new Event("paste", { bubbles: true, cancelable: true }),
    ),
  );
  field.remove();
  edits = [];
  const pin = (id: string, label: string, output: boolean) => ({
    ...component,
    id,
    attributes: { label, output: String(output) },
  });
  const pins = [
    pin("in", "Data", false),
    pin("out", "Result", true),
    { ...pin("sub", "Result", true), library: null },
    { ...pin("other", "Data", true), library: "custom" },
    board.circuits[0].components[0],
  ];
  const copyPins = {
    ...board,
    revision: "r3",
    circuits: [
      {
        ...sheet,
        components: [...pins, pin("taken", "Data_2", true)],
      },
    ],
  };
  await render(
    canvas(
      copyPins,
      pins.map((c) => c.id),
      1,
    ),
  );
  await act(async () => surface.focus());
  await press("c", true);
  await press("v", true);
  assert.match(surface.textContent!, /新引脚 Data_3、Result_2/);
  assert.match(surface.textContent!, /沿用信号 Clock/);
  await pointer("pointerdown", 350);
  await pointer("pointerup", 350);
  assert.deepEqual(
    edits[0].edits.map((e: any) => e.attributes.label),
    ["Data_3", "Result_2", "Result", "Data", "Clock"],
  );
  assert.deepEqual(
    pins.map((c) => c.attributes.label),
    ["Data", "Result", "Result", "Data", "Clock"],
  );
  edits = [];
  await render(<div />);
  (globalThis as any).__command = originalHost;
  console.log(
    "PASS: group copy, preview, cancel, late revision, atomic paste, split wires and input focus",
  );
}

// Attribute changes are previews; clicks snapshot attributes and commit in order.
templateHandler = (request) => {
  if (request.attributes?.label === "invalid") throw new Error("标签无效");
  const values = { facing: "east", label: "", ...(request.attributes || {}) };
  return {
    tag: "template",
    text: null,
    attributes: { facingAttribute: "facing" },
    children: Object.entries(values).map(([name, value]) => ({
      tag: "attribute",
      text: null,
      attributes: {
        name,
        label: name === "label" ? "标签" : "方向",
        value,
        editable: "true",
      },
      children: [],
    })),
  };
};
const queueDoc = { ...doc("Q"), revision: "q1", circuits: [circuit("main")] };
const queuedCalls: any[] = [];
const queuedGates: ReturnType<typeof defer>[] = [];
let queueState: ReturnType<typeof usePlacement>;
let singleCancel = 0;
function QueueHarness() {
  const [d, setDoc] = useState<any>(queueDoc);
  const tool = { name: "Pin", library: "0", label: "Pin" };
  const p = usePlacement(d, d.circuits[0], tool);
  queueState = p;
  return (
    <>
      <PlacementInspector placement={p} />
      <Canvas
        doc={d}
        circuit={d.circuits[0]}
        tool="select"
        selection={[]}
        setSelection={() => {}}
        place={tool}
        placement={p}
        onCancelPlace={() => {
          singleCancel++;
        }}
        onPlace={async (revision, edit) => {
          queuedCalls.push({ revision, edit });
          const gate = defer();
          queuedGates.push(gate);
          const result: any = await gate.promise;
          if (result instanceof Error) throw result;
          setDoc(result);
          return result;
        }}
        edit={async () => {
          throw new Error("Unexpected structural edit before placement");
        }}
        run={null}
        live={null}
        pending={[]}
        pressed={null}
        onPoke={() => {}}
        onPress={() => {}}
        onRelease={() => {}}
        onError={(e) => errors.push(e)}
        fitToken={0}
        onOpenMemory={() => {}}
        onEnterCircuit={() => {}}
      />
    </>
  );
}
const setPlacementLabel = async (value: string) => {
  const el = document.querySelector<HTMLInputElement>(
    'input[aria-label="标签"]',
  )!;
  assert.ok(el);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    document
      .querySelector(".placement-inspector form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  await settle();
};
await render(<QueueHarness />);
await setPlacementLabel("invalid");
assert.match(
  document.querySelector(".placement-inspector [role=alert]")!.textContent!,
  /标签无效/,
);
assert.equal(
  document.querySelector<HTMLInputElement>('input[aria-label="标签"]')!.value,
  "invalid",
);
await setPlacementLabel("Alpha");
assert.equal(
  document.querySelector(".placement-inspector [role=alert]")?.textContent ??
    null,
  null,
);
assert.equal(queuedCalls.length, 0);
await pointer("pointerdown", 200);
await pointer("pointerup", 200);
await setPlacementLabel("Beta");
await pointer("pointerdown", 260);
await pointer("pointerup", 260);
assert.equal(queuedCalls.length, 1);
assert.equal(queuedCalls[0].edit.attributes.label, "Alpha");
assert.equal(
  document.querySelectorAll('[data-placement-state="pending"]').length,
  2,
);
await act(async () => {
  queuedGates[0].resolve({ ...queueDoc, revision: "q2" });
  await queuedGates[0].promise;
});
assert.equal(queuedCalls.length, 2);
assert.equal(queuedCalls[1].revision, "q2");
assert.equal(queuedCalls[1].edit.attributes.label, "Beta");
await act(async () => {
  const el = document.querySelector<HTMLInputElement>(
    'input[aria-label="标签"]',
  )!;
  Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )!.set!.call(el, "unsaved");
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
await act(async () => {
  queuedGates[1].resolve({ ...queueDoc, revision: "q3" });
  await queuedGates[1].promise;
});
await act(async () => {
  await new Promise((r) => setTimeout(r, 110));
});
assert.equal(document.querySelectorAll("[data-placement-state]").length, 0);
assert.equal(
  document.querySelector<HTMLInputElement>('input[aria-label="标签"]')!.value,
  "unsaved",
);
await pointer("pointerdown", 320);
await pointer("pointerup", 320);
assert.equal(queuedCalls[2].edit.attributes.label, "Beta");
await pointer("pointerdown", 380);
await pointer("pointerup", 380);
assert.equal(queuedCalls.length, 3);
await act(async () => {
  queuedGates[2].resolve(new Error("revision changed"));
  await queuedGates[2].promise;
});
assert.equal(queuedCalls.length, 3);
assert.equal(document.querySelectorAll("[data-placement-state]").length, 0);
assert.match(String(errors.pop()), /后续 1 个元件未放置/);
await act(async () => queueState.setRepeat(false));
await pointer("pointerdown", 440);
await pointer("pointerup", 440);
assert.equal(singleCancel, 1);
await act(async () => {
  queuedGates[3].resolve({ ...queueDoc, revision: "q4" });
  await queuedGates[3].promise;
});
await act(async () => queueState.setRepeat(true));
await pointer("pointerdown", 500);
await pointer("pointerup", 500);
await pointer("pointerdown", 560);
await pointer("pointerup", 560);
assert.equal(queuedCalls.length, 5);
await render(<div />);
await act(async () => {
  queuedGates[4].resolve({ ...queueDoc, revision: "q5" });
  await queuedGates[4].promise;
});
assert.equal(queuedCalls.length, 5);
templateHandler = null;
console.log(
  "PASS: placement attributes remain editable after invalid input; queue preserves click attributes, revisions, ghosts and cancellation boundaries",
);

const sourceNative = {
  componentId: "src",
  factoryName: "Pin",
  selector: { label: "SOURCE" },
  location: { x: 100, y: 100 },
  bounds: { x: 80, y: 90, width: 20, height: 20 },
  ends: [
    {
      index: 0,
      location: { x: 100, y: 100 },
      width: 1,
      direction: "output",
      netBits: [{ bit: 0, netId: "net" }],
    },
  ],
};
const sinkNative = {
  componentId: "sink",
  factoryName: "Pin",
  selector: { label: "SINK" },
  location: { x: 300, y: 100 },
  bounds: { x: 300, y: 90, width: 20, height: 20 },
  ends: [
    {
      index: 0,
      location: { x: 300, y: 100 },
      width: 1,
      direction: "input",
      netBits: [{ bit: 0, netId: "net" }],
    },
  ],
};
observedFocus = {
  components: [sourceNative, sinkNative],
  wires: [
    {
      wireId: "wire",
      from: { x: 100, y: 100 },
      to: { x: 300, y: 100 },
      bundleId: "bundle",
    },
  ],
  wireBundles: [
    {
      bundleId: "bundle",
      valid: true,
      width: 1,
      wireIds: ["wire"],
      bitNets: [{ bit: 0, netId: "net" }],
    },
  ],
  bitNets: [
    {
      netId: "net",
      contacts: [
        { componentId: "src", endIndex: 0, bit: 0 },
        { componentId: "sink", endIndex: 0, bit: 0 },
      ],
    },
  ],
};
const traceDoc = {
  ...doc("A"),
  revision: "trace",
  circuits: [
    {
      ...circuit("main"),
      components: [
        { ...component, id: "src" },
        { ...component, id: "sink", location: { x: 300, y: 100 } },
      ],
      wires: [{ id: "wire", from: { x: 100, y: 100 }, to: { x: 300, y: 100 } }],
    },
  ],
};
let traceSelection: string[] = [];
function TraceHarness() {
  const [selection, setSelection] = useState<string[]>([]);
  const [panel, setPanel] = useState<any>(null);
  return (
    <>
      <Canvas
        doc={traceDoc as any}
        circuit={traceDoc.circuits[0]}
        tool="wire"
        selection={selection}
        setSelection={(s) => {
          traceSelection = s;
          setSelection(s);
        }}
        place={null}
        placement={noPlacement}
        onPlace={async () => traceDoc as any}
        onCancelPlace={() => {}}
        edit={async (e) => {
          edits.push(e);
        }}
        run={null}
        live={null}
        pending={[]}
        pressed={null}
        onPoke={() => {}}
        onPress={() => {}}
        onRelease={() => {}}
        onError={(e) => errors.push(e)}
        fitToken={0}
        onOpenMemory={() => {}}
        onEnterCircuit={() => {}}
        onSignalView={setPanel}
      />
      {panel}
    </>
  );
}
await render(<TraceHarness />);
const traceCanvas = document.querySelector(".canvas")!;
const beforeTrace = document
  .querySelector("svg[viewBox]")!
  .getAttribute("viewBox")!;
const [vx, vy, vw] = beforeTrace.split(" ").map(Number);
edits = [];
await act(async () =>
  traceCanvas.dispatchEvent(
    new MouseEvent("pointerdown", {
      bubbles: true,
      button: 0,
      ctrlKey: true,
      clientX: ((200 - vx) * 600) / vw,
      clientY: ((100 - vy) * 600) / vw,
    }),
  ),
);
assert.deepEqual(traceSelection, ["src"]);
assert.ok(document.querySelector('[aria-label="信号追踪"]'));
assert.equal(edits.length, 0);
await act(async () =>
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      altKey: true,
      bubbles: true,
    }),
  ),
);
assert.deepEqual(traceSelection, []);
assert.equal(
  document.querySelector("svg[viewBox]")!.getAttribute("viewBox"),
  beforeTrace,
);
assert.ok(!document.querySelector('[aria-label="信号追踪"]'));
observedFocus = null;
console.log(
  "PASS: Ctrl-click uses native bit connectivity without wiring, Alt-left restores camera and selection",
);
{
  // Pictures and connections the host refuses as stale read the document again.
  const host = (globalThis as any).__command;
  const refused: string[] = [];
  let stales = 0;
  (globalThis as any).__command = async (request: any) => {
    if (
      (request.op === "symbols" || request.op === "connections") &&
      request.revision === "r3"
    ) {
      refused.push(request.op);
      throw {
        code: "STALE_REVISION",
        message: "电路已改变，请重新读取后再修改",
        retryable: false,
      };
    }
    return host(request);
  };
  // Read from the workspace: no edit reported its width conflicts.
  const staleDoc = {
    ...cd,
    revision: "r3",
    circuits: cd.circuits.map((c: any) => ({ ...c })),
  };
  const reported = errors.length;
  function StaleHarness() {
    const [selection, setSelection] = useState<string[]>([]);
    return (
      <Canvas
        doc={staleDoc as any}
        circuit={staleDoc.circuits[0]}
        tool="select"
        selection={selection}
        setSelection={setSelection}
        place={null}
        placement={noPlacement}
        onPlace={async () => staleDoc as any}
        onCancelPlace={() => {}}
        edit={async () => {}}
        run={null}
        live={null}
        pending={[]}
        pressed={null}
        onPoke={() => {}}
        onPress={() => {}}
        onRelease={() => {}}
        onError={(e) => errors.push(e)}
        onStale={() => stales++}
        fitToken={0}
        onOpenMemory={() => {}}
        onEnterCircuit={() => {}}
      />
    );
  }
  await render(<StaleHarness />);
  await pointer("pointerdown", 100);
  await pointer("pointerup", 100);
  await settle();
  assert.deepEqual(refused, ["symbols", "connections"]);
  assert.equal(stales, 2);
  assert.equal(errors.length, reported, "a stale read is not an error");
  (globalThis as any).__command = host;
  console.log(
    "PASS: a picture or connection read refused as stale reads the document again instead of reporting an error",
  );
}
{
  // An edit answers with the width conflicts of the circuits it changed, so
  // the canvas draws the new revision without another request; a circuit
  // read from the workspace asks once.
  const host = (globalThis as any).__command;
  const asked: string[] = [];
  (globalThis as any).__command = async (request: any) => {
    if (request.op === "symbols") asked.push(request.revision);
    return host(request);
  };
  const read = {
    ...cd,
    revision: "w1",
    circuits: cd.circuits.map((c: any) => ({ ...c })),
  };
  await render(canvas(read));
  const edited = {
    ...cd,
    revision: "w2",
    circuits: read.circuits.map((c: any) => ({ ...c, wires: [...c.wires] })),
  };
  recordWidthErrors(edited.circuits, { main: [[100, 100]] });
  await render(canvas(edited));
  assert.deepEqual(asked, ["w1"]);
  (globalThis as any).__command = host;
  console.log(
    "PASS: an edit's answer brings its width conflicts; the canvas sends no request for the new revision",
  );
}
assert.equal(loadBindings({ palette: "a" }).palette, "A");
assert.equal(loadBindings({ grid: "Mod+D" }).grid, "Mod+D");
assert.equal(loadBindings({ grid: "Mod+D" }).duplicate, null);
assert.match(bindingProblem("grid", "Mod+S", defaultBindings)!, /保存/);
assert.match(bindingProblem("grid", "Mod+Shift+S", defaultBindings)!, /另存为/);
assert.equal(
  eventBinding(
    new KeyboardEvent("keydown", { key: "h", ctrlKey: true, shiftKey: true }),
    false,
  ),
  "Mod+Shift+H",
);
assert.equal(
  eventBinding(
    new KeyboardEvent("keydown", { key: "h", isComposing: true }),
    false,
  ),
  null,
);
let customBindings = { ...defaultBindings };
await render(
  <ShortcutSettings
    bindings={customBindings}
    onChange={(next) => {
      customBindings = next;
    }}
  />,
);
const gridKey = document.querySelector(
  'input[aria-label="显示 / 隐藏网格 快捷键"]',
)!;
await act(async () =>
  gridKey.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "h",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
    }),
  ),
);
assert.equal(customBindings.grid, "Mod+Shift+H");
await click(
  [...document.querySelectorAll("button")].find(
    (n) => n.textContent === "恢复默认",
  )!,
);
assert.equal(customBindings.grid, "G");
console.log(
  "PASS: complete shortcut settings capture combinations, reject conflicts and restore defaults",
);
const providerCalls: any[] = [];
const catalogRefresh = Promise.withResolvers<boolean>();
let freshCatalog = false;
let saved = false;
const providerRequest = async (method: string, args: any) => {
  providerCalls.push({ method, args });
  if (method === "refreshModelCatalog") {
    assert.deepEqual(args, { baseUrl: "http://fixture.invalid/v1", model: "" });
    return catalogRefresh.promise;
  }
  if (method === "modelParameters") {
    assert.deepEqual(Object.keys(args).sort(), [
      "api",
      "apiKey",
      "baseUrl",
      "contextWindow",
      "effort",
      "id",
      "maxOutput",
      "model",
    ]);
    return freshCatalog && args.model === "fixture-new"
      ? { contextWindow: 64000, maxOutput: 16000, vision: true }
      : null;
  }
  return method === "discover"
    ? { ok: true, models: ["fixture-new"] }
    : { ok: true, elapsedMs: 12 };
};
await render(
  <ProviderSettings
    services={[]}
    provider={null}
    busy={false}
    request={providerRequest as any}
    onSaved={async () => {
      saved = true;
    }}
    onClose={() => {}}
  />,
);
await click(
  [...document.querySelectorAll("button")].find(
    (n) => n.textContent === "添加自定义 API",
  )!,
);
assert.ok(
  document.querySelector('[aria-label="协议"]'),
  "An address and key can be entered right away",
);
await pickOption("服务类型", "OpenAI");
assert.equal(document.querySelector('[aria-label="协议"]'), null);
await pickOption("服务类型", "自定义接口");
assert.match(
  document.querySelector('[aria-label="协议"]')!.textContent!,
  /Responses/,
);
await pickOption("协议", "Chat Completions");
const field = (text: string) =>
  [...document.querySelectorAll("label")]
    .find((n) => n.firstChild?.textContent === text)!
    .querySelector("input")!;
const inputValue = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
await inputValue(field("接口地址"), "http://fixture.invalid/v1");
await inputValue(field("API 密钥"), "fake-value");
const modelField = document.querySelector<HTMLInputElement>(
  'input[aria-label="模型"]',
)!;
const parameterSummary = () =>
  document.querySelector<HTMLElement>(".provider-parameters-trigger")!;
assert.ok(
  !providerCalls.some((c) =>
    ["probe", "discover", "refreshModelCatalog"].includes(c.method),
  ),
);
await act(async () => modelField.focus());
assert.equal(modelField.getAttribute("aria-expanded"), "true");
await inputValue(modelField, "fixture");
assert.match(
  parameterSummary().textContent!,
  /上下文暂按 256K.*输出由服务决定/,
);
assert.doesNotMatch(parameterSummary().textContent!, /匹配|附图/);
assert.equal(providerCalls.filter((c) => c.method === "discover").length, 1);
assert.ok(!providerCalls.some((c) => c.method === "probe"));
assert.equal(
  document.querySelector('[role="option"]')!.textContent,
  "fixture-new",
);
await click(document.querySelector('[role="option"]')!);
assert.equal(modelField.value, "fixture-new");
assert.match(parameterSummary().textContent!, /上下文暂按 256K/);
await act(async () => {
  freshCatalog = true;
  catalogRefresh.resolve(true);
});
assert.equal(modelField.value, "fixture-new");
assert.equal(
  providerCalls.filter((c) => c.method === "refreshModelCatalog").length,
  1,
);
assert.match(parameterSummary().textContent!, /上下文 64K.*输出上限 16K/);
await click(
  [...document.querySelectorAll("button")].find(
    (n) => n.textContent === "检测连接",
  )!,
);
assert.match(
  document.querySelector('[role="status"]')!.textContent!,
  /文本请求成功/,
);
await click(parameterSummary());
assert.match(
  document.querySelector(".provider-parameters-body")!.textContent!,
  /自动匹配/,
);
await pickOption("图片输入", "关闭");
assert.match(parameterSummary().textContent!, /自定义.*图片已关闭/);
const resetParameters = () =>
  document.querySelector<HTMLButtonElement>(
    'button[aria-label="重置模型参数"]',
  );
await inputValue(field("服务名称"), "Local");
await click(resetParameters()!);
assert.equal(field("服务名称").value, "Local");
assert.equal(resetParameters(), null);
assert.doesNotMatch(parameterSummary().textContent!, /自定义|图片/);
await inputValue(
  document.querySelector('input[aria-label="上下文窗口"]')!,
  "128000",
);
await inputValue(
  document.querySelector('input[aria-label="最大输出 token"]')!,
  "65536",
);
await pickOption("图片输入", "开启");
await inputValue(modelField, "another");
assert.match(parameterSummary().textContent!, /上下文暂按 256K/);
assert.match(
  document.querySelector(".provider-parameters-body")!.textContent!,
  /未匹配.*图片支持未知/,
);
await inputValue(modelField, "fixture-new");
// Display effective limits while retaining the user's original preferences.
assert.match(parameterSummary().textContent!, /自定义.*上下文 64K.*输出 16K/);
await act(async () =>
  document
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
);
assert.equal(saved, true);
assert.equal(providerCalls.at(-1).method, "configure");
assert.equal(providerCalls.at(-1).args.contextWindow, 128000);
assert.equal(providerCalls.at(-1).args.maxOutput, 65536);
assert.equal(providerCalls.at(-1).args.vision, true);
console.log(
  "PASS: provider discovery/probe and explicit context/image settings reach the configuration API",
);
await act(async () => root.unmount());
assert.deepEqual(errors, []);
await verifyMenusUI();
await verifyDialogFoundation();
await verifyDialogControls();
await verifyRestoredInteractions();
verifyCanvasPaths();
await verifyCanvasTiming();
await verifyCanvasReference();
await verifyLocations();
await verifyStraightWires();
await verifyFilesUI();
await verifyFileClipboard();
await verifyCloseFolder();
await verifyWelcome();
await verifyOpenFiles();
await verifyUpdates();
await verifyExternal();
await verifySimulationOrder();
await verifyDocumentWorkspace();
await verifyFilePreview();
await verifyReferencesUI();
await verifyChatAttachments();
await verifyReferenceLinks();
await verifyDocumentHistory();
await verifyProjectInfoUI();
await verifyConversationSummaries();
await verifyConversationTurns();
await verifyContextUsage();
await verifyAISettings();
await verifySearchControls();
await verifyEditorRequestLifetimes();
await verifyLogicDialog();
await verifyDocumentLoadError();
console.log("All focused UI lifecycle checks passed");

process.exit(0);
