import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { ExternalConnection } from "../../../apps/workbench/src/external/ExternalConnection";
import { launchCommand } from "../../../apps/workbench/src/external/commands";

export async function verifyExternal() {
  const invitation = {
    id: "window",
    invitation: "invitation",
    executable: "/a b/Vibe's App",
  };
  const windows = {
    ...invitation,
    executable: "C:\\电路 & 100%\\Vibe’s Logisim\\app.exe",
  };
  const raw = JSON.parse(launchCommand(windows, "MCP JSON", true));
  assert.deepEqual(raw.mcpServers.vibe_logisim, {
    command: windows.executable,
    args: ["--mcp", windows.invitation],
  });
  for (const client of ["Codex", "Claude Code"] as const) {
    const posix = launchCommand(invitation, client, false);
    assert(posix.includes("Vibe'\\''s App"));
    const command = launchCommand(windows, client, true);
    assert(!command.includes("window"));
    const literal = command.split("'")[3];
    assert(!/[&’%]/.test(literal));
    const config = literal.replaceAll('\\"', '"');
    const path =
      client === "Codex"
        ? JSON.parse(config.split("command=")[1].split(",args=")[0])
        : JSON.parse(config).mcpServers.vibe_logisim.command;
    assert.equal(path, windows.executable);
  }

  const g = globalThis as any;
  const previous = {
    desktop: g.__desktop,
    invoke: g.__nativeInvoke,
    clipboard: Object.getOwnPropertyDescriptor(navigator, "clipboard"),
  };
  const copied: string[] = [];
  let denyCopy = false;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (denyCopy) throw new Error("Clipboard unavailable");
        copied.push(text);
      },
    },
  });
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const workbench = createWorkbench();
  const { documents, editor, files } = workbench.stores;
  const doc: any = {
    id: "file",
    name: "sample.circ",
    path: "C:\\course\\lab1\\sample.circ",
    main: "main",
    revision: "r1",
    circuits: [
      { name: "main", components: [], wires: [] },
      {
        name: "parent",
        components: [{ id: "child", name: "main" }],
        wires: [],
      },
    ],
  };
  documents.getState().update(doc);
  const calls: any[] = [];
  const channels: any[] = [];
  let holdOpen: Promise<typeof invitation> | undefined;
  let holdApproval: Promise<void> | undefined;
  g.__nativeInvoke = async (name: string, args: any) => {
    calls.push({ name, ...args });
    if (name === "external_open") {
      channels.push(args.channel);
      return holdOpen || invitation;
    }
    if (name === "external_approve") return holdApproval;
    if (name === "external_review")
      return {
        id: args.token,
        circuit: "main",
        autoSave: args.token === "project",
        hadUnsavedChanges: args.token === "project",
        reason: "<em>local</em>",
        checks:
          args.token === "next"
            ? {
                before: {
                  passed: 1,
                  failed: 1,
                  rows: [
                    {
                      index: 1,
                      inputs: { A: 0 },
                      expected: { X: 1, Y: 1 },
                      outputs: { X: { value: 1 }, Y: { value: 0 } },
                      status: "failed",
                    },
                    {
                      index: 0,
                      inputs: { A: 1 },
                      expected: { X: 1 },
                      outputs: { X: { value: 1 } },
                      status: "passed",
                    },
                  ],
                },
                after: {
                  passed: 0,
                  failed: 2,
                  rows: [
                    {
                      index: 0,
                      inputs: { A: 1 },
                      expected: { X: 1 },
                      outputs: { X: { value: 0 } },
                      status: "failed",
                      regressedOutputs: ["X"],
                    },
                    {
                      index: 1,
                      inputs: { A: 0 },
                      expected: { X: 1, Y: 1 },
                      outputs: { X: { value: 0 }, Y: { value: 1 } },
                      status: "failed",
                      regressedOutputs: ["X"],
                    },
                  ],
                },
              }
            : null,
        timing:
          args.token === "next"
            ? {
                inputs: { A: 1 },
                events: [{ tick: 2, input: "A", value: 0 }],
                ports: [
                  {
                    component: "c1",
                    port: 0,
                    part: "Counter",
                    at: { x: 50, y: 20 },
                    beforeAt: { x: 0, y: 40 },
                    afterAt: { x: 0, y: 20 },
                  },
                ],
                before: {
                  requestedTicks: 3,
                  completed: false,
                  oscillating: true,
                  throughTick: 1,
                  passed: 0,
                  checks: [
                    {
                      tick: 1,
                      component: "c1",
                      port: 0,
                      expected: 1,
                      status: "failed",
                      value: 1,
                    },
                    {
                      tick: 3,
                      component: "c1",
                      port: 0,
                      expected: 2,
                      status: "unreached",
                      value: null,
                    },
                  ],
                },
                after: {
                  requestedTicks: 3,
                  completed: true,
                  oscillating: false,
                  throughTick: 3,
                  passed: 2,
                  checks: [
                    {
                      tick: 1,
                      component: "c1",
                      port: 0,
                      expected: 1,
                      status: "passed",
                      value: 1,
                    },
                    {
                      tick: 3,
                      component: "c1",
                      port: 0,
                      expected: 2,
                      status: "passed",
                      value: 2,
                    },
                  ],
                },
              }
            : null,
        pictures: {
          before: "before.png",
          after: "after.png",
          beforeAreas: [],
          areas: [],
          widthBefore: 0,
          widthAfter: [],
        },
        delta: {
          added: [{ from: { x: 0, y: 0 }, to: { x: 10, y: 0 } }],
          removed: [],
          attributes: [],
        },
      };
    if (name === "external_apply" || name === "external_decline") {
      if (name === "external_apply")
        assert(workbench.stores.shell.getState().pending);
      channels.at(-1).onmessage({
        phase: "connected",
        client: "local",
        proposals: true,
        preview: null,
      });
      return { saved: false, dirty: true };
    }
    if (name === "external_disconnect")
      channels.at(-1).onmessage({ phase: "closed", reason: "已断开" });
  };
  const render = () =>
    act(async () =>
      root.render(
        <WorkbenchProvider value={workbench}>
          <ExternalConnection />
        </WorkbenchProvider>,
      ),
    );
  const click = async (label: string) => {
    const button = [
      ...document.querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (e) => e.textContent === label || e.getAttribute("aria-label") === label,
    );
    assert(button, label);
    await act(async () => button.click());
  };
  const notify = async (phase: string, index = channels.length - 1) =>
    act(async () => channels[index].onmessage({ phase, client: "local" }));
  try {
    g.__desktop = false;
    await render();
    assert.equal(node.querySelector(".external-trigger"), null);
    g.__desktop = true;
    await render();
    await click("外部连接");
    assert.equal(calls.length, 0);
    const text = () =>
      document.querySelector(".external-panel")?.textContent ?? "";
    assert(text().includes("终端") && text().includes("Codex"));
    assert(!text().includes("文件权限由客户端控制"));
    await click("连接说明");
    assert(text().includes("文件权限由客户端控制"));
    assert(text().includes("无需登录内置 AI"));
    await click("收起说明");
    await click("MCP JSON");
    assert(text().includes("临时 MCP 会话"));
    await click("复制临时配置");
    assert.equal(copied.pop(), launchCommand(invitation, "MCP JSON", false));
    await click("取消连接");
    await click("Claude Code");
    denyCopy = true;
    await click("复制启动命令");
    assert(text().includes("请手动复制") && !text().includes("已复制"));
    const manual = document.querySelector("textarea")!;
    assert.equal(manual.value, launchCommand(invitation, "Claude Code", false));
    assert.equal(manual.selectionStart, 0);
    assert.equal(manual.selectionEnd, manual.value.length);
    await act(async () =>
      channels
        .at(-1)
        .onmessage({ phase: "closed", reason: "连接请求已过期，请重新连接。" }),
    );
    assert(text().includes("已过期"));
    assert(!document.querySelector("textarea"));
    denyCopy = false;
    await click("Codex");
    let finishOpening!: (value: typeof invitation) => void;
    holdOpen = new Promise((resolve) => {
      finishOpening = resolve;
    });
    await click("复制启动命令");
    assert.equal(
      node.querySelector(".external-trigger")?.textContent,
      "正在核对",
    );
    await click("取消连接");
    await act(async () => finishOpening({ ...invitation, id: "cancelled" }));
    assert.equal(calls.at(-1).name, "external_disconnect");
    assert.equal(calls.at(-1).id, "cancelled");
    assert.equal(
      node.querySelector(".external-trigger")?.textContent,
      "外部连接",
    );
    assert.equal(document.querySelector("textarea"), null);
    assert.equal(copied.length, 0);
    // Dismissing the menu during a file check must not replace the clipboard later.
    holdOpen = new Promise((resolve) => {
      finishOpening = resolve;
    });
    await click("复制启动命令");
    await click("正在核对");
    await act(async () => finishOpening({ ...invitation, id: "dismissed" }));
    assert.equal(calls.at(-1).name, "external_disconnect");
    assert.equal(calls.at(-1).id, "dismissed");
    assert.equal(copied.length, 0);
    await click("外部连接");
    calls.length = 0;
    holdOpen = undefined;
    await click("复制启动命令");
    assert.equal(copied.pop(), launchCommand(invitation, "Codex", false));
    assert(text().includes("命令已复制"));
    assert(!text().includes("已过期"));
    assert(!document.querySelector("textarea"));
    await click("再次复制");
    assert.equal(copied.pop(), launchCommand(invitation, "Codex", false));
    assert.equal(calls.filter((c) => c.name === "external_open").length, 1);
    await click("查看命令");
    assert.equal(calls[0].name, "external_open");
    assert.equal(calls[0].view.id, doc.id);
    assert.equal(
      document.querySelector("textarea")?.value,
      launchCommand(invitation, "Codex", false),
    );
    await notify("pairing");
    const panel = document.querySelector(".external-panel")!;
    assert.equal(
      node.querySelector(".external-trigger")?.textContent,
      "正在连接",
    );
    assert(!panel.querySelector("textarea"));
    assert(!panel.textContent?.includes("允许只读访问"));
    assert(panel.textContent?.includes("本次命令已使用"));
    assert(panel.textContent?.includes("取消连接"));
    await notify("pending");
    assert.equal(
      document.querySelector(".external-file strong")?.textContent,
      doc.path,
    );
    assert(!calls.some((c) => c.name === "external_approve"));
    assert(text().includes("名称由客户端提供"));
    assert(text().includes("未保存的改动") && text().includes("外部模型"));
    assert(!document.querySelector(".external-panel [role=checkbox]"));
    // A previous window check can still be waiting for storage after
    // the user disconnects. A new invitation must remain usable.
    let rejectOld!: (reason: Error) => void;
    holdApproval = new Promise((_, reject) => {
      rejectOld = reject;
    });
    await click("允许只读访问");
    await click("拒绝并关闭");
    await click("复制启动命令");
    assert.equal(
      node.querySelector(".external-trigger")?.textContent,
      "等待连接",
    );
    await notify("pending");
    let finishApproval!: () => void;
    holdApproval = new Promise((resolve) => {
      finishApproval = resolve;
    });
    await click("允许只读访问");
    await act(async () => rejectOld(new Error("old disk failure")));
    const approving = [
      ...document.querySelectorAll<HTMLButtonElement>(".external-panel button"),
    ].find((b) => b.textContent === "允许只读访问");
    assert(approving?.disabled);
    assert(
      !document
        .querySelector(".external-panel")
        ?.textContent?.includes("old disk failure"),
    );
    await act(async () => finishApproval());
    assert(!approving.disabled);
    holdApproval = undefined;
    assert.equal(calls.at(-1).id, "window");
    assert.equal(calls.at(-1).name, "external_approve");
    await notify("connected");
    await act(async () =>
      editor.getState().setSelected({ scope: "file:r1:main", ids: ["w0"] }),
    );
    assert.deepEqual(calls.at(-1).view.selection, ["w0"]);
    const permission = document.querySelector<HTMLButtonElement>(
      ".external-panel [role=checkbox]",
    )!;
    assert.equal(permission.getAttribute("aria-checked"), "false");
    await act(async () => permission.click());
    assert.equal(calls.at(-1).name, "external_allow_proposals");
    assert.equal(calls.at(-1).enabled, true);
    const offer = async (preview: string | null) =>
      act(async () =>
        channels.at(-1).onmessage({
          phase: "connected",
          client: "local",
          proposals: true,
          preview,
        }),
      );
    await act(async () =>
      editor.setState({
        circuitName: doc.main,
        ancestors: [{ circuit: "parent", id: "child" }],
      }),
    );
    assert.deepEqual(calls.at(-1).view.instance, ["child"]);
    await offer("candidate");
    assert.equal(
      node.querySelector(".external-trigger")?.textContent,
      "审阅建议",
    );
    await click("查看改动");
    assert(
      document
        .querySelector(".external-review")
        ?.textContent?.includes("<em>local</em>"),
    );
    assert(!document.querySelector(".external-review em"));
    assert(
      document
        .querySelector(".external-review")
        ?.textContent?.includes(doc.path),
    );
    assert(
      document
        .querySelector(".external-review")
        ?.textContent?.includes("所有实例"),
    );
    assert.equal(
      document.querySelector(".external-review img")?.getAttribute("src"),
      "after.png",
    );
    await click("改前");
    assert.equal(
      document.querySelector(".external-review img")?.getAttribute("src"),
      "before.png",
    );
    const simulation = workbench.stores.simulation;
    const metadata = {
      documentId: doc.id,
      documentName: doc.name,
      documentPath: doc.path,
      rootCircuit: "parent",
      revision: doc.revision,
      runtime: "current" as const,
      startedAt: 17,
      runId: "live",
    };
    const liveFrame = {
      circuit: doc.main,
      instancePath: ["child"],
      commandSequence: 3,
    } as any;
    await act(async () => {
      simulation.setState({ run: metadata, frame: liveFrame });
      workbench.actions.simulation.onEvent({
        kind: "run",
        run: {
          ...metadata,
          documentName: "copy.circ",
          documentPath: "copy.circ",
          revision: "r2",
        },
      });
    });
    assert.equal(simulation.getState().run?.documentName, "copy.circ");
    assert.equal(simulation.getState().run?.revision, "r2");
    assert.equal(simulation.getState().frame, liveFrame);
    const applyDraft = () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          ".external-review button",
        ),
      ].find((b) => b.textContent === "应用到草稿")!;
    assert(applyDraft().disabled);
    assert(
      document
        .querySelector(".external-review")
        ?.textContent?.includes("关闭预览会保留建议"),
    );
    await click("应用到草稿");
    assert(!calls.some((c) => c.name === "external_apply"));
    await act(async () => simulation.setState({ run: null, frame: null }));
    assert(!applyDraft().disabled);
    assert.deepEqual(editor.getState().ancestors, [
      { circuit: "parent", id: "child" },
    ]);
    await offer(null);
    await click("应用到草稿");
    assert(!calls.some((c) => c.name === "external_apply"));
    const dismiss = document.querySelector<HTMLButtonElement>(
      '.external-review [aria-label="稍后审阅"]',
    )!;
    await act(async () => dismiss.click());
    await offer("next");
    await click("审阅建议");
    await click("查看改动");
    const comparison = document.querySelector(
      ".external-review .external-checks",
    )!;
    for (const message of [
      "时序核对",
      "通过 0/2 → 2/2",
      "端口 0",
      "采样点已移动 (0, 40) → (0, 20)",
      "振荡",
      "未采到",
      "第 2 步将 A 设为 0",
    ]) {
      assert(comparison.textContent?.includes(message), message);
    }
    assert(
      !document
        .querySelector(".external-review")!
        .textContent?.includes("尚未核对功能"),
    );
    assert.equal(
      comparison.querySelectorAll('[data-result="passed"]').length,
      2,
    );
    assert(
      document
        .querySelector(".external-review .external-regression")
        ?.textContent?.includes("原本通过的 1 组输入"),
    );
    assert.equal(
      document.querySelectorAll('.external-review [data-regression="true"]')
        .length,
      2,
    );
    const details = document.querySelector(".external-review")?.textContent;
    assert(details?.includes("1 组输入原先就未通过"));
    assert(details.includes("2 项输出从正确变为未通过，1 个采样点已移动"));
    assert.equal(
      document.querySelectorAll(".external-checks bdi[data-result=passed]")
        .length,
      3,
    );
    assert.equal(
      document.querySelectorAll(".external-checks bdi[data-result=failed]")
        .length,
      3,
    );
    assert(details.includes("原本正确的输出 X 未通过"));
    await click("应用到草稿");
    const apply = calls.filter((c) => c.name === "external_apply");
    assert.equal(apply.length, 1);
    assert(!workbench.stores.shell.getState().pending);
    assert.equal(apply[0].token, "next");
    assert.equal(apply[0].view.revision, "r1");
    await offer("project");
    await click("审阅建议");
    await click("查看改动");
    const warning = document.querySelector('.external-review [role="alert"]');
    assert(warning?.textContent?.includes("还有未保存的改动"));
    assert(warning.textContent?.includes("原有改动仍保存在磁盘上"));
    await click("应用并保存整份文件");
    assert.equal(
      calls.filter((c) => c.name === "external_apply").at(-1).token,
      "project",
    );
    await offer(null);
    await click("可提建议");
    await click("断开连接");
    assert(!text().includes("已断开"));
    assert.equal(document.querySelector("textarea"), null);
    await click("复制启动命令");
    await notify("pending", 0);
    assert.equal(
      node.querySelector(".external-trigger")?.textContent,
      "等待连接",
    );
    await act(async () =>
      files
        .getState()
        .setPreview({ name: "notes.md", path: "notes.md", text: "notes" }),
    );
    assert.equal(calls.at(-1).name, "external_disconnect");
    assert(
      !document
        .querySelector(".external-panel")
        ?.textContent?.includes("sample.circ"),
    );
    console.log(
      "PASS: local invitations, explicit consent, view isolation and disconnect",
    );
  } finally {
    await act(async () => root.unmount());
    node.remove();
    if (previous.clipboard)
      Object.defineProperty(navigator, "clipboard", previous.clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
    g.__desktop = previous.desktop;
    g.__nativeInvoke = previous.invoke;
  }
}
