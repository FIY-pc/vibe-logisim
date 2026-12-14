import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { DocumentView } from "../../../apps/workbench/src/generated/DocumentView.ts";

export async function verifyLogic(
  page: Page,
  read: () => Promise<DocumentView>,
) {
  const key = (key: string) => page.keyboard.press(key);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const focus = () =>
    page.evaluate(
      () =>
        document.activeElement?.getAttribute("aria-label") ??
        document.activeElement?.textContent?.slice(0, 36),
    );
  const cells = page.locator("td.logic-output");
  const bits = async () => (await cells.allTextContents()).join("");
  const paste = async (text: string) => {
    await page.evaluate((text) => navigator.clipboard.writeText(text), text);
    await key("Control+v");
  };
  const start = await read();
  await button("放置输入引脚").waitFor();
  await key("l");
  await page.getByRole("radio", { name: "真值表" }).click();
  const inputs = page.getByLabel("输入顺序", { exact: true });
  const outputs = page.getByLabel("输出名称", { exact: true });
  const source = page.getByRole("textbox", { name: "粘贴真值表" });
  const fill = button("填入真值表");
  const half = "A B S C\n0 0 0 0\n0 1 1 0\n1 0 1 0\n1 1 0 1";
  const wrong = half.replace("1 1 0 1", "0 1 0 1");
  await source.and(page.locator(":focus")).waitFor();
  await paste(half);
  // A smaller table can look complete with B reinterpreted as an output.
  await source.fill("A B S C\n0 0 0 0\n1 0 1 0");
  assert.equal(await inputs.inputValue(), "A B");
  assert(await fill.isDisabled());
  await source.fill("");
  assert(await button("预览并验证").isVisible());
  await key("Control+a");
  await paste(wrong);
  assert.equal(await inputs.inputValue(), "A B");
  assert.equal(await outputs.inputValue(), "S C");
  assert(await fill.isDisabled());
  await key("Control+Enter");
  assert.equal(await source.inputValue(), wrong);
  await button("定位原文").click();
  assert.equal(
    await source.evaluate((node: HTMLTextAreaElement) =>
      node.value.slice(node.selectionStart, node.selectionEnd),
    ),
    "0 1 0 1",
  );
  await key("ArrowLeft");
  await key("Delete");
  await key("1");
  assert.equal(await source.inputValue(), half);
  await key("Control+z");
  assert(await fill.isDisabled());
  await key("Control+y");
  assert.equal(await source.inputValue(), half);
  await page.setViewportSize({ width: 760, height: 540 });
  await page.getByRole("combobox", { name: "输入列数" }).click();
  await page.getByRole("option", { name: "1", exact: true }).click();
  assert(await fill.isDisabled());
  assert.equal(await inputs.inputValue(), "A");
  await page.getByRole("combobox", { name: "输入列数" }).click();
  await page.getByRole("option", { name: "2", exact: true }).click();
  await fill.click();
  assert.equal(await bits(), "00101001");
  assert.equal(await focus(), "S 在 00 时为 0");
  await key("Control+z");
  assert.equal(await inputs.inputValue(), "");
  assert.equal(await outputs.inputValue(), "");
  await key("Control+y");
  assert.equal(await bits(), "00101001");
  assert.equal(await focus(), "S 在 00 时为 0");
  await button("粘贴整表").click();
  await source.and(page.locator(":focus")).waitFor();
  await paste("D,Y\n0,1\n1,");
  assert(await button("替换真值表").isDisabled());
  await button("取消导入").click();
  assert.equal(await bits(), "00101001");
  await button("粘贴整表").click();
  await paste("0\t1\n1\t0");
  assert.equal(
    await page.getByRole("checkbox", { name: "首行是表头" }).isChecked(),
    false,
  );
  await source.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  assert(await source.isVisible());
  await inputs.fill("使能");
  await outputs.fill("禁用");
  await button("替换真值表").click();
  assert.equal(await bits(), "10");
  await key("Control+z");
  assert.equal(await bits(), "00101001");
  assert.equal(await inputs.inputValue(), "A B");
  assert.equal(await outputs.inputValue(), "S C");
  await key("Control+z");
  assert.equal(await bits(), "");
  assert.equal((await read()).revision, start.revision);
  await page.setViewportSize({ width: 1366, height: 768 });
  console.log(
    "Text import: fix duplicate, split, headerless rename, replace, cancel, undo and redo",
  );
  await inputs.fill("A B");
  await outputs.fill("S C");
  const cell = cells.nth(5);
  await cell.scrollIntoViewIfNeeded();
  const box = (await cell.boundingBox())!;
  await page.mouse.click(box.x + box.width - 5, box.y + box.height / 2);
  assert.equal(await focus(), "C 在 10 时为 1");
  await paste("01?1");
  await button("沿用原表").click();
  assert.equal(await bits(), "xxxxx1xx");
  assert.equal(
    await focus(),
    "C 在 10 时为 1",
    "After rejecting a paste, the next key belongs to the original cell",
  );
  await key("ArrowLeft");
  await key("0");
  assert.equal(await bits(), "xxxx01xx");
  // Spreadsheet row order must not move an output to a different input.
  const csv = "A,B,S,C\r\n1,1,0,1\r\n0,0,0,0\r\n1,0,1,0\r\n0,1,1,0\r\n";
  await paste(csv.replace("1,0,1,0", "1,1,1,0"));
  await button("沿用原表").click();
  assert.equal(await bits(), "xxxx01xx");
  assert.equal(await focus(), "S 在 10 时为 0");
  await paste(csv);
  assert.equal(await bits(), "00101001");
  await key("Control+z");
  assert.equal(await bits(), "xxxx01xx");
  const values = "0\t0\n1\t0\n1\t0\n0\t1";
  await paste(values);
  assert.equal(await bits(), "00101001");
  await paste(values);
  await key("Control+z");
  assert.equal(
    await bits(),
    "xxxx01xx",
    "Pasting identical values must not add a history entry",
  );
  await key("Control+y");
  await key("ArrowRight");
  assert.equal(await focus(), "C 在 10 时为 0");
  await key("Control+Enter");
  await button("返回修改").waitFor();
  await key("Alt+ArrowLeft");
  await cell.waitFor();
  assert.equal(
    await focus(),
    "C 在 10 时为 0",
    "Returning from preview must preserve row and column",
  );
  await key("x");
  assert.equal(await bits(), "00101x01");
  await key("Control+z");
  assert.equal(await bits(), "00101001");
  await page.getByRole("radio", { name: "表达式" }).click();
  const editor = page.locator(".logic-expression .cm-content");
  const text = () => editor.locator(".cm-line").allTextContents();
  await editor.and(page.locator(":focus")).waitFor();
  await paste("Y = A & B");
  await key("ArrowLeft");
  await paste("A".repeat(8193));
  await button("沿用原式").click();
  assert(await editor.evaluate((el) => el === document.activeElement));
  await page.keyboard.type("q");
  assert.deepEqual(await text(), ["Y = A & qB"]);
  await key("Control+z");
  assert.deepEqual(await text(), ["Y = A & B"]);
  await key("Control+Enter");
  await button("返回修改").click();
  await editor.and(page.locator(":focus")).waitFor();
  await page.keyboard.type("r");
  assert.deepEqual(await text(), ["Y = A & rB"]);
  await key("Control+z");
  assert.deepEqual(await text(), ["Y = A & B"]);
  console.log(
    "Oversized paste, preview and undo preserve the expression selection",
  );

  await page.getByRole("radio", { name: "真值表" }).click();
  assert.equal(await bits(), "00101001");
  await page.setViewportSize({ width: 760, height: 540 });
  await inputs.fill("A B D E F");
  await outputs.fill("S S");
  await key("Control+Enter");
  assert.equal(await focus(), "输出名称");
  await outputs.fill("S C");
  await key("Control+Enter");
  assert.equal(await focus(), "S 在 00000 时为 x");
  await paste("01".repeat(16));
  await key("Control+End");
  assert.equal(await focus(), "C 在 11111 时为 x");
  await paste("0011".repeat(8));
  await key("Control+Enter");
  await button("返回修改").waitFor();
  await key("Alt+ArrowLeft");
  await page.locator("td.logic-output button:focus").waitFor();
  assert.equal(await focus(), "C 在 11111 时为 1");
  await visibleCell(page);
  await key("PageUp");
  assert.equal(await focus(), "C 在 01111 时为 1");
  await visibleCell(page);
  await key("Control+Home");
  assert.equal(await focus(), "S 在 00000 时为 0");
  await visibleCell(page);
  await button("下一页真值").click();
  assert.equal(
    await focus(),
    "S 在 10000 时为 0",
    "The visible page cursor must receive the next arrow key",
  );
  await key("ArrowRight");
  await key("x");
  assert.equal(await focus(), "C 在 10000 时为 x");
  await button("将 x 全填 0").click();
  assert.equal(await focus(), "C 在 10000 时为 0");
  await button("撤销表格修改").click();
  assert.equal(await focus(), "C 在 10000 时为 x");
  await button("重做表格修改").click();
  assert.equal(await focus(), "C 在 10000 时为 0");
  await button("上一页真值").focus();
  await key("Enter");
  assert.equal(await focus(), "C 在 00000 时为 0");
  await inputs.fill("A B C D E F G H I J");
  const name = "Very" + "Long".repeat(48);
  await outputs.fill("S " + name);
  await key("Control+Enter");
  await key("Control+End");
  await key("1");
  assert.equal(await focus(), name + " 在 1111111111 时为 1");
  await visibleCell(page);
  const previous = button("上一页真值");
  await previous.focus();
  await key("Enter");
  assert.equal(await focus(), "上一页真值");
  await key("Enter");
  assert.equal(await focus(), "上一页真值");
  await key("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal((await read()).revision, start.revision);
  await page.setViewportSize({ width: 1366, height: 768 });
  console.log(
    "Table paste, rejection, duplicate, preview return and undo stay local to the chosen cell",
  );
}

async function visibleCell(page: Page) {
  const visible = await page.evaluate(() => {
    const el = document.activeElement!;
    const { left, top, right, bottom } = el.getBoundingClientRect();
    return [top + 3, bottom - 3].every((y) =>
      [left + 3, right - 3].every((x) =>
        el.contains(document.elementFromPoint(x, y)),
      ),
    );
  });
  assert(
    visible,
    "Focused bit is hidden under a header or outside the viewport",
  );
}
