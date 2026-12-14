import assert from "node:assert/strict";
import { cancelDefaults, newPartDefaults } from "./placement.mts";
import type { EditorControls } from "./controls.mts";

export async function verifyProperties(controls: EditorControls) {
  const { page, read, key, button, commit, pointOnCanvas } = controls;
  await button("选择").click();
  const original = (await read()).circuits[0].components[0];
  const [x, y] = await pointOnCanvas(original.location);
  await page.mouse.click(x - 12, y);
  const rail = page.locator("#workspace-projects");
  const label = rail.getByRole("textbox", { name: "标签", exact: true });
  const apply = rail.getByRole("button", { name: "应用标签", exact: true });
  assert.equal(await apply.count(), 0);
  await label.click();
  const fieldBox = await label.boundingBox();
  await page.keyboard.type("cancelled");
  await apply.waitFor();
  assert.deepEqual(
    await label.boundingBox(),
    fieldBox,
    "Showing Apply must not shift the field",
  );
  const input = rail.getByRole("textbox", { name: "输入值", exact: true });
  await input.click();
  await page.keyboard.type("1");
  await key("Control+z");
  await key("Control+z");
  assert.equal(await input.inputValue(), "");
  assert.equal(await label.inputValue(), "cancelled");
  assert(await input.evaluate((el) => el === document.activeElement));
  await key("Control+y");
  assert.equal(await input.inputValue(), "1");
  await key("Control+z");
  await key("Control+Shift+z");
  assert.equal(await input.inputValue(), "1");
  await key("Escape");
  await label.click();
  await key("Escape");
  assert.equal(await label.inputValue(), "");
  assert.equal(await apply.count(), 0);
  const canvas = page.locator(".canvas");
  assert(
    await canvas.evaluate((el) => document.activeElement === el),
    "Cancelling the label must return the next key to the selection",
  );
  await label.click();
  await page.keyboard.type("DATA");
  await key("Control+a");
  await key("Backspace");
  assert.equal(await label.inputValue(), "");
  await key("Control+z");
  assert.equal(
    await label.inputValue(),
    "DATA",
    "Undo must restore a deleted draft",
  );
  await key("Control+y");
  assert.equal(await label.inputValue(), "");
  await key("Control+z");
  assert.equal(await label.inputValue(), "DATA");
  await key("Control+z");
  await key("Control+z");
  assert.equal(await label.inputValue(), "");
  assert(await label.evaluate((el) => el === document.activeElement));
  await key("Control+Shift+z");
  assert.equal(await label.inputValue(), "DATA");
  const renamed = await commit(() => key("Enter"));
  assert.equal(renamed.components[0].attributes.label, "DATA");
  await rail.locator('input[aria-label="标签"][value="DATA"]').waitFor();
  await canvas.and(page.locator(":focus")).waitFor();
  await key("Control+c");
  await key("Control+v");
  await page.mouse.move(980, 462);
  await canvas.locator(".copy-outline").waitFor();
  await key("Escape");
  const reverted = await commit(() => key("Control+z"), "undo");
  assert.deepEqual(reverted.components[0].attributes, original.attributes);
  await page.mouse.click(x - 12, y);
  const width = rail.getByRole("combobox", { name: "数据位宽" });
  await width.click();
  const list = page.getByRole("listbox");
  await list.hover();
  // Release Escape within an ordinary keypress, without waiting for a fade.
  await page.keyboard.press("Escape", { delay: 65 });
  assert.equal(
    await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "数据位宽",
    "The closed list must return the next digit to its trigger",
  );
  await controls.composingKey("2", true);
  assert.equal(await width.textContent(), "1");
  const changed = await commit(() => key("2"));
  assert.equal(changed.components[0].attributes.width, "2");
  await canvas.and(page.locator(":focus")).waitFor();
  assert.equal(
    await button("选择").getAttribute("aria-pressed"),
    "true",
    "Typeahead in a focused select must not also start wiring",
  );
  const undone = await commit(() => key("Control+z"), "undo");
  assert.deepEqual(undone.components[0].attributes, original.attributes);
  console.log(
    "Closed select typeahead changes the width once and leaves Select active",
  );
  await narrowConfirmation(controls);
  await newPartDefaults(controls);
  await cancelDefaults(controls);
  await rejectedValues(controls);
  await switchDuringCommit(controls);
}

