import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { DocumentView } from "../../../sdk/typescript/index.ts";
import { editorControls, type EditorControls } from "./controls.mts";
import { verifyGestures } from "./gestures.mts";
import { verifyProperties } from "./properties.mts";

export async function verifyEditor(
  page: Page,
  read: () => Promise<DocumentView>,
) {
  const controls = editorControls(page, read);
  const canvas = page.locator(".canvas");
  const view = () => canvas.locator(":scope > svg").getAttribute("viewBox");
  const { key, button } = controls;
  await button("放置输入引脚").waitFor();
  const original = await read();
  await searchAfterMenu(controls);
  await extensionNotice(controls);
  await key("a");
  const search = page.getByLabel("搜索元件", { exact: true });
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", {
    text: "输出",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await controls.composingKey("Enter");
  await controls.composingKey("ArrowDown", true);
  assert(
    await search.evaluate((el) => el === document.activeElement),
    "IME must keep component search focused",
  );
  await ime.send("Input.insertText", { text: "输出" });
  await ime.detach();
  assert.equal(await search.inputValue(), "输出");
  await button("输出引脚").waitFor();
  await key("ArrowDown");
  assert(
    await button("输出引脚").evaluate((el) => el === document.activeElement),
  );
  await key("2");
  assert(
    await canvas.evaluate((el) => el === document.activeElement),
    "Tool shortcuts hand Space to the canvas",
  );
  const pan = async () => {
    const before = await view();
    await page.keyboard.down("Space");
    await page.mouse.move(516, 351);
    await page.mouse.down();
    await page.mouse.move(716, 351, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up("Space");
    assert.notEqual(await view(), before);
    assert.equal((await read()).revision, original.revision);
  };
  await pan();
  await button("选择").click();
  await pan();
  await button("输出引脚").click();
  await pan();
  await key("Escape");
  const menu = button("仿真");
  await menu.click();
  const item = page.getByRole("menuitem", { name: "真值表与时序测试…" });
  await item.click();
  await page.getByRole("dialog", { name: "电路测试" }).waitFor();
  await controls.composingKey("Escape");
  assert(
    await page.getByRole("dialog", { name: "电路测试" }).isVisible(),
    "IME Escape must not close the dialog",
  );
  await key("Escape");
  await page.locator(".simulation-menu-trigger:focus").waitFor();
  await key("Enter");
  await item.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "放置输入引脚" })
    .click();
  await page.locator(".canvas:focus").waitFor();
  await pan();
  await key("Escape");
  assert.equal(
    await button("放置输入引脚").getAttribute("aria-pressed"),
    "false",
  );
  console.log(
    "Search, tool switches and dialog placement → Space pans without drawing",
  );
  await page.locator('.circuit-pane[data-active="true"] .circuit-zoom').click();
  await page.getByRole("menuitem", { name: /^适合窗口/ }).click();
  await verifyGestures(controls);
  await drawers(controls);
  await verifyProperties(controls);
  await compareAndReturn(controls);
}

