import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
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
  g.__desktop = true;
  g.__saveTarget = "/fixture/project.zip";
  g.__command = async (request: any) => {
    calls.push(request);
    if (request.op === "peripheralSource")
      return {
        stamp: null,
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
    if (request.op === "projectInfo")
      return {
        documentId: request.id,
        revision: request.revision,
        name: "fixture.circ",
        path: "/fixture/fixture.circ",
        dirty: true,
        circuits: 2,
        builtInLibraries: 1,
        hasPictureDisplays: ["with-meter", "no-compiler"].includes(
          request.revision,
        ),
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
        runtimeVersion: null,
        sourceStatus: { state: "unchanged" },
      };
    if (request.op === "projectExportTarget")
      return { revision: "target-version" };
    if (request.op === "projectExport")
      return { saved: true, name: "fixture.zip" };
    throw Error(`Unexpected request ${request.op}`);
  };
  const doc: any = {
    id: "doc-a",
    revision: "r1",
    name: "fixture.circ",
    dirty: true,
    main: "main",
    circuits: [{ name: "main", components: [] }],
  };
  const button = (text: string) =>
    Array.from(document.querySelectorAll(".project-info button")).find(
      (b) => b.textContent === text,
    )!;
  try {
    await act(async () =>
      root.render(<ProjectInfo doc={doc} onClose={() => {}} />),
    );
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].op,
      "projectInfo",
      "Opening metadata must not start simulation or checks",
    );
    assert.match(
      document.querySelector(".project-info")!.textContent!,
      /尚未载入/,
    );
    assert.match(
      document.querySelector(".project-info")!.textContent!,
      /未保存的改动/,
    );
    await act(async () => button("导出工程 ZIP…").click());
    assert(
      !calls.some((c) => c.op === "projectExport"),
      "Existing target needs explicit replacement confirmation",
    );
    await act(async () => button("替换文件").click());
    const exported = calls.find((c) => c.op === "projectExport");
    assert.equal(exported.id, "doc-a");
    assert.equal(exported.revision, "r1");
    assert.equal(exported.expected_revision, "target-version");
    assert(!("panel" in exported));
    assert(!("native_display" in exported));
    assert(!document.querySelector('[aria-label="图片显示器"]'));
    const meter = {
      ...doc,
      revision: "with-meter",
      circuits: [
        { name: "main", components: [{ name: "Meter", id: "d" }] },
        { name: "Meter", components: [] },
      ],
    };
    await act(async () =>
      root.render(<ProjectInfo doc={meter} onClose={() => {}} />),
    );
    const check = document.querySelector<HTMLElement>(
      ".project-panel [role=checkbox], .project-panel input",
    )!;
    assert(check);
    assert.notEqual(check.getAttribute("aria-checked"), "true");
    await act(async () => check.click());
    const native = document.querySelector<HTMLElement>(
      '[aria-label="图片显示器"] [role=checkbox]',
    )!;
    assert.equal(native.getAttribute("aria-checked"), "true");
    await act(async () => button("导出工程 ZIP…").click());
    await act(async () => button("替换文件").click());
    const included = calls.find(
      (c) => c.op === "projectExport" && c.revision === "with-meter",
    );
    assert.equal(JSON.parse(included.panel).device, "Meter");
    assert(!included.panel.includes("unrelated"));
    assert.equal(included.native_display, true);
    await act(async () => native.click());
    assert.equal(native.getAttribute("aria-checked"), "false");
    assert.match(
      document.querySelector(".project-info")!.textContent!,
      /丢失图片/,
    );
    assert.doesNotMatch(
      document.querySelector(".project-info")!.textContent!,
      /工程包已导出/,
    );
    await act(async () => button("导出工程 ZIP…").click());
    await act(async () => button("替换文件").click());
    const optOut = calls.filter((c) => c.op === "projectExport").at(-1);
    assert(!("native_display" in optOut));
    assert.equal(included.panel, optOut.panel);
    await act(async () =>
      root.render(
        <ProjectInfo
          doc={{ ...doc, revision: "no-compiler" }}
          onClose={() => {}}
        />,
      ),
    );
    const disabled = document.querySelector<HTMLButtonElement>(
      '[aria-label="图片显示器"] [role=checkbox]',
    )!;
    assert(disabled.disabled);
    assert.equal(disabled.getAttribute("aria-checked"), "false");
    assert(!button("导出工程 ZIP…").disabled);
    await act(async () => button("导出工程 ZIP…").click());
    await act(async () => button("替换文件").click());
    const ordinary = calls.filter((c) => c.op === "projectExport").at(-1);
    assert.equal(ordinary.revision, "no-compiler");
    assert(!("native_display" in ordinary));
    assert(!("panel" in ordinary));
    missing = true;
    await act(async () =>
      root.render(
        <ProjectInfo doc={{ ...doc, revision: "r2" }} onClose={() => {}} />,
      ),
    );
    assert(button("导出工程 ZIP…").disabled);
    assert.match(
      document.querySelector(".project-info")!.textContent!,
      /组件库文件不存在/,
    );
    await act(async () => root.render(null));
    const circuit: any = {
      name: "main",
      components: [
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
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(input, "clock");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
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
