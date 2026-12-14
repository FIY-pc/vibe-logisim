import { writeMeter, verifyArtwork } from "./peripherals.mts";
import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, Request } from "playwright";

export async function verifyFiles(page: Page, folder: string) {
  await mkdir(folder);
  const source =
    '<project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/><main name="main"/><circuit name="main"/><circuit name="Part"/></project>';
  const notes =
    '<project source="2.16.2.2" version="1.0"><lib desc="#Base" name="6"/><main name="main"/><circuit name="main"><comp lib="6" name="Text" loc="(300,140)"><a name="text" val="line one&#10;line two"/></comp></circuit></project>';
  const invalid = "<project><unfinished>";
  const file = (name: string) => path.join(folder, name);
  await writeMeter(file("meter.circ"));
  await writeFile(file("board.circ"), source);
  await writeFile(file("notes.circ"), notes);
  await writeFile(file("broken.circ"), invalid);
  await writeFile(file("guide.txt"), "original text");
  const key = (name: string) => page.keyboard.press(name);
  const entry = (name: string) =>
    page.locator(`[data-file-path="${name}"] .file-entry`);
  const open = async (name: string) => {
    await entry(name).click();
    await entry(name).and(page.locator('[aria-current="page"]')).waitFor();
  };
  await page.getByRole("button", { name: "文件", exact: true }).click();
  await page.getByRole("menuitem", { name: "打开文件夹…" }).click();
  await page.getByRole("textbox", { name: "打开文件夹" }).fill(folder);
  await key("Enter");
  await open("board.circ");
  const prompt = page.getByRole("dialog", { name: "新建电路文件" });
  const focusedRow = entry("board.circ").and(page.locator(":focus"));
  await focusedRow.waitFor();
  await key("Control+n");
  await prompt.waitFor();
  await key("Escape");
  await focusedRow.waitFor();
  await key("Control+n");
  const name = prompt.getByRole("textbox");
  await name.waitFor();
  await page.keyboard.type("board");
  assert.equal(await name.inputValue(), "board.circ");
  await key("Enter");
  const error = prompt.getByRole("alert");
  await error.waitFor();
  assert(
    await name.evaluate((node) => node === document.activeElement),
    "Rejected filename must leave the insertion point in the name",
  );
  await key("2");
  assert.equal(await name.inputValue(), "board2.circ");
  await error.waitFor({ state: "hidden" });
  await key("Enter");
  await prompt.waitFor({ state: "hidden" });
  await entry("board2.circ")
    .and(page.locator('[aria-current="page"]'))
    .waitFor();
  assert.match(await readFile(file("board2.circ"), "utf8"), /<circuit /);

  await key("F2");
  assert(
    !(await page.getByRole("dialog", { name: "重命名" }).isVisible()),
    "The old file row must not receive F2 after creating a different circuit",
  );
  await page.locator(".canvas:focus").waitFor();

  const highlighted = (name: string) =>
    entry(name).evaluate(
      (node) => getComputedStyle(node.parentElement!).backgroundColor,
    );
  assert.notEqual(await highlighted("board2.circ"), "rgba(0, 0, 0, 0)");
  assert.equal(await highlighted("board.circ"), "rgba(0, 0, 0, 0)");

  const bar = page.locator(".error-bar");
  await entry("broken.circ").click();
  await bar.waitFor();
  assert.match(await bar.innerText(), /broken\.circ.*XML/);
  await open("board.circ");
  await bar.waitFor({ state: "hidden" });
  await focusedRow.waitFor();
  await key("Control+n");
  await name.waitFor();
  await page.keyboard.type("other");
  await prompt.getByRole("button", { name: "确定" }).click();
  await entry("other.circ")
    .and(page.locator('[aria-current="page"]'))
    .waitFor();
  await page.locator(".canvas:focus").waitFor();
  await open("notes.circ");
  await editNotes(page, file("notes.circ"), notes);
  await open("meter.circ");
  await verifyArtwork(page, file("meter.circ"));
  assert.equal(await readFile(file("board.circ"), "utf8"), source);
  assert.equal(await readFile(file("broken.circ"), "utf8"), invalid);
  await entry("broken.circ").click();
  await bar.waitFor();
  await writeFile(file("broken.circ"), source);
  await bar.getByRole("button", { name: "重试" }).click();
  await entry("broken.circ")
    .and(page.locator('[aria-current="page"]'))
    .waitFor();
  await bar.waitFor({ state: "hidden" });
  console.log(
    "A failed open can be dismissed by navigation or retried after repair",
  );

  await entry("guide.txt").click();
  const contents = page.locator(".material-text pre");
  await contents.waitFor();
  assert.equal(await contents.innerText(), "original text");
  await entry("guide.txt").focus();
  await key("F2");
  const renameDialog = page.getByRole("dialog", { name: "重命名" });
  await renameDialog.getByRole("textbox").fill("moved.txt");
  await key("Enter");
  await renameDialog.waitFor({ state: "hidden" });
  const tab = page.getByRole("tab", { name: /moved\.txt/ });
  await tab.waitFor();
  await writeFile(file("guide.txt"), "reused old path");
  await writeFile(file("moved.txt"), "updated text");
  await open("board.circ");
  await tab.click();
  const warning = page.locator(".reader-source-warning");
  const quote = page.getByRole("button", { name: "引用文件", exact: true });
  await warning.waitFor();
  assert.equal(await contents.innerText(), "original text");
  assert(await quote.isDisabled());
  await warning.getByRole("button", { name: "载入新版" }).click();
  await warning.waitFor({ state: "hidden" });
  assert.equal(await contents.innerText(), "updated text");
  assert(await quote.isEnabled());
  await open("board.circ");
  await rename(file("moved.txt"), file("backup.txt"));
  await writeFile(file("moved.txt"), "different file");
  await tab.click();
  await warning.waitFor();
  assert.match(await warning.innerText(), /文件身份已改变/);
  assert.equal(await contents.innerText(), "updated text");
  assert(await quote.isDisabled());
  console.log(
    "Reader follows project rename, reloads changed content explicitly and rejects an external replacement",
  );
}