async function extensionNotice({ page, read, key, button }: EditorControls) {
  const before = (await read()).revision;
  const dialog = page.getByRole("dialog", {
    name: "注意",
    exact: true,
  });
  const search = page.getByLabel("搜索元件", { exact: true });
  await search.fill("外设");
  const instruments = page
    .locator(".palette details")
    .filter({ has: page.locator("summary", { hasText: "外设" }) });
  await instruments.waitFor();
  assert.deepEqual(await instruments.getByRole("button").allTextContents(), [
    "按钮",
    "自定义面板",
    "显存像素屏",
    "字符显存屏",
    "鼠标输入",
  ]);
  for (const [term, label] of [
    ["数字读数", "探针"],
    ["指示灯", "LED"],
    ["LED 点阵", "LED 点阵"],
    ["十六进制数码管", "十六进制数码管"],
    ["Pixel VRAM Display", "显存像素屏"],
    ["Text VRAM Display", "字符显存屏"],
  ]) {
    await search.fill(term);
    await button(label).waitFor();
    assert.equal(await button(label).count(), 1);
  }
  await search.fill("按钮");
  const nativeButton = button("按钮").first();
  await nativeButton.waitFor();
  await instruments.getByRole("button", { name: "按钮" }).waitFor();
  assert.equal(await button("按钮").count(), 2);
  await nativeButton.click();
  await page.locator(".canvas:focus").waitFor();
  assert.equal(await dialog.count(), 0);
  await key("Escape");
  await search.fill("7400");
  await button("7400 四路二输入与非门").waitFor();
  assert.equal(await dialog.count(), 0);
  await search.press("Enter");
  await dialog.waitFor();
  const [risk, action] = await dialog.locator("p").allTextContents();
  assert.match(risk, /^用原版 Logisim 直接打开 \.circ.*扩展元件/);
  assert.match(action, /如需用原版 Logisim 打开.*文件 → 导出工程/);
  assert.doesNotMatch(await dialog.innerText(), /原生|内置|工作台|JAR/);
  assert.equal((await read()).revision, before);
  await dialog.locator("[data-autofocus]:focus").waitFor();
  await key("Enter");
  await dialog.waitFor({ state: "hidden" });
  await key("Escape");
  await search.fill("显示器");
  await button("自定义面板").waitFor();
  assert.equal(await button("图片显示器").count(), 0);
  await button("自定义面板").click();
  await page.locator(".canvas:focus").waitFor();
  assert.equal(await dialog.count(), 0);
  await key("Escape");
  await search.fill("");
  await button("选择").click();
  assert.equal((await read()).revision, before);
  console.log("One introduction on first selection across extension groups");
}

async function searchAfterMenu({ page, key, button }: EditorControls) {
  await page.setViewportSize({ width: 760, height: 540 });
  await button("电路").click();
  await page.getByRole("menuitem", { name: "新建子电路…" }).hover();
  // Do not wait for the menu to disappear. The first key after dismissal
  // must start a search, or the 4 in a part number will switch tools.
  await key("Escape");
  await key("a");
  await page.keyboard.type("7400");
  assert.deepEqual(
    await page.evaluate(() => {
      const active = document.activeElement;
      return [
        active?.getAttribute("aria-label"),
        active instanceof HTMLInputElement ? active.value : null,
      ];
    }),
    ["搜索元件", "7400"],
    "Escape → A → 7400 must reach the search field",
  );
  await key("Escape");
  await key("Escape");
  await page.locator(".workspace-shade").waitFor({ state: "hidden" });
  assert.equal(await button("选择").getAttribute("aria-pressed"), "true");
  await page.setViewportSize({ width: 1366, height: 768 });
  console.log(
    "Escaping a menu immediately hands 7400 to search and leaves Select active",
  );
}

