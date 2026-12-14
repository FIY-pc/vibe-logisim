import assert from "node:assert/strict";
import type { Page } from "playwright";
import { createWorkbook, putCell, saveXlsx } from "ooxml-core/xlsx";

export async function verifyTableDrop(page: Page) {
  const area = page.getByRole("textbox", { name: "粘贴真值表" });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const bits = async () =>
    (await page.locator("td.logic-output").allTextContents()).join("");
  const drop = async (
    name: string,
    bytes: Uint8Array | string,
    options: { target?: string; slow?: boolean; multiple?: boolean } = {},
  ) => {
    await area.evaluate(
      (element, { name, body, options }) => {
        const data = new DataTransfer();
        const file = new File(
          [Uint8Array.from(atob(body), (c) => c.charCodeAt(0))],
          name,
        );
        if (options.slow) {
          const read = file.arrayBuffer.bind(file);
          file.arrayBuffer = async () => {
            await new Promise<void>((resolve) =>
              document.addEventListener("finish-read", () => resolve(), {
                once: true,
              }),
            );
            return read();
          };
        }
        data.items.add(file);
        if (options.multiple) data.items.add(new File([""], "other.csv"));
        const target = options.target
          ? document.querySelector(options.target)!
          : element;
        for (const type of ["dragover", "drop"])
          target.dispatchEvent(
            new DragEvent(type, {
              dataTransfer: data,
              bubbles: true,
              cancelable: true,
            }),
          );
      },
      { name, body: Buffer.from(bytes).toString("base64"), options },
    );
  };
  const csv = "A,B,S,C\n1,0,1,0\n1,1,0,1\n0,0,0,0\n0,1,1,0\n";
  const raw = "\uFEFF" + csv.replaceAll("\n", "\r\n");
  await drop("sorted.csv", raw, { target: ".logic-panel" });
  assert.equal(await area.inputValue(), "");
  for (const target of ['label[for="logic-paste"] + span', ".logic-paste"]) {
    await drop("sorted.csv", raw, { target });
    await button("S 在 10 时为 1").waitFor();
    assert.equal(await area.inputValue(), csv);
    await button("撤销表格修改").click();
    assert.equal(await area.inputValue(), "");
  }
  await drop("测试 1.CSV", raw);
  await button("S 在 10 时为 1").waitFor();
  assert.equal(await area.inputValue(), csv);
  assert.equal(await bits(), "00101001");
  await button("S 在 10 时为 1").click();
  assert.equal(await area.inputValue(), csv.replace("1,0,1,0", "1,0,0,0"));
  await page.keyboard.press("Control+z");
  assert.equal(await area.inputValue(), csv);

  const book = createWorkbook({ sheets: ["数据", "空白页", "另一张"] });
  const [sheet, , second] = book.sheets;
  const rows = [
    ["甲", "乙", "和"],
    [1, 1, 0],
    [0, 1, 1],
    [0, 0, "X"],
    [1, 0, 1],
  ];
  for (const [r, row] of rows.entries())
    for (const [c, value] of row.entries())
      putCell(sheet, r + 2, c + 1, { value });
  const workbook = await saveXlsx(book);
  await drop("table.xlsx", workbook);
  await button("和 在 00 时为 x").waitFor();
  const text = rows.map((row) => row.join("\t")).join("\n");
  assert.equal(await area.inputValue(), text);
  assert.equal(await bits(), "x110");
  await page.keyboard.press("Control+z");
  assert.equal(await area.inputValue(), csv);
  await page.keyboard.press("Control+y");
  assert.equal(await area.inputValue(), text);

  putCell(second, 0, 0, { value: 1, formula: "1+0" });
  await drop("two.xlsx", await saveXlsx(book));
  const choose = page.getByRole("combobox", { name: "选择工作表" });
  await choose.click();
  await page.getByRole("option", { name: "另一张" }).click();
  await page.getByRole("alert").filter({ hasText: "公式" }).waitFor();
  assert.equal(await area.inputValue(), text);
  await choose.click();
  await page.getByRole("option", { name: "数据" }).waitFor();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await button("预览并验证").waitFor();
  assert.equal(
    await bits(),
    "x110",
    "Enter must not also toggle the first output",
  );
  assert.equal(await area.inputValue(), text);
  second.state = "hidden";
  sheet.rowInfo.set(3, { hidden: true });
  await drop("hidden.xlsx", await saveXlsx(book));
  await page.getByRole("alert").filter({ hasText: "隐藏" }).waitFor();
  assert.equal(await area.inputValue(), text);
  sheet.rowInfo.clear();
  sheet.merges.push({ start: { row: 3, col: 1 }, end: { row: 3, col: 2 } });
  await drop("merge.xlsx", await saveXlsx(book));
  await page.getByRole("alert").filter({ hasText: "合并" }).waitFor();
  assert.equal(await area.inputValue(), text);
  sheet.merges = [];
  sheet.rows.get(3)!.delete(2);
  await drop("gap.xlsx", await saveXlsx(book));
  await button("恢复文本").waitFor();
  assert.equal(await area.inputValue(), text.replace("1\t1\t0", "1\t\t0"));
  assert.equal(await bits(), "x110");
  await button("恢复文本").click();
  assert.equal(await area.inputValue(), text);
  for (const [name, content, expected] of [
    ["broken.xlsx", "PK\x03\x04", "工作簿"],
    ["empty.csv", "", "为空"],
    ["image.png", "bad", "CSV"],
    ["too-long.csv", "0".repeat(65537), "过长"],
  ]) {
    await drop(name, content);
    await page.getByRole("alert").filter({ hasText: expected }).waitFor();
    assert.equal(await area.inputValue(), text);
    await button("返回编辑").click();
  }
  await drop("a.csv", csv, { multiple: true });
  await page.getByRole("alert").filter({ hasText: "一个" }).waitFor();
  assert.equal(await area.inputValue(), text);
  await drop("invalid.csv", csv.replace("1,0,1,0", "0,1,1,0"));
  await button("恢复文本").waitFor();
  assert(await button("预览并验证").isDisabled());
  assert.equal(await bits(), "x110");
  await button("恢复文本").click();
  assert.equal(await area.inputValue(), text);
  await drop("first.csv", csv, { slow: true });
  await page.getByText("正在读取真值表…").waitFor();
  await drop("second.csv", Buffer.from("\ufeffA,Y\r\n0,1\r\n1,0", "utf16le"));
  await button("Y 在 0 时为 1").waitFor();
  await page.evaluate(() => document.dispatchEvent(new Event("finish-read")));
  assert.equal(await area.inputValue(), "A,Y\n0,1\n1,0");
  await button("撤销表格修改").click();
  assert.equal(await area.inputValue(), text);
  await drop("slow.csv", csv, { slow: true });
  await page.getByText("正在读取真值表…").waitFor();
  await button("和 在 00 时为 x").click();
  await page.evaluate(() => document.dispatchEvent(new Event("finish-read")));
  assert.equal(await bits(), "1110");
  assert.equal(await area.inputValue(), text.replace("X", "1"));
  await button("撤销表格修改").click();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  assert.equal(await area.inputValue(), "");
  await area.focus();
  console.log(
    "Truth table drops: CSV, offset Excel data, sheet choice, correction, undo and late reads",
  );
}
