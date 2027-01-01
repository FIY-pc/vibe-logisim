import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { DocumentView } from "../../../sdk/typescript/index.ts";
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
  const notice = button("知道了");
  await notice.or(page.locator(".canvas:focus")).first().waitFor();
  if (await notice.isVisible()) {
    await page.getByText(/鼠标输入会显示为四个常量/).waitFor();
    await notice.click();
  }
  await page.locator(".canvas:focus").waitFor();
  const placed = await commit(() => click(250, 130));
  for (const [index, part] of placed.components.entries()) {
    assert.equal(part.name, "Constant");
    assert.equal(part.attributes.value, "0x0");
    assert.equal(part.attributes.output, undefined);
    assert.equal(part.attributes.tristate, undefined);
    assert.equal(JSON.parse(part.attributes.vibeMouse).version, 2);
    assert.deepEqual(part.location, { x: 250, y: 130 + index * 30 });
  }
  assert.deepEqual(
    placed.components.map((p) => p.attributes.width),
    ["8", "8", "5", "1"],
  );
  await page.getByLabel("鼠标名称").waitFor();
  await page.locator("[data-mouse-pad]").waitFor();
  await key("Escape");
  await search.fill("探针");
  await search.press("Enter");
  await page.locator(".canvas:focus").waitFor();
  // The native probe faces east by default. Place its body beyond the wire.
  await button("旋转 90°").click();
  await button("旋转 90°").click();
  const probe = await commit(() => click(390, 190));
  assert.equal(
    probe.components.find((p) => p.name === "Probe")?.attributes.facing,
    "west",
  );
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
  const field = (name: string) => page.getByLabel(name, { exact: true });
  await field("X 右端").fill("59");
  await field("X 位宽").fill("6");
  await field("Y 上端").fill("127");
  await field("Y 下端").fill("-128");
  const configured = await commit(() => field("Y 下端").press("Enter"));
  assert.deepEqual(
    configured.components
      .filter((p) => p.attributes.vibeMouse)
      .map((p) => p.attributes.width),
    ["6", "8", "5", "1"],
  );
  await page.locator(".canvas").focus();
  await key("3");
  assert.equal(await button("启用鼠标").count(), 0);
  const pad = page.locator(".canvas-pointer[data-pad]");
  await pad.waitFor();
  const box = await pad.boundingBox();
  assert(box);
  const value = (name: string, n: string | number) =>
    field(name)
      .filter({ hasText: new RegExp("^" + n + "$") })
      .waitFor();
  await field("鼠标名称").focus();
  await pad.hover();
  assert(
    await field("鼠标名称").evaluate((el) => document.activeElement === el),
  );
  assert.equal(await field("鼠标有效").count(), 0);
  await page.mouse.down();
  // An earlier scenario may still own the run. A hover must never replace
  // it, and a confirmed switch must not replay the button that requested it.
  const confirm = button("结束并切换");
  await confirm.or(field("鼠标有效")).first().waitFor();
  if (await confirm.isVisible()) {
    await page.mouse.up();
    await confirm.click();
    await value("鼠标有效", 0);
    await pad.hover();
    await page.mouse.down();
  }
  await value("鼠标按键", "00001");
  await page.mouse.move(box.x + box.width + 20, box.y - 15);
  await value("鼠标 X", 59);
  await value("鼠标 Y", 127);
  await page.mouse.up();
  await value("鼠标按键", "00000");
  await value("鼠标有效", 1);
  await pad.hover({ position: { x: 1, y: box.height - 1 } });
  await value("鼠标 X", 0);
  assert(Number(await field("鼠标 Y").innerText()) < 0);
  await page.mouse.down();
  await page.mouse.move(box.x - 4, box.y + box.height + 4);
  await page.mouse.up();
  await value("鼠标 Y", -128);
  await pad.and(page.locator("[data-valid]")).waitFor();
  await page.keyboard.down("Space");
  await page.locator(".canvas.tool-pan").waitFor();
  assert.equal(
    await pad.evaluate((el) => getComputedStyle(el).pointerEvents),
    "none",
  );
  await page.keyboard.up("Space");
  await page.locator(".canvas.tool-poke").waitFor();
  const cdp = await page.context().newCDPSession(page);
  const revision = (await read()).revision;
  const buttons = ["left", "middle", "right", "back", "forward"] as const;
  // Browser buttons use right before middle. The output follows physical order.
  const masks = [1, 4, 2, 8, 16];
  const expected = (n: number) =>
    value("鼠标按键", n.toString(2).padStart(5, "0"));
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
  await pad.hover();
  await page.mouse.down();
  await expected(1);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expected(0);
  await value("鼠标有效", 0);
  await page.mouse.up();
  await pad.hover({ position: { x: box.width / 3, y: box.height / 3 } });
  await value("鼠标有效", 1);
  await key("Escape");
  await pad.waitFor({ state: "detached" });
  await page.locator(".canvas.tool-select").waitFor();
  assert.equal((await read()).revision, revision);
  // Attach to the screen and check both the zoomed surface and the return
  // to the circuit. Neither operation should change the electrical ranges.
  await search.fill("自定义面板");
  await button("自定义面板").click();
  await commit(() => click(280, 350));
  const face = page.locator("[data-display-face]");
  const screen = await face.boundingBox();
  assert(screen);
  await key("Escape");
  await key("1");
  const dots = page.locator("[data-mouse-pad]");
  await dots.hover();
  await page.mouse.down();
  await page.mouse.move(
    screen.x + screen.width / 2,
    screen.y + screen.height / 2,
    { steps: 8 },
  );
  await page.locator("[data-mouse-snap]").waitFor();
  const attached = await commit(() => page.mouse.up());
  const definition = attached.components.find(
    (p) => p.attributes.displayDefinition,
  );
  assert(definition);
  const x = attached.components.find((p) => p.id === placed.components[0].id);
  assert(x);
  const data = JSON.parse(x.attributes.vibeMouse);
  assert.deepEqual(data.attachment, {
    screenId: JSON.parse(definition.attributes.displayDefinition).screenId,
    x: 0,
    y: 0,
    width: 320,
    height: 180,
  });
  assert.equal(data.maxX, 59);
  assert.equal(data.maxY, -128);
  assert.deepEqual(attached.wires, wired.wires);
  const saved = (await read()).revision;
  await key("3");
  const attachedPad = page.locator(".canvas .canvas-pointer");
  const matched = async () => {
    const a = await attachedPad.boundingBox();
    const b = await face.boundingBox();
    assert(a && b);
    assert(
      Math.abs(a.x - b.x) < 1 &&
        Math.abs(a.y - b.y) < 1 &&
        Math.abs(a.width - b.width) < 1 &&
        Math.abs(a.height - b.height) < 1,
    );
  };
  await matched();
  await attachedPad.dblclick();
  await value("鼠标有效", 1);
  await page.locator("[data-display-dock]").dblclick();
  const zoom = page.locator(".display-fit .canvas-pointer");
  await zoom.waitFor();
  assert.deepEqual(
    await zoom.boundingBox(),
    await page.locator(".display-fit").boundingBox(),
  );
  const drive = page.waitForResponse((r) => {
    if (!r.url().endsWith("/api/command")) return false;
    const c = r.request().postDataJSON().command;
    return c?.kind === "mouse" && c.buttons === "00001";
  });
  await zoom.hover({ position: { x: 1, y: 1 } });
  await page.mouse.down();
  const sent = await drive;
  assert(sent.ok(), await sent.text());
  assert.deepEqual(sent.request().postDataJSON().command, {
    kind: "mouse",
    rootCircuit: placed.name,
    instancePath: [],
    componentId: x.id,
    x: "000000",
    y: "01111111",
    buttons: "00001",
    valid: "1",
  });
  await page.mouse.up();
  await key("Escape");
  await matched();
  assert.equal((await read()).revision, saved);
  console.log(
    "Wired mouse, first press, directed axes, chord order, release, cancellation and enlarged screen OK",
  );
}
