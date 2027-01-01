import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import type { Locator, Page } from "playwright";
import type { DocumentView } from "../../../sdk/typescript/index.ts";
import { editorControls, type EditorControls } from "./controls.mts";

async function verifyVram({
  page,
  key,
  button,
  commit,
  revision,
  pointOnCanvas,
}: EditorControls) {
  const original = await revision();
  const canvas = page.locator(".canvas");
  const search = page.getByLabel("搜索元件", { exact: true });
  for (const [kind, label, format, address] of [
    ["pixel", "显存像素屏", "RGB565", 12],
    ["text", "字符显存屏", "彩色 ASCII", 10],
  ] as const) {
    await canvas.focus();
    await key("a");
    await search.fill(label);
    await button(label).click();
    await page.locator(".canvas:focus").waitFor();
    const placed = await commit(async () => {
      const [x, y] = await pointOnCanvas({ x: 250, y: 170 });
      await page.mouse.click(x, y);
    });
    assert.equal(placed.components.length, 1);
    const screen = JSON.parse(
      placed.components[0].attributes.displayDefinition,
    );
    assert.equal(screen.vram.kind, kind);
    assert.deepEqual(
      screen.inputs.map((input: { width: number }) => input.width),
      [address, 8, 1, 1, 1],
    );
    await canvas.locator(`[data-vram="${kind}"]`).waitFor();
    const select = page.getByRole("combobox", {
      name: kind === "pixel" ? "像素格式" : "字符格式",
    });
    await select.click();
    const changed = await commit(() =>
      page.getByRole("option", { name: "16 位 · " + format }).click(),
    );
    assert.equal(
      JSON.parse(changed.components[0].attributes.displayDefinition).vram.bits,
      16,
    );
    assert.equal(await button("编辑画面").count(), 0);
    await page.locator("[data-display-dock]").dblclick();
    await page.locator(`.display-fit [data-vram="${kind}"]`).waitFor();
    await key("Escape");
    await canvas.focus();
    await commit(() => key("Control+z"), "undo");
    const blank = await commit(() => key("Control+z"), "undo");
    assert.equal(blank.components.length, 0);
    assert.equal(await revision(), original);
  }
  console.log(
    "VRAM placement, changing data width, read-only zoom and undo OK",
  );
}

