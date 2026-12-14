import assert from "node:assert/strict";
import type { EditorControls } from "./controls.mts";

export async function newPartDefaults({
  page,
  key,
  button,
  commit,
  revision,
}: EditorControls) {
  const rail = page.locator(".placement-inspector");
  const label = rail.getByRole("textbox", { name: "标签", exact: true });
  const before = await revision();
  await button("放置输入引脚").click();
  await label.fill("BUFFER");
  await rail.getByRole("combobox", { name: "数据位宽" }).click();
  await page.getByRole("option", { name: "2", exact: true }).click();
  await page.locator(".canvas:focus").waitFor();
  assert.equal(await label.inputValue(), "BUFFER");
  assert.equal(await revision(), before);
  const added = await commit(() => page.mouse.click(990, 485));
  const input = added.components.find((c) => c.attributes.label === "BUFFER");
  assert(
    input,
    "The new pin must use the visible label as well as the chosen width",
  );
  assert.equal(input.attributes.width, "2");
  await commit(() => key("Control+z"), "undo");

  await button("放置输出引脚").click();
  const old = await label.inputValue();
  await label.fill("discard");
  await key("Escape");
  await page.locator(".canvas:focus").waitFor();
  assert.equal(await label.inputValue(), old);
  await label.fill("DIRECT");
  const placed = await commit(() => page.mouse.click(1030, 480));
  assert(
    placed.components.some(
      (c) => c.attributes.label === "DIRECT" && c.attributes.output === "true",
    ),
    "A direct click from a new part field uses the typed default",
  );
  await commit(() => key("Control+z"), "undo");
  await button("放置输入引脚").click();
  await label.fill("USEME");
  await rail.locator(".panel-heading").click();
  const fromHeading = await commit(() => page.mouse.click(1000, 520));
  assert(
    fromHeading.components.some((c) => c.attributes.label === "USEME"),
    "A click on a non-focusable heading must not lose a new part default",
  );
  await commit(() => key("Control+z"), "undo");
  console.log(
    "New pin names survive a width change and direct placement. Escape restores the previous default",
  );
}

export async function cancelDefaults({
  page,
  key,
  button,
  revision,
}: EditorControls) {
  const before = await revision();
  const label = page
    .locator(".placement-inspector")
    .getByRole("textbox", { name: "标签", exact: true });
  for (const exit of ["Escape", "2"]) {
    const gate = Promise.withResolvers<void>();
    const url = "**/api/command";
    const name = exit === "Escape" ? "ABORT" : "SWITCH";
    const validating = (body: {
      op: string;
      attributes?: { label?: string };
    }) => body.op === "template" && body.attributes?.label === name;
    await button("放置输入引脚").click();
    await label.fill(name);
    await page.route(url, async (route) => {
      if (validating(route.request().postDataJSON())) await gate.promise;
      await route.continue();
    });
    try {
      const request = page.waitForRequest(
        (req) =>
          req.url().endsWith("/api/command") && validating(req.postDataJSON()),
      );
      await page.mouse.click(1050, 452);
      await request;
      assert.equal(
        await button("放置输入引脚").getAttribute("aria-pressed"),
        "true",
      );
      await key(exit);
      const reply = page.waitForResponse(
        (res) =>
          res.url().endsWith("/api/command") &&
          validating(res.request().postDataJSON()),
      );
      gate.resolve();
      await (await reply).finished();
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      assert.equal(
        await button(exit === "Escape" ? "选择" : "布线").getAttribute(
          "aria-pressed",
        ),
        "true",
      );
      assert.equal(
        await revision(),
        before,
        "A late default must not place after " + exit,
      );
    } finally {
      gate.resolve();
      await page.unroute(url);
    }
  }
  await key("1");
  console.log(
    "Escape and switching tools abandon one-shot placement during native validation",
  );
}
