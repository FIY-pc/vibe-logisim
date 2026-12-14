import assert from "node:assert/strict";
import { act } from "react";
import { pastedColumns } from "../../../apps/workbench/src/editor/logicTableDraft";

/** Start on the editable columns 合=0001 and Y=1110. Leave both untouched. */
export async function verifyEditableTable(
  click: (scope: string, name: string) => Promise<void>,
  preview: () => Promise<void>,
) {
  const field = (label: string) =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="' + label + '"]',
    )!;
  const type = async (label: string, value: string) => {
    const el = field(label);
    await act(async () => {
      el.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const key = (key: string, ctrlKey = false) =>
    act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          ctrlKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  const focus = () => document.activeElement?.getAttribute("aria-label");
  const cell = (name: string) =>
    document.querySelector('td button[aria-label="' + name + '"]');
  await type("输出名称", "合，合");
  assert(!document.querySelector("td.logic-output button"));
  assert(!document.querySelector(".logic-table-toolbar"));
  await preview();
  const names = field("输出名称");
  assert.equal(document.activeElement, names);
  assert.deepEqual([names.selectionStart, names.selectionEnd], [2, 3]);
  await type("输出名称", "合 A");
  assert.equal(names.getAttribute("aria-invalid"), "true");
  await type("输出名称", "合 Y");
  assert(cell("合 在 00 时为 0"));
  assert(cell("Y 在 00 时为 1"));
  await type("输入顺序", "A B B");
  await preview();
  assert.deepEqual(
    [field("输入顺序").selectionStart, field("输入顺序").selectionEnd],
    [4, 5],
  );
  await type("输入顺序", "A B C D E F G H I J");
  await preview();
  assert.equal(focus(), "合 在 0000000000 时为 x");
  await key("1");
  await preview();
  assert.equal(focus(), "Y 在 0000000000 时为 x");
  await key("End", true);
  assert.equal(focus(), "Y 在 1111111111 时为 x");
  await key("0");
  await key("PageUp");
  assert.equal(focus(), "Y 在 1111101111 时为 x");
  await key("Home");
  await key("ArrowDown");
  assert.equal(focus(), "合 在 1111110000 时为 x");
  await key("Home", true);
  assert.equal(focus(), "合 在 0000000000 时为 1");
  await type("输入顺序", "A B");
  // Clicking a non-current cell must work even if the host leaves focus
  // on the previous control instead of focusing the clicked button.
  await click(".logic-panel", "Y 在 10 时为 1");
  assert.equal(focus(), "Y 在 10 时为 0");
  await key("ArrowLeft");
  await key("ArrowUp");
  assert.equal(focus(), "合 在 01 时为 0");
  await key("x");
  assert.equal(focus(), "合 在 01 时为 x");
  assert(cell("Y 在 10 时为 0"));
  await key("z", true);
  await key("z", true);
  assert.equal(focus(), "合 在 01 时为 0");
  assert(cell("Y 在 10 时为 1"));
  await click(".logic-panel", "选择 合 列");
  assert.equal(focus(), "合 在 00 时为 0");
  await key("ArrowRight");
  await key("ArrowDown");
  assert.equal(focus(), "Y 在 01 时为 1");
  await key("0");
  assert(cell("Y 在 01 时为 0"));
  await key("z", true);
  assert(cell("Y 在 01 时为 1"));
  assert.equal(
    document.querySelectorAll('td.logic-output button[tabindex="0"]').length,
    1,
  );
  await click(".logic-panel", "选择 合 列");
  const paste = (text: string) =>
    act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { getData: () => text },
      });
      document.activeElement!.dispatchEvent(event);
    });
  const invalid = "0\t1\n0\t1\n0\t1\n1\t2";
  assert.throws(
    () => pastedColumns(invalid, ["A", "B"], ["合", "Y"], 0),
    /第 4 行「Y」，输入 11/,
  );
  assert.throws(
    () => pastedColumns("01?1", ["A", "B"], ["合"], 0),
    /第 3 行「合」，输入 10/,
  );
  await paste(invalid);
  await preview();
  assert.match(
    document.querySelector(".logic-dialog")!.textContent!,
    /未粘贴，原表未变。第 4 行「Y」/,
  );
  assert(cell("Y 在 11 时为 0"));
  await paste("0\t1\n0\t1\n0\t1\n1\t0");
  assert(!document.querySelector(".logic-dialog [role=alert]"));
  assert(cell("合 在 11 时为 1"));
  console.log(
    "PASS: duplicate table headers interrupt edits, keyboard crosses 1024 rows, invalid pastes retain both columns",
  );
}
