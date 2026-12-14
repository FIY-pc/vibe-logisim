import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { DocumentView } from "../../../apps/workbench/src/generated/DocumentView.ts";
import { editorControls } from "./controls.mts";

export const exampleSheets =
  '<project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/><main name="main"/><circuit name="main"/><circuit name="Counter"/></project>';

/** Exercise real mouse focus, camera scopes and the single host history. */
export async function verifyCircuitPages(
  page: Page,
  read: () => Promise<DocumentView>,
) {
  const { key, button, commit } = editorControls(page, read);
  const canvas = (name: string) =>
    page.locator(`.canvas[data-circuit="${name}"]`);
  const active = (name: string) =>
    page
      .locator(`.canvas[data-circuit="${name}"]:not([data-background])`)
      .waitFor();
  const box = async (name: string) => {
    await page.waitForFunction((n) => {
      const svg = document.querySelector<SVGSVGElement>(
        `.canvas[data-circuit="${n}"] > svg`,
      );
      return (
        svg && svg.viewBox.baseVal.width > 0 && svg.viewBox.baseVal.height > 0
      );
    }, name);
    return canvas(name).locator(":scope > svg").getAttribute("viewBox");
  };
  const original = await read();
  await page.locator('[data-circuit-name="Counter"]').click();
  await active("Counter");
  await button("并排显示").click();
  await canvas("main").waitFor();
  await active("Counter");
  const left = await box("main");
  const right = await box("Counter");
  await canvas("Counter").hover();
  await page.mouse.wheel(0, 250);
  await page.waitForFunction(
    (before) =>
      document
        .querySelector('.canvas[data-circuit="Counter"] > svg')
        ?.getAttribute("viewBox") !== before,
    right,
  );
  const scrolled = await box("Counter");
  assert.equal(await box("main"), left);
  await canvas("main").click();
  await active("main");
  await page.locator('.circuit-pane[data-active="true"] .circuit-zoom').click();
  await page.getByRole("menuitem", { name: /^适合窗口/ }).click();
  assert.equal(await box("Counter"), scrolled);
  const fitted = await box("main");
  await page
    .locator('.circuit-pane[data-active="false"] .circuit-zoom')
    .click();
  await page.getByRole("menuitem", { name: "放大", exact: true }).click();
  await active("main");
  const zoomed = await box("Counter");
  assert.notEqual(zoomed, scrolled);
  assert.equal(await box("main"), fitted);
  await button("交换左右电路").click();
  await active("main");
  await page
    .locator('.circuit-pane[data-side="left"] .canvas[data-circuit="Counter"]')
    .waitFor();
  await button("合并标签页").click();
  await page
    .locator('.circuit-tab [role="tab"]')
    .filter({ hasText: "Counter" })
    .click();
  await active("Counter");
  await button("并排显示").click();
  await canvas("main").waitFor();
  assert.equal(await box("Counter"), zoomed);
  assert.equal((await read()).revision, original.revision);
  await button("放置输入引脚").click();
  await commit(() => canvas("Counter").click());
  const edited = await read();
  assert.equal(edited.circuits[0].components.length, 0);
  assert.equal(edited.circuits[1].components.length, 1);
  await key("Escape");
  await canvas("main").click();
  await active("main");
  await commit(() => key("Control+z"), "undo");
  assert.equal((await read()).revision, original.revision);
  await commit(() => key("Control+y"), "redo");
  assert.equal((await read()).revision, edited.revision);
  await button("关闭标签页 Counter").click();
  await active("main");
  assert.equal(await page.locator(".canvas").count(), 1);
  assert.equal((await read()).revision, edited.revision);
  await page.locator('[data-circuit-name="Counter"]').hover();
  await button("在右侧打开 Counter").click();
  await active("Counter");
  await canvas("main").waitFor();
  // A palette drag starting while another sheet is focused belongs to
  // the canvas under the release, even after crossing the separator.
  const start = (await button("放置输出引脚").boundingBox())!;
  const target = (await canvas("main").boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    target.x + target.width / 2,
    target.y + target.height / 2,
    { steps: 8 },
  );
  await commit(() => page.mouse.up());
  await active("main");
  const changed = await read();
  assert.equal(changed.circuits[0].components.length, 1);
  assert.equal(changed.circuits[0].components[0].attributes.output, "true");
  assert.deepEqual(changed.circuits[1], edited.circuits[1]);
  await commit(() => key("Control+z"), "undo");
  await button("放置输入引脚").click();
  await commit(() => canvas("Counter").click({ position: { x: 80, y: 100 } }));
  await active("Counter");
  assert.equal((await read()).circuits[1].components.length, 2);
  await key("Escape");
  await commit(() => key("Control+z"), "undo");
  await button("电路").click();
  await page.getByRole("menuitem", { name: "重命名…", exact: true }).click();
  const prompt = page.getByRole("dialog", { name: "重命名电路" });
  await prompt.getByRole("textbox").fill("Timer");
  await commit(() => key("Enter"));
  await active("Timer");
  await canvas("main").waitFor();
  await commit(() => key("Control+z"), "undo");
  await active("Counter");
  await canvas("main").waitFor();
  await commit(() => key("Control+y"), "redo");
  await active("Timer");
  await commit(() => key("Control+z"), "undo");
  await active("Counter");
  await key("Control+w");
  await active("main");
  assert.equal((await read()).revision, edited.revision);
  console.log(
    "Circuit pages retain their own zoom and share one undo history without closing the document",
  );
}
