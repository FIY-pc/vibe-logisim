import assert from "node:assert/strict";
import type { Request } from "playwright";
import type { EditorControls } from "./controls.mts";

export async function verifyGestures(controls: EditorControls) {
  await dragParts(controls);
  await releasePreviews(controls);
  await pointerGestures(controls);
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

export async function verifySignedCanvas(controls: EditorControls) {
  const { page, key, button, commit, pointOnCanvas, read } = controls;
  const { mouse } = page;
  const canvas = page.locator(".canvas");
  await canvas.waitFor();
  const grid = button("网格");
  if ((await grid.getAttribute("aria-pressed")) === "true") await grid.click();
  await canvas.focus();
  await key("1");
  const pan = async () => {
    await page.keyboard.down("Space");
    await mouse.move(590, 300);
    await mouse.down();
    await mouse.move(810, 430, { steps: 6 });
    await mouse.up();
    await page.keyboard.up("Space");
  };
  await pan();
  const [ox, oy] = await pointOnCanvas({ x: 0, y: 0 });
  for (const [axis, coord, expected] of [
    ["vertical", "x", ox],
    ["horizontal", "y", oy],
  ] as const) {
    const guide = canvas.locator(".canvas-axis." + axis);
    await guide.waitFor();
    assert(Math.abs((await guide.boundingBox())![coord] - expected) < 1);
  }
  const dialog = page.getByRole("dialog", { name: "注意", exact: true });
  assert(!(await dialog.isVisible()));
  const drop = async (x: number, y: number) => {
    await button("放置输入引脚").hover();
    await mouse.down();
    const [px, py] = await pointOnCanvas({ x, y });
    await mouse.move(px, py, { steps: 5 });
    return commit(() => mouse.up());
  };
  // A ghost crossing the guide is still cancellable.
  const before = await controls.revision();
  await button("放置输入引脚").hover();
  await mouse.down();
  await mouse.move(ox - 80, oy + 60, { steps: 5 });
  await key("Escape");
  await mouse.up();
  assert.equal(await controls.revision(), before);
  assert(!(await dialog.isVisible()));
  const placed = await drop(-80, 60);
  assert.equal(placed.components[0].id, "cm80_60");
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /原版 Logisim.*竖虚线/);
  await button("知道了").click();
  await canvas.focus();
  await key("Escape");
  await key("1");
  await mouse.click(ox - 92, oy + 60);
  await key("Control+c");
  await key("Control+v");
  await mouse.move(ox + 80, oy - 60);
  await canvas.locator(".copy-outline").waitFor();
  const pasted = await commit(() => mouse.click(ox + 80, oy - 60));
  assert(pasted.components.some((c) => c.location.y < 0));
  assert(!(await dialog.isVisible()));
  await key("Escape");
  await key("2");
  await mouse.click(ox - 80, oy + 60);
  await mouse.move(ox + 40, oy + 60);
  const wired = await commit(() => key("Enter"));
  assert(
    wired.wires.some(
      (w) => Math.min(w.from.x, w.to.x) < 0 && Math.max(w.from.x, w.to.x) > 0,
    ),
  );
  assert(!(await dialog.isVisible()));
  await key("Escape");
  await commit(() => key("Control+z"), "undo");
  const restored = await commit(() => key("Control+y"), "redo");
  assert.deepEqual(restored.wires, wired.wires);
  assert(!(await dialog.isVisible()));
  await page.reload();
  await canvas.waitFor();
  assert.equal((await read()).circuits[0].components.length, 2);
  assert(!(await dialog.isVisible()));
  await pan();
  const again = await drop(-90, -40);
  assert(again.components.some((c) => c.id === "cm90_m40"));
  assert(!(await dialog.isVisible()));
  console.log(
    "Signed canvas: guides, drop, one notice, paste, wire across zero, undo, redo and reopen",
  );
}
