import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { exportProject } from "../../../apps/workbench/src/workspace/projectExport";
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
  let failure: HostError | undefined;
  const notices = createNoticesStore();
  const start = (current: typeof doc) =>
    exportProject(current, notices.getState());
  const answer = async (label: string) => {
    const action = notices.getState().decision?.actions[0];
    assert.equal(action?.label, label);
    if ((await action!.run()) !== false) notices.getState().setDecision(null);
  };
  const exports = () => calls.filter((c) => c.op === "projectExport");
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
        originalLimitations: ["picture-only", "standard"].includes(
          request.revision,
        )
          ? []
          : ["自定义面板只保留接线，看不到画面。"],
        hasPictureDisplays: [
          "with-meter",
          "no-compiler",
          "picture-only",
        ].includes(request.revision),
        pictureExportAvailable: request.revision === "with-meter",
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
    if (request.op === "projectExportTarget") return { revision: target };
    if (request.op === "projectExport") {
      if (failure) throw failure;
      return {
        saved: true,
        name: "fixture.zip",
        verification: { trial: "externalLibraries" },
        openingHint: request.native_display
          ? "原版副本 logisim/ 仅适配图片显示器。"
          : "自定义面板需用 Vibe Logisim。",
      };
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
    assert.doesNotMatch(dialog.textContent!, /2\.16\.2\.2\.jar|导出/);
    assert.match(dialog.textContent!, /未保存的改动/);
    assert.equal(dialog.querySelectorAll("[role=checkbox]").length, 0);
    const panel = dialog.querySelector(notice)!;
    assert.equal(
      panel.querySelector("h3")!.textContent,
      "原版 Logisim 兼容性提示",
    );
    assert.match(panel.textContent!, /自定义面板.*Vibe Logisim/);
    assert.equal(panel.querySelectorAll("li").length, 1);

    const picture = await showInfo("picture-only");
    assert.match(
      picture.textContent!,
      /用原版打开此文件时，图片显示器只显示点阵/,
    );
    assert.doesNotMatch(picture.textContent!, /自定义面板/);
    const mixed = await showInfo("with-meter", withPanel);
    const items = mixed.querySelectorAll(notice + " li");
    assert.equal(items.length, 2);
    assert.match(items[0].textContent!, /图片显示器.*覆盖保存会丢失图片/);
    assert.match(items[1].textContent!, /自定义面板/);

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
    assert.equal(
      notices.getState().notice,
      "工程包已导出。已核对解压文件（含外部库，未自动试跑）。自定义面板需用 Vibe Logisim。",
    );
    const exported = exports()[0];
    assert.equal(exported.id, "doc-a");
    assert.equal(exported.revision, "r1");
    assert.equal(exported.expected_revision, "target-version");
    assert.equal(exported.expected_libraries, "checked-libraries");
    assert(
      !(
        "panel" in exported ||
        "native_display" in exported ||
        "artwork" in exported
      ),
    );

    target = null;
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
    assert.match(notices.getState().notice, /原版副本.*仅适配图片显示器/);
    assert.equal(exports().at(-1).native_display, true);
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
    assert.match(notices.getState().notice, /未能读取完整的作品设置/);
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
    assert.equal(included.native_display, true);
    assert.equal(notices.getState().decision, null);

    const previous = exports().length;
    await start({ ...meter, revision: "no-compiler" });
    assert.match(
      notices.getState().decision!.message,
      /只能显示点阵.*自定义面板/,
    );
    assert.equal(
      exports().length,
      previous,
      "An incomplete native copy requires a decision",
    );
    await answer("仅导出 Vibe 工程");
    assert.doesNotMatch(notices.getState().notice, /原版副本/);
    assert(!("native_display" in exports().at(-1)));

    target = "replace-this";
    failure = new HostError({
      code: "UNKNOWN",
      message: "picture compile failed",
      context: "pictureCopy",
      retryable: false,
    });
    await start(meter);
    await answer("替换文件");
    assert.equal(exports().at(-1).native_display, true);
    failure = undefined;
    await answer("仅导出 Vibe 工程");
    const fallback = exports().at(-1);
    assert.equal(fallback.expected_revision, "replace-this");
    assert.equal(fallback.expected_libraries, "checked-libraries");
    assert.equal(fallback.panel, included.panel);
    assert.equal(fallback.artwork, included.artwork);
    assert(!("native_display" in fallback));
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
