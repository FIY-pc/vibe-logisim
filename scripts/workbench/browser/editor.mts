import assert from "node:assert/strict";
import type { Page, Request } from "playwright";
import type { DocumentView } from "../../../apps/workbench/src/generated/DocumentView.ts";
import { editorControls, type EditorControls } from "./controls.mts";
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
  await button("适合窗口").click();
  await dragParts(controls);
  await releasePreviews(controls);
  await pointerGestures(controls);
  await drawers(controls);
  await verifyProperties(controls);
  await compareAndReturn(controls);
}

async function releasePreviews(controls: EditorControls) {
  const { page, key, read, button, commit, pointOnCanvas } = controls;
  const { mouse } = page;
  const start = async () => {
    await mouse.move(602, 350);
    await mouse.down();
    await mouse.move(775, 412);
  };
  const before = await read();
  await button("放置输入引脚").click();
  await start();
  await key("Escape");
  await mouse.up();
  assert.equal((await read()).revision, before.revision);
  await button("放置输入引脚").click();
  await start();
  await mouse.move(193, 510);
  await mouse.up();
  assert.equal(
    (await read()).circuits[0].components.length,
    0,
    "A tool chosen before the press must not place on the way out",
  );
  assert(
    await page.evaluate(() => getSelection()?.isCollapsed),
    "Dragging out must not leave a native selection that steals the next press",
  );
  // Immediately retry the same drag, without clicking elsewhere in between.
  await start();
  const placed = await commit(() => mouse.up());
  const pin = placed.components[0];
  const [x, y] = await pointOnCanvas(pin.location);
  assert(Math.hypot(x - 775, y - 412) < 8, "Place at release, not at press");
  await key("Escape");
  await key("1");
  await mouse.click(x - 10, y);
  await key("Control+c");
  const preview = page.locator(".canvas .copy-outline");
  const copy = async () => {
    await key("Control+v");
    await mouse.move(630, 284);
    await preview.waitFor();
    await mouse.down();
    await mouse.move(884, 380);
  };
  const revision = await controls.revision();
  await copy();
  await key("Escape");
  await mouse.up();
  await preview.waitFor({ state: "hidden" });
  assert.equal(
    await controls.revision(),
    revision,
    "Escape cancels a held copy",
  );
  await copy();
  await mouse.move(196, 484);
  await mouse.up();
  await preview.waitFor({ state: "hidden" });
  assert.equal(await controls.revision(), revision);
  await copy();
  const outline = await preview.boundingBox();
  assert(outline);
  const pasted = await commit(() => mouse.up());
  assert.equal(pasted.components.length, 2);
  const clone = pasted.components.find((part) => part.id !== pin.id)!;
  const [cx, cy] = await pointOnCanvas(clone.location);
  assert(
    cx >= outline.x &&
      cx <= outline.x + outline.width &&
      cy >= outline.y &&
      cy <= outline.y + outline.height,
    "Commit where the copy outline was visible",
  );
  await commit(() => key("Control+z"), "undo");
  const cleared = await commit(() => key("Control+z"), "undo");
  assert.equal(cleared.components.length, 0);
  console.log(
    "A selected part and a clipboard preview commit at release. Escape and release outside make no edit",
  );
}

async function pointerGestures(controls: EditorControls) {
  const { page, read } = controls;
  const { mouse, keyboard } = page;
  const surface = page.locator(".canvas > svg");
  const { key, button, revision, commit, pointOnCanvas } = controls;
  const edits: string[] = [];
  const record = (req: Request) => {
    if (!req.url().endsWith("/api/command")) return;
    const body = req.postDataJSON();
    if (body.op === "edit") edits.push(body.edit.kind);
  };
  page.on("request", record);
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
  const screen = await pointOnCanvas(pin.location);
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
  page.off("request", record);
  assert.deepEqual(edits, ["place", "move", "wire"]);
  assert.equal(await page.evaluate(() => getSelection()?.toString()), "");
  console.log(
    "Pan preview, release outside and return, Escape, multi-segment wire OK",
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
  await button("AI 助手").click();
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

async function dragParts(controls: EditorControls) {
  const { page, key, button, read, commit } = controls;
  const mouse = page.mouse;
  const original = await read();
  await key("a");
  await page.getByLabel("搜索元件", { exact: true }).fill("输出");
  const item = button("输出引脚");
  const quick = button("放置输出引脚");
  const drag = async (source: typeof item) => {
    await source.scrollIntoViewIfNeeded();
    const box = (await source.boundingBox())!;
    await mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await mouse.down();
  };
  const over = () => mouse.move(688, 347, { steps: 5 });
  for (const source of [item, quick]) {
    await drag(source);
    await key("Escape");
    await over();
    assert.equal(
      await quick.getAttribute("aria-pressed"),
      "false",
      "Escape before movement cancels the press",
    );
    await mouse.up();
    await drag(source);
    await over();
    assert.equal(await quick.getAttribute("aria-pressed"), "true");
    await key("Escape");
    await mouse.up();
    assert.equal(await quick.getAttribute("aria-pressed"), "false");
  }
  await drag(item);
  await over();
  await key("Tab");
  await mouse.up();
  await drag(item);
  await over();
  await mouse.move(199, 280);
  await mouse.up();
  assert.equal((await read()).revision, original.revision);

  await drag(item);
  await over();
  const placed = await commit(() => mouse.up());
  assert.equal(placed.components.length, 1);
  assert.equal(placed.components[0].attributes.output, "true");
  const undone = await commit(() => key("Control+z"), "undo");
  assert.equal(undone.components.length, 0);
  if ((await button("网格").getAttribute("aria-pressed")) === "false")
    await button("网格").click();
  await page.setViewportSize({ width: 900, height: 640 });
  await key("a");
  await drag(item);
  // A single move closes the drawer and must already show the real drop target.
  await mouse.move(685, 330);
  await page.locator(".workspace-shade").waitFor({ state: "hidden" });
  await page.locator(".canvas:focus").waitFor();
  const ghost = await page.locator(".canvas .snap-target").evaluate((el) => {
    const m = (el as SVGGraphicsElement).getScreenCTM()!;
    return [m.e, m.f];
  });
  const dropped = await commit(() => mouse.up());
  assert.deepEqual(
    await controls.pointOnCanvas(dropped.components[0].location),
    ghost,
  );
  await commit(() => key("Control+z"), "undo");
  await page.setViewportSize({ width: 1366, height: 768 });
  console.log(
    "Palette and toolbar presses cancel before and during drag. A valid drop places just one output",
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
