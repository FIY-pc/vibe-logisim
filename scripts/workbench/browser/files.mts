import { writeMeter, verifyArtwork } from "./peripherals.mts";
import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, Request } from "playwright";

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
  await writeFile(file("sum.txt"), "Sum = A XOR B");
  const archive = Buffer.alloc(2 * 1024 * 1024 + 1);
  archive.write("PK\x03\x04");
  await writeFile(file("slides.pptx"), archive);
  const sheet = await page.context().newPage();
  try {
    await sheet.setContent("<h1>Carry = A AND B</h1>");
    await sheet.pdf({ path: file("notes.pdf") });
  } finally {
    await sheet.close();
  }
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
  await open("board.circ");
  const reads: string[] = [];
  const track = (request: Request) => {
    if (!request.url().endsWith("/api/command")) return;
    const { path, op } = request.postDataJSON();
    if (path === "slides.pptx") reads.push(op);
  };
  page.on("request", track);
  try {
    await entry("slides.pptx").click();
    const unavailable = page.locator(".reader-unavailable");
    await unavailable.waitFor();
    assert.match(await unavailable.innerText(), /暂不支持在工作台内预览此文件/);
    assert.doesNotMatch(await unavailable.innerText(), /2 MB|PDF/);
    assert.deepEqual(reads, []);
    await unavailable.getByRole("button", { name: "引用到助手" }).click();
    const remove = page.getByRole("button", {
      name: "取消引用 slides.pptx",
      exact: true,
    });
    await remove.waitFor();
    await page
      .locator('[aria-label="待发送引用"]')
      .getByRole("button", { name: "slides.pptx", exact: true })
      .click();
    const detail = page.locator(".reference-preview");
    await detail.waitFor();
    assert.match(await detail.innerText(), /工程中的文件位置/);
    assert.equal(await detail.locator("pre").innerText(), "slides.pptx");
    await key("Escape");
    await detail.waitFor({ state: "hidden" });
    assert.deepEqual(reads, ["folderFilePath"]);
    await remove.click();
    await remove.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "助手", exact: true }).click();
    assert.deepEqual(await readFile(file("slides.pptx")), archive);
  } finally {
    page.off("request", track);
  }
  await open("board.circ");
  await verifyReadingLayout(page, entry);
}

