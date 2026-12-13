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
  const previous = { desktop: g.__desktop, invoke: g.__nativeInvoke };
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const workbench = createWorkbench();
  const { documents, editor, files } = workbench.stores;
  const doc: any = {
    id: "file",
    name: "sample.circ",
    path: null,
    main: "main",
    revision: "r1",
    circuits: [{ name: "main", components: [], wires: [] }],
  };
  documents.getState().update(doc);
  const calls: any[] = [];
  const channels: any[] = [];
  g.__nativeInvoke = async (name: string, args: any) => {
    calls.push({ name, ...args });
    if (name === "external_open") {
      channels.push(args.channel);
      return invitation;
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
    ].find((e) => e.textContent === label);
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
    await click("生成本次连接命令");
    assert.equal(calls[0].name, "external_open");
    assert.equal(calls[0].view.id, doc.id);
    assert.equal(
      document.querySelector("textarea")?.value,
      launchCommand(invitation, "Codex", false),
    );
    await notify("pending");
    assert(!calls.some((c) => c.name === "external_approve"));
    await click("允许只读访问");
    assert.equal(calls.at(-1).id, "window");
    assert.equal(calls.at(-1).name, "external_approve");
    await notify("connected");
    await act(async () =>
      editor.getState().setSelected({ scope: "file:r1:main", ids: ["w0"] }),
    );
    assert.deepEqual(calls.at(-1).view.selection, ["w0"]);
    await click("断开连接");
    await click("生成本次连接命令");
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
    g.__desktop = previous.desktop;
    g.__nativeInvoke = previous.invoke;
  }
}
