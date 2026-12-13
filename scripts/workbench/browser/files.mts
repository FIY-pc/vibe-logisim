import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright";

export async function verifyFiles(page: Page, folder: string) {
  await mkdir(folder);
  const source =
    '<project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/><main name="main"/><circuit name="main"/><circuit name="Part"/></project>';
  const invalid = "<project><unfinished>";
  const file = (name: string) => path.join(folder, name);
  await writeFile(file("board.circ"), source);
  await writeFile(file("broken.circ"), invalid);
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
  assert.equal(await readFile(file("board.circ"), "utf8"), source);
  assert.equal(await readFile(file("broken.circ"), "utf8"), invalid);
  console.log(
    "Retry a rejected filename in place and leave the failed file behind on recovery",
  );
}