async function narrowConfirmation({
  page,
  key,
  read,
  commit,
  pointOnCanvas,
}: EditorControls) {
  const original = (await read()).circuits[0].components[0];
  const rail = page.locator("#workspace-projects");
  await page.setViewportSize({ width: 900, height: 640 });
  await rail.waitFor({ state: "hidden" });
  const [x, y] = await pointOnCanvas(original.location);
  await page.mouse.click(x - 12, y);
  await key("Control+b");
  const label = rail.getByRole("textbox", { name: "标签", exact: true });
  await label.fill("ENABLE");
  const apply = rail.getByRole("button", { name: "应用标签" });
  // Leaving the field must not silently write an existing component.
  await rail.locator(".inspector .panel-heading").first().click();
  assert.equal(
    (await read()).circuits[0].components[0].attributes.label,
    original.attributes.label,
  );
  const changed = await commit(() => apply.click());
  assert.equal(changed.components[0].attributes.label, "ENABLE");
  await rail
    .locator('input[aria-label="标签"][value="ENABLE"]:not([readonly])')
    .waitFor();
  assert(
    await rail.evaluate((el) => el.contains(document.activeElement)),
    "A completed field must not leave Esc outside the drawer",
  );
  await key("Escape");
  await rail.waitFor({ state: "hidden" });
  await page.locator(".canvas:focus").waitFor();
  await key("Control+b");
  const width = rail.getByRole("combobox", { name: "数据位宽" });
  await width.click();
  const choice = page.getByRole("option", { name: "2", exact: true });
  const updated = await commit(() => choice.click());
  assert.equal(updated.components[0].attributes.width, "2");
  await width.and(page.locator(":enabled")).waitFor();
  assert(
    await rail.evaluate((el) => el.contains(document.activeElement)),
    "A confirmed choice must leave Escape in the drawer",
  );
  await key("Escape");
  await rail.waitFor({ state: "hidden" });
  await page.locator(".canvas:focus").waitFor();
  await commit(() => key("Control+z"), "undo");
  const undone = await commit(() => key("Control+z"), "undo");
  assert.deepEqual(undone.components[0].attributes, original.attributes);
  await page.setViewportSize({ width: 1366, height: 768 });
  await rail.waitFor();
  console.log(
    "After confirmation, copy belongs to the selection and Escape closes the visible drawer",
  );
}

async function rejectedValues({
  page,
  key,
  read,
  commit,
  pointOnCanvas,
  button,
}: EditorControls) {
  const rail = page.locator("#workspace-projects");
  const value = rail.getByRole("textbox", { name: "值", exact: true });
  const error = rail.locator(".property-error[role=alert]");
  async function chooseConstant() {
    await key("a");
    await page.getByLabel("搜索元件", { exact: true }).fill("常量");
    await key("Enter");
    await page.locator(".canvas:focus").waitFor();
    await value.waitFor();
  }
  const before = await read();
  await chooseConstant();
  const repeat = page.getByRole("checkbox", { name: "连续放置" });
  if (await repeat.isChecked()) await repeat.click();
  await value.click();
  await key("Control+a");
  await page.keyboard.type("bad!");
  await page.mouse.click(910, 515);
  await error.waitFor();
  assert.equal(await value.inputValue(), "bad!");
  assert(
    await value.evaluate((el) => document.activeElement === el),
    "A failed click should return to the rejected default",
  );
  assert.equal((await read()).revision, before.revision);
  const facing = rail.getByRole("combobox", { name: "方向" });
  await facing.click();
  await page.getByRole("option", { name: "向西" }).click();
  await error.waitFor({ state: "hidden" });
  await facing.and(page.locator(":enabled")).waitFor();
  assert.equal(
    await value.inputValue(),
    "0x1",
    "A newly accepted template clears the stale rejected value",
  );
  assert.equal((await read()).revision, before.revision);
  await value.fill("0x0");
  await key("Enter");
  await rail
    .locator('.placement-inspector input[value="0x0"]:not(:focus)')
    .waitFor();
  await value.fill("bad!");
  await key("Enter");
  await error.waitFor();
  assert(
    await value.evaluate((el) => el === document.activeElement),
    "Rejected default must keep the field editable",
  );
  await button("选择").click();
  await chooseConstant();
  assert.equal(
    await value.inputValue(),
    "0x0",
    "Return to the most recent valid template",
  );
  assert.equal((await read()).revision, before.revision);
  const placed = await commit(() => page.mouse.click(910, 515));
  const constant = placed.components.find((part) => part.name === "Constant")!;
  assert(constant);
  assert.equal(constant.attributes.value, "0x0");
  assert.equal(constant.attributes.facing, "west");
  await key("Escape");
  await key("1");
  const [x, y] = await pointOnCanvas(constant.location);
  // The west-facing constant has its body to the right of its terminal.
  await page.mouse.click(x + 9, y);
  await value.click();
  await key("Control+a");
  await page.keyboard.type("bad!");
  await key("Enter");
  await error.waitFor();
  assert(
    await value.evaluate((el) => el === document.activeElement),
    "Rejected value should not give Ctrl+Z to the circuit",
  );
  await key("Control+z");
  assert.equal(await value.inputValue(), "0x0");
  await error.waitFor({ state: "hidden" });
  assert.deepEqual((await read()).circuits[0].components, placed.components);
  await value.fill("bad!");
  await rail.getByRole("button", { name: "应用值", exact: true }).click();
  await error.waitFor();
  assert(await value.evaluate((el) => el === document.activeElement));
  // Protect the other side of drag handling. A message can still be
  // selected and copied without routing Ctrl+C to the selected component.
  const bounds = await error.boundingBox();
  assert(bounds);
  const { mouse } = page;
  await mouse.move(bounds.x + 1, bounds.y + 1);
  await mouse.down();
  await mouse.move(bounds.x + bounds.width - 1, bounds.y + bounds.height - 1, {
    steps: 8,
  });
  await mouse.up();
  const message = (await error.innerText()).trim();
  assert(message);
  assert.equal(
    await page.evaluate(() => getSelection()?.toString().trim()),
    message,
  );
  await key("Control+c");
  assert.equal(
    await page.evaluate(async () =>
      (await navigator.clipboard.readText()).trim(),
    ),
    message,
  );
  await value.click();
  await key("Escape");
  assert.equal(await value.inputValue(), "0x0");
  await error.waitFor({ state: "hidden" });
  await value.fill("0x1");
  await commit(() => key("Enter"));
  await rail.locator('input[aria-label="值"][value="0x1"]').waitFor();
  await commit(() => key("Control+z"), "undo");
  assert.deepEqual((await read()).circuits[0].components, placed.components);
  console.log(
    "Native attribute validation keeps Ctrl+Z local, Escape and retry work, only accepted defaults survive a tool switch",
  );
}

