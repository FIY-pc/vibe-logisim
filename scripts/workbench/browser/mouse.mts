import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { DocumentView } from "../../../apps/workbench/src/generated/DocumentView.ts";
import { editorControls } from "./controls.mts";

/** Exercise the whole path, including the browser's normal back/forward actions. */
export async function verifyMouse(
  page: Page,
  read: () => Promise<DocumentView>,
) {
  const { key, button, commit, pointOnCanvas } = editorControls(page, read);
  await button("放置输入引脚").waitFor();
  await key("a");
  const search = page.getByLabel("搜索元件", { exact: true });
  const click = async (x: number, y: number) => {
    const [left, top] = await pointOnCanvas({ x, y });
    await page.mouse.click(left, top);
  };
  await search.fill("鼠标输入");
  await search.press("Enter");
  await page.locator(".canvas:focus").waitFor();
  const placed = await commit(() => click(250, 130));
  assert.deepEqual(
    placed.components.map((p) => p.attributes.width),
    ["8", "8", "5", "1"],
  );
  await button("在作品中操作").waitFor();
  await key("Escape");
  await search.fill("数字读数");
  await search.press("Enter");
  await page.locator(".canvas:focus").waitFor();
  await commit(() => click(390, 190));
  await key("Escape");
  await key("2");
  await click(250, 190);
  const wired = await commit(async () => {
    await click(390, 190);
    await key("Enter");
  });
  assert.equal(wired.wires.length, 1);
  await key("Escape");
  await key("1");
  await click(190, 170);
  await button("在作品中操作").click();
  const confirm = button("结束并切换");
  const enable = button("启用鼠标");
  await confirm.or(enable).first().waitFor();
  if (await confirm.isVisible()) await confirm.click();
  await enable.click();
  const pad = page.locator(".mouse-pad[data-pointing]");
  await pad.waitFor();
  const box = await pad.boundingBox();
  assert(box);
  const cdp = await page.context().newCDPSession(page);
  const revision = (await read()).revision;
  const buttons = ["left", "middle", "right", "back", "forward"] as const;
  // Browser buttons use right before middle. The output follows physical order.
  const masks = [1, 4, 2, 8, 16];
  const expected = async (value: number) =>
    page
      .locator(
        '.studio-value[data-tip="' + value.toString(2).padStart(5, "0") + '"]',
      )
      .waitFor();
  let mask = 0;
  for (const pressed of [true, false]) {
    for (const [i, button] of buttons.entries()) {
      mask = pressed ? mask | masks[i] : mask & ~masks[i];
      await cdp.send("Input.dispatchMouseEvent", {
        type: pressed ? "mousePressed" : "mouseReleased",
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
        button,
        buttons: mask,
        pointerType: "mouse",
        clickCount: 1,
      });
      const low = (1 << (i + 1)) - 1;
      await expected(pressed ? low : 31 - low);
    }
  }
  await cdp.detach();
  assert.equal((await read()).revision, revision);
  await button("停用鼠标").click();
  console.log("Wired mouse button bus, chord order and release OK");
}
