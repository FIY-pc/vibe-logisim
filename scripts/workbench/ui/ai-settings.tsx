import assert from "node:assert/strict";
import { act, useState } from "react";
import { createRoot } from "./themed-root";
import { ProviderSettings } from "../../../apps/workbench/src/conversation/ProviderSettings";
import { configurationName } from "../../../apps/workbench/src/conversation/AssistantServices";
import { ModelPicker } from "../../../apps/workbench/src/conversation/ModelPicker";
import { clickMenuItem, menuItem, openMenu, pickOption } from "./workbench";

export async function verifyAISettings() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const calls: { method: string; args: any }[] = [];
  const services = ["first", "second"].map((id) => ({
    id,
    name: id,
    baseUrl: `https://${id}.invalid/v1`,
    api: "openai-completions",
    model: "fixture",
    effort: "none",
    contextWindow: 256000,
    vision: false,
    apiKeyHint: "saved",
  }));
  const request = async (method: string, args: any) => {
    calls.push({ method, args });
    if (method === "modelParameters") return null;
    return { ok: true };
  };
  const button = (text: string) =>
    Array.from(document.querySelectorAll("button")).find(
      (element) => element.textContent === text,
    )!;
  const radio = (id: string) =>
    document.querySelector<HTMLInputElement>(
      `input[type="radio"][value="service:${id}"]`,
    )!;
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const click = async (element: Element) => {
    await act(async () => {
      assert.ok(element);
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
  };
  const escape = async (element: Element) => {
    await act(async () =>
      element.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await settle();
  };
  const change = (
    element: HTMLInputElement | HTMLSelectElement,
    value: string,
  ) =>
    act(async () => {
      const prototype =
        element.tagName === "SELECT"
          ? window.HTMLSelectElement.prototype
          : window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
        element,
        value,
      );
      element.dispatchEvent(
        new Event(element.tagName === "SELECT" ? "change" : "input", {
          bubbles: true,
        }),
      );
    });
  try {
    const props = {
      services,
      provider: services[0],
      defaultServiceId: "first",
      conversationId: "history-A",
      hasHistory: true,
      busy: false,
      request: request as any,
      onSaved: async () => {},
      onClose: () => {},
    };
    const managed = {
      ...services[0],
      baseUrl: "https://school.invalid/api/classrooms/sample/ai/v1",
    };
    await act(async () =>
      root.render(<ProviderSettings {...props} services={[managed]} />),
    );
    await openMenu("管理 first");
    const remove = menuItem("移除服务");
    assert.equal(document.querySelectorAll('[role="menuitem"]').length, 1);
    await escape(remove);
    await act(async () => root.render(<ProviderSettings {...props} />));
    assert.ok(
      document.querySelector(
        '.ai-settings-panel[role="dialog"][data-state="open"]',
      ),
    );
    assert.equal(
      container.contains(document.querySelector(".ai-settings-panel")),
      false,
      "Settings remain independent of a collapsed chat sidebar",
    );
    assert.equal(radio("first").checked, true);
    await click(radio("second"));
    assert.deepEqual(calls.at(-1), {
      method: "defaultProvider",
      args: { id: "second" },
    });
    assert.equal(
      calls.some((call) => call.method === "bindProvider"),
      false,
    );
    const destinations: string[] = [];
    let finishChoice!: () => void;
    const saving = new Promise<void>((resolve) => {
      finishChoice = resolve;
    });
    let started = 0,
      refreshed = 0;
    const choice = {
      selected: "service:first",
      choose: async (id: string) => {
        destinations.push(id);
        await saving;
      },
    };
    const choiceProps = {
      ...props,
      onSaved: async () => {
        refreshed++;
      },
      choice,
    };
    const prior = calls.length;
    await act(async () => root.render(<ProviderSettings {...choiceProps} />));
    assert.doesNotMatch(document.body.textContent!, /此对话|默认服务|新建对话/);
    assert.match(document.body.textContent!, /新对话使用/);
    assert.equal(
      document.querySelector(".ai-service-group [role=combobox]"),
      null,
    );
    assert.equal(radio("first").name, radio("second").name);
    await click(
      radio("second").closest("label")!.querySelector(".ai-choice-summary")!,
    );
    assert.equal(radio("first").getAttribute("aria-disabled"), "true");
    await click(radio("first"));
    assert.deepEqual(
      destinations,
      ["service:second"],
      "ignore competing changes while saving",
    );
    await act(async () => finishChoice());
    await act(async () =>
      root.render(
        <ProviderSettings
          {...choiceProps}
          choice={{
            ...choice,
            selected: "service:second",
            currentName: "first",
            start: () => {
              started++;
            },
          }}
        />,
      ),
    );
    assert.equal(radio("second").checked, true);
    assert.equal(radio("first").checked, false);
    assert.match(document.body.textContent!, /当前对话仍使用 first/);
    await click(radio("second"));
    assert.deepEqual(destinations, ["service:second", "service:second"]);
    await click(button("新建对话"));
    assert.equal(started, 1);
    await openMenu("管理 first");
    await clickMenuItem("编辑配置");
    assert.ok(document.querySelector(".ai-provider-form"));
    await click(button("取消"));
    assert.equal(destinations.length, 2, "editing does not change destination");
    assert.equal(refreshed, 0, "the dialog must not refresh a second time");
    assert.equal(
      calls
        .slice(prior)
        .some(
          (call) =>
            call.method === "bindProvider" || call.method === "defaultProvider",
        ),
      false,
    );
    await act(async () =>
      root.render(
        <ProviderSettings
          {...choiceProps}
          choice={{
            ...choice,
            choose: async () => {
              throw new Error("选择失败");
            },
          }}
        />,
      ),
    );
    await click(radio("second"));
    assert.equal(
      document.querySelector(".ai-settings-panel [role=alert]")?.textContent,
      "选择失败",
    );
    assert.equal(radio("first").checked, true);
    assert.equal(radio("second").checked, false);
    await act(async () =>
      root.render(
        <ProviderSettings
          {...choiceProps}
          provider={null}
          configurationError="原服务已移除"
          services={[services[1]]}
        />,
      ),
    );
    await click(button("用于此对话"));
    assert.match(
      document.body.textContent!,
      /已有历史将随下一次提问发送给这个服务/,
    );
    assert.equal(
      calls.some((call) => call.method === "bindProvider"),
      false,
    );
    await click(button("更换服务"));
    assert.deepEqual(calls.at(-1), {
      method: "bindProvider",
      args: {
        id: "second",
        baseUrl: "https://second.invalid/v1",
        api: "openai-completions",
        conversationId: "history-A",
      },
    });
    await act(async () => root.render(<ProviderSettings {...choiceProps} />));
    await openMenu("管理 first");
    await clickMenuItem("编辑配置");
    const key = document.querySelector<HTMLInputElement>(
      'input[type="password"]',
    )!;
    assert.equal(key.value, "");
    assert.equal(key.placeholder, "留空保留现有密钥");
    await pickOption("协议", "Responses");
    assert.equal(
      key.placeholder,
      "",
      "a new protocol cannot silently reuse the stored key",
    );
    await pickOption("协议", "Chat Completions");
    assert.equal(key.placeholder, "留空保留现有密钥");
    const endpoint = Array.from(document.querySelectorAll("label"))
      .find((label) => label.firstChild?.textContent === "接口地址")!
      .querySelector("input")!;
    await change(endpoint, "https://third.invalid/v1");
    assert.equal(key.placeholder, "");
    assert.ok(button("保存").disabled);
    await change(key, "local-fixture");
    await act(async () => {
      document
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    assert.equal(calls.at(-1)?.method, "configure");
    assert.equal(calls.at(-1)?.args.apiKey, "local-fixture");
    assert.equal(
      calls.filter((call) => call.method === "bindProvider").length,
      1,
      "saving service settings must not rebind history",
    );

    await act(async () =>
      root.render(<ProviderSettings {...props} conversationId={null} />),
    );
    assert.doesNotMatch(document.body.textContent!, /用于此对话/);
    await act(async () =>
      root.render(
        <ProviderSettings
          {...props}
          services={[services[0]]}
          defaultServiceId={null}
        />,
      ),
    );
    assert.equal(radio("first").checked, false);
    await click(radio("first"));
    assert.deepEqual(
      calls.at(-1),
      {
        method: "defaultProvider",
        args: { id: "first" },
      },
      "A missing standalone default can still be recovered",
    );

    const sameHost = [
      { ...services[0], baseUrl: "https://example.invalid" },
      { ...services[1], baseUrl: "https://example.invalid/v1" },
    ];
    await act(async () =>
      root.render(<ProviderSettings {...choiceProps} services={sameHost} />),
    );
    assert.equal(
      radio("second").closest("label")?.querySelector(".ai-choice-summary")
        ?.textContent,
      "https://example.invalid/v1",
    );
    await openMenu("添加配置");
    assert.ok(menuItem("使用 ChatGPT 订阅"));
    await clickMenuItem("添加自定义 API");
    assert.ok(document.querySelector(".ai-provider-form"));
    await click(button("取消"));
    assert.equal(destinations.length, 2);
    const subscription = {
      ...services[0],
      id: "subscription",
      name: "Subscription",
      auth: "chatgpt" as const,
      account: {
        email: "tester@example.com",
        connected: false,
        planEnabled: false,
      },
    };
    await act(async () =>
      root.render(
        <ProviderSettings
          {...choiceProps}
          services={[...services, subscription]}
        />,
      ),
    );
    const serviceList = document.querySelector(".ai-service-options")!;
    assert.equal(serviceList.children.length, 3);
    assert.match(serviceList.firstElementChild?.textContent || "", /first/);
    assert.match(
      serviceList.lastElementChild?.textContent || "",
      /ChatGPT.*tester@example.com.*已退出登录/,
    );
    assert.doesNotMatch(
      serviceList.textContent!,
      /Subscription|使用 ChatGPT 订阅|添加自定义 API/,
    );
    assert.ok(button("添加配置"));
    assert.ok(button("登录"));
    assert.equal(radio("subscription").disabled, true);
    await click(radio("subscription").closest("label")!);
    const connected = {
      ...subscription,
      account: { ...subscription.account, connected: true },
    };
    await act(async () =>
      root.render(
        <ProviderSettings
          {...choiceProps}
          services={[...services, connected]}
        />,
      ),
    );
    assert.equal(radio("subscription").disabled, true);
    assert.match(document.body.textContent!, /尚未授权使用订阅额度/);
    await act(async () =>
      root.render(
        <ProviderSettings
          {...choiceProps}
          services={[
            ...services,
            {
              ...connected,
              account: { ...connected.account, planEnabled: true },
            },
          ]}
        />,
      ),
    );
    assert.equal(radio("subscription").disabled, false);
    assert.equal(destinations.length, 2);
    await click(radio("subscription").closest("label")!);
    assert.equal(destinations.at(-1), "service:subscription");
    assert.doesNotMatch(document.body.textContent!, /用于此对话/);
    await act(async () => root.render(<div />));
    await settle();

    const discoveries: ((result: {
      ok: boolean;
      models?: string[];
    }) => void)[] = [];
    const delayedRequest = async (method: string, args: any) =>
      method === "discover"
        ? new Promise((resolve) => discoveries.push(resolve))
        : request(method, args);
    function SettingsLauncher() {
      const [open, setOpen] = useState(false);
      return (
        <dialog open aria-label="课堂设置">
          <button onClick={() => setOpen(true)}>打开设置</button>
          {open && (
            <ProviderSettings
              {...props}
              request={delayedRequest as any}
              onClose={() => setOpen(false)}
            />
          )}
        </dialog>
      );
    }
    await act(async () => root.render(<SettingsLauncher />));
    const opener = button("打开设置");
    await act(async () => opener.focus());
    await click(opener);
    assert.ok(
      document
        .querySelector("dialog[open]")!
        .contains(document.querySelector(".ai-settings-panel")),
      "nested settings stay in the native top layer",
    );
    await openMenu("管理 first");
    assert(
      document.querySelector("dialog[open]")!.contains(menuItem("编辑配置")),
    );
    await clickMenuItem("编辑配置");
    const modelField = () =>
      document.querySelector<HTMLInputElement>('input[aria-label="模型"]')!;
    const model = modelField();
    assert.equal(discoveries.length, 0);
    assert.equal(model.parentElement!.querySelector("button"), null);
    await act(async () => model.focus());
    assert.equal(discoveries.length, 1, "focus alone starts discovery");
    await click(model);
    assert.ok(!model.disabled);
    assert.equal(document.activeElement, model);
    await change(model, "beta");
    assert.equal(
      discoveries.length,
      1,
      "focus, click and typing share a request",
    );
    await act(async () =>
      discoveries[0]({ ok: true, models: ["alpha", "beta"] }),
    );
    assert.ok(
      document
        .querySelector("dialog[open]")!
        .contains(document.querySelector(".provider-model-list")),
      "nested model popover stays in the native top layer",
    );
    assert.equal(document.querySelectorAll('[role="option"]').length, 1);
    assert.equal(model.value, "beta");
    assert.equal(
      document.querySelectorAll('input[aria-label="搜索接口模型"]').length,
      0,
    );
    await escape(model);
    assert.equal(document.querySelector(".provider-model-list"), null);
    assert.ok(document.querySelector(".ai-provider-form"));
    assert.equal(document.activeElement, model);
    await click(model.parentElement!.querySelector("svg")!);
    assert.equal(document.querySelectorAll('[role="option"]').length, 2);
    assert.equal(discoveries.length, 1);
    await change(model, "custom-unlisted");
    assert.equal(model.value, "custom-unlisted");
    assert.ok(!button("保存").disabled);

    const password = document.querySelector<HTMLInputElement>(
      'input[type="password"]',
    )!;
    await act(async () => password.focus());
    await change(password, "fixture-a");
    await change(password, "fixture-ab");
    assert.equal(
      discoveries.length,
      1,
      "typing credentials never requests models",
    );
    await click(modelField());
    assert.equal(discoveries.length, 2);
    await act(async () => password.focus());
    await act(async () => discoveries[1]({ ok: true, models: ["old"] }));
    assert.equal(document.querySelector(".provider-model-list"), null);
    assert.equal(document.activeElement, password);
    await change(password, "fixture-abc");
    await click(modelField().parentElement!.querySelector("svg")!);
    assert.equal(document.activeElement, modelField());
    assert.equal(discoveries.length, 3);
    await act(async () => password.focus());
    await change(password, "fixture-abcd");
    await act(async () => modelField().focus());
    await act(async () => discoveries[2]({ ok: true, models: ["stale"] }));
    assert.equal(document.querySelector('[role="option"]'), null);
    await act(async () => discoveries[3]({ ok: false }));
    assert.match(document.body.textContent!, /读取模型列表失败/);
    await change(modelField(), "manual");
    await click(button("重试"));
    await act(async () => discoveries[4]({ ok: true, models: [] }));
    assert.match(document.body.textContent!, /接口没有提供模型列表/);
    assert.equal(modelField().value, "manual");
    assert.equal(discoveries.length, 5);
    assert.ok(!button("保存").disabled);
    await escape(document.querySelector(".ai-settings-panel")!);
    assert.equal(
      document.activeElement?.textContent,
      "助手设置",
      "Escape from edit returns to the service heading",
    );
    await click(document.querySelector('[aria-label="关闭助手设置"]')!);
    assert.equal(document.querySelector(".ai-settings-panel"), null);
    assert.equal(
      document.activeElement,
      opener,
      "closing settings restores its opening control",
    );
    await click(opener);
    await escape(document.querySelector(".ai-settings-panel")!);
    assert.equal(document.querySelector(".ai-settings-panel"), null);
    assert.equal(document.activeElement, opener);

    const listed: boolean[] = [],
      selected: any[] = [];
    const entries = [
      {
        model: "alpha",
        name: "Alpha",
        metadata: { contextWindow: 128000, vision: true, source: "fixture" },
      },
      { model: "beta", name: "Beta", description: "Other model" },
    ];
    const modelProps = {
      scope: "service:first",
      model: "alpha",
      disabled: false,
      busy: false,
      load: async (refresh: boolean) => {
        listed.push(refresh);
        return {
          models: entries,
          warning: refresh ? "服务列表刷新失败，保留已有列表。" : null,
        };
      },
      select: async (model: any) => {
        selected.push(model);
      },
    };
    await act(async () => root.render(<ModelPicker {...modelProps} />));
    await click(document.querySelector('button[aria-haspopup="dialog"]')!);
    assert.deepEqual(listed, [false]);
    assert.match(document.body.textContent!, /128K 上下文 · 图片输入/);
    await change(
      document.querySelector('input[aria-label="搜索模型"]')!,
      "beta",
    );
    assert.equal(document.querySelectorAll('[role="option"]').length, 1);
    await act(async () => {
      document
        .querySelector('input[aria-label="搜索模型"]')!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
        );
    });
    const modelInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="搜索模型"]',
    )!;
    assert.equal(document.activeElement, modelInput);
    assert.ok(modelInput.getAttribute("aria-activedescendant"));
    await act(async () =>
      modelInput.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await settle();
    assert.equal(selected[0].model, "beta");
    assert.equal(
      document.querySelector('.ai-model-popover[role="dialog"]')?.textContent ??
        null,
      null,
    );
    assert.ok(
      document.activeElement ===
        document.querySelector('button[aria-haspopup="dialog"]'),
      `focus is on ${document.activeElement?.outerHTML.slice(0, 120)}`,
    );
    await click(document.querySelector('button[aria-haspopup="dialog"]')!);
    await click(document.querySelector('[aria-label="刷新模型列表"]')!);
    assert.equal(listed.at(-1), true);
    assert.match(
      document.querySelector('[role="alert"]')!.textContent!,
      /刷新失败/,
    );
    await act(async () => root.render(<ModelPicker {...modelProps} busy />));
    assert.ok(
      Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
      ).every((option) => option.disabled),
    );
    assert.match(document.body.textContent!, /回答进行中/);
    await act(async () => {
      document.querySelector('.ai-model-popover[role="dialog"]')!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    assert.equal(
      document.querySelector('.ai-model-popover[role="dialog"]')?.textContent ??
        null,
      null,
    );
    await settle();
    let finishSelection: (() => void) | undefined;
    await act(async () =>
      root.render(
        <ModelPicker
          {...modelProps}
          select={async () =>
            new Promise<void>((resolve) => {
              finishSelection = resolve;
            })
          }
        />,
      ),
    );
    await click(document.querySelector('button[aria-haspopup="dialog"]')!);
    await click(document.querySelector('[role="option"]')!);
    assert.ok(
      document.querySelector<HTMLButtonElement>('[aria-label="刷新模型列表"]')!
        .disabled,
    );
    await escape(document.querySelector(".ai-model-popover")!);
    assert.ok(
      document.querySelector(".ai-model-popover"),
      "a pending selection must finish before closing",
    );
    await act(async () => finishSelection!());
    await settle();
    assert.equal(document.querySelector(".ai-model-popover"), null);
    assert.equal(
      document.activeElement,
      document.querySelector('button[aria-haspopup="dialog"]'),
    );
    const oldOpen = window.open;
    const opened: string[] = [];
    window.open = ((url: string) => {
      opened.push(url);
      return null;
    }) as typeof window.open;
    let loginStatus = "pending",
      saved = 0;
    const loginCalls: { method: string; args: any }[] = [];
    const chatgptRequest = async (method: string, args: any) => {
      loginCalls.push({ method, args });
      if (method === "loginChatGPT")
        return {
          attemptId: "attempt-local",
          url: "https://auth.openai.com/api/accounts/authorize?state=local",
        };
      if (method === "chatGPTLoginStatus")
        return {
          status: loginStatus,
          serviceId: "local-account",
        };
      if (method === "logoutChatGPT")
        return { warning: "已退出本机账号，但未确认远端撤销" };
      return {};
    };
    const loginProps = {
      services: [],
      provider: null,
      onClose: () => {},
      busy: false,
      request: chatgptRequest as any,
      onSaved: async () => {
        saved++;
      },
    };
    try {
      await act(async () => root.render(<ProviderSettings {...loginProps} />));
      await click(button("使用 ChatGPT 订阅"));
      assert.equal(opened.length, 1);
      assert.match(document.body.textContent!, /浏览器中完成登录/);
      await click(button("取消登录"));
      assert.equal(loginCalls.at(-1)?.method, "cancelChatGPTLogin");
      assert.equal(saved, 0);
      loginStatus = "complete";
      await click(button("使用 ChatGPT 订阅"));
      assert.equal(saved, 1);
      const signedIn = {
        ...services[0],
        id: "local-account",
        auth: "chatgpt" as const,
        account: {
          email: "tester@example.com",
          connected: true,
          planEnabled: true,
        },
      };
      await act(async () =>
        root.render(<ProviderSettings {...loginProps} services={[signedIn]} />),
      );
      const manage = "管理 ChatGPT tester@example.com";
      assert.ok(!button("退出登录"));
      await openMenu(manage);
      await clickMenuItem("管理用量");
      assert.equal(opened.at(-1), "https://chatgpt.com/settings/usage");
      await openMenu(manage);
      await clickMenuItem("退出登录");
      assert.equal(loginCalls.at(-1)?.args.id, "local-account");
      assert.equal(loginCalls.at(-1)?.method, "logoutChatGPT");
      assert.match(document.body.textContent!, /未确认远端撤销/);
      const other = {
        ...signedIn,
        id: "other",
        account: { ...signedIn.account, email: "other@example.com" },
      };
      assert.equal(configurationName(signedIn, [signedIn]), "ChatGPT");
      assert.equal(
        configurationName(other, [signedIn, other]),
        "ChatGPT · other@example.com",
      );
      const sameMail = { ...signedIn, id: "another" };
      assert.equal(
        configurationName(signedIn, [signedIn, sameMail]),
        configurationName(signedIn, [sameMail, signedIn]),
      );
      assert.notEqual(
        configurationName(signedIn, [signedIn, sameMail]),
        configurationName(sameMail, [signedIn, sameMail]),
      );
      loginStatus = "pending";
      await openMenu("添加配置");
      await clickMenuItem("添加 ChatGPT 账号");
      assert.match(document.body.textContent!, /浏览器中完成登录/);
      await act(async () => root.render(<div />));
      assert.equal(
        loginCalls.at(-1)?.method,
        "cancelChatGPTLogin",
        "closing settings cancels the pending callback",
      );
    } finally {
      window.open = oldOpen;
    }
    console.log(
      "PASS: settings keep defaults separate from conversation bindings; model picker preserves search, refresh warnings, keyboard navigation and busy state",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}