async function drawers(controls: EditorControls) {
  const { page, read } = controls;
  const doc = await read();
  const { key, button, pointOnCanvas } = controls;
  const rail = page.locator("#workspace-projects");
  const shade = page.locator(".workspace-shade");
  const canvas = page.locator(".canvas");
  const focused = () => page.locator(".canvas:focus").waitFor();
  const ownsFocus = (root: typeof rail) =>
    root.evaluate((el) => el.contains(document.activeElement));
  await page.setViewportSize({ width: 900, height: 640 });
  await rail.waitFor({ state: "hidden" });
  await key("1");
  const [x, y] = await pointOnCanvas(doc.circuits[0].components[0].location);
  await page.mouse.click(x - 12, y);
  await canvas.locator(".selection-outline").waitFor();
  await key("Control+b");
  await shade.waitFor();
  assert(await ownsFocus(rail), "Project drawer must own focus before Delete");
  await key("Delete");
  await key("Tab");
  assert(await ownsFocus(rail));
  await key("Escape");
  await shade.waitFor({ state: "hidden" });
  await focused();
  await canvas.locator(".selection-outline").waitFor();
  await key("Control+b");
  const label = rail.getByRole("textbox", { name: "标签", exact: true });
  await label.fill("draft");
  await controls.composingKey("Escape");
  await controls.composingKey("Escape", true);
  assert.equal(await label.inputValue(), "draft");
  assert(await label.evaluate((el) => el === document.activeElement));
  await page.setViewportSize({ width: 1300, height: 720 });
  await page.locator("#workspace-projects:not(.workspace-drawer)").waitFor();
  await key("2");
  assert.equal(await label.inputValue(), "draft2");
  await page.setViewportSize({ width: 780, height: 690 });
  await shade.waitFor();
  await page.setViewportSize({ width: 760, height: 540 });
  await shade.waitFor();
  await key("1");
  assert.equal(await label.inputValue(), "draft21");
  await page.waitForFunction(() => {
    const field = document.activeElement!;
    const bounds = field.getBoundingClientRect();
    return (
      bounds.bottom <= innerHeight - 2 &&
      bounds.top >= 0 &&
      document.elementFromPoint(bounds.left + 2, bounds.bottom - 2) === field
    );
  });
  await key("Escape");
  assert.equal(await label.inputValue(), "");
  await key("Escape");
  await shade.waitFor({ state: "hidden" });
  await focused();
  await key("a");
  const field = page.getByLabel("搜索元件", { exact: true });
  await field.fill("输出");
  await controls.composingKey("Escape", true);
  assert.equal(await field.inputValue(), "输出");
  await key("Escape");
  assert(await ownsFocus(rail));
  assert.equal(await field.inputValue(), "");
  await key("Escape");
  await shade.waitFor({ state: "hidden" });
  await focused();
  await key("a");
  await field.fill("输出");
  await key("Enter");
  await focused();
  await key("Escape");
  const changes = page.getByRole("button", { name: "改动", exact: true });
  const review = page.locator("#workspace-review");
  await button("助手").click();
  assert(await ownsFocus(review));
  await changes.click();
  assert(
    await ownsFocus(review),
    "Switching drawer content must also transfer focus",
  );

  await key("Escape");
  await shade.waitFor({ state: "hidden" });
  assert(await ownsFocus(changes));
  await key("Control+b");
  await shade.click({ position: { x: 600, y: 100 } });
  await shade.waitFor({ state: "hidden" });
  assert.equal((await read()).revision, doc.revision);
  await key("1");
  await focused();
  const showProjects = page.getByRole("switch", { name: "显示项目栏" });
  await key("Control+,");
  await showProjects.click();
  await showProjects.click();
  await key("Escape");
  await focused();
  await key("Control+,");
  await showProjects.click();
  await key("Escape");
  await page.locator("#workspace-projects:focus").waitFor();
  await key("Escape");
  await shade.waitFor({ state: "hidden" });
  await focused();
  await key("Control+b");
  await page.locator("#workspace-projects:focus").waitFor();
  await key("Control+,");
  await showProjects.click();
  await key("Escape");
  await focused();
  await page.setViewportSize({ width: 1366, height: 768 });
  console.log(
    "Narrow drawers own focus, protect selection and return the next key",
  );
}

async function compareAndReturn({
  page,
  key,
  commit,
  button,
  revision,
}: EditorControls) {
  await button("放置输出引脚").click();
  await commit(() => page.mouse.click(1100, 320));
  await key("Escape");
  const before = await revision();
  const menu = button("仿真");
  await menu.click();
  await page.getByRole("menuitem", { name: "真值表与时序测试…" }).click();
  await button("核对预期输出…").click();
  await page.getByRole("dialog", { name: /核对预期输出/ }).waitFor();
  await key("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await menu.and(page.locator(":focus")).waitFor();
  await key("Enter");
  await page.getByRole("menuitem", { name: "真值表与时序测试…" }).waitFor();
  await key("Escape");
  assert.equal(await revision(), before);
  console.log(
    "Leaving a replacement dialog returns the next key to the original menu",
  );
}
