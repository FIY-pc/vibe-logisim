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
  await button("适合窗口").click();
  await pointerGestures(page, read);
}

async function pointerGestures(page: Page, read: () => Promise<DocumentView>) {
  const { mouse, keyboard } = page;
  const surface = page.locator(".canvas > svg");
  const key = (name: string) => keyboard.press(name);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const edits: string[] = [];
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/command")) return;
    const body = req.postDataJSON();
    if (body.op === "edit") edits.push(body.edit.kind);
  });
  const revision = async () => (await read()).revision;
  const commit = async (action: () => Promise<void>) => {
    const before = await revision();
    const changed = page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/command") &&
        res.request().postDataJSON().op === "edit",
    );
    await action();
    const result = await changed;
    assert(result.ok(), await result.text());
    await page.locator('.editor-toolbar [aria-label="撤销"]:enabled').waitFor();
    const doc = await read();
    assert.notEqual(doc.revision, before);
    return doc.circuits[0];
  };
  if ((await button("网格").getAttribute("aria-pressed")) === "false")
    await button("网格").click();
  await button("放置输入引脚").click();
  await mouse.move(580, 360);
  await keyboard.down("Space");
  await mouse.down();
  await mouse.move(660, 360);
  await mouse.up();
  await keyboard.up("Space");
  // One pointer move followed by an immediate click, no extra hover event.
  const ghost = await surface.locator(".snap-target").evaluate((el) => {
    const matrix = (el as SVGGraphicsElement).getScreenCTM()!;
    return [matrix.e, matrix.f];
  });
  assert(
    Math.abs(ghost[0] - 660) <= 6 && Math.abs(ghost[1] - 360) <= 6,
    "Snap preview follows the pointer after panning: " + ghost,
  );
  const placed = await commit(async () => {
    await mouse.down();
    await mouse.up();
  });
  assert.equal(placed.components.length, 1);
  const pin = placed.components[0];
  const screen = await surface.evaluate((svg, point) => {
    const p = new DOMPoint(point.x, point.y).matrixTransform(
      (svg as SVGGraphicsElement).getScreenCTM()!,
    );
    return [p.x, p.y];
  }, pin.location);
  assert.deepEqual(ghost, screen);
  // Read the entry's screen point from the host geometry after placement.
  const [x, y] = screen;
  const start = async (px: number, py: number) => {
    await mouse.move(px, py);
    await mouse.down();
  };
  const leave = () => mouse.move(170, y, { steps: 4 });
  // Simulate a webview losing capture while the mouse is still over the
  // canvas. The next pointerup must not commit the abandoned move or wire.
  const loseCapture = async (px: number, py: number) => {
    await page
      .locator(".canvas")
      .evaluate((el) =>
        el.addEventListener(
          "gotpointercapture",
          (event) =>
            el.releasePointerCapture((event as PointerEvent).pointerId),
          { once: true },
        ),
      );
    await start(px, py);
    await mouse.move(px + 90, py, { steps: 5 });
    await mouse.up();
  };
  const base = await revision();
  await key("1");
  await loseCapture(x - 12, y);
  await start(x - 12, y);
  await leave();
  await mouse.up();
  await start(x, y);
  await leave();
  await mouse.up();
  await key("2");
  await loseCapture(x, y + 90);
  await start(x, y + 90);
  await leave();
  await mouse.up();
  await mouse.click(x, y + 140);
  await mouse.move(x + 60, y + 160);
  await key("Escape");
  await key("Enter");
  await mouse.click(x, y + 100);
  await mouse.move(x + 60, y + 120);
  await key("a");
  // The first Escape clears the query. The second returns to the canvas.
  await key("Escape");
  await key("Escape");
  await page.locator(".canvas:focus").waitFor();
  await key("Enter");
  assert.equal(await revision(), base);
  assert.deepEqual(edits, ["place"]);
  await key("1");
  await start(x - 12, y);
  await leave();
  await mouse.move(x + 68, y, { steps: 4 });
  const moved = await commit(() => mouse.up());
  assert.deepEqual(moved.components[0].location, {
    ...pin.location,
    x: pin.location.x + 80,
  });
  await key("2");
  await mouse.click(x + 80, y);
  await mouse.click(x + 160, y);
  await mouse.move(x + 160, y + 80);
  const wired = await commit(() => key("Enter"));
  assert.equal(wired.wires.length, 2);
  assert.deepEqual(edits, ["place", "move", "wire"]);
  console.log(
    "Pan preview, release outside and return, Escape, multi-segment wire OK",
  );
}
