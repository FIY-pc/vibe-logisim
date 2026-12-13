import assert from "node:assert/strict";
import type { EditorControls } from "./editor.mts";

export async function verifyProperties(controls: EditorControls) {
  const { page, read, key, button, commit, pointOnCanvas } = controls;
  await button("选择").click();
  const original = (await read()).circuits[0].components[0];
  const [x, y] = await pointOnCanvas(original.location);
  await page.mouse.click(x - 12, y);
  const rail = page.locator("#workspace-projects");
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
}