/** A real one-bit circuit. Check the rendered receiver, not only the drive requests. */
export async function verifyDisplay(
  page: Page,
  read: () => Promise<DocumentView>,
) {
  const { key, button, commit, revision, pointOnCanvas } = editorControls(
    page,
    read,
  );
  const canvas = page.locator(".canvas");
  const surface = canvas.locator(":scope > svg");
  const part = surface.locator("[data-display]");
  const move = async (x: number, y: number) => {
    const [left, top] = await pointOnCanvas({ x, y });
    await page.mouse.move(left, top, { steps: 6 });
  };
  await button("放置输入引脚").waitFor();
  await verifyVram(editorControls(page, read));
  assert.equal(
    await page.getByRole("button", { name: /作品视图|旧版作品/ }).count(),
    0,
  );
  await key("a");
  const search = page.getByLabel("搜索元件", { exact: true });
  await search.fill("按钮");
  await button("按钮").first().click();
  await commit(async () => {
    await move(120, 170);
    await page.mouse.down();
    await page.mouse.up();
  });
  await key("Escape");
  await search.fill("Custom Panel");
  const tool = button("自定义面板");
  await tool.hover();
  await commit(async () => {
    await page.mouse.down();
    await move(260, 170);
    await page.mouse.up();
  });
  await part.waitFor();
  const pixels = page.getByLabel("画面宽度", { exact: true });
  await pixels.fill("0");
  await pixels.press("Enter");
  await page.getByText(/分辨率需要/).waitFor();
  await pixels.press("Escape");
  assert.equal(await pixels.inputValue(), "320");
  await pixels.fill("640");
  const height = page.getByLabel("画面高度", { exact: true });
  await height.fill("360");
  await commit(() => height.press("Enter"));
  await button("编辑定义…").click();
  const field = page.getByRole("textbox", { name: "画面定义 JSON" });
  const drawing = JSON.parse(await field.inputValue());
  assert.deepEqual(drawing.size, [640, 360]);
  const apply = button("应用到自定义面板");
  await field.fill("{");
  assert.ok(await apply.isDisabled());
  await field.fill(JSON.stringify(drawing));
  assert.ok(await apply.isDisabled());
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await button("设置输入…").click();
  await page.getByLabel("输入名 1", { exact: true }).fill("Key");
  const width = page.getByLabel("位宽 1", { exact: true });
  await width.fill("33");
  assert.ok(await apply.isDisabled());
  await width.fill("1");
  await commit(() => apply.click());
  await canvas.focus();
  await key("Escape");
  await key("1");
  const wired = await commit(async () => {
    await move(120, 170);
    await page.mouse.down();
    await move(260, 170);
    await page.mouse.up();
  });
  assert.equal(wired.wires.length, 1);

  // Adjust the picture while its first input stays wired to the button.
  const screen = part.locator(":scope > svg");
  await screen.click({ force: true });
  const originalScreen = await screen.boundingBox();
  assert(originalScreen);
  async function dragScreen(target: Locator) {
    const box = await target.boundingBox();
    assert(box);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 24, y + 16, { steps: 5 });
    const edited = await commit(() => page.mouse.up());
    assert.deepEqual(edited.wires, wired.wires);
    const receiver = edited.components.find(
      (p) => p.attributes.displayDefinition,
    );
    assert(receiver);
    assert.deepEqual(receiver.location, { x: 260, y: 170 });
    const definition = JSON.parse(receiver.attributes.displayDefinition);
    assert.deepEqual(definition.inputs, [{ name: "Key", width: 1 }]);
    assert.deepEqual(definition.size, [640, 360]);
    assert(definition.screen.extent > 0);
    const area = await screen.boundingBox();
    assert(area);
    return { edited, area };
  }
  const larger = await dragScreen(canvas.locator('[data-display-resize="se"]'));
  assert(
    larger.area.width > originalScreen.width &&
      larger.area.height > originalScreen.height,
  );
  const { area } = await dragScreen(screen);
  assert(area.x > larger.area.x && area.y > larger.area.y);
  assert(Math.abs(area.width - larger.area.width) < 0.01);
  assert(Math.abs(area.height - larger.area.height) < 0.01);
  const undoScreen = () => commit(() => key("Control+z"), "undo");
  assert.deepEqual(await undoScreen(), larger.edited);
  assert.deepEqual(await undoScreen(), wired);
  assert.deepEqual(await screen.boundingBox(), originalScreen);

  // The SVG mounts before ResizeObserver reports the pane's dimensions.
  const cameraView = () =>
    canvas
      .locator(':scope > svg:not([viewBox$=" 0 0"])')
      .getAttribute("viewBox");
  const camera = await cameraView();
  await part.dblclick({ force: true });
  assert.equal(await button("读数").count(), 0);
  const content = page.getByRole("textbox", { name: "内容", exact: true });
  const original = await revision();
  await button("文字").click();
  assert.match((await content.getAttribute("placeholder"))!, /\{Key\}/);
  await content.fill("Score: ");
  await content.press("End");
  await page.keyboard.insertText("{Key");
  assert.equal(await page.locator('.ds-properties [role="alert"]').count(), 0);
  await page
    .locator(".ds-paper [data-layer] text")
    .filter({ hasText: "Score:" })
    .waitFor();
  await content.press("Control+s");
  await page.locator('.ds-properties [role="alert"]').waitFor();
  assert.equal(await content.inputValue(), "Score: {Key");
  assert.equal(
    await content.evaluate((el) => document.activeElement === el),
    true,
  );
  assert.equal(await revision(), original);
  await content.press("Enter");
  await content.press("Escape");
  assert.equal(await revision(), original);

  const paper = page.locator(".ds-paper > svg");
  async function place(tool: Locator, x: number, y: number) {
    const area = await paper.boundingBox();
    assert(area);
    await tool.hover();
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * x, area.y + area.height * y, {
      steps: 6,
    });
    await page.mouse.up();
  }
  await place(button("文字"), 0.25, 0.25);
  await button("插入输入").click();
  await page.getByRole("menuitem", { name: /\{Key\}/ }).click();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "内容",
  );
  assert.equal(await content.inputValue(), "{Key}");
  // The WebView may report composition either way. Leave both forms to
  // the IME, including a Ctrl+S used to choose a candidate.
  const untouched = await content.evaluate((el) =>
    [true, false].every((modern) =>
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          code: "KeyS",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
          isComposing: modern,
          keyCode: modern ? 0 : 229,
        }),
      ),
    ),
  );
  assert(untouched);
  assert.equal(await revision(), original);
  // Capture the edited text, even with the caret still in the field.
  // A save follows the native edit without a blur or a second shortcut.
  const drawingCopy = page.waitForEvent("download");
  await content.press("Control+s");
  const copyText = await readFile(await (await drawingCopy).path(), "utf8");
  assert.match(copyText, /"content":\s*"\{Key\}"/);
  assert.equal(
    await content.evaluate((el) => document.activeElement === el),
    true,
  );
  await content.press("Enter");
  const layers = page.locator(".display-page [data-layer]");
  await layers.waitFor();
  await page.locator('.display-page [aria-label="撤销"]:enabled').waitFor();
  const initial = await revision();
  const coordinate = async (axis: string) =>
    Number(
      await page
        .locator(`.ds-properties input[aria-label="${axis}"]`)
        .inputValue(),
    );
  assert(Math.abs((await coordinate("X")) - 160) <= 1);
  assert(Math.abs((await coordinate("Y")) - 90) <= 1);
  await content.click();
  await content.press("End");
  await content.press("Backspace");
  assert.equal(await content.inputValue(), "{Key");
  await content.press("Escape");
  assert.equal(await content.inputValue(), "{Key}");
  assert.equal(await revision(), initial);
  const properties = page.locator(".ds-properties");
  const fontSize = properties.getByRole("textbox", {
    name: "字号",
    exact: true,
  });
  const result = properties.locator(".ds-result");
  await fontSize.focus();
  assert.equal(await result.count(), 0);
  const objectProperties = button("对象属性");
  const resting = await objectProperties.boundingBox();
  await fontSize.fill("2 + 3");
  assert.match(await result.innerText(), /=\s*5$/);
  assert.deepEqual(await objectProperties.boundingBox(), resting);
  await key("Escape");
  assert.equal(await revision(), initial);
  // Undo while the newest gesture is still being written. The readout
  // must survive, and redo from document history must restore the shape.
  const hold = Promise.withResolvers<void>();
  const url = "**/api/command";
  await page.route(url, async (route) => {
    if (route.request().postDataJSON().op === "edit") await hold.promise;
    await route.continue();
  });
  try {
    const sent = page.waitForRequest(
      (r) => r.url().endsWith("/api/command") && r.postDataJSON().op === "edit",
    );
    await button("形状").click();
    await page
      .getByRole("dialog", { name: "添加形状" })
      .getByTitle("矩形")
      .click();
    await sent;
    await layers.nth(1).waitFor();
    const undone = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/command") &&
        r.request().postDataJSON().op === "undo",
    );
    await key("Control+z");
    hold.resolve();
    const reply = await undone;
    assert(reply.ok(), await reply.text());
    await layers.nth(1).waitFor({ state: "hidden" });
    assert.equal(await revision(), initial);
  } finally {
    hold.resolve();
    await page.unroute(url);
  }
  await button("改动").click();
  await button("重做上一步改动").click();
  await layers.nth(1).waitFor();
  assert.notEqual(await revision(), initial);
  await button("撤销上一步改动").click();
  await layers.nth(1).waitFor({ state: "hidden" });
  assert.equal(await revision(), initial);
  await button("改动").click();
  await button("返回电路").click();
  const value = part.locator("[data-layer] text");
  await value.waitFor();
  assert.equal(await cameraView(), camera);
  const before = await revision();
  const see = (n: number) =>
    value.filter({ hasText: new RegExp("^" + n + "$") }).waitFor();
  await button("启动仿真").first().click();
  const confirm = button("结束并切换");
  await confirm
    .or(value.filter({ hasText: "0" }))
    .first()
    .waitFor();
  if (await confirm.isVisible()) await confirm.click();
  await see(0);
  await canvas.focus();
  await key("3");
  await move(110, 170);
  await page.mouse.down();
  await see(1);
  await move(190, 270);
  await page.mouse.up();
  await see(0);
  await page.keyboard.down("Space");
  await see(1);
  await page.keyboard.up("Space");
  await see(0);
  await page.keyboard.down("Enter");
  await see(1);
  await search.focus();
  await see(0);
  await page.keyboard.up("Enter");
  await part.dblclick({ force: true });
  await page
    .locator(".display-zoom [data-layer] text")
    .filter({ hasText: "0" })
    .waitFor();
  assert.equal(await button("文字").count(), 0);
  await key("Escape");
  await see(0);
  assert.equal(await cameraView(), camera);
  assert.equal(await revision(), before);
  await canvas.focus();
  await key("1");
  await part.dblclick({ force: true });
  // A shape owns its caption and name. Only literal angles can be dragged.
  await button("形状").click();
  const picker = page.getByRole("dialog", { name: "添加形状" });
  await place(picker.getByTitle("椭圆"), 0.75, 0.5);
  const badge = layers.nth(1);
  await badge.locator("ellipse").waitFor();
  assert.equal(
    await properties.getByRole("group", { name: "形状" }).count(),
    0,
  );
  assert(Math.abs((await coordinate("X")) - 480) <= 1);
  await content.fill("Key {Key}");
  await content.press("Enter");
  await badge.locator("text").filter({ hasText: "Key 0" }).waitFor();
  const name = properties.getByRole("textbox", { name: "名称", exact: true });
  await name.fill("Badge");
  await name.press("Enter");
  await button("Badge").waitFor();
  await name.fill("Cancel");
  await name.press("Escape");
  assert.equal(await name.inputValue(), "Badge");
  const knob = paper.locator("[data-rotate]");
  const gripPoint = await knob.boundingBox();
  const bounds = await badge.locator("ellipse").boundingBox();
  assert(gripPoint && bounds);
  const midY = bounds.y + bounds.height / 2;
  await knob.hover();
  await page.mouse.down();
  await page.keyboard.down("Shift");
  await page.mouse.move(
    bounds.x + bounds.width / 2 + midY - gripPoint.y - gripPoint.height / 2,
    midY,
    { steps: 5 },
  );
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await badge.locator('g[transform*="rotate(90)"]').waitFor();
  await objectProperties.click();
  const angle = properties.getByRole("textbox", { name: "旋转角度" });
  assert.equal(await angle.inputValue(), "90");
  await angle.fill("Key * 90");
  await angle.press("Enter");
  await knob.waitFor({ state: "detached" });
  assert.equal(await layers.count(), 2);

  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 16;
    c.getContext("2d")!.fillRect(0, 0, 16, 16);
    return c.toDataURL("image/png");
  });
  const bytes = Buffer.from(png.split(",")[1], "base64");
  // The file manager does not necessarily blur an active text field.
  // Dropping the picture must retain this edit, even before Enter.
  await button("返回对象").click();
  await content.fill("State {Key}");
  await paper.evaluate((el, png) => {
    const box = el.getBoundingClientRect();
    const data = new DataTransfer();
    const buf = Uint8Array.from(atob(png.split(",")[1]), (c) =>
      c.charCodeAt(0),
    );
    data.items.add(new File([buf], "mark.png", { type: "image/png" }));
    const init = {
      bubbles: true,
      cancelable: true,
      clientX: box.x + box.width / 4,
      clientY: box.y + box.height / 2,
      dataTransfer: data,
    };
    for (const type of ["dragover", "drop"])
      el.dispatchEvent(new DragEvent(type, init));
  }, png);
  const dropped = layers.nth(2).locator("image");
  await dropped.waitFor();
  assert(Math.abs((await coordinate("X")) - 160) <= 1);
  await page.locator('.display-page [aria-label="撤销"]:enabled').click();
  await dropped.waitFor({ state: "detached" });
  const change = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/command") &&
      r.request().postDataJSON().op === "edit",
  );
  const choose = page.waitForEvent("filechooser");
  await button("图片").click();
  await (
    await choose
  ).setFiles({ name: "mark.png", mimeType: "image/png", buffer: bytes });
  const response = await change;
  assert.ok(response.ok(), await response.text());
  await page.locator(".display-page [data-layer] image").waitFor();
  await button("返回电路").click();
  const picture = part.locator("[data-layer] image");
  await picture.waitFor();
  assert.equal(await picture.getAttribute("href"), png);
  await button("文件").click();
  const download = page.waitForEvent("download");
  await page
    .getByRole("menuitem", { name: /下载副本/ })
    .first()
    .click();
  const zip = unzipSync(await readFile(await (await download).path()));
  const entries = Object.keys(zip);
  assert.equal(entries.length, 2);
  const file = entries.find((k) => k.endsWith(".png"))!;
  assert.deepEqual(Buffer.from(zip[file]), bytes);
  const circuit = Buffer.from(
    zip[entries.find((k) => k.endsWith(".circ"))!],
  ).toString();
  assert(circuit.includes(file) && !circuit.includes("data:image/"));
  assert.match(circuit, /<a name="displayDefinition">\s*\{\s*"version": 1,/);
  assert.match(circuit, /\n\s*"layers": \[/);
  // A valid input can hide every object. The drawing remains editable,
  // while looking at candidate pictures must leave the circuit untouched.
  await part.click({ force: true });
  await button("编辑定义…").click();
  const saved = JSON.parse(await field.inputValue());
  assert.equal(saved.layers[1].name, "Badge");
  assert.equal(saved.layers[1].angle, "Key * 90");
  assert.equal(saved.layers[1].content, "State {Key}");
  const image = saved.layers.find(
    (item: { kind: string }) => item.kind === "image",
  );
  saved.layers = [
    {
      ...image,
      name: "Marker",
      source: {
        index: 0,
        frames: { 0: null, 1: image.source, 2: image.source },
      },
    },
    {
      ...image,
      id: "other",
      name: "Other",
      x: "Key * 10 + 12",
      source: { index: 0, frames: { 0: null, 1: image.source } },
    },
  ];
  await field.fill(JSON.stringify(saved));
  await commit(() => apply.click());
  await picture.waitFor({ state: "hidden" });
  const hidden = await revision();
  await button("编辑画面").click();
  const art = page.locator(".ds-paper [data-layer] image");
  await art.waitFor();
  await button("Other").click();
  // A click in an expression must still be an insertion point after focus.
  const xField = properties.locator('input[aria-label="X"]');
  const expression = await xField.inputValue();
  assert.equal(expression, "Key * 10 + 12");
  await xField.click({ position: { x: 26, y: 12 } });
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
  const [start, end] = await xField.evaluate((el: HTMLInputElement) => [
    el.selectionStart!,
    el.selectionEnd!,
  ]);
  assert.equal(start, end);
  assert(start > 0 && start < expression.length);
  await page.keyboard.insertText("7");
  assert.equal(
    await xField.inputValue(),
    expression.slice(0, start) + "7" + expression.slice(start),
  );
  await key("Escape");
  assert.equal(await xField.inputValue(), expression);
  assert.equal(await art.count(), 1);
  await button("显示 Other").click();
  assert.equal(await art.count(), 2);
  await button("Marker").click({ modifiers: ["Shift"] });
  assert.equal(await page.locator('.ds-pick[aria-pressed="true"]').count(), 2);
  await button("隐藏 Other").click();
  await button("Marker").click();
  assert.equal(await art.count(), 1);
  await button("预览图号 2").click();
  await button("文字").click();
  await content.fill("Score: {Key + 5} / {10}");
  const readout = page.locator(".ds-paper [data-layer] text");
  await readout.filter({ hasText: "Score: 5 / 10" }).waitFor();
  assert.equal(await revision(), hidden);
  await content.press("Enter");
  await page.locator('.display-page [aria-label="撤销"]:enabled').waitFor();
  assert.equal(await art.count(), 1);
  await key("Control+z");
  await readout.waitFor({ state: "hidden" });
  assert.equal(await art.count(), 1);
  await button("Marker").click();
  assert.equal(await button("预览图号 2").getAttribute("aria-pressed"), "true");
  await button("恢复电路画面").click();
  assert.equal(await art.count(), 0);
  await button("预览图号 1").click();
  await art.waitFor();
  assert.equal(await revision(), hidden);
  assert.equal(await page.locator(".ds-tiles").count(), 0);
  await page.locator(".ds-atlas").click();
  await button("选择图号 0").click();
  await page
    .locator(".display-page [data-layer] image")
    .waitFor({ state: "hidden" });
  await button("选择图号 1").click();
  await button("返回对象").click();
  const marker = page.locator(".display-page [data-layer] image");
  await marker.click({ button: "right", force: true });
  await page.getByRole("menuitem", { name: "复制", exact: true }).waitFor();
  await key("Escape");
  const corner = page.locator("[data-resize=se]");
  await corner.waitFor();
  assert.equal(await revision(), hidden);
  const size = page.locator('.display-page input[aria-label="宽"]');
  const initialSize = Number(await size.inputValue());
  const grip = await corner.boundingBox();
  assert.ok(grip);
  const x = grip.x + grip.width / 2,
    y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 24, y + 24, { steps: 4 });
  const resized = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/command") &&
      r.request().postDataJSON().op === "edit",
  );
  await page.mouse.up();
  assert.ok((await resized).ok());
  await page.locator('.display-page [aria-label="撤销"]:enabled').waitFor();
  assert(Number(await size.inputValue()) > initialSize);
  await key("Control+z");
  await page.locator('.display-page [aria-label="重做"]:enabled').waitFor();
  assert.equal(Number(await size.inputValue()), initialSize);
  await button("返回电路").click();
  await part.waitFor();
  assert.equal(await picture.count(), 0);
  assert.equal(await revision(), hidden);
  // A changed sampling condition needs a new receiver. Refresh should
  // respect the current clock choice in both directions.
  const refreshed = () =>
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/command") &&
        r.request().postDataJSON().op === "simulationRefresh",
    );
  await button("运行时钟").click();
  await button("暂停时钟").waitFor();
  await part.click({ force: true });
  await button("编辑定义…").click();
  const live = JSON.parse(await field.inputValue());
  await field.fill(JSON.stringify({ ...live, update: { onChange: "Key" } }));
  const restart = refreshed();
  await commit(() => apply.click());
  const reply = await restart;
  assert.ok(reply.ok(), await reply.text());
  await button("暂停时钟").click();
  await button("运行时钟").waitFor();
  await canvas.focus();
  const paused = refreshed();
  await commit(() => key("Control+z"), "undo");
  const back = await paused;
  assert.ok(back.ok(), await back.text());
  await button("运行时钟").waitFor();
  assert.equal(await revision(), hidden);
  console.log("Rebuilding the receiver respects play and explicit pause");
  console.log("Hidden artwork, indexed previews, handles and context menu OK");
  console.log("Display size, external image and browser copy OK");
  console.log(
    "Canvas display, definition, wiring, press, capture, blur and read-only zoom OK",
  );
}

