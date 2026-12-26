import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  resolveLocation,
  sharedUse,
} from "../../../apps/workbench/src/external/location";
import { act, useState } from "react";
import { useCodexConnection } from "../../../apps/workbench/src/external/CodexIntegration";
import { useCodexDiscovery } from "../../../apps/workbench/src/codex/Navigation";
import { ProviderSettings } from "../../../apps/workbench/src/conversation/ProviderSettings";
import { createRoot } from "./themed-root";
import { routeEvents } from "../../../apps/workbench/src/app/router";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { Settings } from "../../../apps/workbench/src/shell/Settings";
import { useFeedback } from "../../../apps/workbench/src/shell/Feedback";
import { ExternalConnection } from "../../../apps/workbench/src/external/ExternalConnection";
import { launchCommand } from "../../../apps/workbench/src/external/commands";

// Exercise resolution and native argument passing without requiring Python.
// The selected path and untouched arguments go to a trusted argument recorder.
// Only this test's synthetic invitation is ever included in the command.
async function verifyWindowsPython(command: string, args: string[]) {
  // Windows can give Node an 8.3 TEMP path. PowerShell expands it when
  // resolving an executable, so build the fixture under the same long path.
  const cwd = await mkdtemp(
    path.join(await realpath(tmpdir()), "电路 & 100% ' "),
  );
  try {
    const bin = path.join(cwd, "Python 安装");
    await mkdir(bin);
    await mkdir(path.join(cwd, "relative"));
    const probe = path.join(cwd, "record.cjs");
    await writeFile(
      probe,
      `console.log(Buffer.from(JSON.stringify(process.argv.slice(2))).toString("base64")); process.exitCode = 3;`,
    );
    const capture = command.replace(
      "& $exe @opts ",
      "& $env:VL_NODE $env:VL_PROBE $exe @opts ",
    );
    assert.notEqual(capture, command);
    const run = (tail: string[]) => {
      const script = [
        "$ErrorActionPreference = 'Stop'",
        "function py { throw 'profile function' }",
        "function python.exe { throw 'profile function' }",
        `$env:PATH = '.;relative;' + $PWD.ProviderPath + ';"' + $env:VL_BIN + '"'`,
        [
          capture,
          ...tail.map((arg) => "'" + arg.replaceAll("'", "''") + "'"),
        ].join(" "),
        // A failed Python command must never initiate a second connection.
        "exit 0",
      ].join("\n");
      const output = execFileSync(
        path.join(
          process.env.SystemRoot!,
          "System32/WindowsPowerShell/v1.0/powershell.exe",
        ),
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(script, "utf16le").toString("base64"),
        ],
        {
          cwd,
          env: {
            ...process.env,
            VL_NODE: process.execPath,
            VL_PROBE: probe,
            VL_BIN: bin,
          },
          encoding: "utf8",
          timeout: 15_000,
        },
      );
      return output
        .trim()
        .split(/\r?\n/)
        .map((line) =>
          JSON.parse(Buffer.from(line, "base64").toString("utf8")),
        );
    };
    for (const bait of ["py.exe", "relative/py.exe", "python.exe"])
      await writeFile(path.join(cwd, bait), "");
    const appended = [
      "C:\\作业 '甲'\\检查 1.py",
      "--app",
      "script argument",
      "$(throw 'must stay text')",
      "a & b; throw 'must stay text'",
    ];
    for (const name of ["python.exe", "py.exe"]) {
      const exe = path.join(bin, name);
      await writeFile(exe, "");
      const prefix = name === "py.exe" ? [exe, "-3"] : [exe];
      for (const tail of [[], appended])
        assert.deepEqual(run(tail), [[...prefix, ...args, "--", ...tail]]);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function verifyExternal() {
  const invitation = {
    id: "window",
    invitation: "invitation",
    executable: "/a b/Vibe's App",
    python: "/a b/Vibe's App/sdk/vibe.py",
  };
  const windows = {
    ...invitation,
    executable: "C:\\电路 & 100%\\Vibe’s Logisim\\app.exe",
    python: "C:\\电路 & 100%\\Vibe's $(test) 说明\\sdk\\vibe.py",
  };
  const local = launchCommand(invitation, "Python", false);
  assert.equal(
    local,
    "python3 -I -B -S '/a b/Vibe'\\''s App/sdk/vibe.py' --app '/a b/Vibe'\\''s App' connect 'invitation'",
  );
  const powerShell = launchCommand(windows, "Python", true);
  assert(
    powerShell.includes("'py.exe','python.exe'") &&
      powerShell.includes("GetDirectoryName($exe) -eq $PWD.ProviderPath") &&
      powerShell.includes("& $exe @opts -I -B -S ") &&
      powerShell.includes("connect ('invitation') ('--') @args; return") &&
      powerShell.includes("[char]8217") &&
      powerShell.includes("[char]39"),
  );
  assert.equal(powerShell.split(windows.invitation).length, 2);
  assert.equal(powerShell.split("& $exe ").length, 2);
  if (process.platform === "win32")
    await verifyWindowsPython(powerShell, [
      "-I",
      "-B",
      "-S",
      windows.python,
      "--app",
      windows.executable,
      "connect",
      windows.invitation,
    ]);
  assert.throws(() =>
    launchCommand({ ...invitation, python: null }, "Python", false),
  );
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
    command: g.__command,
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
        components: [
          {
            id: "child",
            name: "main",
            attributes: {},
            location: { x: 40, y: 90 },
          },
        ],
        wires: [],
      },
    ],
  };
  const sample = {
    ...doc,
    circuits: [
      {
        name: "main",
        components: [
          {
            id: "reg",
            name: "Register",
            attributes: { label: "Q" },
            location: { x: 10, y: 20 },
          },
        ],
      },
      {
        name: "parent",
        components: ["Left", "Right"].map((label, i) => ({
          name: "main",
          id: label,
          attributes: { label },
          location: { x: i * 100, y: 20 },
        })),
      },
    ],
  };
  const report = {
    id: "location",
    documentId: "file",
    revision: "r1",
    root: "parent",
    path: ["Right"],
    circuit: "main",
    component: "reg",
    point: { x: 40, y: 90 },
    message: "Q = 1",
  };
  const target = resolveLocation(sample, report);
  assert.equal(target?.title, "parent › main · Right › Q  (40, 90)");
  assert.equal(target?.path.ancestors[0].id, "Right");
  for (const mismatch of [
    { root: "gone", path: [] },
    { documentId: "other" },
    { revision: "r2" },
    { path: ["gone"] },
    { component: "gone" },
  ]) {
    assert.equal(
      resolveLocation(sample, { ...report, ...mismatch }),
      undefined,
    );
  }
  documents.getState().update(doc);
  const calls: any[] = [];
  const channels: any[] = [];
  let holdOpen: Promise<typeof invitation> | undefined;
  let holdApproval: Promise<void> | undefined;
  let programs = false;
  let integrationState = "off";
  let availability = "ready";
  let connectionError = "";
  let changing: Promise<void> | undefined;
  g.__nativeInvoke = async (name: string, args: any) => {
    calls.push({ name, ...args });
    if (name === "program_access") {
      programs = args?.enabled ?? programs;
      return programs;
    }
    if (name === "codex_availability") return availability;
    if (name === "codex_connection") {
      if (args?.enabled !== undefined) {
        if (changing) await changing;
        if (integrationState === "elsewhere")
          assert.equal(args.switchInstallation, true);
        integrationState = args.enabled ? "connected" : "off";
      }
      if (connectionError && args?.enabled !== undefined) throw connectionError;
      return integrationState;
    }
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
                inputs: { A: 1, CLK: 0 },
                events: [
                  { tick: 1, values: { A: 1, CLK: 1 } },
                  { tick: 2, input: "A", value: 0 },
                ],
                ports: [
                  {
                    driver: "Q",
                    afterComponent: "c1",
                    afterPort: 0,
                    afterPart: "Counter",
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
  let remembered: any;
  const choices: string[] = [];
  function TestWindow() {
    const integration = useCodexConnection();
    const [configure, setConfigure] = useState(false);
    const [selected, setSelected] = useState("service:fixture");
    const discovery = useCodexDiscovery(configure);
    const [menu, setMenu] = useState(false);
    const feedback = useFeedback(
      () => {},
      () => {},
    );
    return (
      <>
        <Settings feedback={feedback} />
        <button onClick={() => setConfigure(true)}>助手设置</button>
        {configure && (
          <ProviderSettings
            provider={null}
            services={[
              {
                id: "fixture",
                name: "Custom",
                model: "fixture",
                effort: "none",
                baseUrl: "https://fixture.invalid",
                api: "openai-completions",
              },
            ]}
            choice={{
              selected,
              choose: async (value) => {
                choices.push(value);
                setSelected(value);
              },
            }}
            busy={false}
            discovery={g.__desktop ? discovery : undefined}
            request={async () => {
              throw new Error("unexpected service request");
            }}
            onSaved={async () => {}}
            onClose={() => setConfigure(false)}
          />
        )}
        <button onClick={() => setMenu(true)}>外部连接…</button>
        <ExternalConnection
          menu={menu}
          setMenu={setMenu}
          linked={!!integration.connected}
          rememberCases={(c) => {
            remembered = c;
          }}
        />
      </>
    );
  }
  const render = () =>
    act(async () =>
      root.render(
        <WorkbenchProvider value={workbench}>
          <TestWindow />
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
  const integrationTab = () =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '.preferences [role="tab"]',
      ),
    ].find((tab) => tab.textContent?.includes("集成"));
  const openAssistant = async () => {
    const trigger = [...node.querySelectorAll("button")].find(
      (b) => b.textContent === "助手设置",
    )!;
    trigger.focus();
    await click("助手设置");
  };
  const closeSettings = async () => {
    const close = document.querySelector<HTMLButtonElement>(
      ':is(.preferences, .ai-settings-panel) .dialog-header button[aria-label^="关闭"]',
    );
    assert(close);
    await act(async () => close.click());
    // Radix restores focus after the closing scope unmounts.
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  };
  const integration = () => document.querySelector(".codex-integration")!;
  const codexRadio = () =>
    integration().querySelector<HTMLInputElement>(
      'input[type="radio"][value="codex"]',
    )!;
  const accessSwitch = () =>
    document.querySelector<HTMLButtonElement>('.codex-access [role="switch"]');
  const switchAccess = async (wasEnabled: boolean) => {
    const control = accessSwitch();
    assert(control);
    assert.equal(control.getAttribute("aria-checked"), String(wasEnabled));
    await act(async () => {
      control.focus();
      control.click();
    });
    assert.equal(
      accessSwitch()?.getAttribute("aria-checked"),
      String(!wasEnabled),
    );
  };
  try {
    g.__desktop = false;
    await render();
    assert.equal(node.querySelector(".external-trigger"), null);
    await click("设置");
    assert.equal(integrationTab(), undefined);
    await closeSettings();
    assert.equal(calls.length, 0);
    g.__desktop = true;
    await render();
    assert.equal(node.querySelector(".external-trigger"), null);
    await click("设置");
    assert.equal(integrationTab(), undefined);
    assert.equal(integration(), null);
    await closeSettings();
    await act(async () =>
      editor.getState().setSelected({ scope: "file:r1:main", ids: ["w1"] }),
    );
    availability = "missing";
    await openAssistant();
    assert.equal(integration(), null);
    availability = "login";
    await act(async () => {
      window.dispatchEvent(new window.Event("focus"));
    });
    assert(integration().textContent?.includes("请在 Codex 中登录"));
    assert.equal(codexRadio().disabled, true);
    assert.equal(accessSwitch(), null);
    availability = "unavailable";
    await click("重新检查");
    assert(integration().textContent?.includes("暂时无法确认登录状态"));
    assert.equal(codexRadio().disabled, true);
    availability = "ready";
    await click("重新检查");
    assert.equal(accessSwitch()?.getAttribute("aria-checked"), "false");
    assert(!codexRadio().closest("label")!.contains(accessSwitch()));
    assert.equal(codexRadio().disabled, false);
    assert.equal(codexRadio().checked, false);
    await act(async () => codexRadio().closest("label")!.click());
    assert.deepEqual(choices, ["codex"]);
    assert.equal(codexRadio().checked, true);
    assert.equal(accessSwitch()?.getAttribute("aria-checked"), "false");
    assert(integration().textContent?.includes("@Vibe Logisim"));
    assert(
      document
        .querySelector(".codex-access")
        ?.textContent?.includes("查看和编辑已打开的电路"),
    );
    assert(!calls.some((c) => c.name === "codex_connection" && c.enabled));
    assert(!calls.some((c) => c.name === "codex_thread_list"));
    assert(!calls.some((c) => c.name === "program_view"));
    await switchAccess(false);
    assert(document.activeElement === accessSwitch());
    assert.deepEqual(
      choices,
      ["codex"],
      "access and assistant are independent",
    );
    await act(async () =>
      document
        .querySelector<HTMLInputElement>('input[value="service:fixture"]')!
        .click(),
    );
    assert.deepEqual(choices, ["codex", "service:fixture"]);
    assert.equal(codexRadio().checked, false);
    assert.equal(accessSwitch()?.getAttribute("aria-checked"), "true");
    assert(integration().textContent?.includes("@"));
    assert.equal(calls.at(-1).name, "program_view");
    assert.equal(calls.at(-1).view.id, doc.id);
    assert.deepEqual(calls.at(-1).view.selection, ["w1"]);
    assert(!calls.some((c) => c.name === "program_access" && c.enabled));
    await closeSettings();
    assert.equal(document.activeElement?.textContent, "助手设置");
    // Loss of login must never prevent revocation of an existing permission.
    availability = "missing";
    await openAssistant();
    assert(integration().textContent?.includes("未找到本机 Codex"));
    assert.equal(accessSwitch()?.getAttribute("aria-checked"), "true");
    const generation = workbench.stores.settings.getState().codexGeneration;
    await act(async () => accessSwitch()!.click());
    assert.equal(integrationState, "off");
    assert.equal(integration(), null);
    assert.equal(
      workbench.stores.settings.getState().codexGeneration,
      generation + 1,
    );
    availability = "ready";
    await act(async () => {
      window.dispatchEvent(new window.Event("focus"));
    });
    await switchAccess(false);
    connectionError = "已断开，已保留修改过的文件";
    await switchAccess(true);
    assert(
      integration()
        .querySelector('[role="alert"]')
        ?.textContent?.includes("已保留"),
    );
    connectionError = "";
    await switchAccess(false);
    await switchAccess(true);
    assert.equal(integration().querySelector('[role="alert"]'), null);
    await closeSettings();
    assert.equal(document.activeElement?.textContent, "助手设置");
    await act(async () =>
      editor.getState().setSelected({ scope: "file:r1:main", ids: [] }),
    );
    assert.equal(calls.at(-1).name, "codex_connection");
    integrationState = "elsewhere";
    await act(async () => {
      window.dispatchEvent(new window.Event("focus"));
    });
    await openAssistant();
    assert.equal(accessSwitch(), null);
    assert(integration().textContent?.includes("另一份"));
    assert(
      document.querySelector(".codex-access")?.textContent?.includes("原连接"),
    );
    await click("改用这份安装");
    assert.equal(integrationState, "connected");
    integrationState = "outdated";
    await act(async () => {
      window.dispatchEvent(new window.Event("focus"));
    });
    assert.equal(accessSwitch()?.getAttribute("aria-checked"), "true");
    await click("更新集成");
    assert.equal(integrationState, "connected");
    await switchAccess(true);
    // Access updates live for the lifetime of the window, not the dialog.
    let release!: () => void;
    changing = new Promise<void>((resolve) => {
      release = resolve;
    });
    await act(async () => accessSwitch()!.click());
    await closeSettings();
    await openAssistant();
    assert.equal(accessSwitch()?.getAttribute("aria-disabled"), "true");
    const inFlight = calls.length;
    await act(async () => accessSwitch()!.click());
    assert.equal(calls.length, inFlight);
    await act(async () => release());
    changing = undefined;
    assert.equal(accessSwitch()?.getAttribute("aria-checked"), "true");
    await switchAccess(true);
    await closeSettings();
    await click("外部连接…");
    const access = document.querySelector<HTMLButtonElement>(
      ".program-access [role=checkbox]",
    )!;
    assert.equal(access.getAttribute("aria-checked"), "false");
    await act(async () => access.click());
    assert.equal(access.getAttribute("aria-checked"), "true");
    const currentView = () => {
      const last = calls.at(-1);
      assert.equal(last.name, "program_view");
      return last.view;
    };
    const first = currentView();
    assert.equal(first.id, doc.id);
    assert.equal(first.revision, doc.revision);
    assert.equal(first.circuit, doc.main);
    assert.equal(first.editing, false);
    const surface = document
      .querySelector(".external-panel")!
      .appendChild(document.createElement("div"));
    surface.className = "canvas";
    const press = async (type: string) =>
      act(async () => {
        surface.dispatchEvent(
          new PointerEvent(type, { bubbles: true, pointerId: 5 }),
        );
      });
    await press("pointerdown");
    assert.equal(currentView().editing, true);
    // Release alone cannot end the transaction if the move still awaits
    // the host.
    await act(async () => workbench.stores.shell.setState({ pending: 1 }));
    await press("pointerup");
    assert.equal(currentView().editing, true);
    await act(async () => workbench.stores.shell.setState({ pending: 0 }));
    assert.equal(currentView().editing, false);
    await press("pointerdown");
    await press("pointercancel");
    assert.equal(currentView().editing, false);
    surface.className = "inspector";
    const field = surface.appendChild(document.createElement("input"));
    await act(async () => field.focus());
    assert.equal(currentView().editing, true);
    await act(async () => field.blur());
    assert.equal(currentView().editing, false);
    surface.remove();

    const subscribe = g.__subscribe;
    let emit!: (event: any) => void;
    g.__subscribe = (listener: typeof emit) => {
      emit = listener;
      return () => {};
    };
    const stop = routeEvents(workbench.stores, workbench.actions);
    try {
      const parent = doc.circuits[1];
      const line = { id: "w0", from: { x: 20, y: 10 }, to: { x: 60, y: 10 } };
      const drawing = { ...parent, wires: [line] };
      const updated = {
        ...doc,
        libraries: [],
        circuits: [doc.circuits[0], drawing],
      };
      await act(async () => {
        documents.getState().update(updated);
        editor.getState().setCircuitName("parent");
        editor
          .getState()
          .setSelected({ scope: "file:r1:parent", ids: ["child", "w0"] });
      });
      const pages = editor.getState().pages;
      const broadcast = (base: string, revision: string, changed: any) =>
        act(async () =>
          emit({
            topic: "change",
            data: {
              ...updated,
              base,
              revision,
              order: ["main", "parent"],
              circuits: [changed],
            },
          }),
        );
      await broadcast("r1", "e1", doc.circuits[0]);
      assert.equal(editor.getState().pages, pages);
      assert.equal(currentView().circuit, "parent");
      assert.deepEqual(currentView().selection, ["child", "w0"]);
      await broadcast("e1", "e2", {
        ...drawing,
        wires: [
          { ...line, from: { x: 0, y: 10 }, to: line.from },
          { ...line, id: "w1" },
        ],
      });
      assert.deepEqual(currentView().selection, ["child", "w1"]);
      await broadcast("e2", "e3", {
        ...drawing,
        components: [{ ...parent.components[0], name: "Pin" }],
      });
      assert.deepEqual(currentView().selection, []);
    } finally {
      stop();
      g.__subscribe = subscribe;
      await act(async () => {
        documents.getState().update(doc);
        editor.getState().setCircuitName("main");
      });
    }
    await act(async () =>
      editor.getState().setSelected({ scope: "file:r1:main", ids: ["w0"] }),
    );
    assert.deepEqual(currentView().selection, ["w0"]);
    assert(currentView().sequence > first.sequence);
    await act(async () =>
      documents.getState().update({ ...doc, revision: "r2" }),
    );
    assert.equal(currentView().revision, "r2");
    assert.deepEqual(currentView().selection, []);
    await act(async () =>
      files
        .getState()
        .setPreview({ name: "notes.md", path: "notes.md", text: "notes" }),
    );
    assert.equal(currentView(), null);
    await act(async () => files.getState().setPreview(null));
    assert.equal(currentView().id, doc.id);
    await act(async () => access.click());
    assert.equal(access.getAttribute("aria-checked"), "false");
    const disabledAt = calls.length;
    await act(async () => {
      documents.getState().update(doc);
      editor.getState().setSelected({ scope: "file:r1:main", ids: [] });
    });
    assert.equal(calls.length, disabledAt);
    assert(!calls.some((c) => c.name === "external_open"));
    const temporary = document.querySelector<HTMLDetailsElement>(
      ".temporary-connection",
    )!;
    assert.equal(temporary.open, false);
    await act(async () => temporary.querySelector("summary")!.click());
    const text = () =>
      document.querySelector(".external-panel")?.textContent ?? "";
    assert(text().includes("终端") && text().includes("Codex"));
    assert(!text().includes("文件权限由客户端控制"));
    await click("连接说明");
    assert(text().includes("文件权限由客户端控制"));
    assert(text().includes("无需登录内置 AI"));
    await click("收起说明");
    await click("Python");
    assert(text().includes("脚本或用例"));
    await click("复制启动命令");
    assert.equal(copied.pop(), local);
    await click("取消连接");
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
    await click("Codex CLI");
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
    await click("外部连接…");
    assert(!calls.slice(disabledAt).some((c) => c.name === "program_view"));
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
    assert(!document.querySelector(".external-permission [role=checkbox]"));
    assert.equal(programs, false);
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
      ".external-permission [role=checkbox]",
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
      !document
        .querySelector(".external-review")
        ?.textContent?.includes("所有实例"),
    );
    assert.equal(sharedUse(doc, "main"), undefined);
    assert.equal(sharedUse(sample, "main")?.count, 2);
    const nested = {
      circuits: [
        ...sample.circuits,
        { name: "other", components: [{ name: "parent" }, { name: "parent" }] },
      ],
    };
    assert.equal(sharedUse(nested, "parent")?.parent, "other");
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
    assert(!applyDraft().disabled);
    assert(
      document
        .querySelector(".external-review")
        ?.textContent?.includes("时序和波形可能重置"),
    );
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
      "第 1 步同时设置 A=1，CLK=1",
      "Q 的驱动端",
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
    // Copy only the original expectations, never client statements, filenames or observations.
    await act(async () => comparison.querySelector("button")!.click());
    const saved = JSON.parse(copied.pop()!);
    assert.equal(saved.circuit, "main");
    assert.deepEqual(saved.cases, {
      ticks: 3,
      inputs: { A: 1, CLK: 0 },
      events: [
        { tick: 1, values: { A: 1, CLK: 1 } },
        { tick: 2, input: "A", value: 0 },
      ],
      watches: [
        {
          driver: "Q",
          expected: [
            { tick: 1, value: 1 },
            { tick: 3, value: 2 },
          ],
        },
      ],
    });
    const vectors = document.querySelectorAll(
      ".external-review .external-checks",
    )[1];
    await act(async () => vectors.querySelector("button")!.click());
    const table = JSON.parse(copied.pop()!);
    assert.equal(table.circuit, "main");
    const data = table.cases;
    assert(data.length > 0);
    for (const row of data)
      assert.deepEqual(Object.keys(row), ["inputs", "expected"]);
    await act(async () =>
      simulation.setState({ run: metadata, frame: liveFrame }),
    );
    await click("应用到草稿");
    const apply = calls.filter((c) => c.name === "external_apply");
    assert.equal(apply.length, 1);
    assert(!workbench.stores.shell.getState().pending);
    assert.equal(apply[0].runId, "live");
    await act(async () => simulation.setState({ run: null, frame: null }));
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
    const cases = [{ inputs: { A: 1 }, expected: { Y: 0 } }];
    const requests: any[] = [];
    g.__command = async (request: any) => {
      requests.push(request);
      return {
        document: request.id,
        kind: "vectors",
        revision: doc.revision,
        circuit: "parent",
        passed: 0,
        rows: [
          {
            ...cases[0],
            outputs: { Y: { value: 1, bits: "1" } },
            status: "failed",
            oscillating: false,
          },
        ],
      };
    };
    await act(async () => {
      channels.at(-1).onmessage({
        phase: "connected",
        client: "local",
        proposals: false,
        preview: null,
        location: {
          ...report,
          id: "example",
          path: [],
          circuit: "parent",
          component: "child",
          cases,
        },
      });
      channels.at(-1).onmessage({ phase: "closed" });
    });
    assert.equal(requests.length, 0);
    await click("查看用例");
    assert.equal(requests[0].op, "checkCases");
    assert.equal(requests[0].circuit, "parent");
    assert.deepEqual(JSON.parse(remembered.input), {
      circuit: "parent",
      cases,
    });
    assert(
      document
        .querySelector(".case-summary")
        ?.textContent?.includes("通过 0/1"),
    );
    await click("复制首个反例");
    assert.deepEqual(JSON.parse(copied.at(-1)!), { circuit: "parent", cases });
    await click("关闭");
    await click("外部连接…");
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
    assert(!calls.some((c) => c.name === "program_view"));
    assert(
      !document
        .querySelector(".external-panel")
        ?.textContent?.includes("sample.circ"),
    );
    console.log(
      "PASS: local program access, active canvas sync, Codex integration, invitations, consent and disconnect",
    );
  } finally {
    await act(async () => root.unmount());
    node.remove();
    if (previous.clipboard)
      Object.defineProperty(navigator, "clipboard", previous.clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
    g.__command = previous.command;
    g.__desktop = previous.desktop;
    g.__nativeInvoke = previous.invoke;
  }
}
