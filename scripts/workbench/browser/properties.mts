import assert from "node:assert/strict";
import type { EditorControls } from "./editor.mts";

export async function verifyProperties(controls: EditorControls) {
  const { page, read, key, button, commit, pointOnCanvas } = controls;
  await button("选择").click();
  const original = (await read()).circuits[0].components[0];
  const [x, y] = await pointOnCanvas(original.location);
  await page.mouse.click(x - 12, y);
  const rail = page.locator("#workspace-projects");
  const label = rail.getByRole("textbox", { name: "标签", exact: true });
  await label.click();
  await page.keyboard.type("cancelled");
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
  await label.fill("DATA");
  const renamed = await commit(() => key("Enter"));
  assert.equal(renamed.components[0].attributes.label, "DATA");
  await rail.locator('input[aria-label="标签"][value="DATA"]').waitFor();
  const reverted = await commit(() => key("Control+z"), "undo");
  assert.deepEqual(reverted.components[0].attributes, original.attributes);
  await page.mouse.click(x - 12, y);
  const width = rail.getByRole("combobox", { name: "数据位宽" });
  await width.click();
  const list = page.getByRole("listbox");
  await list.waitFor();
  await key("Escape");
  await list.waitFor({ state: "hidden" });
  await width.and(page.locator(":focus")).waitFor();
  await controls.composingKey("2", true);
  assert.equal(await width.textContent(), "1");
  const changed = await commit(() => key("2"));
  assert.equal(changed.components[0].attributes.width, "2");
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
  await rejectedValues(controls);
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
  await key("Escape");
  await key("1");
  const [x, y] = await pointOnCanvas(constant.location);
  await page.mouse.click(x - 9, y);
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
  await key("Enter");
  await error.waitFor();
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
