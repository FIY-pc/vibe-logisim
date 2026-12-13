/** npm run test:interactions uses Chrome, BROWSER_PATH or BROWSER_CHANNEL=chromium.
 * Bundle the production components and CSS in memory. No host, listener or saved state. */
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Locator, type Page } from "playwright";

const { outputFiles } = await build({
  entryPoints: [
    path.join(
      import.meta.dirname,
      "../../apps/workbench/test/interactions.tsx",
    ),
  ],
  bundle: true,
  jsx: "automatic",
  loader: { ".svg": "dataurl", ".woff2": "dataurl", ".png": "dataurl" },
  outfile: "fixture.js",
  write: false,
});
const assets = new Map(
  outputFiles.map((f) => ["/" + path.basename(f.path), f.contents]),
);
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "chrome",
  executablePath: process.env.BROWSER_PATH,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1366, height: 768 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(4000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    const asset = assets.get(url.pathname);
    if (asset)
      return route.fulfill({
        body: Buffer.from(asset),
        contentType: url.pathname.endsWith(".css")
          ? "text/css"
          : "text/javascript",
      });
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>',
      });
    if (
      url.pathname === "/api/command" &&
      route.request().postDataJSON().op === "logicRead"
    )
      return route.fulfill({
        json: {
          result: {
            blank: true,
            feedback: false,
            inputs: [],
            signals: [],
            outputs: [],
            connected: [],
            comparable: [],
            parents: [],
          },
        },
      });
    errors.push(url.pathname);
    return route.abort();
  });
  await page.goto("http://localhost/");
  await verifyCaret(page);
  await verifyCells(page);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

async function focused(page: Page, label: string, step: string) {
  const actual = await page.evaluate(
    () =>
      document.activeElement?.getAttribute("aria-label") ??
      document.activeElement?.tagName,
  );
  assert.equal(actual, label, step + ": focus was " + actual);
}

async function bounds(locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  const rect = await locator.boundingBox();
  assert(rect);
  return rect;
}

async function verifyCaret(page: Page) {
  const editor = page.getByRole("textbox", { name: "逻辑表达式" });
  const hint = editor.locator(".cm-placeholder");
  const lines = editor.locator(".cm-line");
  for (const state of ["new", "cleared"]) {
    await hint.waitFor();
    await focused(page, "逻辑表达式", state);
    const { height, lineHeight } = await lines.evaluate((line) => ({
      height: line.getBoundingClientRect().height,
      lineHeight: parseFloat(getComputedStyle(line).lineHeight),
    }));
    assert(
      height < 1.25 * lineHeight,
      state + " empty line grew to " + height + "px",
    );
    if (state === "new") {
      await page.keyboard.type("S");
      await page.keyboard.press("Enter");
      await page.keyboard.type("C");
      assert.deepEqual(await lines.allTextContents(), ["S", "C"]);
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Backspace");
    }
  }
  console.log("Expression: one empty line on open and after clearing");
}

async function verifyCells(page: Page) {
  await page.getByRole("radio", { name: "真值表" }).click();
  await page.getByLabel("输入顺序", { exact: true }).fill("A F");
  await page.getByLabel("输出名称", { exact: true }).fill("S X");
  const cells = page.locator("td.logic-output");
  // Optional negative control. Leave layout intact, but restrict pointer hits
  // to the middle 32px square. The real coordinate assertions below must fail.
  if (process.argv.includes("--shrink-target")) {
    await page.addStyleTag({
      content:
        ".logic-table td.logic-output > button { clip-path: inset(calc(50% - 16px)); }",
    });
  }
  // Measure the visible cell, never the button it contains. A direct button click
  // would also pass with a small target surrounded by dead space.
  for (const hit of ["center", "right", "left", "top", "bottom"]) {
    const { x, y, width, height } = await bounds(cells.nth(5));
    const dx = hit === "right" ? width - 5 : hit === "left" ? 5 : width / 2;
    const dy = hit === "bottom" ? height - 4 : hit === "top" ? 4 : height / 2;
    await page.mouse.click(x + dx, y + dy);
    await focused(page, "X 在 10 时为 1", hit);
    await page.keyboard.press("ArrowLeft");
    await focused(page, "S 在 10 时为 x", hit);
    await page.keyboard.press("ArrowDown");
    await focused(page, "S 在 11 时为 x", hit);
    await page.keyboard.press("0");
    await focused(page, "S 在 11 时为 0", hit);
    assert.equal((await cells.allTextContents()).join(""), "xxxxx10x", hit);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    assert.equal((await cells.allTextContents()).join(""), "xxxxxxxx", hit);
    console.log(
      "Table",
      hit,
      Math.round(width) + "x" + Math.round(height),
      "→ X/10=1, S/11=0, undo OK",
    );
  }
}