// Feed the first pixel from ordinary wiring. Test the composited canvas as
// well as the device image: multiplying an image over black hides every cell.
export const pixelBus = `<project source="2.16.2.2" version="1.0">
  <lib name="0" desc="#Wiring"/><main name="main"/><circuit name="main">
    <comp lib="0" name="Constant" loc="(120,170)"><a name="width" val="12"/><a name="value" val="0x0"/></comp>
    <comp lib="0" name="Constant" loc="(120,190)"><a name="width" val="8"/><a name="value" val="0xe0"/></comp>
    <comp lib="0" name="Constant" loc="(120,210)"><a name="value" val="0x1"/></comp>
    <comp lib="0" name="Clock" loc="(120,230)"/>
    <comp lib="0" name="Ground" loc="(120,250)"/>
    ${[170, 190, 210, 230, 250].map((y) => `<wire from="(120,${y})" to="(250,${y})"/>`).join("")}
  </circuit></project>`;

export async function verifyPixelBus({
  page,
  button,
  commit,
  pointOnCanvas,
  key,
}: EditorControls) {
  const canvas = page.locator(".canvas");
  await canvas.focus();
  await key("a");
  await page.getByLabel("搜索元件", { exact: true }).fill("显存像素屏");
  await button("显存像素屏").click();
  const intro = button("知道了");
  await intro.or(page.locator(".canvas:focus")).first().waitFor();
  if (await intro.isVisible()) await intro.click();
  await page.locator(".canvas:focus").waitFor();
  await commit(async () => {
    const [x, y] = await pointOnCanvas({ x: 250, y: 170 });
    await page.mouse.click(x, y);
  });
  await key("Escape");
  await button("启动仿真").first().click();
  const switching = button("结束并切换");
  await switching.or(button("运行时钟")).first().waitFor();
  if (await switching.isVisible()) await switching.click();
  await button("运行时钟").click();
  const screen = canvas.locator('[data-vram="pixel"]');
  await screen.locator("image").waitFor();
  await button("暂停时钟").click();
  const shot = await screen.screenshot();
  const red = await page.evaluate(async (data) => {
    const picture = new Image();
    picture.src = "data:image/png;base64," + data;
    await picture.decode();
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.drawImage(picture, 0, 0);
    const pixels = ctx.getImageData(0, 0, 6, 6).data;
    return pixels.some(
      (value, i) =>
        i % 4 === 0 &&
        value === 255 &&
        pixels[i + 1] === 0 &&
        pixels[i + 2] === 0,
    );
  }, shot.toString("base64"));
  assert(red, "the first RGB332 cell should paint red over black");
  console.log("Clocked video memory is visible on the circuit canvas");
}
