import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { ReasoningControl } from "../../../packages/agent-runtime/src/models/parameters.mts";

/** Exercise the actual Chat and settings dialogs through the synthetic command bridge. */
export async function verifyModelControls(page: Page) {
  page.setDefaultTimeout(4500);
  async function capture(name: string) {
    if (process.env.MODEL_SCREENSHOT_DIR)
      await page.screenshot({
        path: process.env.MODEL_SCREENSHOT_DIR + "/" + name + ".png",
        animations: "disabled",
      });
  }
  await page.evaluate(() => {
    const root = window as any;
    const request = root.__command;
    const choices = (
      kind: ReasoningControl["kind"],
      ...values: string[]
    ): ReasoningControl => ({
      kind,
      options: values.map((value) => ({ value })),
    });
    const controls = new Map<string, ReasoningControl>([
      [
        "variable",
        choices("levels", "none", "low", "medium", "high", "xhigh", "max"),
      ],
      ["simple", choices("toggle", "none", "off", "on")],
      ["locked", choices("levels", "none", "high")],
      ["fixed", choices("none")],
      ["named", choices("levels", "none", "extended")],
      [
        "metered",
        { ...choices("budget", "none", "off", "auto"), min: 512, max: 8192 },
      ],
    ]);
    let model = "variable",
      effort = "high";
    const service = {
      id: "fixture",
      name: "Local",
      api: "anthropic-messages",
      model,
      effort: "high",
      baseUrl: "https://example.invalid",
      apiKeyHint: "fixture",
    };
    let discovered = false;
    root.__command = async (message: any) => {
      const { method, args } = message;
      if (method === "models") {
        if (args.refresh) controls.set("variable", choices("none"));
        return {
          models: Array.from(controls, ([model, reasoning]) => ({
            model,
            reasoning,
            defaultEffort: model === "locked" ? "high" : "none",
          })),
        };
      }
      if (method === "selectModel") {
        if (root.failNextReset) {
          root.failNextReset = false;
          throw new Error("Cannot restore");
        }
        ({ model, effort } = args);
        return;
      }
      if (method === "refreshModelCatalog") return false;
      if (method === "discover") {
        discovered = true;
        return { ok: true, models: ["variable"] };
      }
      if (method === "modelParameters") {
        if (!args.id && args.model === "own") return null;
        if (
          args.api !== service.api ||
          args.id !== service.id ||
          args.baseUrl !== service.baseUrl ||
          args.model !== service.model
        )
          throw new Error("Wrong parameter scope");
        if (args.apiKey === "first") {
          await new Promise((resolve) => {
            root.releaseLookup = resolve;
          });
          return { reasoningControl: controls.get("named") };
        }
        if (args.apiKey !== "second") return null;
        if (!discovered) return { reasoningControl: controls.get("simple") };
        return {
          maxInput: 32768,
          reasoningControl: {
            ...controls.get("metered"),
            max: args.maxOutput ?? 8192,
          },
        };
      }
      if (method === "configure") {
        if (!args.id) throw new Error("Could not save service");
        root.savedEffort = args.effort;
        return;
      }
      const result = await request(message);
      if (method === "status" || method === "history")
        return {
          ...result,
          customProvider: service,
          services: [service],
          defaultServiceId: service.id,
          model,
          // The runtime represents an omitted effort as null on status.
          effort: effort === "none" ? null : effort,
          defaultEffort:
            model === "locked" ||
            (model === service.model && controls.get(model)?.kind !== "none")
              ? service.effort
              : "none",
          reasoning: controls.get(model),
        };
      return result;
    };
    root.fixture.remount();
  });

  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const trigger = page.locator(".local-composer .ai-model-trigger");
  const budget = page.getByRole("spinbutton", { name: "思考预算（token）" });
  const editor = page.getByRole("textbox", { name: "消息", exact: true });
  const level = page.getByRole("slider", { name: "思考深度" });
  const select = async (model: string) =>
    page.getByRole("option").filter({ hasText: model }).click();
  await trigger.filter({ hasText: "variable" }).waitFor();
  await editor.fill("keep this draft");
  await trigger.click();
  assert.equal(await level.getAttribute("aria-valuemax"), "5");
  assert.equal(await level.getAttribute("aria-valuetext"), "高");
  assert.equal(
    await page.locator(".ai-reasoning-actions, .ai-reset-effort").count(),
    0,
  );
  await capture("levels");
  await level.press("Home");
  await level.press("Enter");
  await trigger.filter({ hasText: "低" }).click();
  await capture("override");
  const restore = button("恢复为「高」");
  await page.evaluate(() => ((window as any).failNextReset = true));
  await restore.click();
  await page.getByText(/Cannot restore/).waitFor();
  await restore.click();
  assert.equal(await editor.inputValue(), "keep this draft");
  assert(await editor.evaluate((el) => document.activeElement === el));
  await trigger.filter({ hasText: "高" }).click();
  assert.equal(await restore.count(), 0);
  await button("切换模型").click();
  await button("刷新模型列表").click();
  await button("返回").click();
  await page.getByText("原设置「高」已不可用").waitFor();
  await capture("stale");
  await button("恢复默认思考方式").click();
  await trigger.click();
  // The only known level is already active. Go straight to the model list.
  await select("locked");
  await trigger.filter({ hasText: "高" }).click();
  await select("simple");
  await trigger.click();
  assert.equal(await level.count(), 0);
  for (const label of ["服务默认", "由服务决定"]) {
    assert.equal(await button(label).count(), 0);
  }
  assert.equal(await trigger.locator(".ai-effort-name").count(), 0);
  await button("关闭思考").click();
  await trigger.filter({ hasText: "关闭" }).click();
  await button("恢复默认思考方式").click();
  await trigger.click();
  assert.equal(
    await page.locator(".ai-reset-effort, .ai-effort-name").count(),
    0,
  );
  await capture("toggle");
  await button("开启思考").click();
  await trigger.filter({ hasText: "开启" }).click();
  await button("切换模型").click();
  await select("named");
  await button("extended").click();
  await trigger.filter({ hasText: "extended" }).click();
  await button("切换模型").click();
  await select("metered");
  await button("自动思考").click();
  await trigger.filter({ hasText: "自动" }).click();
  for (const invalid of ["511", "8193", "999.1"]) {
    await budget.fill(invalid);
    assert(await button("使用预算").isDisabled());
  }
  await budget.fill("4096");
  await capture("budget");
  await budget.press("Enter");
  await trigger.filter({ hasText: "4096 token" }).waitFor();
  assert.equal(await editor.inputValue(), "keep this draft");
  assert(await editor.evaluate((el) => document.activeElement === el));

  await button("助手设置").click();
  assert.equal(await page.getByLabel("新对话默认服务").count(), 0);
  await button("管理 Local").click();
  await page.getByRole("menuitem", { name: "编辑配置" }).click();
  const field = page.getByLabel("服务默认思考深度");
  await field.filter({ hasText: "高（不可用）" }).waitFor();
  assert(await button("保存").isDisabled());
  const checkActions = async () => {
    for (const name of ["取消", "保存"]) {
      assert(
        await button(name).evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const dialog = el.closest('[role="dialog"]')!.getBoundingClientRect();
          return (
            rect.top >= dialog.top &&
            rect.bottom <= dialog.bottom &&
            rect.bottom <= innerHeight
          );
        }),
        name + " must be visible without scrolling",
      );
    }
  };
  await checkActions();
  await capture("settings-stale");
  await page.setViewportSize({ width: 1490, height: 940 });
  await checkActions();
  await capture("settings-expanded");
  await page.setViewportSize({ width: 360, height: 760 });
  await field.click();
  await page.getByRole("option", { name: "由服务决定" }).click();
  await field.waitFor({ state: "hidden" });
  await page
    .getByText(/图片支持未知/)
    .first()
    .waitFor();
  assert(await button("保存").isEnabled());
  const key = page.getByLabel("API 密钥");
  await key.fill("first");
  await page.waitForFunction(() => !!(window as any).releaseLookup);
  await key.fill("second");
  await field.waitFor();
  await page.evaluate(() => (window as any).releaseLookup());
  await field.click();
  await page.getByRole("option", { name: "开启" }).waitFor();
  await page.keyboard.press("Escape");
  // Let the select restore focus before opening the next popup. Programmatic
  // focus during its dismissal can leave Escape targeting the dialog instead.
  await page.getByRole("combobox", { name: "模型", exact: true }).click();
  const suggestions = page.getByRole("listbox", { name: "接口提供的模型" });
  await suggestions.waitFor();
  await page.getByText(/输入上限 32.77K/).waitFor();
  await page.keyboard.press("Escape");
  await suggestions.waitFor({ state: "hidden" });
  await field.click();
  await page.getByRole("option", { name: "指定思考预算" }).click();
  assert(await button("保存").isDisabled());
  await budget.fill("4096");
  assert(await button("保存").isEnabled());
  await page.getByLabel("最大输出 token").fill("2048");
  await page
    .locator('input[max="2048"][aria-label="思考预算（token）"]')
    .waitFor();
  assert(await button("保存").isDisabled());
  await checkActions();
  await capture("settings-budget");
  assert(
    await page.locator(".ai-settings-panel").evaluate((e) => {
      const box = e.getBoundingClientRect();
      const content = e.querySelector(".ai-settings-content")!;
      return (
        box.x >= 0 &&
        box.right <= innerWidth &&
        content.scrollWidth <= content.clientWidth
      );
    }),
    "Budget settings must fit the viewport",
  );
  await budget.fill("1024");
  await button("保存").click();
  await page.waitForFunction(
    () => (window as any).savedEffort === "budget:1024",
  );
  await button("添加配置").click();
  await page.getByRole("menuitem", { name: "添加自定义 API" }).click();
  await page.getByLabel("服务类型").click();
  await page.getByRole("option", { name: "自定义接口" }).click();
  await page.getByLabel("接口地址").fill("https://example.invalid");
  await key.fill("second");
  assert.equal(await page.locator(".provider-parameters-trigger").count(), 0);
  await page.getByRole("combobox", { name: "模型", exact: true }).fill("own");
  await page.keyboard.press("Tab");
  await page.locator(".provider-parameters-trigger").click();
  await checkActions();
  await button("保存").click();
  const failure = page
    .getByRole("alert")
    .filter({ hasText: "Could not save service" });
  await failure.waitFor();
  assert(
    await failure.evaluate((el) => {
      const content = el
        .closest(".ai-settings-content")!
        .getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return rect.top >= content.top && rect.bottom <= content.bottom + 1;
    }),
    "A failed save must reveal its error",
  );
  await checkActions();
  await button("取消").click();
  await button("管理 Local").waitFor();
  await button("关闭助手设置").click();
  // Even the preset, URL and model can match between accounts. Verify a
  // click in the row padding and a keyboard change on the same draft.
  await page.setViewportSize({ width: 320, height: 540 });
  await page.evaluate(() => {
    const root = window as any;
    const request = root.__command;
    let selected = "first";
    root.__command = async (message: any) => {
      if (message.method === "defaultProvider") {
        if (message.args.draftId !== "private-draft")
          throw Error("Wrong draft");
        selected = message.args.id;
        return;
      }
      const result = await request(message);
      if (!["history", "status"].includes(message.method)) return result;
      const services = ["first", "second"].map((id) => ({
        ...result.customProvider,
        id,
      }));
      return {
        ...result,
        services,
        messages: [],
        conversationId: "private-draft",
        customProvider: services.find((s) => s.id === selected),
        defaultServiceId: selected,
      };
    };
    root.fixture.remount();
  });
  const settings = button("助手设置");
  await settings.filter({ hasText: "Local 1" }).waitFor();
  await editor.fill("keep this draft");
  const originalModel = await trigger.textContent();
  await settings.click();
  const first = page.getByRole("radio", { name: "Local 1" });
  const second = page.getByRole("radio", { name: "Local 2" });
  await page
    .locator(".ai-service-row")
    .filter({ has: second })
    .click({ position: { x: 7, y: 7 } });
  await page
    .locator('.ai-service-row[data-selected="true"]')
    .filter({ hasText: "Local 2" })
    .waitFor();
  assert(await second.isChecked());
  await capture("service-choice");
  await second.press("ArrowUp");
  await page
    .locator('.ai-service-row[data-selected="true"]')
    .filter({ hasText: "Local 1" })
    .waitFor();
  assert(await first.isChecked());
  await page.keyboard.press("Escape");
  await settings.filter({ hasText: "Local 1" }).waitFor();
  assert.equal(await editor.inputValue(), "keep this draft");
  assert.equal(await trigger.textContent(), originalModel);
  console.log(
    "PASS: scoped reasoning controls, refresh, explicit modes, budget bounds, draft preservation and settings.",
  );
}
