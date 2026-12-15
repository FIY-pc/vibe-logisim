import assert from "node:assert/strict";
import type { Locator, Page, Request } from "playwright";
import type { DocumentView } from "../../../apps/workbench/src/generated/DocumentView.ts";
import { editorControls } from "./controls.mts";

export const exampleSheets =
  '<project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/><main name="main"/><circuit name="main"/><circuit name="Counter"/><circuit name="Wrapper"><comp name="Counter" loc="(300,100)"/></circuit></project>';

/** Exercise real mouse focus, camera scopes and the single host history. */
export async function verifyCircuitPages(
  page: Page,
  read: () => Promise<DocumentView>,
) {
  const { key, button, commit } = editorControls(page, read);
  const canvas = (name: string) =>
    page.locator(`.canvas[data-circuit="${name}"]`);
  const active = (name: string) =>
    page
      .locator(`.canvas[data-circuit="${name}"]:not([data-background])`)
      .waitFor();
  const box = async (name: string) => {
    await page.waitForFunction((n) => {
      const svg = document.querySelector<SVGSVGElement>(
        `.canvas[data-circuit="${n}"] > svg`,
      );
      return (
        svg && svg.viewBox.baseVal.width > 0 && svg.viewBox.baseVal.height > 0
      );
    }, name);
    return canvas(name).locator(":scope > svg").getAttribute("viewBox");
  };
  const row = (name: string) => page.locator(`[data-circuit-name="${name}"]`);
  const tabs = page.locator('.circuit-tab [role="tab"]');
  const counter = tabs.filter({ hasText: "Counter" });
  const main = tabs.filter({ hasText: "main" });
  const preview = page.locator(".circuit-drop-region");
  const hint = page.locator(".circuit-drag-label strong");
  const dragOver = async (source: Locator, target: Locator, x = 0.5) => {
    await source.hover();
    const area = (await target.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * x, area.y + area.height / 2, {
      steps: 10,
    });
  };
  const single = async (name: string) => {
    await active(name);
    assert.deepEqual(await tabs.allTextContents(), [name]);
  };

  const original = await read();
  await single("main");
  await row("Counter").click();
  await single("Counter");
  await row("main").click();
  await single("main");

  // Neither crossing the drag threshold nor cancelling over a valid target
  // should trigger a click on the source row.
  await dragOver(row("Counter"), canvas("main"));
  await single("main");
  await preview.waitFor();
  assert.equal(await hint.textContent(), "新建标签页");
  assert.deepEqual(
    await preview.boundingBox(),
    await canvas("main").boundingBox(),
  );
  await key("Escape");
  await page.locator(".circuit-drag").waitFor({ state: "hidden" });
  await page.mouse.up();
  await single("main");
  await dragOver(row("Counter"), page.locator(".editor-toolbar"));
  await page.locator(".circuit-drag").waitFor();
  assert.equal(await preview.count(), 0);
  await page.mouse.up();
  await single("main");

  const search = page.getByRole("textbox", { name: "查找电路" });
  await search.fill("Coun");
  await dragOver(row("Counter"), canvas("main"));
  await preview.waitFor();
  await key("x");
  await row("Counter").waitFor({ state: "hidden" });
  await page.mouse.up();
  await page.locator(".circuit-drag").waitFor({ state: "hidden" });
  await single("main");
  await search.fill("");
  await dragOver(row("Counter"), canvas("main"));
  await page.mouse.up();
  await active("Counter");
  assert.deepEqual(await tabs.allTextContents(), ["main", "Counter"]);
  assert.equal(await page.locator(".canvas").count(), 1);
  await dragOver(main, page.locator(".circuit-tabs"), 0.95);
  await active("Counter");
  await preview.waitFor();
  await page.mouse.up();
  await active("main");
  assert.deepEqual(await tabs.allTextContents(), ["Counter", "main"]);
  await main.click();
  await key("ArrowLeft");
  await active("Counter");
  await button("并排显示").click();
  await canvas("main").waitFor();
  await active("Counter");
  const left = await box("main");
  const right = await box("Counter");
  await canvas("Counter").hover();
  await page.mouse.wheel(0, 250);
  await page.waitForFunction(
    (before) =>
      document
        .querySelector('.canvas[data-circuit="Counter"] > svg')
        ?.getAttribute("viewBox") !== before,
    right,
  );
  const scrolled = await box("Counter");
  assert.equal(await box("main"), left);
  await canvas("main").click();
  await active("main");
  await page.locator('.circuit-pane[data-active="true"] .circuit-zoom').click();
  await page.getByRole("menuitem", { name: /^适合窗口/ }).click();
  assert.equal(await box("Counter"), scrolled);
  const fitted = await box("main");
  await page
    .locator('.circuit-pane[data-active="false"] .circuit-zoom')
    .click();
  await page.getByRole("menuitem", { name: "放大", exact: true }).click();
  await active("main");
  const zoomed = await box("Counter");
  assert.notEqual(zoomed, scrolled);
  assert.equal(await box("main"), fitted);
  await button("交换左右电路").click();
  await active("main");
  await page
    .locator('.circuit-pane[data-side="left"] .canvas[data-circuit="Counter"]')
    .waitFor();
  await button("合并标签页").click();
  await counter.click();
  await active("Counter");
  await main.click();
  await active("main");
  await dragOver(counter, canvas("main"), 0.9);
  await active("main");
  await preview.waitFor();
  assert.equal(await hint.textContent(), "在右侧打开");
  const bounds = (await canvas("main").boundingBox())!;
  assert.deepEqual(await preview.boundingBox(), {
    ...bounds,
    x: bounds.x + bounds.width / 2,
    width: bounds.width / 2,
  });
  await page.mouse.up();
  await active("Counter");
  await page
    .locator('.circuit-pane[data-side="right"] .canvas[data-circuit="Counter"]')
    .waitFor();
  await canvas("main").waitFor();
  assert.equal(await box("Counter"), zoomed);
  assert.equal((await read()).revision, original.revision);
  await button("放置输入引脚").click();
  await commit(() => canvas("Counter").click());
  const edited = await read();
  assert.equal(edited.circuits[0].components.length, 0);
  assert.equal(edited.circuits[1].components.length, 1);
  await key("Escape");
  await canvas("main").click();
  await active("main");
  await commit(() => key("Control+z"), "undo");
  assert.equal((await read()).revision, original.revision);
  await commit(() => key("Control+y"), "redo");
  assert.equal((await read()).revision, edited.revision);
  await button("关闭标签页 Counter").click();
  await single("main");
  assert.equal(await page.locator(".canvas").count(), 1);
  assert.equal((await read()).revision, edited.revision);

  // The left edge creates a pane. Moving its only tab onto the other canvas
  // must bring the tabs back together without losing either circuit.
  await dragOver(row("Counter"), canvas("main"), 0.1);
  await page.mouse.up();
  await active("Counter");
  await canvas("main").waitFor();
  assert(
    (await canvas("Counter").boundingBox())!.x <
      (await canvas("main").boundingBox())!.x,
  );
  await dragOver(counter, canvas("main"));
  await page.mouse.up();
  await active("Counter");
  assert.equal(await page.locator(".canvas").count(), 1);
  assert.equal(await tabs.count(), 2);
  await button("关闭标签页 Counter").click();
  await single("main");
  assert.equal((await read()).revision, edited.revision);

  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 900, height: 640 });
  await page.locator("#workspace-projects").waitFor({ state: "hidden" });
  await key("Control+b");
  await row("Counter").hover();
  await page.mouse.down();
  await page.mouse.move(800, 330);
  await page.locator(".workspace-shade").waitFor({ state: "hidden" });
  await preview.waitFor();
  await page.mouse.up();
  await active("Counter");
  await canvas("main").waitFor();
  await button("关闭标签页 Counter").click();
  await single("main");
  await page.setViewportSize(wide);
  await row("Counter").hover();
  await button("在右侧打开 Counter").click();
  await active("Counter");
  await canvas("main").waitFor();
  // A palette drag starting while another sheet is focused belongs to
  // the canvas under the release, even after crossing the separator.
  await dragOver(button("放置输出引脚"), canvas("main"));
  await commit(() => page.mouse.up());
  await active("main");
  const changed = await read();
  assert.equal(changed.circuits[0].components.length, 1);
  assert.equal(changed.circuits[0].components[0].attributes.output, "true");
  assert.deepEqual(changed.circuits[1], edited.circuits[1]);
  await commit(() => key("Control+z"), "undo");
  await button("放置输入引脚").click();
  await commit(() => canvas("Counter").click({ position: { x: 80, y: 100 } }));
  await active("Counter");
  assert.equal((await read()).circuits[1].components.length, 2);
  await key("Escape");
  await commit(() => key("Control+z"), "undo");
  await button("电路").click();
  await page.getByRole("menuitem", { name: "重命名…", exact: true }).click();
  const prompt = page.getByRole("dialog", { name: "重命名电路" });
  await prompt.getByRole("textbox").fill("Timer");
  await commit(() => key("Enter"));
  await active("Timer");
  await canvas("main").waitFor();
  await commit(() => key("Control+z"), "undo");
  await active("Counter");
  await canvas("main").waitFor();
  await commit(() => key("Control+y"), "redo");
  await active("Timer");
  await commit(() => key("Control+z"), "undo");
  await active("Counter");
  await key("Control+w");
  await active("main");
  assert.equal((await read()).revision, edited.revision);
  // Returning to an open parent can leave DOM focus on the child tab.
  // A click on that already focused tab still needs to activate the child.
  await row("Wrapper").click();
  await single("Wrapper");
  await dragOver(row("Counter"), canvas("Wrapper"), 0.9);
  await page.mouse.up();
  await active("Counter");
  await button("合并标签页").click();
  await counter.click();
  await key("Alt+ArrowUp");
  await active("Wrapper");
  await counter.click();
  await active("Counter");
  await button("关闭标签页 Counter").click();
  await single("Wrapper");

  // Deleting a tab restores the open main sheet, even when a different
  // definition is listed first in the document.
  await row("Counter").click();
  await single("Counter");
  await button("电路").click();
  await commit(() =>
    page.getByRole("menuitem", { name: "设为主电路" }).click(),
  );
  await dragOver(row("Wrapper"), canvas("Counter"));
  await page.mouse.up();
  await active("Wrapper");
  await button("电路").click();
  await page.getByRole("menuitem", { name: "删除电路…" }).click();
  await commit(() =>
    page.getByRole("alertdialog").getByRole("button", { name: "删除" }).click(),
  );
  await single("Counter");
  await commit(() => key("Control+z"), "undo");
  await commit(() => key("Control+z"), "undo");
  assert.equal((await read()).revision, edited.revision);
  // This child belongs to a second assembly disconnected from main.
  // Starting here and moving either camera must keep a single clock.
  const starts: string[] = [];
  const paths: [string, string[]][] = [];
  const record = (req: Request) => {
    if (!req.url().endsWith("/api/command") || req.method() !== "POST") return;
    const body = req.postDataJSON();
    if (body.op === "simulationStart") starts.push(body.circuit);
    if (body.op === "simulationNavigate" || body.op === "simulationMirror")
      if (body.instancePath)
        paths.push([body.rootCircuit ?? "main", body.instancePath]);
  };
  page.on("request", record);
  try {
    await row("Counter").click();
    await single("Counter");
    await button("启动仿真").click();
    const tick = async (n: number) => {
      await button("时钟一步").click();
      await page
        .locator(".titlebar .clock-ticks")
        .getByText("T" + n, { exact: true })
        .waitFor();
    };
    await tick(1);
    await dragOver(row("main"), canvas("Counter"), 0.9);
    await page.mouse.up();
    await active("main");
    await tick(2);
    await counter.click();
    await tick(3);
    assert.deepEqual(starts, ["main"]);
    assert.deepEqual(paths[0], ["Wrapper", ["c300_100"]]);
    assert(paths.some(([root, path]) => root === "main" && !path.length));
    assert.equal(
      await page.getByRole("toolbar", { name: "仿真控制" }).count(),
      1,
    );
    assert.equal(
      await page.locator(".workbench-tools .simulation-tools").count(),
      0,
    );
    await button("仿真").click();
    await page.getByRole("menuitem", { name: "结束本次仿真" }).click();
    await button("启动仿真").waitFor();
    await button("关闭标签页 main").click();
    assert.equal((await read()).revision, edited.revision);
  } finally {
    page.off("request", record);
  }
  console.log(
    "A child-first start, a detached assembly and switching panes keep one clock",
  );
  console.log(
    "Circuit clicks navigate, drags arrange tabs and panes, and views retain zoom and share undo",
  );
}