async function switchDuringCommit({
  page,
  key,
  read,
  pointOnCanvas,
  commit,
}: EditorControls) {
  const parts = (await read()).circuits[0].components;
  const pin = parts.find((part) => part.name === "Pin")!;
  const constant = parts.find((part) => part.name === "Constant")!;
  const [px, py] = await pointOnCanvas(pin.location);
  const [cx, cy] = await pointOnCanvas(constant.location);
  const rail = page.locator("#workspace-projects");
  const value = rail.getByRole("textbox", { name: "值", exact: true });
  await page.mouse.click(px - 12, py);
  await rail.getByRole("textbox", { name: "标签", exact: true }).fill("SLOW");

  // Hold just this edit at the transport boundary. Let the second selection
  // and its real property read complete against the still-current revision.
  const release = Promise.withResolvers<void>();
  const pending = page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/command") &&
      request.postDataJSON().op === "edit",
  );
  let failRefresh = false;
  await page.route("**/api/command", async (route) => {
    const request = route.request().postDataJSON();
    if (request.op === "edit") await release.promise;
    if (
      failRefresh &&
      request.op === "properties" &&
      request.component === constant.id
    ) {
      failRefresh = false;
      return route.fulfill({
        json: { error: { message: "Refresh interrupted" } },
      });
    }
    await route.continue();
  });
  try {
    const updated = await commit(async () => {
      try {
        await key("Enter");
        await pending;
        await page.mouse.click(cx + 9, cy);
        await value.fill("0x1");
        failRefresh = true;
      } finally {
        release.resolve();
      }
    });
    assert.equal(
      updated.components.find((part) => part.id === pin.id)?.attributes.label,
      "SLOW",
    );
    const retry = rail.getByRole("button", { name: "重新读取" });
    await retry.waitFor();
    assert(
      await value.isVisible(),
      "An earlier attribute response cleared the newer selection",
    );
    assert(
      await value.evaluate((el) => el === document.activeElement),
      "The next field must keep focus",
    );
    assert.equal(await value.inputValue(), "0x1");
    assert(
      !(await value.isEditable()),
      "A failed refresh must block stale writes",
    );
    await retry.click();
    await value.and(page.locator(":not([readonly])")).waitFor();
    assert.equal(await value.inputValue(), "0x1");
    await value.click();
    const second = await commit(() => key("Enter"));
    assert.equal(
      second.components.find((part) => part.id === constant.id)?.attributes
        .value,
      "0x1",
    );
    console.log(
      "The next selection, draft and commit target survive a late edit and failed refresh",
    );
  } finally {
    release.resolve();
    await page.unroute("**/api/command");
  }
}