async function editNotes(page: Page, file: string, source: string) {
  const key = (name: string) => page.keyboard.press(name);
  await page.getByRole("button", { name: "选择", exact: true }).click();
  // The only component in this sheet is centered by Fit.
  await key("f");
  await page.locator(".canvas > svg").click();
  const text = page.getByRole("textbox", { name: "文字内容" });
  await text.click();
  const box = await text.boundingBox();
  await key("Control+End");
  await key("Enter");
  await page.keyboard.type("third");
  const apply = page.getByRole("button", { name: "应用文字内容" });
  await apply.waitFor();
  assert.deepEqual(await text.boundingBox(), box);
  const changed = "line one\nline two\nthird";
  assert.equal(await text.inputValue(), changed);
  assert.equal(await readFile(file, "utf8"), source);
  async function command(op: string, shortcut: string) {
    const reply = page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/command") &&
        res.request().postDataJSON().op === op,
    );
    await key(shortcut);
    assert((await reply).ok());
  }
  await command("edit", "Control+Enter");
  await page.locator(".canvas:focus").waitFor();
  assert((await readFile(file, "utf8")).includes(changed));
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 900, height: 640 });
  await page.locator("#workspace-projects").waitFor({ state: "hidden" });
  const history: string[] = [];
  const onRequest = (request: Request) => {
    if (!request.url().endsWith("/api/command")) return;
    const { op } = request.postDataJSON();
    if (op === "undo" || op === "redo") history.push(op);
  };
  page.on("request", onRequest);
  await page.getByRole("button", { name: "AI 助手", exact: true }).click();
  await page.locator("#workspace-review:focus").waitFor();
  await key("Control+z");
  await key("Escape");
  await page.locator(".workspace-shade").waitFor({ state: "hidden" });
  assert.deepEqual(history, []);
  assert((await readFile(file, "utf8")).includes(changed));
  await command("undo", "Control+z");
  await page.locator('.editor-toolbar [aria-label="重做"]:enabled').waitFor();
  await key("Control+b");
  await page.locator("#workspace-projects:focus").waitFor();
  await key("Control+y");
  await key("Control+Shift+z");
  await key("Escape");
  await page.locator(".workspace-shade").waitFor({ state: "hidden" });
  page.off("request", onRequest);
  assert.deepEqual(history, ["undo"]);
  assert.equal(await readFile(file, "utf8"), source);
  await page.setViewportSize(wide);
  console.log(
    "Multiline project drafts stay local until Ctrl+Enter. Undo restores the original bytes",
  );
}
