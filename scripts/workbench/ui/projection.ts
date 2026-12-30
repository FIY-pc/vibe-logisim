import assert from "node:assert/strict";
import { act } from "react";
import { verifyApprovals } from "./approval";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { handleShortcuts } from "../../../apps/workbench/src/app/keyboard";
import type { Document } from "../../../apps/workbench/src/shared/types";
import { createConversationStore } from "../../../apps/workbench/src/conversation/store";

function verifyComposerSave(field: HTMLTextAreaElement) {
  const { stores, actions } = createWorkbench();
  const doc = { id: "active", circuits: [] } as Document;
  stores.documents.getState().setDocs([doc]);
  stores.documents.getState().setActive(doc.id);
  const saves: (string | undefined)[] = [];
  actions.workspace.save = async ({ doc }) => {
    saves.push(doc?.id);
  };
  const stop = handleShortcuts(stores, actions);
  const draft = field.value;
  const dialog = document.createElement("dialog");
  const plain = document.body.appendChild(document.createElement("textarea"));
  const press = (key: string, extra: KeyboardEventInit = {}, target = field) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
        ...extra,
      }),
    );
  try {
    field.focus();
    assert.equal(press("s", {}, plain), true);
    assert.equal(press("s", { isComposing: true }), true);
    assert.equal(press("s", { keyCode: 229 }), true);
    assert.equal(press("z"), true);
    document.body.append(dialog);
    dialog.open = true;
    assert.equal(press("s"), true);
    dialog.remove();
    assert.equal(
      press("s"),
      false,
      "Save the circuit while writing a follow-up",
    );
    const bindings = stores.settings.getState().bindings;
    stores.settings.setState({ bindings: { ...bindings, save: "Mod+J" } });
    assert.equal(press("s"), true);
    assert.equal(press("j"), false);
    stores.settings.setState({ bindings: { ...bindings, save: "J" } });
    assert.equal(press("j", { ctrlKey: false }), true);
    stores.settings.setState({
      bindings: { ...bindings, undo: null, save: "Mod+Z" },
    });
    assert.equal(press("z"), true);
    assert.deepEqual(saves, [doc.id, doc.id]);
    assert.equal(field.value, draft);
    assert(document.activeElement === field);
  } finally {
    dialog.remove();
    plain.remove();
    stop();
  }
}

