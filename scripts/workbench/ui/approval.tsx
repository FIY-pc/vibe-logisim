import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import type { Approval } from "../../../apps/workbench/src/codex/Approval";
import { useExecution } from "../../../apps/workbench/src/codex/Execution";

export async function verifyApprovals() {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const globals = globalThis as any;
  const { __nativeInvoke } = globals;
  const common = {
    reason: "核对输出",
    environment: "remote",
    cwd: "/project",
    cancelOnRefusal: false,
  };
  const permissions = {
    network: { enabled: true },
    fileSystem: {
      read: ["/project/in"],
      entries: [
        { access: "write", path: { type: "path", path: "/project/out" } },
      ],
    },
  };
  const command = {
    kind: "command" as const,
    command: "echo one\necho two",
    stdin: false,
    network: null,
    permissions,
  };
  const approvals: Approval[] = [
    { ...common, id: "run", action: command },
    { ...common, id: "turn", action: { kind: "permissions", permissions } },
    {
      ...common,
      id: "net",
      action: {
        ...command,
        permissions: null,
        command: null,
        network: { protocol: "https", host: "example.invalid" },
      },
    },
    {
      ...common,
      id: "input",
      cancelOnRefusal: true,
      action: { ...command, stdin: true, permissions: null },
    },
    {
      ...common,
      id: "file",
      action: {
        kind: "fileChange",
        grantRoot: null,
        changes: [
          {
            path: "old.circ",
            kind: { type: "update", move_path: "new.circ" },
            diff: "+new",
          },
        ],
      },
    },
    {
      ...common,
      id: "unknown",
      action: {
        kind: "permissions",
        permissions: { ...permissions, future: true },
      },
    },
  ];
  const answers: unknown[] = [];
  globals.__nativeInvoke = async (
    name: string,
    args: { link: string; id: string; allow: boolean },
  ) => {
    if (args?.link !== "fixture") return __nativeInvoke?.(name, args);
    if (name === "codex_thread_status")
      return { running: !!approvals.length, approval: approvals[0] };
    if (name === "codex_thread_approve") {
      answers.push([args.id, args.allow]);
      approvals.shift();
      return;
    }
    throw new Error(name);
  };
  function Panel() {
    return useExecution("fixture", true, () => {}, "workspace").feedback;
  }
  const card = () => node.querySelector(".codex-approval")!;
  const answer = (allow: boolean) =>
    act(async () => {
      card()
        .querySelector<HTMLButtonElement>(
          allow ? "button:last-child" : "button:first-child",
        )!
        .click();
    });
  try {
    await act(async () => root.render(<Panel />));
    assert.match(card().textContent!, /允许这条命令/);
    assert.equal(card().querySelector("pre")!.textContent, command.command);
    assert.match(card().textContent!, /工作目录 \/project/);
    assert.match(card().textContent!, /执行环境 remote/);
    await answer(true);
    assert.match(card().textContent!, /本轮允许/);
    assert.match(card().textContent!, /访问网络/);
    assert.match(card().textContent!, /读取 +\/project\/in/);
    assert.match(card().textContent!, /写入 +\/project\/out/);
    assert.equal(card().querySelector("details")!.open, false);
    assert.equal(
      card().querySelector("details pre")!.textContent,
      JSON.stringify(permissions, null, 2),
    );
    await answer(false);
    assert.match(card().textContent!, /HTTPS example.invalid/);
    assert.match(card().textContent!, /允许这次连接/);
    await answer(false);
    assert.match(card().textContent!, /拒绝并停止本轮/);
    assert.match(card().textContent!, /允许这次输入/);
    await answer(false);
    assert.match(card().textContent!, /old.circ → new.circ/);
    assert.match(card().textContent!, /允许这次改动/);
    assert.match(card().querySelector("details pre")!.textContent!, /\+new/);
    await answer(true);
    assert.match(card().textContent!, /无法完整识别权限/);
    await answer(false);
    assert.deepEqual(answers, [
      ["run", true],
      ["turn", false],
      ["net", false],
      ["input", false],
      ["file", true],
      ["unknown", false],
    ]);
    assert.equal(card(), null);
  } finally {
    await act(async () => root.unmount());
    node.remove();
    globals.__nativeInvoke = __nativeInvoke;
  }
}
