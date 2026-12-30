import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import type { Page, Request } from "playwright";

const picture = JSON.stringify({
  version: 1,
  label: "D",
  size: 40,
  image:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  x: { offset: 24, step: 18 },
  y: { offset: 90, step: 9 },
}).replaceAll('"', "&quot;");

const meter = `<project source="2.7.1" version="1.0">
<lib desc="#Wiring" name="0"/><lib desc="#I/O" name="5"/><main name="main"/><circuit name="main">
<comp lib="0" name="Pin" loc="(100,100)"><a name="tristate" val="false"/><a name="label" val="K"/></comp>
<wire from="(100,100)" to="(300,100)"/>
<comp lib="0" name="Probe" loc="(300,100)"><a name="label" val="Q"/><a name="facing" val="west"/></comp>
<wire from="(200,100)" to="(200,180)"/><wire from="(200,180)" to="(300,180)"/>
<comp lib="5" name="DotMatrix" loc="(300,180)">
<a name="inputtype" val="row"/><a name="matrixrows" val="2"/><a name="matrixcols" val="1"/>
<a name="vibePicture" val="${picture}"/></comp>
</circuit></project>`;

export async function writeMeter(path: string) {
  await writeFile(path, meter);
  await writeFile(
    path + ".view.json",
    JSON.stringify({
      version: 1,
      revision: createHash("sha256").update(meter).digest("hex"),
      views: {
        main: {
          items: ["c100_100", "c300_100"],
          layout: { positions: { c300_100: { x: 4, y: 245 } } },
        },
      },
    }),
  );
}

export async function verifyArtwork(page: Page, path: string) {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const number = (text: string) =>
    page.locator('output[aria-label="Q"]').filter({ hasText: text }).waitFor();
  const runs = new Set<string>();
  function track(request: Request) {
    if (!request.url().endsWith("/api/command") || request.method() !== "POST")
      return;
    const data = request.postDataJSON();
    if (data.op === "simulationCommand") runs.add(data.runId);
  }
  const warning = page
    .getByRole("status")
    .filter({ hasText: /旧版图片显示器.*普通点阵/ });
  await warning.waitFor();
  assert.equal(await readFile(path, "utf8"), meter);
  await warning.getByRole("button", { name: "知道了" }).click();
  await button("选择").click();
  const [left, top] = await page.locator(".canvas > svg").evaluate((svg) => {
    const p = new DOMPoint(305, 185).matrixTransform(
      (svg as SVGGraphicsElement).getScreenCTM()!,
    );
    return [p.x, p.y];
  });
  await page.mouse.click(left, top);
  await page
    .locator(".inspector .panel-heading")
    .filter({ hasText: "LED 点阵" })
    .waitFor();
  assert.equal(await page.locator("[data-picture-device]").count(), 0);
  assert.equal(await button("选择图片").count(), 0);
  await page.keyboard.press("Escape");
  page.on("request", track);
  await button("旧版作品").click();
  await number("0");
  await button("K").click();
  await number("1");
  await button("编辑排版").click();
  await button("隐藏 Q").click();
  await button("显示 Q").waitFor();
  await button("撤销排版").click();
  await button("完成").click();
  await button("移动 Q").press("ArrowRight");
  await button("撤销排版").click();
  await button("重做排版").click();
  await button("自动排列").click();
  await button("撤销排版").click();
  await number("1");
  // Export the current layout before saving it, without changing either source.
  const sidecar = path + ".view.json";
  const before = await readFile(sidecar, "utf8");
  await button("文件").click();
  const request = page.waitForRequest(
    (r) =>
      r.url().endsWith("/api/command") &&
      r.postDataJSON().op === "projectExport",
  );
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "导出工程…" }).click();
  const dialog = page.getByRole("dialog", { name: "导出工程" });
  await dialog.getByRole("button", { name: "导出", exact: true }).click();
  const exported = (await request).postDataJSON();
  assert.equal(exported.include_logisim, false);
  assert.equal(exported.native_display, undefined);
  const file = await download;
  assert.equal(file.suggestedFilename(), "meter.zip");
  const zip = unzipSync(await readFile(await file.path()));
  const guide = new TextDecoder().decode(zip["README.txt"]);
  const entry = "project/meter.circ";
  assert(zip[entry] && guide.includes(entry));
  const xml = new TextDecoder().decode(zip[entry]);
  assert(
    xml.includes("vibePicture") && xml.includes("iVBORw0KGgoAAAANSUhEUgAAAAE"),
  );
  assert(!Object.keys(zip).some((p) => p.endsWith("vibe-display.jar")));
  assert.match(guide, /作品设置/);
  assert.doesNotMatch(guide, /外部 JAR/);
  assert.equal(await readFile(sidecar, "utf8"), before);
  assert.equal(await readFile(path, "utf8"), meter);
  await button("保存作品").click();
  await button("已保存").waitFor();
  const saved = JSON.parse(await readFile(sidecar, "utf8"));
  assert.equal(
    saved.revision,
    createHash("sha256").update(meter).digest("hex"),
  );
  assert.deepEqual(JSON.parse(exported.artwork).views, saved.views);
  const layout = saved.views.main.layout;
  assert.equal(layout.positions.c300_100.x, 7);
  assert.equal(layout.picture, undefined);
  assert(!JSON.stringify(saved).includes("data:image"));
  assert.equal(await readFile(path, "utf8"), meter);
  assert.equal(runs.size, 1);
  await button("K").click();
  await number("0");
  await writeFile(sidecar, "externally edited");
  await button("移动 Q").press("ArrowDown");
  await button("保存作品").click();
  await page
    .getByRole("alert")
    .filter({ hasText: /未覆盖作品/ })
    .waitFor();
  assert.equal(await readFile(sidecar, "utf8"), "externally edited");
  assert.equal(await readFile(path, "utf8"), meter);
  page.off("request", track);
  console.log(
    "Old pictures open as ordinary dot matrices. Pins and probes share one run, and stale view writes are rejected",
  );
}
