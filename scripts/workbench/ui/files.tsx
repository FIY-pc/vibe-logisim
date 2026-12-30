import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { Files } from "../../../apps/workbench/src/workspace/Files";
import { clickMenuItem, openMenu } from "./workbench";

export async function verifyFilesUI() {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const g = globalThis as any,
    previousCommand = g.__command,
    previousPoint = document.elementFromPoint;
  let blockUndo = true,
    alreadyUndone = false,
    detailFails = false;
  const folder = {
    id: "fixture-project",
    path: "/fixture/project",
    name: "project",
  };
  const entry = (name: string, directory = false, parent = "") => ({
    name,
    directory,
    path: parent ? parent + "/" + name : name,
    size: 0,
  });
  const rows: Record<string, any[]> = {
    "": [
      entry("dir", true),
      entry("main.circ"),
      entry("notes.PDF"),
      entry("slides.PPTX"),
      entry("readme.txt"),
    ],
    dir: [entry("child.circ", false, "dir")],
  };
  const calls: any[] = [],
    opened: string[] = [],
    previews: any[] = [],
    errors: unknown[] = [],
    references: string[][] = [];
  let conflict = true;
  let extraImportItems: any[] = [];
  g.__desktop = true;
  g.__command = async (request: any) => {
    calls.push(request);
    if (request.op === "folderList")
      return { folder, entries: rows[request.path] ?? [] };
    if (request.op === "folderRename") {
      const source = Object.values(rows)
        .flat()
        .find((e) => e.path === request.from);
      assert(source);
      rows[request.from.split("/").slice(0, -1).join("/")] = rows[
        request.from.split("/").slice(0, -1).join("/")
      ].filter((e) => e.path !== request.from);
      const parent = request.to.split("/").slice(0, -1).join("/");
      rows[parent] ??= [];
      rows[parent].push({
        ...source,
        path: request.to,
        name: request.to.split("/").at(-1),
      });
      return {};
    }
    if (request.op === "folderImportPrepare")
      return {
        id: "fixture-plan",
        items: [
          {
            index: 0,
            name: "new.circ",
            path: "dir/new.circ",
            directory: false,
            conflict,
            replaceable: true,
          },
          ...extraImportItems,
        ],
      };
    if (request.op === "folderImportApply") {
      if (!rows.dir.some((e) => e.name === "new.circ"))
        rows.dir.push(entry("new.circ", false, "dir"));
      return { imported: ["dir/new.circ"] };
    }
    if (request.op === "folderImportCancel") return {};
    if (request.op === "folderHistory")
      return [
        {
          id: "change-1",
          title: "导入文件",
          at: 1,
          undoable: !alreadyUndone,
          undone: alreadyUndone,
          files: [
            { path: "dir/new.circ", kind: "modified" },
            { path: "manual.txt", kind: "added" },
            { path: "old/handout.md", kind: "deleted" },
          ],
        },
        {
          id: "change-2",
          title: "移动文件",
          at: 0,
          undoable: true,
          movement: { from: "a", to: "b" },
          files: [
            { path: "a", kind: "deleted" },
            { path: "b", kind: "added" },
          ],
        },
      ];
    if (request.op === "folderHistoryDetail") {
      if (detailFails) throw new Error("History read failed");
      return {
        before: { kind: "text", text: "before fixture" },
        after: { kind: "text", text: "after fixture" },
      };
    }
    if (request.op === "folderHistoryUndo") {
      if (blockUndo)
        throw new Error("文件在此之后又有改动，未覆盖当前内容。\nmanual.txt");
      alreadyUndone = true;
      return { restored: true };
    }
    if (request.op === "folderPreview")
      return {
        path: request.path,
        folderId: folder.id,
        revision: "notes-v1",
        pathVersion: 7,
        mime: "application/pdf",
        data: "JVBERi0xLjc=",
      };
    if (request.op === "folderRead")
      return {
        path: "/fixture/project/readme.txt",
        relativePath: "readme.txt",
        folderId: folder.id,
        revision: "immutable-digest",
        text: "fixture text",
      };
    throw new Error("Unexpected Files request: " + request.op);
  };
  const button = (label: string, scope: ParentNode = document) => {
    const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) =>
        b.getAttribute("aria-label") === label ||
        b.textContent?.trim() === label,
    );
    assert(found, "button " + label);
    return found;
  };
  const row = (path: string) => {
    const found = [
      ...node.querySelectorAll<HTMLButtonElement>('[role="treeitem"]'),
    ].find((b) => b.dataset.tip === path);
    assert(found, "tree row " + path);
    return found;
  };
  const key = async (key: string, code = key) => {
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          code,
          bubbles: true,
          cancelable: true,
        }),
      );
      document.dispatchEvent(
        new KeyboardEvent("keyup", { key, code, bubbles: true }),
      );
    });
    // Headless Tree restores DOM focus after the state-driven rows commit.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
  };
  const click = async (label: string) => act(async () => button(label).click());
  const flush = async () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  try {
    await act(async () =>
      root.render(
        <Files
          folder={folder}
          activePath="/fixture/project/main.circ"
          onFolder={() => {}}
          onOpen={(p) => opened.push(p)}
          onPreview={(p) => previews.push(p)}
          onError={(e) => errors.push(e)}
          onReference={(paths) => references.push(paths)}
          onRename={async () => {}}
        />,
      ),
    );
    await flush();
    await act(async () => row("dir").focus());
    await key("ArrowRight");
    await key("ArrowDown");
    assert.equal(
      (document.activeElement as HTMLElement).dataset.tip,
      "dir/child.circ",
    );
    assert.equal(
      opened.length,
      0,
      "Keyboard selection must not open documents",
    );
    assert.equal(row("dir/child.circ").getAttribute("aria-level"), "2");
    assert(row("dir/child.circ").closest('[role="group"]'));
    assert.equal(
      node.querySelectorAll('[role="treeitem"][tabindex="0"]').length,
      1,
    );
    await key("Enter");
    assert.deepEqual(opened, ["/fixture/project/dir/child.circ"]);
    await key("ArrowLeft");
    assert.equal((document.activeElement as HTMLElement).dataset.tip, "dir");
    await key("End");
    assert.equal(
      (document.activeElement as HTMLElement)?.dataset.tip,
      "readme.txt",
    );
    await key("Home");
    assert.equal((document.activeElement as HTMLElement)?.dataset.tip, "dir");
    await key("r", "KeyR");
    await flush();
    assert.equal(
      document.activeElement?.getAttribute("aria-label"),
      "按名称定位文件",
    );
    await key("Escape");
    assert.equal(
      (document.activeElement as HTMLElement)?.dataset.tip,
      "readme.txt",
    );
    assert.equal(previews.length, 0, "Typeahead only moves selection");
    await key("Home");
    await key("F2");
    assert(
      document
        .querySelector('[role="dialog"][aria-label="重命名"]')
        ?.getAttribute("data-state") === "open",
    );
    await click("取消");
    // Let the dialog finish returning focus before issuing another command.
    await flush();
    await click("定位当前文件");
    await flush();
    assert.equal(
      (document.activeElement as HTMLElement).dataset.tip,
      "main.circ",
    );
    assert.equal(row("main.circ").getAttribute("aria-current"), "page");
    await key("Delete");
    assert(
      document.querySelector('[role="alertdialog"][aria-label="移入回收站"]'),
    );
    await click("取消");
    assert(!calls.some((c) => c.op === "folderTrash"));
    document.elementFromPoint = () => row("dir");
    await act(async () =>
      row("main.circ").dispatchEvent(
        new PointerEvent("pointerdown", {
          pointerType: "mouse",
          button: 0,
          clientX: 10,
          clientY: 10,
          bubbles: true,
        }),
      ),
    );
    await act(async () =>
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerType: "mouse",
          clientX: 40,
          clientY: 20,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await act(async () =>
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          pointerType: "mouse",
          clientX: 40,
          clientY: 20,
          bubbles: true,
        }),
      ),
    );
    await flush();
    assert(
      calls.some(
        (c) =>
          c.op === "folderRename" &&
          c.from === "main.circ" &&
          c.to === "dir/main.circ",
      ),
    );
    assert.equal(opened.length, 1, "Moving a file must not also open it");
    assert(row("dir/main.circ"));
    // Exercise the actual subscription. Distinct native units must hit the
    // same CSS row, even if the pointer crosses monitors between drops.
    const oldPlatform = navigator.platform;
    const oldScale = window.devicePixelRatio;
    let position: number[] = [];
    document.elementFromPoint = (x, y) => {
      position = [x, y];
      return x === 40 && y === 80 ? row("dir") : null;
    };
    assert.equal(typeof g.__fileDropHandler, "function");
    async function dropOnRow(
      platform: string,
      scale: number,
      x: number,
      y: number,
    ) {
      Object.defineProperty(navigator, "platform", {
        value: platform,
        configurable: true,
      });
      Object.defineProperty(window, "devicePixelRatio", {
        value: scale,
        configurable: true,
      });
      position = [];
      await act(async () =>
        g.__fileDropHandler({
          payload: {
            type: "drop",
            paths: ["/outside/new.circ"],
            position: { x, y },
          },
        }),
      );
      assert.deepEqual(position, [40, 80], platform + " at " + scale);
      assert(document.querySelector('[aria-label="文件同名冲突"]'));
    }
    await dropOnRow("Win32", 2, 80, 160);
    const prepare = calls.find((c) => c.op === "folderImportPrepare");
    assert.equal(prepare.destination, "dir");
    assert.deepEqual(prepare.sources, ["/outside/new.circ"]);
    const dialog = document.querySelector('[aria-label="文件同名冲突"]');
    assert(dialog?.textContent?.includes("替换现有文件？"));
    assert(dialog?.textContent?.includes("dir/new.circ"));
    assert(!dialog?.querySelector('[role="combobox"]'));
    assert.equal(document.activeElement?.textContent, "取消");
    assert(
      !calls.some((c) => c.op === "folderImportApply"),
      "Conflicts must wait for an explicit action",
    );
    await click("替换");
    await flush();
    assert.equal(
      calls.find((c) => c.op === "folderImportApply").choices[0].action,
      "replace",
    );
    for (const [platform, scale, x, y] of [
      ["Linux x86_64", 2, 40, 80],
      ["Linux x86_64", 1.5, 40, 80],
      ["MacIntel", 2, 40, 80],
      ["Win32", 1.5, 60, 120],
    ] as const) {
      await dropOnRow(platform, scale, x, y);
      await click("取消");
    }
    Object.defineProperty(navigator, "platform", {
      value: oldPlatform,
      configurable: true,
    });
    Object.defineProperty(window, "devicePixelRatio", {
      value: oldScale,
      configurable: true,
    });

    document.elementFromPoint = () => row("dir");
    const drop = async () => {
      await act(async () =>
        g.__fileDropHandler({
          payload: {
            type: "drop",
            paths: ["/outside/new.circ"],
            position: { x: 40, y: 80 },
          },
        }),
      );
      await flush();
    };
    extraImportItems = [
      {
        index: 1,
        name: "other.circ",
        path: "dir/other.circ",
        conflict: true,
        replaceable: true,
        directory: false,
      },
      {
        index: 2,
        name: "folder",
        path: "dir/folder",
        conflict: true,
        replaceable: false,
        directory: true,
      },
      {
        index: 3,
        name: "fresh.txt",
        path: "dir/fresh.txt",
        conflict: false,
        replaceable: false,
        directory: false,
      },
    ];
    await drop();
    const applyCount = calls.filter((c) => c.op === "folderImportApply").length;
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click(),
    );
    await click("替换");
    assert.equal(
      calls.filter((c) => c.op === "folderImportApply").length,
      applyCount,
      "No file is published while a conflict remains unresolved",
    );
    assert(
      document
        .querySelector('[aria-label="文件同名冲突"]')
        ?.textContent?.includes("dir/folder"),
    );
    assert(
      ![...document.querySelectorAll("button")].some(
        (b) => b.textContent === "替换",
      ),
      "Unsupported replacements are not offered",
    );
    await click("跳过");
    await flush();
    assert.deepEqual(
      calls.filter((c) => c.op === "folderImportApply").at(-1).choices,
      [
        { index: 0, action: "replace" },
        { index: 1, action: "replace" },
        { index: 2, action: "skip" },
        { index: 3, action: "keepBoth" },
      ],
    );
    await drop();
    await click("保留两者");
    await click("取消");
    assert.equal(
      calls.filter((c) => c.op === "folderImportApply").length,
      applyCount + 1,
      "Cancelling after an earlier choice cancels the entire staged batch",
    );
    await drop();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click(),
    );
    await click("保留两者");
    await flush();
    assert(
      calls
        .filter((c) => c.op === "folderImportApply")
        .at(-1)
        .choices.every((choice: any) => choice.action === "keepBoth"),
    );
    extraImportItems = [];

    // A stationary pointer must continue scrolling in either direction. Use a
    // deterministic animation clock, not repeated pointermove events.
    const oldRAF = globalThis.requestAnimationFrame,
      oldCancelRAF = globalThis.cancelAnimationFrame;
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0,
      time = 0;
    globalThis.requestAnimationFrame = (callback) => {
      frames.set(++frameId, callback);
      return frameId;
    };
    globalThis.cancelAnimationFrame = (id) => {
      frames.delete(id);
    };
    const tick = async () =>
      act(async () => {
        time += 16;
        const callbacks = [...frames.values()];
        frames.clear();
        callbacks.forEach((callback) => callback(time));
      });
    const tree = node.querySelector<HTMLElement>(".file-tree")!;
    const oldRect = tree.getBoundingClientRect;
    tree.getBoundingClientRect = () => new DOMRect(0, 100, 200, 300);
    tree.scrollTop = 500;
    try {
      await act(async () =>
        row("readme.txt").dispatchEvent(
          new PointerEvent("pointerdown", {
            pointerType: "mouse",
            button: 0,
            clientX: 20,
            clientY: 300,
            bubbles: true,
          }),
        ),
      );
      await act(async () =>
        window.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerType: "mouse",
            clientX: 20,
            clientY: 145,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await tick();
      await tick();
      const firstScroll = tree.scrollTop;
      await tick();
      await tick();
      assert(
        tree.scrollTop < firstScroll && firstScroll < 500,
        "Held drag scrolls upwards before reaching the old 35px edge zone",
      );
      await act(async () =>
        window.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerType: "mouse",
            clientX: 20,
            clientY: 250,
            bubbles: true,
          }),
        ),
      );
      const middleScroll = tree.scrollTop;
      await tick();
      await tick();
      assert.equal(
        tree.scrollTop,
        middleScroll,
        "The middle stays available for drops",
      );
      await act(async () =>
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
      );
      const cancelledScroll = tree.scrollTop;
      await tick();
      assert.equal(tree.scrollTop, cancelledScroll, "Escape stops scrolling");
      assert(!node.querySelector(".file-dragging"));
      await act(async () =>
        g.__fileDropHandler({
          payload: { type: "over", position: { x: 20, y: 399 } },
        }),
      );
      await tick();
      await tick();
      await tick();
      assert(
        tree.scrollTop > cancelledScroll,
        "A held native drag keeps scrolling downwards",
      );
      await act(async () =>
        g.__fileDropHandler({
          payload: { type: "over", position: { x: 250, y: 399 } },
        }),
      );
      const outsideScroll = tree.scrollTop;
      await tick();
      await tick();
      assert.equal(
        tree.scrollTop,
        outsideScroll,
        "Dragging beside the tree does not scroll it",
      );
      await act(async () =>
        g.__fileDropHandler({ payload: { type: "leave" } }),
      );
      assert.equal(frames.size, 0, "Leaving tears down the animation loop");
    } finally {
      globalThis.requestAnimationFrame = oldRAF;
      globalThis.cancelAnimationFrame = oldCancelRAF;
      tree.getBoundingClientRect = oldRect;
    }
    const prepared = calls.filter((c) => c.op === "folderImportPrepare").length;
    document.elementFromPoint = () => null;
    await act(async () =>
      g.__fileDropHandler({
        payload: {
          type: "drop",
          paths: ["/outside/ignored"],
          position: { x: 1, y: 1 },
        },
      }),
    );
    assert.equal(
      calls.filter((c) => c.op === "folderImportPrepare").length,
      prepared,
      "Dropping outside Files never imports into an accidental destination",
    );
    conflict = false;
    g.__pickedFiles = ["/outside/picked-folder"];
    await openMenu("文件夹操作", node);
    await clickMenuItem("导入文件夹…");
    await flush();
    assert(
      calls.some(
        (c) =>
          c.op === "folderImportPrepare" &&
          c.sources[0] === "/outside/picked-folder" &&
          c.destination === "",
      ),
    );
    await act(async () => row("readme.txt").click());
    assert.equal(previews.at(-1).revision, "immutable-digest");
    assert.equal(previews.at(-1).path, "readme.txt");
    assert.equal(previews.at(-1).folderId, folder.id);
    await act(async () => row("notes.PDF").click());
    assert.deepEqual(calls.at(-1), {
      op: "folderPreview",
      folder_id: folder.id,
      path: "notes.PDF",
    });
    assert.equal(previews.at(-1).mime, "application/pdf");
    assert.equal(previews.at(-1).data, "JVBERi0xLjc=");
    assert.equal(previews.at(-1).pathVersion, 7);
    const before = calls.length;
    await act(async () => row("slides.PPTX").click());
    assert.equal(
      calls.length,
      before,
      "Never request a binary archive as text",
    );
    assert.equal(previews.at(-1).location, folder.path + "/slides.PPTX");
    assert.match(previews.at(-1).unavailable, /暂不支持在工作台内预览此文件/);
    assert.equal(previews.at(-1).data, undefined);
    await openMenu("文件夹操作", node);
    await clickMenuItem("文件改动…");
    await click("修改dir/new.circ");
    await flush();
    assert(
      document
        .querySelector(".file-history-comparison")
        ?.textContent?.includes("before fixture"),
    );
    assert(
      document
        .querySelector(".file-history-comparison")
        ?.textContent?.includes("after fixture"),
    );
    await click("撤销 3 项…");
    const scope = () => document.querySelector(".file-undo-scope")!;
    assert.equal(scope().querySelectorAll("li").length, 3);
    assert.match(
      scope().textContent!,
      /还原内容dir\/new.circ.*移除新增项manual.txt.*恢复删除项old\/handout.md/,
    );
    assert(!scope().textContent!.includes("移动文件"));
    assert.equal(document.activeElement?.textContent, "取消");
    await click("取消");
    assert(!calls.some((c) => c.op === "folderHistoryUndo"));
    await act(async () =>
      document
        .querySelectorAll<HTMLButtonElement>(".file-history-group")[1]
        .click(),
    );
    await click("移回原处…");
    assert.match(scope().textContent!, /从b移回a/);
    assert(!scope().textContent!.includes("移除"));
    await click("取消");
    await act(async () =>
      document
        .querySelectorAll<HTMLButtonElement>(".file-history-group")[0]
        .click(),
    );
    detailFails = true;
    await click("新增manual.txt");
    assert(
      document
        .querySelector(".file-history-detail")
        ?.textContent?.includes("History read failed"),
    );
    assert(button("撤销 3 项…").disabled);
    detailFails = false;
    await click("重试读取");
    await click("撤销 3 项…");
    await click("撤销并写入");
    assert.match(
      document.querySelector(".decision-dialog")!.textContent!,
      /在此之后又有改动.*\nmanual.txt/,
    );
    assert(!alreadyUndone);
    blockUndo = false;
    await click("撤销并写入");
    assert.deepEqual(
      calls
        .filter((c) => c.op === "folderHistoryUndo")
        .map((c) => [c.id, c.folder_id]),
      [
        ["change-1", folder.id],
        ["change-1", folder.id],
      ],
    );
    assert(
      document
        .querySelector(".file-history-footer")
        ?.textContent?.includes("已撤销"),
    );
    assert(!document.querySelector(".decision-dialog"));
    await click("关闭");
    await flush();
    assert.equal(
      document.activeElement?.getAttribute("aria-label"),
      "文件夹操作",
      "History returns focus to its menu trigger",
    );

    // Removing the focused file during refresh leaves a usable keyboard tree.
    await act(async () => row("readme.txt").focus());
    rows[""] = rows[""].filter((entry) => entry.path !== "readme.txt");
    await key("F5");
    await flush();
    assert.equal((document.activeElement as HTMLElement)?.dataset.tip, "dir");
    assert.equal(
      node.querySelectorAll('[role="treeitem"][tabindex="0"]').length,
      1,
    );
    await key("ArrowDown");
    assert.equal(
      (document.activeElement as HTMLElement)?.dataset.tip,
      "dir/child.circ",
    );

    const referenceZone = document.createElement("div");
    referenceZone.setAttribute("data-reference-drop", "");
    node.append(referenceZone);
    document.elementFromPoint = () => referenceZone;
    await act(async () => {
      row("dir/child.circ").dispatchEvent(
        new PointerEvent("pointerdown", {
          pointerType: "mouse",
          button: 0,
          clientX: 10,
          clientY: 10,
          bubbles: true,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerType: "mouse",
          clientX: 40,
          clientY: 20,
          bubbles: true,
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          pointerType: "mouse",
          clientX: 40,
          clientY: 20,
          bubbles: true,
        }),
      );
    });
    assert.deepEqual(
      references,
      [["dir/child.circ"]],
      "Internal reference drops retain the relative file path",
    );
    referenceZone.remove();

    // An unresolved expansion belongs to its folder identity, even if another
    // folder opens before the host replies. A collapsed loading folder stays closed.
    await act(async () => row("dir").focus());
    await key("ArrowLeft");
    let resolveListing!: (value: any) => void;
    const originalCommand = g.__command;
    g.__command = (request: any) =>
      request.op === "folderList" && request.path === "dir"
        ? new Promise((resolve) => {
            resolveListing = resolve;
          })
        : originalCommand(request);
    await key("ArrowRight");
    assert.equal(typeof resolveListing, "function");
    assert.equal(row("dir").getAttribute("aria-expanded"), "true");
    await key("ArrowLeft");
    assert.equal(row("dir").getAttribute("aria-expanded"), "false");
    const nextFolder = {
      id: "next-project",
      path: "/fixture/next",
      name: "next",
    };
    g.__command = async () => ({
      folder: nextFolder,
      entries: [entry("fresh.circ")],
    });
    await act(async () =>
      root.render(
        <Files
          folder={nextFolder}
          onFolder={() => {}}
          onOpen={(path) => opened.push(path)}
          onPreview={(preview) => previews.push(preview)}
          onError={(error) => errors.push(error)}
          onRename={async () => {}}
        />,
      ),
    );
    await flush();
    await act(async () =>
      resolveListing({ folder, entries: [entry("late.circ", false, "dir")] }),
    );
    await flush();
    assert.equal(node.querySelectorAll('[role="treeitem"]').length, 1);
    assert(row("fresh.circ"));
    assert(!node.textContent?.includes("late.circ"));
    await act(async () => row("fresh.circ").focus());
    await key("Enter");
    assert.equal(opened.at(-1), "/fixture/next/fresh.circ");
    assert.deepEqual(errors, []);
    console.log(
      "PASS: Headless Tree async hierarchy/stale-folder isolation, roles/keyboard/typeahead/refresh focus, pointer move/reference, native drop destination/scale, import conflicts and dialog history/undo/focus",
    );
  } finally {
    await act(async () => root.unmount());
    node.remove();
    g.__desktop = false;
    g.__command = previousCommand;
    delete g.__pickedFiles;
    document.elementFromPoint = previousPoint;
  }
}