async function verifyReadingLayout(
  page: Page,
  entry: (name: string) => Locator,
) {
  const wide = page.viewportSize()!;
  const toolbar = page.locator(".workbench-tools");
  const canvas = page.locator('.canvas[data-circuit="Part"]');
  const sum = page
    .locator(".material-text pre")
    .filter({ hasText: "Sum = A XOR B" });
  const resource = (name: string) =>
    page.getByRole("tab", { name, exact: true });
  await resource("电路").click();
  await page.locator('[data-circuit-name="Part"]').click();
  await canvas.waitFor();
  await resource("文件").click();
  const top = (await canvas.boundingBox())!.y;
  assert.equal(await page.locator(".titlebar .document-tabs").count(), 0);
  const documents = page.locator(".circuit-tabs.document-tabs");
  const sheets = page.locator('.circuit-tab [role="tab"]');
  assert.deepEqual(await sheets.allTextContents(), ["Part"]);
  const fileOrder = () =>
    documents
      .getByRole("tab")
      .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("title")));
  const before = await fileOrder();
  await entry("notes.circ").click();
  await page.locator('.canvas[data-circuit="main"]').waitFor();
  assert.deepEqual(await sheets.allTextContents(), ["main"]);
  assert.match((await sheets.getAttribute("title"))!, /notes[.]circ$/);
  assert.deepEqual(await fileOrder(), before);
  assert.equal(
    await documents.getByRole("tab", { name: /notes[.]circ/ }).count(),
    0,
  );
  await documents.getByRole("tab", { name: /board\.circ/ }).click();
  await canvas.waitFor();
  assert.deepEqual(await sheets.allTextContents(), ["Part"]);

  await entry("notes.pdf").click();
  await page
    .getByRole("button", { name: "框选引用", disabled: false })
    .waitFor();
  const pdf = page
    .frameLocator("iframe.pdf-reader")
    .locator('.page[data-page-number="1"]');
  await pdf
    .locator(".textLayer")
    .filter({ hasText: "Carry = A AND B" })
    .waitFor();
  // PDF.js positions transparent text over the painted page. Check both layers.
  const paper = pdf.locator("canvas").first();
  await paper.waitFor();
  assert(
    await paper.evaluate((node: HTMLCanvasElement) => {
      const pixels = node
        .getContext("2d")!
        .getImageData(0, 0, node.width, node.height);
      for (let i = 0; i < pixels.data.length; i += 4) {
        if (pixels.data[i] < 128 && pixels.data[i + 3] > 0) return true;
      }
      return false;
    }),
    "The PDF heading should be painted on the page",
  );
  assert(await toolbar.isHidden());
  await entry("sum.txt").click();
  await sum.waitFor();
  assert(await toolbar.isHidden(), "Reading alone hides circuit tools");
  assert(await canvas.isHidden());
  await documents.getByRole("tab", { name: "Part", exact: true }).click();
  await canvas.waitFor();
  assert(await sum.isHidden());
  assert.equal((await canvas.boundingBox())!.y, top);

  await page.getByRole("button", { name: "并排查看电路与资料" }).click();
  await sum.waitFor();
  const bar = (locator: Locator) =>
    locator.evaluate((node) => {
      const { top, bottom, width } = node.getBoundingClientRect();
      return {
        top,
        bottom,
        width,
        overflow: node.scrollWidth - node.clientWidth,
      };
    });
  for (const size of [wide, { width: 840, height: 600 }]) {
    if (size !== wide) {
      await page.setViewportSize(size);
      await page.locator("#workspace-projects").waitFor({ state: "hidden" });
    }
    const drawing = (await canvas.boundingBox())!;
    const reader = (await sum.boundingBox())!;
    assert(drawing.width > 0 && reader.width > 0);
    assert(drawing.x + drawing.width <= reader.x + 1);
    assert(reader.x + reader.width <= size.width + 1);
    assert(drawing.y <= top + 2, "No extra row above the circuit");
    const title = await bar(page.locator(".titlebar"));
    const tools = await bar(toolbar);
    const tabs = await bar(page.locator(".circuit-tab-bar"));
    assert(Math.abs(tabs.width - drawing.width) <= 2);
    for (const row of [title, tools, tabs])
      assert(row.overflow <= 1, JSON.stringify(row));
    assert(Math.abs(tools.width - drawing.width) <= 2);
    assert(Math.abs(title.bottom - tools.top) <= 2);
    assert(Math.abs(tools.bottom - tabs.top) <= 2);
    assert(Math.abs(tabs.bottom - drawing.y) <= 2);
    assert((await bar(page.locator(".editor-toolbar"))).overflow <= 1);
    if (size !== wide) {
      const chooseMaterial = async (name: string) => {
        const strip = page.locator(".reader-tab-bar");
        const picker = strip.getByRole("button", {
          name: "切换文件",
          exact: true,
        });
        if (await picker.isVisible()) {
          await picker.click();
          await page.getByRole("menuitem", { name, exact: true }).click();
        } else await strip.getByRole("tab", { name, exact: true }).click();
      };
      await chooseMaterial("notes.pdf");
      await page
        .getByRole("button", { name: "框选引用", disabled: false })
        .waitFor();
      assert.equal((await canvas.boundingBox())!.y, top);
      await chooseMaterial("sum.txt");
      await sum.waitFor();
      assert.equal((await canvas.boundingBox())!.y, top);
    }
  }
  await page.setViewportSize(wide);
  console.log(
    "PDF and text tabs preserve the active subcircuit and keep its canvas in place",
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
  await page.getByRole("button", { name: "助手", exact: true }).click();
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
