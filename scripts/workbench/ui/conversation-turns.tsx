import { verifyProjection } from "./projection";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { Chat } from "../../../apps/workbench/src/conversation/Chat";
import { Workbench } from "./workbench";
import {
  presentTurn,
  type Segment,
} from "../../../apps/workbench/src/conversation/turns";

/** A conversation driven the way the runtime drives it: a turn's steps show
 * as they happen, fold into one summary line when it ends, and a window opened
 * from the status snapshot shows exactly what the live one shows. */
export async function verifyConversationTurns() {
  const example: Segment = {
    key: "example",
    user: null,
    turn: { id: "turn", type: "turn", status: "interrupted" },
    items: [
      {
        id: "note",
        type: "assistant",
        phase: "commentary",
        text: "先检查电路。",
      },
    ],
  };
  assert.equal(
    presentTurn(example, false).answer.length,
    0,
    "Stopped commentary is never an answer",
  );
  example.items[0].phase = "pending";
  assert.equal(
    presentTurn(example, false).answer.length,
    0,
    "An interrupted partial paragraph stays in the process",
  );
  assert.equal(
    presentTurn(example, true).answer.length,
    1,
    "An undecided streaming paragraph is readable outside the process",
  );
  example.turn!.status = "running";
  assert.equal(presentTurn(example, false).status, "unfinished");
  assert.equal(
    presentTurn(example, false).answer.length,
    0,
    "Restarted incomplete turns do not claim to have an answer",
  );
  example.turn!.status = "completed";
  example.items[0].phase = undefined;
  assert.equal(
    presentTurn(example, false).answer.length,
    1,
    "Completed old history still renders its answer",
  );
  example.items[0].phase = "incomplete";
  assert.equal(
    presentTurn(example, false).answer.length,
    0,
    "An incomplete model message is never promoted to an answer",
  );

  const globals = globalThis as any;
  const old = { command: globals.__command, subscribe: globals.__subscribe };
  const listeners = new Set<(event: any) => void>();
  const calls: any[] = [],
    errors: any[] = [];
  const folder = { id: "turns-folder", path: "/project", name: "project" };
  const doc: any = {
    id: "turns",
    name: "adder.circ",
    path: "/project/adder.circ",
    revision: "r1",
    main: "main",
    circuits: [],
  };
  const draftKey = "vibe.draft:" + folder.id + ":turns";
  let sequence = 1000,
    busy = false,
    history: any[] = [],
    transmission: { phase: string; message: string } | null = null,
    turns = 0,
    turnId = "",
    filesChanged = 0,
    refuseAsk = "",
    releaseStop: (() => void) | null = null;

  // ---- the runtime side --------------------------------------------------
  const snapshot = () => ({
    status: busy ? "busy" : "ready",
    available: true,
    busy,
    conversationId: "turns",
    model: "fixture",
    effort: null,
    services: [
      {
        id: "fixture",
        name: "Fixture",
        baseUrl: "http://localhost/v1",
        api: "openai-completions",
        models: ["fixture"],
      },
    ],
    messages: history.map((m) => ({
      ...JSON.parse(JSON.stringify(m)),
      canEdit: m.type === "user",
    })),
    transmission,
  });
  // A lost event advances the sequence without reaching the window.
  const emit = (event: any, lost = false) => {
    sequence += 1;
    if (lost) return;
    const data = { sequence, event: JSON.parse(JSON.stringify(event)) };
    for (const listener of [...listeners]) listener({ topic: "agent", data });
  };
  const emitStatus = () => emit({ type: "status", ...snapshot() });
  const startTurn = (question: string, retryOf?: string) => {
    turns += 1;
    turnId = "turn-" + turns;
    const id = "user-" + turns,
      context = { documentId: doc.id, circuit: "main", selection: [] };
    if (!retryOf) {
      history.push({ type: "user", id, text: question, context });
      emit({
        type: "user-message",
        id,
        text: question,
        context,
        canEdit: true,
      });
    }
    const turn = {
      type: "turn",
      id: turnId,
      status: "running",
      startedAt: Date.now(),
      ...(retryOf ? { retryOf } : {}),
    };
    history.push(turn);
    emit({ type: "message", message: turn });
    busy = true;
    emitStatus();
    emit({ type: "turn-started", turnId });
  };
  const say = (
    id: string,
    delta: string,
    kind: "assistant" | "reasoning" = "assistant",
    lost = false,
  ) => {
    const itemId = kind === "reasoning" ? id + ":reasoning" : id;
    let item = history.find((m) => m.id === itemId);
    if (!item) {
      item = { type: kind, id: itemId, text: "", phase: "pending" };
      history.push(item);
    }
    item.text += delta;
    emit({ type: kind + "-delta", itemId, turnId, delta }, lost);
  };
  const finish = (id: string, phase: "commentary" | "final") => {
    const thought = history.find((m) => m.id === id + ":reasoning");
    if (thought)
      emit({
        type: "assistant-completed",
        itemId: thought.id,
        turnId,
        text: thought.text,
        phase: "commentary",
      });
    const item = history.find((m) => m.id === id);
    if (item) item.phase = phase;
    emit({
      type: "assistant-completed",
      itemId: id,
      turnId,
      text: item?.text ?? "",
      phase,
    });
  };
  const tool = (
    callId: string,
    name: string,
    label: string,
    input: any,
    result?: string,
  ) => {
    const id = turnId + ":" + callId;
    let item = history.find((m) => m.id === id);
    if (!item) {
      item = {
        type: "activity",
        id,
        itemId: callId,
        turnId,
        kind: "tool",
        label,
        activityKey: "tool:" + name,
      };
      history.push(item);
    }
    Object.assign(item, {
      status: result === undefined ? "running" : "completed",
      input: JSON.stringify(input),
      detail: JSON.stringify(input),
      toolOutput: {
        type: "tool",
        target: "",
        input,
        text: result ?? "",
        exitCode: null,
        truncated: false,
      },
    });
    emit(item);
  };
  const endTurn = (
    status: string,
    error: string | null,
    change?: any,
    recovery?: string,
  ) => {
    if (change)
      emit({
        type: "files-changed",
        folderId: folder.id,
        conversationId: "turns",
        change,
      });
    busy = false;
    const turn = history.find((m) => m.id === turnId);
    Object.assign(turn, {
      status,
      error,
      recovery,
      stoppedByUser: status === "interrupted",
      elapsedMs: 47_000,
      ...(change ? { change } : {}),
    });
    emit({ type: "message", message: turn });
    for (const m of history)
      if (
        m.type === "activity" &&
        m.turnId === turnId &&
        m.status === "running"
      ) {
        Object.assign(m, { status: "warning", resultStatus: "unknown" });
        emit(m);
      }
    transmission = null;
    emitStatus();
    emit({ type: "turn-completed", turnId, status, error });
  };
  globals.__subscribe = (listener: any) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  let showRecorded = false;
  globals.__command = async (request: any) => {
    calls.push(request);
    if (request.op === "folderHistory") {
      assert.equal(request.recorded_only, true);
      const latest = {
        id: "latest",
        title: "Other edit",
        at: 1,
        undoable: true,
        files: [{ path: "unrelated.txt", kind: "added" }],
      };
      const recorded = history.find((m) => m.change?.id === "change-1")?.change;
      return showRecorded && recorded ? [latest, recorded] : [latest];
    }
    if (request.op === "folderHistoryDetail") {
      assert.equal(request.id, "change-1");
      return { before: null, after: { kind: "text", text: "test" } };
    }
    if (request.op === "folderHistoryUndo") return { restored: true };
    const args = request.args || {};
    switch (request.method) {
      case "conversations":
        return {
          conversations: [{ id: "turns", title: "改名", archived: false }],
        };
      case "models":
        return { models: [] };
      case "ask":
        if (refuseAsk) {
          const message = refuseAsk;
          refuseAsk = "";
          throw new Error(message);
        }
        assert.equal(args.editMessageId, undefined);
        startTurn(args.question, args.retryTurnId);
        return { turnId };
      case "stop":
        await new Promise<void>((resolve) => (releaseStop = resolve));
        return { interrupted: true };
      case "markUndone": {
        const turn = history.find((m) => m.change?.id === args.changeId);
        turn.change = { ...turn.change, undone: true };
        emit({ type: "message", message: turn });
        return { undone: true };
      }
    }
    return { ...snapshot(), eventCursor: sequence };
  };

  // ---- the window side ---------------------------------------------------
  const settle = async () => {
    for (let i = 0; i < 3; i++)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
  };
  const showChat = async (
    root: ReturnType<typeof createRoot>,
    visible: boolean,
  ) => {
    await act(async () =>
      root.render(
        <Workbench>
          <Chat
            visible={visible}
            doc={doc}
            folder={folder}
            circuit="main"
            selection={[]}
            quotation={null}
            onQuoted={() => {}}
            onFilesChanged={async () => {
              filesChanged += 1;
            }}
            onError={(error) => errors.push(error)}
          />
        </Workbench>,
      ),
    );
    await settle();
  };
  const mount = async (container: HTMLElement) => {
    const root = createRoot(container);
    await showChat(root, true);
    return root;
  };
  const view = document.createElement("div");
  document.body.append(view);
  const $ = (selector: string, node: ParentNode = view) =>
    node.querySelector<HTMLElement>(selector);
  const $$ = (selector: string, node: ParentNode = view) => [
    ...node.querySelectorAll<HTMLElement>(selector),
  ];
  const box = () => $('textarea[aria-label="消息"]') as HTMLTextAreaElement;
  const occurrences = (text: string) =>
    view.textContent!.split(text).length - 1;
  const asks = () => calls.filter((call) => call.method === "ask");
  // The conversation as shown, without the running turn's clock.
  const shown = (container: HTMLElement) => {
    const copy = $(".messages-content", container)!.cloneNode(
      true,
    ) as HTMLElement;
    for (const node of copy.querySelectorAll(".turn-live, .turn-duration"))
      node.remove();
    for (const node of copy.querySelectorAll(".turn-process-body"))
      node.removeAttribute("id");
    for (const node of copy.querySelectorAll(".turn-summary"))
      node.removeAttribute("aria-controls");
    return copy.innerHTML;
  };
  const step = async (work: () => void) => {
    await act(async () => work());
    await settle();
  };
  const click = async (target: string | HTMLElement) => {
    const node = typeof target === "string" ? $(target) : target;
    assert(node, String(target));
    await act(async () => node.click());
    await settle();
  };
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(box(), value);
      box().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const enter = async (shiftKey = false) => {
    await act(async () => {
      box().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await settle();
  };
  // A desktop user can start typing immediately. Late binding must not
  // eat those words, overwrite a saved draft, or send either by itself.
  const desktop = globals.__desktop;
  const invoke = globals.__nativeInvoke;
  const normalCommand = globals.__command;
  globals.__desktop = true;
  const native: string[] = [];
  const previous = {
    link: "codex://threads/01234567-abcd-4123-a456-0123456789ab",
    title: "检查输入",
    updatedAt: 1000,
  };
  const related = {
    link: "codex://threads/01234567-abcd-4123-a456-0123456789ac",
    title: "检查进位",
    updatedAt: 900,
  };
  let workspaceThreads: (typeof previous)[] = [];
  let availability = "ready";
  globals.__nativeInvoke = async (name: string, args: { link?: string }) => {
    native.push(name);
    if (name === "codex_models") return { models: [], editable: true };
    if (name === "codex_availability") return availability;
    if (name === "codex_workspace_threads")
      return { threads: workspaceThreads };
    if (name === "codex_thread_list") return { threads: [previous] };
    if (name === "codex_thread_read")
      return {
        title: args.link === previous.link ? previous.title : related.title,
        messages: [],
      };
    if (name === "codex_thread_status") return { running: false };
    if (name === "codex_queue_list") return [];
  };
  const openExternal = async () => {
    await click('[aria-label="切换对话"]');
    assert.deepEqual(native.splice(0), ["codex_workspace_threads"]);
    const external = $("button.history-external", document)!;
    assert.equal(external.textContent, "从 Codex 打开对话…");
    if (!workspaceThreads.length)
      assert.equal($$(".conversation-list [cmdk-item]", document).length, 0);
    assert.doesNotMatch(
      $(".conversation-popover", document)!.textContent!,
      /检查输入/,
    );
    await click(external);
    assert.deepEqual(native.splice(0), ["codex_thread_list"]);
    const rows = $$(".conversation-list [cmdk-item]", document);
    assert.deepEqual(
      rows.map((row) => row.getAttribute("data-value")),
      [previous.link],
    );
    await click(rows[0]);
    assert(native.includes("codex_thread_read"));
    assert.equal($(".conversation-picker > span")?.textContent, previous.title);
  };
  // The first choice belongs to a pristine, unconfigured conversation.
  // A saved draft, earlier conversation or model service wins over discovery.
  for (const start of [
    "blank",
    "draft",
    "reference",
    "history",
    "configured",
    "missing",
    "login",
    "unavailable",
  ]) {
    availability = ["missing", "login", "unavailable"].includes(start)
      ? start
      : "ready";
    workspaceThreads = start === "configured" ? [related] : [];
    const summaries = [
      {
        id: "turns",
        title: start === "history" ? "上次分析" : "新对话",
        archived: false,
      },
    ];
    let conversationId = "turns";
    let preferCodex = false;
    const choices: any[] = [];
    globals.__command = async (request: any) => {
      if (request.method === "conversations") {
        if (request.args.action === "new") {
          if (request.args.reuseEmpty)
            return { activeId: conversationId, conversations: [...summaries] };
          conversationId = "second";
          summaries.push({
            id: conversationId,
            title: "新对话",
            archived: false,
          });
        }
        if (request.args.action === "select") conversationId = request.args.id;
        return { conversations: [...summaries] };
      }
      if (request.method === "defaultProvider") {
        choices.push(request.args);
        preferCodex = !!request.args.codex;
      }
      const result = await normalCommand(request);
      return start === "configured"
        ? {
            ...result,
            conversationId,
            preferCodex,
            defaultServiceId: "fixture",
            customProvider: snapshot().services[0],
          }
        : {
            ...result,
            available: false,
            status: "auth-required",
            services: [],
            model: null,
          };
    };
    if (start === "draft") localStorage.setItem(draftKey, "先留给原来的服务");
    if (start === "reference")
      localStorage.setItem(
        draftKey + ":references",
        JSON.stringify([{ id: "pin", kind: "material", label: "输入引脚" }]),
      );
    const first = await mount(view);
    try {
      assert.equal(Boolean($(".codex-panel")), start === "blank", start);
      if (start === "draft") assert.equal(box().value, "先留给原来的服务");
      assert.equal(asks().length, 0);
      assert.deepEqual(
        native.splice(0),
        start === "blank"
          ? ["codex_availability", "codex_models"]
          : ["codex_availability"],
      );
      assert.equal(
        $('button[aria-label="新建对话"]') !== null,
        start === "draft" || start === "reference",
      );
      assert.equal(
        !!$('button[aria-label="切换对话"]'),
        availability === "ready",
      );
      assert.equal(
        $(".conversation-picker > span")?.textContent,
        summaries[0].title,
      );
      assert.equal($$('[aria-label="助手设置"]').length, 1);
      assert.equal($(".codex-actions"), null);
      assert.equal($('[aria-label^="选择助手"]'), null);
      const settings = () => $(".ai-settings-panel", document)!;
      const openSettings = () => click('[aria-label="助手设置"]');
      const closeSettings = () =>
        click($('[aria-label="关闭助手设置"]', document)!);
      const remote = () => $(".codex-panel textarea") as HTMLTextAreaElement;
      if (start === "configured") {
        await type("检查第一段\n保留第二段");
        await openSettings();
        assert.match(
          settings().textContent!,
          /添加配置.*Codex.*(?:@Vibe Logisim|电路访问)/,
        );
        assert.doesNotMatch(settings().textContent!, /内置助手|新建对话/);
        await closeSettings();
        assert.equal(box().value, "检查第一段\n保留第二段");
        await click('[aria-label="新建对话"]');
        assert.equal(box().value, "");
        assert.equal(document.activeElement, box());
        assert.equal($('[aria-label="新建对话"]'), null);
        assert.equal(
          native.length,
          0,
          "No history request before opening the list",
        );
        await click('[aria-label="切换对话"]');
        const items = $$(
          ".conversation-popover [data-local-conversation]",
          document,
        );
        assert.equal(items.length, 1);
        assert.equal(items[0].textContent, "检查第一段草稿");
        assert.equal(
          $("[data-codex-conversation]", document)?.textContent,
          "检查进位Codex",
        );
        const search = $(".conversation-popover input", document)!;
        await step(() => {
          Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            "value",
          )!.set!.call(search, "第二段");
          search.dispatchEvent(new Event("input", { bubbles: true }));
        });
        assert.equal(
          $("[data-local-conversation]", document)?.textContent,
          "检查第一段草稿",
        );
        assert.equal($("[data-codex-conversation]", document), null);
        await click(items[0]);
        assert.equal(box().value, "检查第一段\n保留第二段");
        assert.equal(document.activeElement, box());
        assert.deepEqual(native.splice(0), ["codex_workspace_threads"]);
        const destination = () =>
          $(".chat-header .assistant-settings")!.textContent;
        const card = (value: string) =>
          settings().querySelector<HTMLInputElement>(
            `input[type="radio"][value="${value}"]`,
          )!;
        assert.equal(destination(), "Fixture");
        assert.doesNotMatch($(".ai-model-trigger")!.textContent!, /Fixture/);
        await openSettings();
        assert(card("service:fixture").checked);
        await click(card("codex"));
        assert(card("codex").checked);
        assert.equal(destination(), "Codex");
        assert.equal(remote().value, "检查第一段\n保留第二段");
        await closeSettings();
        await openSettings();
        const available = globals.__command;
        globals.__command = async (request: any) => {
          if (request.method === "defaultProvider")
            throw new Error("服务不可用");
          return available(request);
        };
        await click(card("service:fixture"));
        assert.match(settings().textContent!, /服务不可用/);
        assert(card("codex").checked);
        assert.equal(remote().value, "检查第一段\n保留第二段");
        globals.__command = available;
        await click(card("service:fixture"));
        assert(card("service:fixture").checked);
        await closeSettings();
        assert.equal(destination(), "Fixture");
        assert.equal(remote(), null);
        assert.equal(box().value, "检查第一段\n保留第二段");
        assert.deepEqual(native.splice(0), ["codex_models"]);
        // Opening an old Codex thread never changes the next destination.
        await openExternal();
        assert.equal(destination(), "Codex");
        await openSettings();
        assert(card("service:fixture").checked);
        assert.match(settings().textContent!, /当前对话仍使用 Codex/);
        await click(card("codex"));
        assert.doesNotMatch(settings().textContent!, /当前对话仍使用/);
        await click(card("service:fixture"));
        assert.equal(destination(), "Codex");
        await closeSettings();
        await click('[aria-label="新建对话"]');
        assert.equal(destination(), "Fixture");
        assert.equal(box().value, "");
        await click('[aria-label="切换对话"]');
        await click($("[data-local-conversation]", document)!);
        assert.equal(box().value, "检查第一段\n保留第二段");
        assert(!native.includes("codex_thread_list"));
        assert(
          !native
            .splice(0)
            .some(
              (name) =>
                name === "codex_thread_create" || name === "codex_thread_queue",
            ),
        );
        assert.deepEqual(choices, [
          { codex: true },
          { id: "fixture" },
          { codex: true },
          { id: "fixture" },
        ]);
        assert.equal(asks().length, 0);
      }
      if (availability !== "ready") {
        assert.equal($(".codex-discovery"), null);
        if (start === "login") {
          await type("先保留问题");
          assert($('button[aria-label="新建对话"]'));
          await openSettings();
          assert.match(settings().textContent!, /请在 Codex 中登录/);
          await click($(".codex-integration button", document)!);
          await closeSettings();
          assert.equal(box().value, "先保留问题");
          assert.deepEqual(native.splice(0), ["codex_availability"]);
        }
        availability = "ready";
        await step(() => window.dispatchEvent(new Event("focus")));
        if (start === "login") {
          assert.equal(box().value, "先保留问题");
          assert.equal($(".codex-panel"), null);
          assert($('[aria-label="切换对话"]'));
          assert.deepEqual(native.splice(0), ["codex_availability"]);
        } else {
          assert($(".codex-panel"));
          assert.deepEqual(native.splice(0), [
            "codex_availability",
            "codex_models",
          ]);
        }
      }
      if (start === "reference") {
        assert($('[aria-label="取消引用 输入引脚"]'));
        assert($(".composer-setup"));
      }
      if (start === "blank") {
        assert($(".codex-panel button.conversation-picker"));
        await openSettings();
        assert.match(
          settings().textContent!,
          /添加配置.*Codex.*(?:@Vibe Logisim|电路访问)/,
        );
        await closeSettings();
        assert(
          $(".codex-panel"),
          "Cancelling service setup keeps the Codex draft",
        );
        await openExternal();
        assert(!native.includes("codex_thread_list"));
        native.length = 0;
        // Merely viewing this thread keeps it reachable in the current window.
        await click('[aria-label="切换对话"]');
        assert.equal($$("[data-codex-conversation]", document).length, 1);
        assert($("[data-codex-conversation] [aria-label=当前对话]", document));
        assert.deepEqual(native.splice(0), ["codex_workspace_threads"]);
        await click('[aria-label="切换对话"]');
        assert.equal($(".conversation-popover", document), null);
      }
      if (start === "draft") {
        // A fresh window must not restore a thread that was only viewed.
        await click('[aria-label="切换对话"]');
        assert.deepEqual(native.splice(0), ["codex_workspace_threads"]);
        assert.equal($("[data-codex-conversation]", document), null);
        await click('[aria-label="切换对话"]');
      }
    } finally {
      await act(async () => first.unmount());
      localStorage.removeItem(draftKey);
      localStorage.removeItem(draftKey + ":references");
      localStorage.removeItem("vibe.draft:" + folder.id + ":second");
      localStorage.removeItem("vibe.draft:" + folder.id + ":second:references");
      calls.length = 0;
    }
  }
  let bind!: () => void;
  const delay = new Promise<void>((resolve) => {
    bind = resolve;
  });
  globals.__command = async (request: any) => {
    if (request.method === "bind") await delay;
    const response = await normalCommand(request);
    return ["history", "status"].includes(request.method)
      ? { ...response, preferCodex: true }
      : response;
  };
  localStorage.setItem(draftKey, "已有草稿");
  let root = await mount(view);
  try {
    assert.equal(box().disabled, false);
    await type("刚打开时输入");
    await enter();
    assert.equal(asks().length, 0);
    await step(bind);
    assert.equal(box().value, "已有草稿\n刚打开时输入");
    assert.equal(asks().length, 0);
    await type("");
    globals.__desktop = desktop;
    globals.__nativeInvoke = invoke;
    globals.__command = normalCommand;
    await verifyProjection(view, settle, folder.id, (visible) =>
      showChat(root, visible),
    );
    // ---- a running turn shows every step as it happens -------------------
    assert.equal($$(".turn").length, 0);
    await type("把输出引脚改名为 sum");
    await enter(true);
    assert.equal(asks().length, 0, "Shift+Enter starts a new line");
    await enter();
    assert.equal(asks().length, 1, "Enter sends");
    assert.match($(".message.user")!.textContent!, /把输出引脚改名为 sum/);
    assert.equal(box().value, "", "The sent draft is consumed");
    assert($('button[aria-label="停止回答"]'), "A running turn can be stopped");
    assert.equal($('button[aria-label="发送"]'), null);
    assert.match($(".turn-summary-label")!.textContent!, /正在处理/);
    assert.equal($(".turn-summary")!.getAttribute("aria-expanded"), null);
    assert.equal(
      $("button.turn-summary"),
      null,
      "No empty disclosure while waiting",
    );
    assert.equal($(".turn-process-body"), null);
    await step(() => {
      say("m1", "先确认", "reasoning");
      say("m1", "输出引脚。", "reasoning");
      say("m1", "我先看");
      say("m1", "一下电路。");
    });
    assert.equal(
      $(".turn-summary")!.getAttribute("aria-expanded"),
      "true",
      "Steps start open while running",
    );
    assert.match(
      $(".turn-thought[open] .turn-thought-text")!.textContent!,
      /先确认输出引脚。/,
    );
    let commentary = $(".turn .message.assistant")!;
    assert.match(commentary.textContent!, /我先看一下电路。/);
    assert.equal(
      $(".message-actions", commentary),
      null,
      "Notes between steps have no actions",
    );
    await step(() => {
      finish("m1", "commentary");
      tool("c1", "inspect_circuit", "查看电路", { circuit: "main" });
    });
    // Once the model confirms a tool call, its provisional text moves into
    // the process. Later activity must preserve the node in that container.
    commentary = $(".turn-process-body .message.assistant")!;
    const running = $('.turn-tool[data-state="running"]')!;
    assert(running, "A running tool is one line");
    assert.equal(running.querySelector("summary small")?.textContent, "进行中");
    assert(running.querySelector(".spinner"));
    assert.equal(
      running.querySelector(".turn-tool-target")?.textContent,
      "main",
    );
    await step(() =>
      tool(
        "c1",
        "inspect_circuit",
        "查看电路",
        { circuit: "main" },
        '{"pins":3}',
      ),
    );
    assert.equal(
      $(".turn-tool")!.dataset.state,
      "done",
      "A finished tool keeps its line",
    );
    // A reply that only calls tools completes without text.
    await step(() => {
      finish("m2", "commentary");
      tool("c2", "set_attributes", "修改元件属性", {
        circuit: "main",
        edits: [
          {
            componentId: "pin-1",
            attributes: { label: "sum", facing: "east" },
          },
        ],
      });
    });
    assert.equal(
      $$(".turn .message.assistant").length,
      1,
      "No empty bubble for a tool-only reply",
    );
    assert.ok(
      $(".turn .message.assistant") === commentary,
      "Later events do not re-create earlier items",
    );
    await step(() =>
      tool(
        "c2",
        "set_attributes",
        "修改元件属性",
        {
          circuit: "main",
          edits: [
            {
              componentId: "pin-1",
              attributes: { label: "sum", facing: "east" },
            },
          ],
        },
        '{"changed":2}',
      ),
    );

    // ---- the retry notice, and a window opened mid-turn -------------------
    const row = $(".turn-tool")!;
    await step(() => {
      transmission = {
        phase: "retrying",
        message: "与模型服务的连接中断，2 秒后自动继续（1/6）",
      };
      emitStatus();
    });
    assert.equal(
      $(".turn-live[data-notice]")?.textContent,
      "与模型服务的连接中断，2 秒后自动继续（1/6）",
    );
    assert.equal(occurrences("自动继续"), 1, "The retry notice shows once");
    assert.ok(
      $(".turn-tool") === row,
      "A status snapshot re-renders only what changed",
    );
    const reloaded = document.createElement("div");
    document.body.append(reloaded);
    const second = await mount(reloaded);
    assert.equal(
      shown(reloaded),
      shown(view),
      "A window opened mid-turn shows the live view",
    );
    assert.equal(
      $(".turn-live[data-notice]", reloaded)?.textContent,
      "与模型服务的连接中断，2 秒后自动继续（1/6）",
    );
    await act(async () => second.unmount());
    reloaded.remove();
    await step(() => {
      transmission = null;
      emitStatus();
    });
    assert.equal(
      $(".turn-live[data-notice]"),
      null,
      "The notice goes when the retry starts",
    );
    assert.match($(".turn-summary-label")!.textContent!, /正在处理/);

    // ---- a missed event: the conversation is loaded again -----------------
    const historyCalls = () =>
      calls.filter((call) => call.method === "history").length;
    const before = historyCalls();
    await step(() => {
      say("m3", "已把输出");
      say("m3", "引脚改名为", "assistant", true);
      say("m3", " sum。");
    });
    assert(
      historyCalls() > before,
      "A gap in the sequence loads the conversation again",
    );
    const answer = $$(".turn .message.assistant").at(-1)!;
    assert.match(answer.textContent!, /已把输出引脚改名为 sum。/);
    await step(() => finish("m3", "final"));

    // ---- the finished turn folds into one line ----------------------------
    const change = {
      id: "change-1",
      title: "把输出引脚改名为 sum",
      at: Date.now(),
      undoable: true,
      files: [{ path: "adder.circ", kind: "modified" }],
    };
    await step(() => endTurn("completed", null, change));
    assert.equal($$(".turn-summary").length, 1);
    assert.equal($(".turn-summary-label")!.textContent, "完成了 2 个步骤");
    assert.equal(
      $(".turn-duration")!.textContent,
      "47 秒",
      "The clock is separate from the summary",
    );
    assert.equal($(".turn-summary")!.getAttribute("aria-expanded"), "false");
    assert.equal(
      $$(".turn-tool, .turn-thought").length,
      0,
      "The steps fold away",
    );
    assert.equal(
      $$(".turn .message.assistant").length,
      1,
      "Only the answer stays",
    );
    assert.ok(
      $(".turn .message.assistant") === answer,
      "The answer is not re-created at the end",
    );
    assert($('[aria-label="复制消息"]', answer), "The answer can be copied");
    assert.match(
      $(".turn-files")!.textContent!,
      /本轮记录的文件改动 · 1 项.*修改.*adder\.circ/,
    );
    assert.equal($(".turn-live"), null);
    assert($('button[aria-label="发送"]'));
    await click(".turn-summary");
    assert.equal($(".turn-summary")!.getAttribute("aria-expanded"), "true");
    assert.equal($$(".turn-tool").length, 2);
    assert.equal(
      $(".turn-process-body .message.assistant")?.textContent,
      "我先看一下电路。",
    );
    assert.ok(
      $(".turn-answer .message.assistant") === answer,
      "Opening the process does not recreate the answer",
    );
    assert.equal(
      $(".turn-thought-text"),
      null,
      "A finished thought opens on demand",
    );
    assert.match(
      $(".turn .message.assistant")!.textContent!,
      /我先看一下电路。/,
    );
    await click(".turn-tool > summary");
    assert.match(
      $(".turn-tool-detail")!.textContent!,
      /"circuit": "main"[\s\S]*\{"pins":3\}/,
    );
    await click(".turn-summary");
    assert.equal($$(".turn-tool").length, 0);

    // ---- a reload replays the same view -----------------------------------
    const finished = shown(view);
    await act(async () => root.unmount());
    root = await mount(view);
    assert.equal(
      shown(view),
      finished,
      "A reloaded window shows what the live one showed",
    );

    // ---- undo stays undone ------------------------------------------------
    await click(".turn-files button");
    const modal = () =>
      document.querySelector<HTMLElement>(".file-history-dialog")!;
    const modalButton = (label: string) =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          ".file-history-dialog button,.decision-dialog button",
        ),
      ).find(
        (node) =>
          node.getAttribute("aria-label") === label ||
          node.textContent?.trim() === label,
      )!;
    assert.match(modal().textContent!, /已不在当前工程/);
    assert(!modal().textContent!.includes("unrelated.txt"));
    assert(!modalButton("撤销 1 项…"));
    showRecorded = true;
    await click(modalButton("刷新文件改动"));
    assert.match(modal().textContent!, /adder.circ/);
    // Switching to the drawer layout collapses the assistant pane but
    // must not discard the review mounted in the dialog portal.
    await showChat(root, false);
    assert.match(modal().textContent!, /adder.circ/);
    await showChat(root, true);
    assert.match(modal().textContent!, /adder.circ/);
    assert(!modal().textContent!.includes("unrelated.txt"));
    await click(modalButton("撤销 1 项…"));
    assert.match(
      document.querySelector(".decision-dialog")!.textContent!,
      /还原内容adder.circ/,
    );
    await click(modalButton("取消"));
    assert(
      !calls.some(
        (c) => c.op === "folderHistoryUndo" || c.method === "markUndone",
      ),
    );
    await click(modalButton("撤销 1 项…"));
    await click(modalButton("撤销并写入"));
    assert.deepEqual(
      calls
        .filter((call) => call.op === "folderHistoryUndo")
        .map((call) => [call.folder_id, call.id]),
      [[folder.id, "change-1"]],
    );
    assert.deepEqual(
      calls
        .filter((call) => call.method === "markUndone")
        .map((call) => call.args.changeId),
      ["change-1"],
    );
    assert.equal(filesChanged, 1);
    assert.equal($(".turn-files > small")?.textContent, "已撤销");
    assert(!modal());
    await click(".turn-files button");
    assert(!modalButton("撤销 1 项…"));
    await click(modalButton("关闭"));

    // ---- a refused question keeps its draft; a failed turn says why once --
    refuseAsk = "请先打开工作文件夹";
    await type("再检查一下进位");
    await enter();
    assert.equal(
      box().value,
      "再检查一下进位",
      "A refused question keeps its draft",
    );
    assert.deepEqual(
      errors.map((error) => error.message),
      ["请先打开工作文件夹"],
    );
    await enter();
    assert.equal(asks().length, 3);
    await step(() => {
      say("m4", "检查进位", "reasoning");
      say("m4-partial", "已经检查了输入，还需要检查输出。 ");
      finish("m4-partial", "incomplete");
      endTurn("failed", "与模型服务的连接中断（connection reset）");
    });
    const [first, failed] = $$(".turn");
    assert.equal($$(".turn").length, 2, "Each question keeps its own turn");
    assert.equal(
      $('.turn-end[data-status="failed"] > span', failed)!.textContent!,
      "与模型服务的连接中断",
    );
    assert.equal(
      $(".turn-diagnostics:not([open]) pre", failed)!.textContent!,
      "connection reset",
    );
    assert.equal(occurrences("connection reset"), 1, "The failure shows once");
    assert($(".turn-thought", failed), "A failed turn keeps its steps open");
    assert.equal(
      $(".turn-thought-text", failed),
      null,
      "and its thought closes",
    );
    assert.equal($(".turn-files > small", first)?.textContent, "已撤销");
    assert.equal($(".turn-files", failed), null);
    const failedId = history.findLast((m) => m.type === "turn").id;
    const resume = $$("button", failed).find((b) => b.textContent === "继续")!;
    await click(resume);
    assert.equal(asks().at(-1).args.question, "继续");
    assert.equal(asks().at(-1).args.editMessageId, undefined);
    assert.equal(asks().at(-1).args.continueTurnId, failedId);
    assert.match(failed.textContent!, /已经检查了输入/);
    assert.equal(
      $$("button", failed).some((b) => b.textContent === "继续"),
      false,
    );
    await step(() => {
      say("m5", "进位链没有问题。");
      finish("m5", "final");
      endTurn("completed", null);
    });
    const retried = $$(".turn")[2];
    assert.equal(
      $$(".turn").length,
      3,
      "Continuing preserves the failed turn and appends a new one",
    );
    assert.equal(
      $(".turn-summary", retried),
      null,
      "An answer alone needs no summary",
    );
    assert.equal($(".turn-end", retried), null);
    assert.match(retried.textContent!, /进位链没有问题。/);

    // ---- stop: Enter waits, the stop shows once ---------------------------
    await type("把进位也改名");
    await enter();
    await step(() => {
      say("m6", "先找进位输出。");
      finish("m6", "commentary");
      tool("c6", "inspect_circuit", "查看电路", { circuit: "main" });
    });
    await type("等会再问");
    await enter();
    assert.equal(asks().length, 5, "Enter sends nothing while the AI answers");
    assert.equal(box().value, "等会再问", "and keeps the draft");
    assert.match($(".composer-busy")!.textContent!, /草稿未发送/);
    await click('button[aria-label="停止回答"]');
    const stop = $('button[aria-label="停止回答"]') as HTMLButtonElement;
    assert.equal(stop.disabled, true);
    assert.equal(stop.dataset.tip, "正在停止…");
    await step(() => {
      endTurn("interrupted", "已停止");
      releaseStop!();
    });
    const stopped = $$(".turn").at(-1)!;
    assert.equal(
      $('.turn-end[data-status="interrupted"] > span', stopped)?.textContent,
      "已停止",
    );
    assert.equal(occurrences("已停止"), 1, "The stop shows once");
    assert.equal(
      $('.turn-tool[data-state="unknown"] summary small', stopped)?.textContent,
      "结果未知",
    );
    assert.equal(
      $(".turn-summary", stopped)?.getAttribute("aria-expanded"),
      "true",
      "A stopped turn keeps its steps open",
    );
    assert($('button[aria-label="发送"]'));
    assert.equal(box().value, "等会再问");
    assert.equal(errors.length, 1);
    assert.equal(
      $$("button", stopped).some((b) => b.textContent === "继续"),
      false,
      "A user stop has no separate continue action",
    );
    assert.equal(
      $('button[aria-label="继续回答"]'),
      null,
      "A nonempty draft remains a new message",
    );
    await click('button[aria-label="发送"]');
    assert.equal(asks().at(-1).args.question, "等会再问");
    assert.equal(asks().at(-1).args.editMessageId, undefined);
    assert.equal(asks().at(-1).args.continueTurnId, undefined);
    await step(() => {
      say("m6-resumed", "已核对当前电路，可以继续。");
      finish("m6-resumed", "final");
      endTurn("completed", null);
    });

    // A stop before the first tool must not promote commentary to an answer.
    await type("先检查电路再修改");
    await enter();
    await step(() => {
      say("m7", "我先检查一下电路。");
      finish("m7", "commentary");
      endTurn("interrupted", "已停止");
    });
    const interrupted = $$(".turn").at(-1)!;
    assert.equal($(".turn-answer", interrupted)?.textContent, "");
    assert.match(
      $(".turn-process-body", interrupted)!.textContent!,
      /我先检查一下电路/,
    );
    assert.ok(
      !$(".message-actions", interrupted),
      "An unfinished note has no answer-copy action",
    );
    await act(async () => root.unmount());
    root = await mount(view);
    const restored = $$(".turn").at(-1)!;
    assert.equal(
      $(".turn-answer", restored)?.textContent,
      "",
      "Reload preserves the interrupted boundary",
    );
    assert.equal(
      $(".turn-summary", restored)?.getAttribute("aria-expanded"),
      "true",
    );
    assert.equal(
      $(".turn-summary", restored)?.getAttribute("aria-controls"),
      $(".turn-process-body", restored)?.id,
    );
    assert.ok(
      $('button[aria-label="继续回答"]'),
      "Reload remembers an explicit user stop",
    );
    assert.equal($('button[aria-label="发送"]'), null);
    await type("改为检查输出");
    assert.ok($('button[aria-label="发送"]'));
    assert.equal($('button[aria-label="继续回答"]'), null);
    await type("");
    const continuedId = history.findLast((m) => m.type === "turn").id;
    await click('button[aria-label="继续回答"]');
    assert.equal(asks().at(-1).args.continueTurnId, continuedId);
    assert.equal(asks().at(-1).args.question, "继续");
    assert.ok($('button[aria-label="停止回答"]'));
    await step(() => {
      say("m7-resumed", "继续完成了检查。");
      finish("m7-resumed", "final");
      endTurn("completed", null);
    });
    assert.equal(
      $('button[aria-label="继续回答"]'),
      null,
      "Completion returns to normal send",
    );
    await type("测试空输入回车继续");
    await enter();
    await step(() => endTurn("interrupted", "已停止"));
    const asksBeforeEnter = asks().length;
    await enter();
    assert.equal(
      asks().length,
      asksBeforeEnter,
      "An empty Enter never sends or resumes",
    );
    await type("  ");
    await enter();
    await type("输入法候选");
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      await step(() => {
        box().dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            ...ime,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    }
    assert.equal(
      asks().length,
      asksBeforeEnter,
      "Whitespace and IME confirmation do not submit",
    );
    await type("");
    await click('button[aria-label="继续回答"]');
    assert.ok(asks().at(-1).args.continueTurnId);
    await step(() => {
      endTurn("interrupted", "应用退出，已有内容已保留。");
      const last = history.findLast((m) => m.type === "turn");
      last.stoppedByUser = false;
      emit({ type: "message", message: last });
    });
    assert.equal(
      $('button[aria-label="继续回答"]'),
      null,
      "Unexpected interruption does not masquerade as a user pause",
    );
    // An earlier question opens an independent follow-up editor. Its
    // references and target stay with it even when a newer draft exists.
    await type("保留现在的草稿");
    const oldQuestion = history.find((m) => m.type === "user");
    oldQuestion.context = {
      documentId: doc.id,
      circuit: "original",
      selection: ["gate"],
      references: [{ id: "old-reference", label: "原图", kind: "material" }],
    };
    await step(() => emit({ type: "history", messages: snapshot().messages }));
    const originalHistory = JSON.parse(JSON.stringify(history));
    await click($$('button[aria-label="改写后追问"]')[0]);
    const followUp = document.querySelector<HTMLTextAreaElement>(
      '[aria-label="追问内容"]',
    )!;
    assert.equal(followUp.value, oldQuestion.text);
    const followUpDialog = followUp.closest<HTMLElement>('[role="dialog"]')!;
    const followUpSend = () =>
      $$("button", followUpDialog).find(
        (item) => item.textContent === "发送追问",
      )!;
    assert.match(followUpDialog.textContent!, /改写后追问/);
    assert(followUpSend());
    assert.match(followUpDialog.textContent!, /原图/);
    await step(() => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(followUp, "检查接线");
      followUp.dispatchEvent(new Event("input", { bubbles: true }));
    });
    refuseAsk = "原问题的引用已变化";
    await click(followUpSend());
    assert.match(followUpDialog.textContent!, /原问题的引用已变化/);
    assert.equal(followUp.value, "检查接线");
    assert.deepEqual(JSON.parse(JSON.stringify(history)), originalHistory);
    await click(followUpSend());
    assert.equal(followUpDialog.isConnected, false);
    assert.deepEqual(asks().at(-1).args, {
      followUpMessageId: oldQuestion.id,
      documentId: doc.id,
      circuit: "original",
      selection: ["gate"],
      question: "检查接线",
      references: ["old-reference"],
    });
    assert.equal(box().value, "保留现在的草稿");
    await step(() => {
      history.find((m) => m.id === turnId).detail =
        '{"error":"unsupported tools"}';
      endTurn("failed", "这个模型不支持工具调用", undefined, "model");
    });
    assert.deepEqual(
      JSON.parse(JSON.stringify(history.slice(0, originalHistory.length))),
      originalHistory,
    );
    const rejected = $$(".turn").at(-1)!;
    assert.match($(".turn-end > span", rejected)!.textContent!, /不支持工具/);
    assert(
      $(".turn-diagnostics:not([open]) pre", rejected)!.textContent!.includes(
        "unsupported tools",
      ),
    );
    assert.deepEqual(
      $$("button", rejected).map((b) => b.textContent),
      ["换模型", "改写后追问"],
    );
    await click($$("button", rejected)[0]);
    assert($(".ai-model-popover input", document));
    await step(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    await type("测试重试");
    await enter();
    await step(() => endTurn("failed", "暂时限流", undefined, "retry"));
    const retry = $$(".turn").at(-1)!;
    const requestsBeforeRetry = history.filter((m) => m.type === "user").length;
    const failedRequest = turnId;
    assert.equal($("button", retry)!.textContent, "重试原问题");
    await type("重试时保留的草稿");
    await click($("button", retry)!);
    assert.equal(asks().at(-1).args.retryTurnId, failedRequest);
    assert.equal(asks().at(-1).args.question, "测试重试");
    assert.equal(asks().at(-1).args.continueTurnId, undefined);
    assert.equal(box().value, "重试时保留的草稿");
    await step(() => endTurn("completed", null));
    assert.equal(
      history.filter((m) => m.type === "user").length,
      requestsBeforeRetry,
    );
    assert.equal($$(".message.user").length, requestsBeforeRetry);
    assert.equal(occurrences("测试重试"), 1);
    await type("检查 API 配置错误");
    await enter();
    await step(() =>
      endTurn(
        "failed",
        "模型服务拒绝了 API 密钥，请检查助手设置",
        undefined,
        "settings",
      ),
    );
    const configurationFailure = $$(".turn").at(-1)!;
    const configureButton = $$("button", configurationFailure).find(
      (b) => b.textContent === "检查助手设置",
    );
    assert.ok(configureButton);
    assert.deepEqual(
      $$("button", configurationFailure).map((b) => b.textContent),
      ["检查助手设置", "改写后追问"],
    );
    await click(configureButton);
    assert.ok(
      document.querySelector('[role="dialog"]'),
      "Configuration errors open the real settings dialog",
    );
    console.log(
      "PASS: a turn streams its text and tool lines, folds into one summary with the answer and files kept, and a reload replays the same view; retry notice, failure and stop each show once",
    );
  } finally {
    await act(async () => root.unmount());
    view.remove();
    globals.__desktop = desktop;
    globals.__nativeInvoke = invoke;
    globals.__command = old.command;
    globals.__subscribe = old.subscribe;
    localStorage.removeItem(draftKey);
    localStorage.removeItem(draftKey + ":references");
  }
}