// Drive the normal workbench composer. A link is the only thing a local
// conversation hands to this adapter, never its prompt, references or history.
export async function verifyProjection(
  view: HTMLElement,
  settle: () => Promise<void>,
  scope: string,
  showChat: (visible: boolean) => Promise<void>,
) {
  await verifyApprovals();
  const globals = globalThis as any;
  const { __desktop, __nativeInvoke, FileReader } = globals;
  const link = "codex://threads/01234567-abcd-4123-a456-0123456789ab";
  const other = link.slice(0, -1) + "c";
  const project = { title: "课设", link, updatedAt: 1234567890 };
  const report = { title: "课设报告", link: other, updatedAt: 1234567891 };
  const calls: {
    name: string;
    scope?: string;
    link?: string;
    query?: string;
    text?: string;
    images?: string[];
  }[] = [];
  const queued = () => calls.filter((c) => c.name === "codex_thread_queue");
  const searches = () =>
    calls.filter((c) => c.name === "codex_thread_list").map((c) => c.query);
  const local = view.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="消息"]',
  )!;
  const remote = () =>
    view.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="发给 Codex"]',
    )!;
  const message = "把输出保留下来";
  const place = "http://127.0.0.1:23456/#" + "a".repeat(32);
  const expired = place.replace("23456", "23457");
  const quotation =
    "更早的问题 〔main · 非门 · VL#0123456789ab〕和〔main · A · VL#abcdef012345〕";
  const original = quotation + "\n〔坏引用 · VL#bad〕 <button>纯文字</button>";
  const candidates: string[] = [];
  const visits: string[] = [];
  let stale = false;
  let fail = false;
  let unavailable = false;
  let holding: Promise<void> | undefined;
  let shortPage = false;
  let preview = false;
  let imageLoads = 0;
  const imageRef = { turnId: "t", itemId: "1", index: 1, sourceKey: "first:0" };
  const oversize = { ...imageRef, index: 2, sourceKey: "second:1" };
  let oversizeLoads = 0;
  const png = "data:image/png;base64,iVBORw0KGgo=";
  let historyIssue: string | undefined;
  let running = true;
  let canResume = false;
  let channel: { onmessage: (event: unknown) => void } | undefined;
  let persisted = false;
  let stages: {
    id: string;
    turnId: string;
    role: string;
    text: string;
    commentary?: boolean;
  }[] = [];
  let availability = "ready";
  let setupIssue: string | null = null;
  let pending: { id: string; text: string; editable: boolean }[] = [];
  const leave = async () => {
    await click('[aria-label="切换对话"]');
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          ".conversation-popover [data-local-conversation]",
        )!
        .click(),
    );
    await settle();
  };
  const input = async (node: HTMLTextAreaElement, text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(node, text);
      node.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const paste = async (
    node: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: () => value,
      },
    });
    await act(async () => {
      node.dispatchEvent(event);
    });
    await settle();
    return event.defaultPrevented;
  };
  const click = async (selector: string) => {
    await act(async () => {
      const button = document.querySelector<HTMLButtonElement>(selector);
      assert(button, selector);
      button.click();
    });
    await settle();
  };
  const enter = async (shiftKey = false) => {
    await act(async () => {
      remote().dispatchEvent(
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
  globals.__desktop = true;
  globals.__nativeInvoke = async (
    name: string,
    args: {
      scope?: string;
      path?: string;
      link?: string;
      query?: string;
      text?: string;
      cursor?: string;
      channel?: typeof channel;
      original?: string;
      url?: string;
      show?: boolean;
      id?: string;
      image?: typeof imageRef;
    },
  ) => {
    calls.push({ name, ...args });
    if (name === "pick_chat_files") return ["/outside/资料 slides.PPTX"];
    if (name === "chat_file_path") return args.path;
    if (name === "codex_availability") return availability;
    if (name === "codex_models")
      return {
        editable: !args.link || args.link !== link,
        models: [
          {
            id: "m",
            label: "Model M",
            efforts: ["low", "high"],
            defaultEffort: "high",
          },
        ],
        defaultModel: "m",
        defaultEffort: "low",
      };
    if (name === "program_location") {
      if (!args.show) candidates.push(args.url!);
      if (args.url !== place) throw "位置已失效";
      if (args.show) {
        visits.push(args.url);
        if (stale) throw "电路已修改，请让助手重新标出。";
      }
      return;
    }
    if (name === "codex_thread_status")
      return { running, canResume, stream: running ? "current" : null };
    if (name === "codex_queue_start") {
      assert.equal(args.link, link);
      assert.equal(args.id, pending[0].id);
      assert(args.scope);
      running = true;
      return;
    }
    if (name === "codex_thread_follow") {
      channel = args.channel;
      return;
    }
    if (name === "codex_thread_create")
      return {
        link: link.slice(0, -1) + (setupIssue ? "e" : "d"),
        issue: setupIssue,
      };
    if (name === "codex_thread_queue" && fail) throw "无法确认是否已排队";
    if (name === "codex_workspace_threads") return { threads: [project] };
    if (name === "codex_thread_list")
      return {
        threads: [report, project].filter((item) =>
          item.title.includes(args.query || ""),
        ),
      };
    if (name === "codex_thread_queue") {
      const item = {
        id: "q" + queued().length,
        text: args.text!,
        editable: true,
      };
      pending = [...pending, item];
      return { ...item, historyIssue };
    }
    if (name === "codex_queue_list") return args.link === link ? pending : [];
    if (name === "codex_queue_update") {
      const old = pending.find((q) => q.id === args.id);
      if (!old) throw "已出队";
      assert.equal(args.original, old.text);
      const result = { ...old, text: args.text! };
      pending = pending.map((q) => (q === old ? result : q));
      return result;
    }
    if (name === "codex_queue_delete") {
      pending = pending.filter((q) => q.id !== args.id);
      return;
    }
    if (name === "codex_thread_image") {
      assert.equal(args.link, link);
      if (args.image?.index === oversize.index) {
        assert.deepEqual(args.image, oversize);
        oversizeLoads++;
        return null;
      }
      assert.deepEqual(args.image, imageRef);
      if (++imageLoads === 1) throw "附图暂时无法载入。";
      return png;
    }
    if (name === "codex_thread_read") {
      if (unavailable) throw "暂时无法读取历史";
      if (!args.cursor && holding) await holding;
      if (shortPage && !args.cursor)
        return {
          title: project.title,
          nextCursor: "adjacent",
          messages: [{ id: "3", role: "assistant", text: "新的一轮" }],
        };
      if (args.cursor === "adjacent")
        return {
          title: project.title,
          nextCursor: "older",
          messages: [{ id: "2", role: "assistant", text: "最新回答" }],
        };
      if (args.cursor)
        return {
          title: "课设",
          messages: [{ id: "0", role: "user", text: original }],
        };
      return {
        settings: running ? null : { model: "m", effort: "high" },
        title: args.link === link ? project.title : report.title,
        nextCursor: "older",
        messages: [
          {
            id: "1",
            role: "user",
            text: message,
            images: preview
              ? [{ ...imageRef }, { ...oversize }, null]
              : undefined,
          },
          ...(persisted
            ? [{ id: "live", role: "assistant", text: "输出为一。" }]
            : []),
          {
            id: "2",
            role: "assistant",
            text: [
              "已保留 ![track](https://example.invalid/track.png)",
              "[网页](https://example.invalid) [文件](file:///tmp/a) [相对](./x)",
              `[线](${place}) [旧](${expired}) [错](${place}?query)`,
              `![图](${place}) 〔main · 非门 · VL#0123456789ab〕`,
              "<button>不要执行</button>\n\n- [ ] 任务",
            ].join("\n"),
          },
          ...stages,
        ],
      };
    }
  };
  try {
    assert.equal(await paste(local, "请帮我看 " + link), false);
    assert.equal(await paste(local, link + "?other=1"), false);
    await input(local, "原来的草稿");
    verifyComposerSave(local);
    assert.equal(await paste(local, link), false);
    assert.equal(calls.length, 0);
    await click('[aria-label="切换对话"]');
    assert.deepEqual(
      calls.slice(),
      [{ name: "codex_workspace_threads", scope }],
      "opening the picker only reads the workspace index",
    );
    assert.equal(
      document.activeElement?.getAttribute("aria-label"),
      "查找对话",
    );
    assert.equal(
      document.querySelectorAll(".conversation-list [cmdk-item]").length,
      2,
    );
    assert.ok(
      document.querySelector('[data-local-conversation][aria-current="true"]'),
    );
    await click(".conversation-list [data-codex-conversation]");
    assert.equal(calls.find((c) => c.name === "codex_thread_read")?.link, link);
    assert(remote());
    // A reader in another process cannot see the unfinished reply. Reading
    // that page during a turn must not erase a partial paragraph.
    assert(channel);
    const send = async (...updates: unknown[]) => {
      await act(async () => {
        for (const event of updates) channel!.onmessage(event);
      });
      await settle();
    };
    const live = () => view.querySelectorAll('[data-message="live"]');
    await send(
      { type: "start", id: "live", text: "输" },
      { type: "append", id: "live", delta: "出" },
    );
    assert.equal(live()[0]?.textContent, "输出");
    const before = calls.length;
    await send(
      { type: "append", id: "live", delta: "为" },
      { type: "append", id: "live", delta: "一" },
    );
    assert.equal(live()[0]?.textContent, "输出为一");
    assert.equal(calls.length, before, "No history or queue fetch per token");
    await send(
      { type: "complete", id: "live", text: "输出为一！" },
      { type: "clear" },
    );
    assert.equal(live()[0]?.textContent, "输出为一！");
    persisted = true;
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await settle();
    assert.equal(live().length, 1);
    assert.equal(
      live()[0]?.textContent,
      "输出为一。",
      "History replaces the live preview",
    );
    persisted = false;
    await send({ type: "start", id: "live", text: "尚未完成" });
    assert.equal(live()[0]?.textContent, "尚未完成");
    await send({ type: "clear" });
    assert.equal(live().length, 0, "Discard a stopped, uncommitted fragment");
    const header = () => view.querySelector(".codex-panel .chat-header")!;
    const chosen = () => view.querySelector(".codex-panel .ai-model-trigger")!;
    const openThread = '[aria-label="在 Codex 中打开"]';
    const openButton = () =>
      header().querySelector<HTMLButtonElement>(openThread)!;
    const primary = () => {
      const controls = view.querySelectorAll<HTMLButtonElement>(
        ".codex-panel :is(.composer-send, .composer-stop)",
      );
      assert.equal(controls.length, 1);
      assert(controls[0].closest(".ui-message-composer-actions"));
      return controls[0];
    };
    const primaryLabel = () => primary().getAttribute("aria-label");
    const stops = () => calls.filter((c) => c.name === "codex_thread_stop");
    const statusChanged = async () => {
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await settle();
    };
    // One turn, three distinct messages. Hold the history read past the
    // writer's lifetime and watch the same articles survive the hand-off.
    const turnId = "first";
    const first = {
      id: "stage-a",
      turnId,
      role: "assistant",
      commentary: true,
      text: "先看输入。",
    };
    const second = { ...first, id: "stage-b", text: "再看输出。" };
    const last = {
      ...first,
      id: "stage-c",
      text: "已经亮灯！",
      commentary: false,
    };
    const articles = () =>
      Array.from(
        view.querySelectorAll<HTMLElement>('article[data-message^="stage-"]'),
      );
    const texts = () => articles().map((node) => node.textContent);
    let unblock!: () => void;
    holding = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    await send({ type: "start", ...first }, { type: "complete", ...first });
    const a = articles()[0];
    assert.equal(a.dataset.commentary, "true");
    await send({ type: "start", ...second, text: "" });
    assert.deepEqual(texts(), [first.text]);
    await send({ type: "append", id: second.id, delta: "再看" });
    assert.deepEqual(texts(), [first.text, "再看"]);
    await send(
      { type: "complete", ...second },
      { type: "start", ...last },
      { type: "complete", ...last },
      { type: "clear" },
    );
    assert.deepEqual(texts(), [first.text, second.text, last.text]);
    const nodes = articles();
    assert.equal(nodes[0], a);
    const previous = channel;
    running = false;
    await statusChanged();
    await send({ type: "start", id: "stage-stale", text: "过时事件", turnId });
    assert.deepEqual(texts(), [first.text, second.text, last.text]);
    const next = {
      id: "stage-question",
      turnId: "next",
      role: "user",
      text: "再检查一次",
    };
    stages = [first, next];
    holding = undefined;
    await act(async () => unblock());
    await settle();
    assert.deepEqual(texts(), [first.text, second.text, last.text, next.text]);
    stages = [first, last, next];
    await statusChanged();
    assert.deepEqual(texts(), [first.text, second.text, last.text, next.text]);
    stages = [first, second, { ...last, text: "已经亮灯。" }];
    await statusChanged();
    assert.deepEqual(texts(), [first.text, second.text, "已经亮灯。"]);
    articles().forEach((node, i) => assert.equal(node, nodes[i]));
    stages = [];
    running = true;
    await statusChanged();
    assert.notEqual(previous, channel);
    assert.deepEqual(
      texts(),
      [],
      "Do not resurrect previews after a history edit",
    );

    // Reattach with A already in history and B still buffered locally.
    // Replaying A, B individually would temporarily put B before A.
    await send({ type: "complete", ...first }, { type: "complete", ...second });
    stages = [first];
    await statusChanged();
    const held = articles();
    await send({ type: "replay", completed: [first, second], current: last });
    assert.deepEqual(texts(), [first.text, second.text, last.text]);
    held.forEach((node, i) => assert.equal(node, articles()[i]));
    const active = articles()[2];
    await showChat(false);
    const callsBefore = calls.length;
    await send({ type: "append", id: last.id, delta: "再核对" });
    assert.equal(calls.length, callsBefore, "Hiding the panel suspends reads");
    await showChat(true);
    assert.deepEqual(texts(), [first.text, second.text, last.text + "再核对"]);
    assert.equal(articles()[2], active);
    await send({ type: "clear" });
    assert.deepEqual(texts(), [first.text, second.text]);
    stages = [first, second];
    await statusChanged();
    stages = [];
    await statusChanged();
    assert.deepEqual(texts(), []);

    // Identical wording is not an identity. Only an unfinished item
    // disappears on stop, even with a scheduled animation frame.
    await send(
      { type: "complete", ...first },
      { type: "complete", ...first },
      { type: "complete", ...second, text: first.text },
      { type: "start", ...last, text: "" },
      { type: "append", id: last.id, delta: "中断" },
      { type: "clear" },
    );
    assert.deepEqual(texts(), [first.text, first.text]);
    stages = [first, { ...second, text: first.text }];
    await statusChanged();
    stages = [];
    await statusChanged();
    assert.deepEqual(texts(), []);
    assert.equal(primaryLabel(), "停止回答");
    assert(!primary().disabled);
    await enter();
    assert.equal(stops().length, 0, "Empty Enter must never interrupt");
    await input(remote(), "稍后再问");
    verifyComposerSave(remote());
    assert.equal(primaryLabel(), "排到下一条");
    await click(".codex-panel .composer-send");
    assert.equal(queued().at(-1)?.text, "稍后再问");
    assert.equal(remote().value, "");
    assert(view.querySelector(".codex-pending"));
    assert.equal(
      primaryLabel(),
      "停止回答",
      "Queue still has an active writer",
    );
    running = false;
    await statusChanged();
    assert.equal(
      primaryLabel(),
      "排到下一条",
      "No control over external queues",
    );
    assert(primary().disabled);
    canResume = true;
    await statusChanged();
    assert.equal(primaryLabel(), "继续发送");
    await enter();
    assert(!calls.some((c) => c.name === "codex_queue_start"));
    await click('[aria-label="继续发送"]');
    assert.equal(calls.filter((c) => c.name === "codex_queue_start").length, 1);
    assert.equal(queued().length, 1, "Resuming must never enqueue a duplicate");
    assert.equal(primaryLabel(), "停止回答");
    canResume = false;
    await click('[aria-label="撤回第 1 条"]');
    assert.equal(header().textContent!.match(/Codex/g)?.length, 1);
    assert.equal(chosen().textContent, "模型和思考深度");
    assert.equal(openButton().textContent, "");
    assert(openButton().querySelector("svg"));
    assert.equal(openButton().dataset.tip, "回答结束后在 Codex 中打开");
    assert.equal(openButton().disabled, false);
    await click(openThread);
    assert(openButton().disabled);
    assert(!calls.some((c) => c.name === "codex_thread_open"));
    await click('[aria-label="取消打开 Codex"]');
    assert.equal(openButton().disabled, false);
    await click(".codex-panel .composer-stop");
    assert.equal(stops().length, 1);
    assert.equal(stops()[0].link, link);
    assert.equal(primaryLabel(), "停止回答");
    assert(primary().disabled);
    await input(remote(), "等一下");
    await enter();
    assert.equal(queued().length, 1, "Don't queue while stopping");
    running = false;
    await statusChanged();
    assert.equal(primaryLabel(), "发送");
    assert.equal(remote().value, "等一下");
    running = true;
    await statusChanged();
    assert.equal(primaryLabel(), "排到下一条");
    const escape = async (isComposing: boolean) => {
      await act(async () => {
        remote().dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            isComposing,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await settle();
    };
    await escape(true);
    assert.equal(stops().length, 1, "Esc belongs to the input method first");
    await escape(false);
    assert.equal(stops().length, 2);
    assert.equal(remote().value, "等一下");
    assert.equal(queued().length, 1);
    running = false;
    await statusChanged();
    await input(remote(), "");
    assert.equal(primaryLabel(), "发送");
    assert(primary().disabled);
    running = true;
    await statusChanged();
    await click(openThread);
    running = false;
    await statusChanged();
    assert.deepEqual(
      calls.filter((c) => c.name === "codex_thread_open").map((c) => c.link),
      [link],
    );
    assert.equal(openButton().dataset.tip, "在 Codex 中打开原对话");
    assert.deepEqual(
      queued().map((item) => item.text),
      ["稍后再问"],
    );
    await click('[aria-label="切换对话"]');
    assert.equal(
      document.querySelectorAll(".conversation-popover [cmdk-item]").length,
      2,
      "The current conversation stays in the list, with one row per link",
    );
    assert.match(
      document.querySelector(".conversation-popover [data-local-conversation]")!
        .textContent!,
      /原来的草稿草稿/,
    );
    const search = () =>
      document.querySelector<HTMLInputElement>(".conversation-popover input")!;
    const query = async (value: string) => {
      await act(async () => {
        const field = search();
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value",
        )!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle();
    };
    const afterDebounce = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
    const results = () =>
      Array.from(
        document.querySelectorAll(".conversation-list [cmdk-item]"),
        (row) => row.getAttribute("data-value"),
      );
    const external = ".conversation-popover button.history-external";
    const back = ".conversation-popover button.history-back";
    await query("课设");
    assert.match(
      document.querySelector('.conversation-list [aria-current="true"]')!
        .textContent!,
      /课设Codex/,
    );
    await afterDebounce();
    assert.deepEqual(
      searches(),
      [],
      "typing must not search outside this workspace",
    );
    assert.equal(
      calls.filter((c) => c.name === "codex_workspace_threads").length,
      2,
    );
    assert.match(
      document.querySelector(external)!.textContent!,
      /在 Codex 中查找.*课设/,
    );
    assert.equal(
      document.querySelectorAll(".conversation-list [cmdk-item]").length,
      1,
      "An already visible thread must not be duplicated",
    );
    assert.match(
      document.querySelector('.conversation-list [aria-current="true"]')!
        .textContent!,
      /课设Codex/,
    );
    assert.equal(search().value, "课设");
    await click(external);
    await afterDebounce();
    assert.deepEqual(searches(), ["课设"]);
    assert.equal(search().value, "课设");
    assert.deepEqual(results().sort(), [link, other].sort());
    await query("报告");
    await afterDebounce();
    assert.deepEqual(searches(), ["课设", "报告"]);
    assert.deepEqual(
      results(),
      [other],
      "only Codex search results belong here",
    );
    assert(
      !calls.some((c) => c.name === "codex_thread_read" && c.link === other),
    );
    await click(back);
    assert(!results().includes(other));
    await query("");
    assert.equal(results().length, 2);
    assert(!results().includes(other));
    await click(external);
    assert.deepEqual(searches(), ["课设", "报告", ""]);
    assert(
      !document.querySelector(".conversation-list [data-local-conversation]"),
    );
    await click('[aria-label="切换对话"]');
    assert(!document.querySelector(".conversation-popover"));
    await click('[aria-label="切换对话"]');
    assert(!document.querySelector(back));
    assert(!results().includes(other));
    await click(".conversation-popover [data-local-conversation]");
    assert.equal(local.value, "原来的草稿");
    assert.deepEqual(searches(), ["课设", "报告", ""]);
    calls.length = 0;
    await click('[aria-label="切换对话"]');
    assert.equal(await paste(search(), other), true);
    assert.equal(
      calls.find((c) => c.name === "codex_thread_read")?.link,
      other,
    );
    assert(!document.querySelector(".conversation-popover"));
    await leave();
    assert.deepEqual(searches(), [], "pasting a link opens just that thread");
    assert.equal(local.value, "原来的草稿");
    await input(local, "");
    unavailable = true;
    pending = [{ id: "still-queued", text: "原来的图片", editable: false }];
    assert.equal(await paste(local, link), true);
    await input(remote(), "保留这句");
    assert.match(view.textContent!, /暂时无法读取历史/);
    await click('[aria-label="撤回第 1 条"]');
    assert.equal(pending.length, 0);
    assert.equal(remote().value, "保留这句");
    assert.equal(queued().length, 0);
    await input(remote(), "");
    await leave();
    unavailable = false;
    preview = true;
    calls.length = 0;
    assert.equal(await paste(local, link), true);
    assert.equal(imageLoads, 1);
    assert.match(view.textContent!, /附图 2 过大，请在 Codex 中查看/);
    assert.match(view.textContent!, /附图 3 无法预览，请在 Codex 中查看/);
    await click('[aria-label="重新载入附图 1"]');
    assert.equal(
      view.querySelector(".codex-pictures img")?.getAttribute("src"),
      png,
    );
    await statusChanged();
    assert.equal(
      imageLoads,
      2,
      "polling must not re-download unchanged images",
    );
    assert.equal(oversizeLoads, 1, "no retry loop for a permanent limit");
    assert.equal(calls[0].link, link);
    assert.deepEqual(searches(), []);
    assert(remote());
    assert.equal(queued().length, 0);
    const answer = view.querySelector(".codex-panel .message.assistant")!;
    assert.equal(answer.querySelector("img, a, input, .codex-quotation"), null);
    assert.equal(
      answer.querySelectorAll("button").length,
      navigator.clipboard ? 2 : 1,
    );
    assert.equal(answer.querySelectorAll(".message-reference").length, 1);
    assert.match(answer.textContent!, /位置已失效/);
    assert.match(answer.textContent!, /VL#0123456789ab/);
    assert.deepEqual([...new Set(candidates)], [place, expired]);
    assert.deepEqual(visits, [], "loading an answer never navigates");
    await click(".codex-panel .message-reference");
    assert.deepEqual(visits, [place]);
    stale = true;
    await click(".codex-panel .message-reference");
    assert.match(
      answer.querySelector('[role="alert"]')!.textContent!,
      /电路已修改/,
    );
    stale = false;
    await click(".codex-panel .message-reference");
    assert.equal(answer.querySelector('[role="alert"]'), null);
    assert.match(chosen().textContent!, /Model M · 高/);
    assert.equal(
      view.querySelector('.codex-panel [aria-label="思考深度"]'),
      null,
    );
    await input(remote(), "留住这句");
    await click(".codex-panel .ai-model-trigger");
    assert.equal(remote().value, "留住这句");
    assert.equal(calls.at(-1)?.name, "codex_thread_open");
    assert.equal(queued().length, 0);
    assert.equal(
      view.querySelector(".codex-panel [aria-label='停止回答']"),
      null,
    );
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    let copied = "";
    try {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied = text;
          },
        },
      });
      let release!: () => void;
      holding = new Promise<void>((resolve) => {
        release = resolve;
      });
      await statusChanged();
      await click(".codex-feed button");
      assert.match(view.textContent!, /读取中…/);
      holding = undefined;
      await act(async () => release());
      await settle();
      const older = view.querySelector(
        '.codex-panel article[data-message="0"]',
      )!;
      assert.match(older.textContent!, /更早的问题 main · 非门和main · A/);
      assert.match(
        older.textContent!,
        /〔坏引用 · VL#bad〕 <button>纯文字<\/button>/,
      );
      assert.doesNotMatch(older.textContent!, /0123456789ab/);
      assert.equal(older.querySelectorAll(".codex-quotation").length, 2);
      assert.equal(older.querySelectorAll("button").length, 1);
      await click(
        '.codex-panel article[data-message="0"] [aria-label="复制消息"]',
      );
      assert.equal(copied, original);
      shortPage = true;
      await statusChanged();
      assert.equal(view.querySelector('[data-message="0"]'), older);
      assert.equal(
        view.querySelector('[data-message="3"]')?.textContent,
        "新的一轮",
      );
      shortPage = false;
      preview = false;
      await statusChanged();
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    await input(remote(), message);
    await enter(true);
    assert.equal(queued().length, 0);
    historyIssue = "消息已提交，但没能记住这段对话。";
    await enter();
    assert.equal(queued().length, 1);
    assert.equal(queued()[0].text, message);
    assert.equal(remote().value, "");
    assert(view.textContent?.includes(historyIssue));
    historyIssue = undefined;
    assert(
      view.querySelector(".codex-pending"),
      "identical text in old history is not delivery",
    );
    assert.equal(primaryLabel(), "排到下一条");
    assert(primary().disabled, "A waiting queue alone cannot be stopped here");
    assert.equal(view.querySelectorAll(".codex-panel article").length, 3);
    await input(remote(), message);
    assert(!view.textContent?.includes("没能记住这段对话"));
    await enter();
    assert.equal(view.querySelectorAll(".codex-pending").length, 2);
    assert.equal(view.querySelectorAll(openThread).length, 1);
    await click(".codex-waiting " + openThread);
    assert.equal(calls.at(-1)?.name, "codex_thread_open");
    assert.equal(calls.at(-1)?.link, link);
    assert.equal(queued().length, 2);
    await click('[aria-label="编辑第 2 条"]');
    const editing = () =>
      view.querySelector<HTMLTextAreaElement>(".codex-edit textarea")!;
    await input(editing(), "改成第二句");
    await click(".codex-edit button:last-child");
    assert.deepEqual(
      pending.map((q) => q.text),
      [message, "改成第二句"],
    );
    await click('[aria-label="撤回第 1 条"]');
    assert.deepEqual(
      pending.map((q) => q.id),
      ["q2"],
    );
    assert(!view.querySelector(".codex-waiting " + openThread));
    assert(view.querySelector(".chat-header " + openThread));
    await click('[aria-label="编辑第 1 条"]');
    await input(editing(), "出队后仍留着");
    pending = [];
    await click(".codex-edit button:last-child");
    assert.equal(editing().value, "出队后仍留着");
    assert.equal(queued().length, 2);
    await click(".codex-edit button:last-child");
    assert.equal(remote().value, "出队后仍留着");
    await input(remote(), "");
    await paste(remote(), other);
    assert.match(header().textContent!, /报告/);
    assert(!view.querySelector(".codex-pending"));
    fail = true;
    await input(remote(), "另一个问题");
    await enter();
    assert.equal(remote().value, "另一个问题");
    assert.match(view.querySelector(".codex-error")!.textContent!, /无法确认/);
    await click(openThread);
    assert(
      calls.some((c) => c.name === "codex_thread_open" && c.link === other),
    );
    await leave();
    assert.equal(remote(), null);
    assert.equal(local.value, "");
    await paste(local, other);
    assert.equal(remote().value, "另一个问题");
    assert.equal(queued().length, 3, "reopening never resends");
    const created = () => calls.filter((c) => c.name === "codex_thread_create");
    const fresh = () => click('.codex-panel [aria-label="新建对话"]');
    await fresh();
    assert.equal(remote().value, "");
    assert.equal(chosen().textContent, "Model M低");
    assert.equal(
      chosen().getAttribute("aria-label"),
      "选择模型，Model M，思考深度低",
    );
    assert.match(header().textContent!, /Codex/);
    assert(!header().querySelector(openThread));
    assert.doesNotMatch(
      view.querySelector(".codex-panel .composer")!.textContent!,
      /Codex/,
    );
    await click(".codex-panel .ai-model-trigger");
    assert.doesNotMatch(
      document.querySelector(".ai-model-popover")!.textContent!,
      /改用|另开对话|Codex|Fixture/,
    );
    const slider = document.querySelector(
      '[role="slider"][aria-label="思考深度"]',
    )!;
    assert.equal(slider.getAttribute("aria-valuetext"), "低");
    for (const key of ["ArrowRight", "Enter"]) {
      await act(async () => {
        slider.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    }
    await settle();
    assert.equal(chosen().textContent, "Model M高");
    assert.match(header().textContent!, /Codex/);
    assert.equal(created().length, 0);
    assert.equal(queued().length, 3);
    await input(remote(), "独立检查计数器");
    availability = "login";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    assert.equal(remote().value, "独立检查计数器");
    assert(
      view.querySelector<HTMLButtonElement>('.codex-panel [aria-label="发送"]')!
        .disabled,
    );
    assert.equal(view.querySelector(".codex-panel .ai-model-trigger"), null);
    await enter();
    assert.equal(created().length, 0);
    availability = "ready";
    await click(".codex-discovery button");
    assert.equal(remote().value, "独立检查计数器");
    assert.equal(created().length, 0);
    await fresh();
    assert.equal(
      view.querySelector('.codex-panel [aria-label="新建对话"]'),
      null,
    );
    assert.equal(created().length, 0);
    assert.equal(remote().value, "");
    await click('[aria-label="切换对话"]');
    const choices = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        ".conversation-popover [cmdk-item]",
      ),
    );
    assert.equal(
      choices.filter((b) => b.textContent?.includes("新对话")).length,
      0,
    );
    await act(async () =>
      choices.find((b) => b.textContent?.includes("独立检查计数器"))!.click(),
    );
    await settle();
    assert.equal(remote().value, "独立检查计数器");
    await enter();
    assert.equal(created().length, 1);
    assert.equal(created()[0].text, "独立检查计数器");
    assert.deepEqual((created()[0] as any).settings, {
      model: "m",
      effort: "high",
    });
    assert.equal(queued().at(-1)?.link, link.slice(0, -1) + "d");
    assert.equal(
      remote().value,
      "独立检查计数器",
      "uncertain first send retains draft",
    );
    fail = false;
    await enter();
    assert.equal(created().length, 1, "retry goes to the original thread");
    assert.equal(queued().at(-1)?.link, link.slice(0, -1) + "d");
    assert.equal(remote().value, "");
    setupIssue = "请确认模型和思考深度";
    await fresh();
    await input(remote(), "检查已有输入");
    const beforeSetup = queued().length;
    await enter();
    assert.equal(queued().length, beforeSetup);
    assert.equal(remote().value, "检查已有输入");
    assert(view.textContent?.includes(setupIssue));
    setupIssue = null;
    await enter();
    assert.equal(created().length, 2);
    assert.equal(queued().at(-1)?.link, link.slice(0, -1) + "e");
    await input(remote(), "看这张图");
    globals.FileReader = window.FileReader;
    const picture = new window.File(
      [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])],
      "图.png",
      { type: "image/png" },
    );
    const pastePicture = async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { files: [picture] },
      });
      await act(async () => {
        remote().dispatchEvent(event);
      });
      await settle();
      assert(view.querySelector('[aria-label="取消引用 图.png"]'));
    };
    await pastePicture();
    await click('[aria-label="添加附件"]');
    assert(
      view.querySelector('[aria-label="取消引用 资料 slides.PPTX · 路径"]'),
    );
    assert(!calls.some((c) => c.name === "read_chat_material"));
    fail = true;
    await enter();
    assert.equal(remote().value, "看这张图");
    assert(view.querySelector('[aria-label="取消引用 图.png"]'));
    fail = false;
    await enter();
    assert.equal(queued().at(-1)?.link, link.slice(0, -1) + "e");
    assert.deepEqual(queued().at(-1)?.images, [
      "data:image/png;base64,iVBORw0KGgo=",
    ]);
    assert(queued().at(-1)?.text.includes("/outside/资料 slides.PPTX"));
    assert(
      !view.querySelector('[aria-label="取消引用 资料 slides.PPTX · 路径"]'),
    );
    assert(!view.querySelector('[aria-label="取消引用 图.png"]'));
    // An attachment alone makes a draft worth keeping and exposes New.
    await fresh();
    await pastePicture();
    const sent = queued().length;
    await fresh();
    assert.equal(remote().value, "");
    assert(!view.querySelector('[aria-label="取消引用 图.png"]'));
    await click('[aria-label="切换对话"]');
    const draft = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        ".conversation-popover [data-codex-conversation]",
      ),
    ).find((row) => row.textContent?.includes("图.png"));
    assert(draft);
    await act(async () => draft.click());
    await settle();
    assert(view.querySelector('[aria-label="取消引用 图.png"]'));
    assert.equal(queued().length, sent);
    assert.equal(created().length, 2);
    await leave();
    assert.deepEqual(
      searches(),
      [],
      "switching threads never opens the Codex catalog",
    );

    const store = createConversationStore().getState();
    store.showProjection("document:a", link);
    store.showProjection("document:b", other);
    store.pruneWorkspace(undefined, ["b"]);
    store.updateProjection("document:a", link, () => {
      throw Error("closed projection restored");
    });
    store.pruneWorkspace(undefined, []);
    store.updateProjection("document:b", other, () => {
      throw Error("late response after close");
    });
  } finally {
    Object.assign(globals, { __desktop, __nativeInvoke, FileReader });
  }
}
