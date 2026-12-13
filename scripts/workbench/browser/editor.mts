import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { DocumentView } from "../../../apps/workbench/src/generated/DocumentView.ts";

export async function verifyEditor(
  page: Page,
  read: () => Promise<DocumentView>,
) {
  const canvas = page.locator(".canvas");
  const view = () => canvas.locator(":scope > svg").getAttribute("viewBox");
  const key = (name: string) => page.keyboard.press(name);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("放置输入引脚").waitFor();
  const original = await read();
  await key("a");
  await page.keyboard.insertText("输出");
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
}
