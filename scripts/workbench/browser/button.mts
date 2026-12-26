import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import type { Page } from "playwright";
import type { DocumentView } from "../../../sdk/typescript/index.ts";
import { editorControls } from "./controls.mts";

// No I/O library yet. Browsing must not install it, even when offered both
// the native and peripheral button. The free wire end receives the new key.
export const buttonCircuit = `<project version="1.0" source="2.16.2.2">
<lib name="0" desc="#Wiring"/><main name="main"/>
<circuit name="main">
<wire from="(300,200)" to="(400,200)"/>
<comp lib="0" name="Probe" loc="(400,200)"/>
</circuit></project>`;

export async function verifyButton(
  page: Page,
  read: () => Promise<DocumentView>,
) {
  const { button, commit, key, pointOnCanvas, revision } = editorControls(
    page,
    read,
  );
  const canvas = page.locator(".canvas");
  const cap = canvas.locator("[data-keycap]");
  const center = () => pointOnCanvas({ x: 240, y: 200 });
  const before = await revision();
  await button("放置输入引脚").waitFor();
  await canvas.focus();
  await key("a");
  await page.getByLabel("搜索元件", { exact: true }).fill("外设");
  await button("按钮").hover();
  assert.equal(await revision(), before);
  const placed = await commit(async () => {
    await page.mouse.down();
    const [x, y] = await pointOnCanvas({ x: 300, y: 200 });
    await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.up();
  });
  await cap.waitFor();
  const placedPart = placed.components.find((c) => c.name === "Button");
  assert(placedPart);
  assert.equal(
    JSON.parse(placedPart.attributes.buttonDefinition).key,
    undefined,
  );
  assert.equal(
    (await read()).libraries.find((l) => l.id === placedPart.library)
      ?.descriptor,
    "#I/O",
  );
  const [x, y] = await center();
  await page.mouse.dblclick(x, y);
  const label = page.getByLabel("按钮文字", { exact: true });
  await label.fill("启动");
  await commit(() => label.press("Enter"));
  await button("绑定按键").click();
  await commit(() => key("Space"));
  await cap.getByText("空格").waitFor();
  // The button is the only picture consumer. A downloaded copy still
  // needs to contain its icon beside the circuit.
  const bytes = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = c.height = 8;
      c.getContext("2d")!.fillRect(0, 0, 8, 8);
      return c.toDataURL("image/png").split(",")[1];
    }),
    "base64",
  );
  const withIcon = await commit(() =>
    page.getByLabel("选择图标", { exact: true }).setInputFiles({
      name: "key.png",
      mimeType: "image/png",
      buffer: bytes,
    }),
  );
  const { icon } = JSON.parse(
    withIcon.components.find((c) => c.id === placedPart.id)!.attributes
      .buttonDefinition,
  );
  const copy = page.waitForEvent("download");
  await canvas.focus();
  await key("Control+s");
  const archive = unzipSync(await readFile(await (await copy).path()));
  assert.equal(Object.keys(archive).length, 2);
  assert.deepEqual(Buffer.from(archive[icon]), bytes);
  const grip = canvas.locator('[data-button-grip="radius"]');
  await grip.hover();
  const box = await grip.boundingBox();
  assert(box);
  await page.mouse.down();
  await page.mouse.move(box.x + 110, box.y + box.height / 2, { steps: 6 });
  const rounded = await commit(() => page.mouse.up());
  const updated = rounded.components.find((c) => c.id === placedPart.id);
  assert(updated);
  assert.deepEqual(updated.location, { x: 300, y: 200 });
  assert.deepEqual(rounded.wires, placed.wires);
  const definition = JSON.parse(updated.attributes.buttonDefinition);
  assert.equal(definition.radius, 1);
  assert.equal(definition.label, "启动");
  assert.equal(definition.key, "Space");
  await canvas.focus();
  await commit(() => key("Control+z"), "undo");
  await commit(() => key("Control+Shift+z"), "redo");
  await page.locator('.editor-toolbar [aria-label="重做"]:disabled').waitFor();
  const saved = await revision();
  // The preceding document may still own the running simulation. A press
  // must never transfer that run or replay itself after confirmation.
  await button("启动仿真").first().click();
  const switchRun = button("结束并切换");
  await switchRun.or(button("运行时钟")).first().waitFor();
  if (await switchRun.isVisible()) await switchRun.click();
  await button("运行时钟").waitFor();
  const levels: string[] = [];
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/command")) return;
    const c = request.postDataJSON().command;
    if (c?.kind === "button") levels.push(c.value);
  });
  const edge = () =>
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/command") &&
        r.request().postDataJSON().command?.kind === "button",
    );
  await canvas.focus();
  await key("3");
  await page.locator(".canvas.tool-poke:focus").waitFor();
  const pressed = edge();
  await page.keyboard.down("Space");
  await canvas.locator("[data-keycap][data-down]").waitFor();
  await pressed;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.keyboard.up("Space");
  await canvas.locator("[data-keycap][data-down]").waitFor();
  await page.mouse.move(x + 220, y + 70);
  const released = edge();
  await page.mouse.up();
  await released;
  await canvas
    .locator("[data-keycap][data-down]")
    .waitFor({ state: "detached" });
  assert.deepEqual(levels, ["1", "0"]);
  assert.equal(await revision(), saved);
  console.log(
    "Peripheral button placement, editing, fixed pin, undo and mixed input OK",
  );
}
