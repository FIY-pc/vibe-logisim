import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { ProjectExportDialog } from "../../../apps/workbench/src/workspace/ProjectExportDialog";
import {
  exportProject,
  previewProjectExport,
} from "../../../apps/workbench/src/workspace/projectExport";
import { createNoticesStore } from "../../../apps/workbench/src/shared/notices";
import { HostError } from "../../../apps/workbench/src/shared/host-error";
import { remember } from "../../../apps/workbench/src/peripherals/binding";
import { ProjectInfo } from "../../../apps/workbench/src/workspace/ProjectInfo";
import { FindDialog } from "../../../apps/workbench/src/editor/FindDialog";
export async function verifyProjectInfoUI() {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const g = globalThis as any,
    previous = g.__command;
  const calls: any[] = [];
  let missing = false;
  let target: string | null = "target-version";
  let trial = "externalLibraries";
  let failure: HostError | undefined;
  const notices = createNoticesStore();
  const start = async (current: typeof doc, include = false) =>
    exportProject(
      await previewProjectExport(current),
      include,
      notices.getState(),
    );
  const answer = async (label: string) => {
    const action = notices.getState().decision?.actions[0];
    assert.equal(action?.label, label);
    if ((await action!.run()) !== false) notices.getState().setDecision(null);
  };
  const exports = () => calls.filter((c) => c.op === "projectExport");
  const includedHint =
    "用原版 Logisim-ITA 2.16 打开 logisim/ 中的电路，请保留整个文件夹。继续编辑请用 project/。";
  const reason = "请将自定义面板的更新方式设为「实时」";
  const unavailableHint = `未生成原版可运行版本：${reason}。请用 Vibe Logisim 打开 project/ 中的电路。`;
  const plainHint = "请发送完整 ZIP，解压后打开 project/ 中的电路。";
  const source = {
    stamp: null,
    artwork: undefined as string | undefined,
    libraries: "one",
    profileKey: "local",
    profile: JSON.stringify({
      version: 1,
      device: "Meter",
      inputs: {},
      outputs: { Value: 4 },
      commit: "",
      extra: "unrelated",
    }),
  };
  g.__desktop = true;
  g.__saveTarget = "/fixture/project.zip";
  g.__command = async (request: any) => {
    calls.push(request);
    if (request.op === "peripheralSource") return source;
    if (request.op === "projectInfo")
      return {
        documentId: request.id,
        revision: request.revision,
        name: "fixture.circ",
        path: "/fixture/fixture.circ",
        dirty: true,
        circuits: 2,
        builtInLibraries: 1,
        libraryRevision: "checked-libraries",
        originalLimitations:
          request.revision === "standard"
            ? []
            : ["自定义面板只保留接线，看不到画面。"],
        libraries: [
          {
            name: "library.circ",
            kind: "file",
            available: !missing,
            error: missing ? "组件库文件不存在" : undefined,
          },
        ],
        issues: missing ? ["missing"] : [],
        exportable: !missing,
        runtimeAvailable: true,
        runtimeVersion: "2.16.2.2.jar",
        sourceStatus: { state: "unchanged" },
      };
    if (request.op === "projectExportPreview") {
      if (missing) throw Error("missing");
      return {
        libraryRevision: "checked-libraries",
        packageRevision: "reviewed-package",
        logisim:
          request.revision === "included"
            ? { status: "available" }
            : request.revision === "unavailable"
              ? { status: "unavailable", reason }
              : null,
      };
    }
    if (request.op === "projectExportTarget") return { revision: target };
    if (request.op === "projectExport") {
      if (failure) throw failure;
      const zip = {
        ...(request.path ? { saved: true } : { data: "UEs=" }),
        name: "fixture.zip",
        verification: { trial },
      };
      if (request.include_logisim && request.revision === "included")
        return {
          ...zip,
          logisim: { status: "included", entry: "logisim/fixture.circ" },
          openingHint: includedHint,
        };
      if (request.include_logisim)
        return {
          ...zip,
          logisim: { status: "unavailable", reason },
          openingHint: unavailableHint,
        };
      return { ...zip, logisim: null, openingHint: plainHint };
    }
    throw Error(`Unexpected request ${request.op}`);
  };
  const doc: any = {
    id: "doc-a",
    revision: "r1",
    name: "fixture.circ",
    dirty: true,
    main: "main",
    libraries: [{ id: "5", descriptor: "#I/O" }],
    circuits: [{ name: "main", components: [] }],
  };
  const showInfo = async (revision: string, circuits = doc.circuits) => {
    await act(async () =>
      root.render(
        <ProjectInfo doc={{ ...doc, revision, circuits }} onClose={() => {}} />,
      ),
    );
    return document.querySelector(".project-info")!;
  };
  const notice = '[aria-label="原版兼容性"]';
  try {
    const carrier = { name: "VibeDisplay_1", displayCarrier: true };
    const withPanel = [...doc.circuits, carrier];
    const dialog = await showInfo(doc.revision, withPanel);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].op,
      "projectInfo",
      "Opening metadata must not start simulation or checks",
    );
    assert.deepEqual(
      Array.from(dialog.querySelectorAll("dl > *"), (el) => el.textContent),
      ["电路", "1", "内置组件库", "1"],
      "File information should count the same visible pages as the rail",
    );
    assert.doesNotMatch(dialog.textContent!, /2\.16\.2\.2\.jar/);
    assert.match(dialog.textContent!, /未保存的改动/);
    assert.equal(dialog.querySelectorAll("[role=checkbox]").length, 0);
    const panel = dialog.querySelector(notice)!;
    assert.equal(
      panel.querySelector("h3")!.textContent,
      "原版 Logisim 兼容性提示",
    );
    assert.match(
      panel.textContent!,
      /直接打开当前文件.*自定义面板.*Vibe Logisim/,
    );
    assert.match(panel.textContent!, /文件 → 导出工程.*附带原版可运行版本/);
    assert.equal(panel.querySelectorAll("li").length, 1);

    const standard = await showInfo("standard", [
      ...doc.circuits,
      { name: carrier.name },
    ]);
    assert.equal(standard.querySelector(notice), null);
    assert.equal(
      standard.querySelector("dd")!.textContent,
      "2",
      "A name alone does not hide a user circuit",
    );
    assert.match(
      standard.querySelector('[aria-label="外部组件库"] li')!.textContent!,
      /library\.circ/,
    );
    await act(async () => root.render(null));
    g.__saveTarget = null;
    await start(doc);
    assert.equal(exports().length, 0);
    assert.equal(notices.getState().decision, null);
    g.__saveTarget = "/fixture/project.zip";
    await start(doc);
    assert.equal(exports().length, 0);
    await answer("替换文件");
    assert.equal(notices.getState().notice, "工程包已导出。");
    const exported = exports()[0];
    assert.equal(exported.id, "doc-a");
    assert.equal(exported.revision, "r1");
    assert.equal(exported.expected_revision, "target-version");
    assert.equal(exported.expected_libraries, "checked-libraries");
    assert.equal(exported.expected_package, "reviewed-package");
    assert.equal(exported.include_logisim, false);
    assert(!("panel" in exported || "artwork" in exported));

    target = null;
    const version = "（含原版 Logisim 可运行版本）";
    const review = "，但主电路未完成自检，建议先打开复核";
    const cases = [
      ["standard", false, "completed", ""],
      ["included", true, "completed", version],
      ["included", false, "completed", ""],
      ["unavailable", false, "completed", ""],
      ["standard", false, "unavailable", review],
      ["included", true, "unavailable", review],
      ["included", true, "externalLibraries", version],
    ] as const;
    const anchor = window.HTMLAnchorElement.prototype;
    const originalClick = anchor.click;
    const downloads: string[] = [];
    anchor.click = function () {
      downloads.push(this.download);
    };
    try {
      for (const desktop of [true, false]) {
        g.__desktop = desktop;
        const done = desktop ? "工程包已导出" : "已开始下载工程包";
        for (const [revision, include, result, detail] of cases) {
          trial = result;
          await start({ ...doc, revision }, include);
          assert.equal(notices.getState().notice, done + detail + "。");
        }
        assert.deepEqual(
          downloads,
          desktop ? [] : cases.map(() => "fixture.zip"),
        );
      }
    } finally {
      anchor.click = originalClick;
      g.__desktop = true;
      trial = "completed";
    }
    assert.equal(notices.getState().decision, null);
    assert.equal(notices.getState().error, "");

    const showExport = async (revision: string, current = doc) => {
      let closed = false;
      await act(async () =>
        root.render(
          <ProjectExportDialog
            key={revision}
            doc={{ ...current, revision }}
            onExport={(plan, include) =>
              exportProject(plan, include, notices.getState())
            }
            onClose={() => {
              closed = true;
            }}
          />,
        ),
      );
      const dialog = document.querySelector(".project-export")!;
      const button = () =>
        dialog.querySelector<HTMLButtonElement>(
          ".dialog-footer button:last-child",
        )!;
      const option =
        dialog.querySelector<HTMLButtonElement>('[role="checkbox"]');
      const click = (element: HTMLElement) => act(async () => element.click());
      return { dialog, button, option, click, closed: () => closed };
    };
    const count = exports().length;
    const plain = await showExport("standard");
    assert.equal(plain.option, null);
    assert.match(plain.dialog.textContent!, /fixture.circ.*ZIP/);
    const live = await showExport("included");
    assert.equal(live.option?.getAttribute("aria-checked"), "true");
    assert.match(
      live.dialog.textContent!,
      /附带原版 Logisim-ITA 2.16 可运行版本.*project\/.*logisim\//,
    );
    assert.doesNotMatch(live.dialog.textContent!, /副本/);
    const body = live.dialog.querySelector<HTMLElement>("[data-autofocus]")!;
    await act(async () => {
      for (const input of [{ repeat: true }, { isComposing: true }]) {
        body.dispatchEvent(
          new window.KeyboardEvent("keydown", {
            bubbles: true,
            key: "Enter",
            ...input,
          }),
        );
      }
    });
    assert.equal(exports().length, count);
    g.__saveTarget = null;
    await live.click(live.button());
    assert.equal(live.closed(), false);
    assert.equal(exports().length, count);
    g.__saveTarget = "/fixture/project.zip";
    await live.click(live.button());
    assert(live.closed() && exports().at(-1).include_logisim);
    const blocked = await showExport("unavailable");
    assert.equal(blocked.option?.getAttribute("aria-checked"), "true");
    assert(blocked.button().disabled);
    assert.match(
      blocked.dialog.querySelector('[role="alert"]')!.textContent!,
      /实时.*取消勾选/,
    );
    await blocked.click(blocked.button());
    await assert.rejects(
      start({ ...doc, revision: "unavailable" }, true),
      /实时/,
    );
    assert.equal(exports().length, count + 1);
    await blocked.click(blocked.option!);
    assert(!blocked.button().disabled);
    assert.doesNotMatch(blocked.dialog.textContent!, /实时|logisim\//);
    await blocked.click(blocked.button());
    assert(blocked.closed() && exports().at(-1).include_logisim === false);
    assert.equal(notices.getState().notice, "工程包已导出。");
    missing = true;
    const retry = await showExport("included");
    assert.match(retry.dialog.textContent!, /missing.*重新检查/);
    missing = false;
    await retry.click(retry.button());
    assert.match(retry.dialog.textContent!, /附带原版 Logisim-ITA/);
    assert.equal(exports().length, count + 2);
    await act(async () => root.render(null));

    const meter = {
      ...doc,
      revision: "with-meter",
      circuits: [
        {
          name: "main",
          components: [
            {
              name: "Meter",
              id: "d",
              library: null,
              location: { x: 30, y: 30 },
            },
            { name: "LED", id: "l", library: "5", location: { x: 100, y: 30 } },
          ],
        },
        { name: "Meter", components: [] },
      ],
    };
    await start(meter);
    assert(
      !("panel" in exports().at(-1)),
      "An adjacent profile with a matching name alone is not an active display",
    );
    source.artwork = JSON.stringify({
      version: 1,
      revision: "old",
      views: { main: { items: ["l"], layout: { positions: {} } } },
    });
    await start({ ...meter });
    assert(!("artwork" in exports().at(-1)));
    const incomplete = await showExport("unavailable", meter);
    assert.match(
      incomplete.dialog.textContent!,
      /实时.*未能读取完整的作品设置/,
    );
    await act(async () => root.render(null));
    source.artwork = undefined;
    const binding = {
      display: "d",
      commit: "",
      pins: ["l"],
      profile: source.profile,
      layout: { positions: { l: { x: 10, y: 22 } } },
    };
    remember(meter, "main", source, binding);
    await start(meter);
    const included = exports().at(-1);
    assert.equal(JSON.parse(included.panel).device, "Meter");
    assert(!included.panel.includes("unrelated"));
    assert.deepEqual(
      JSON.parse(included.artwork).views.main.layout.positions,
      binding.layout.positions,
    );
    assert.equal(notices.getState().decision, null);

    target = null;
    failure = new HostError({
      code: "UNKNOWN",
      message: "disk full",
      retryable: false,
    });
    await assert.rejects(start(meter), /disk full/);
    assert.equal(notices.getState().decision, null);
    failure = undefined;
    missing = true;
    const beforeMissing = exports().length;
    await assert.rejects(start(meter), /missing/);
    assert.equal(exports().length, beforeMissing);
    const broken = await showInfo("r2");
    assert.match(broken.textContent!, /组件库文件不存在/);
    assert.doesNotMatch(broken.textContent!, /导出工程/);
    await act(async () => root.render(null));
    const circuit: any = {
      name: "main",
      components: [
        {
          id: "panel",
          name: "VibeDisplay_1",
          attributes: { label: "比分", vibeDisplay: "{}" },
          location: { x: 100, y: 100 },
        },
        {
          id: "prefix",
          name: "Pin",
          attributes: { label: "clock enable" },
          location: { x: 0, y: 0 },
        },
        {
          id: "exact",
          name: "Pin",
          attributes: { label: "clock" },
          location: { x: 0, y: 0 },
        },
      ],
    };
    let chosen = "";
    await act(async () =>
      root.render(
        <FindDialog
          doc={{ ...doc, circuits: [circuit] }}
          circuit={circuit}
          mode="component"
          onChoose={(_, component) => {
            chosen = component!;
          }}
          onClose={() => {}}
        />,
      ),
    );
    const input =
      document.querySelector<HTMLInputElement>(".find-dialog input")!;
    const find = async (query: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value",
        )!.set!;
        setter.call(input, query);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    for (const query of ["显示器", "custom panel", "自定义面板", "比分"]) {
      await find(query);
      assert.match(
        document.querySelector(".find-results")!.textContent!,
        /比分自定义面板/,
      );
    }
    await find("clock");
    const active = input.getAttribute("aria-activedescendant");
    assert(active);
    assert.match(
      document.getElementById(active)!.textContent!,
      /^clockPin|^clock引脚/,
    );
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    assert.equal(
      chosen,
      "exact",
      "An exact component label ranks before a prefix label",
    );
    console.log(
      "Verified file information does not launch the runtime, ZIP export binds revision and confirms replacement, missing libraries prevent incomplete export, and finder exact-label keyboard selection.",
    );
  } finally {
    await act(async () => root.unmount());
    node.remove();
    g.__command = previous;
    g.__desktop = false;
    delete g.__saveTarget;
  }
}
