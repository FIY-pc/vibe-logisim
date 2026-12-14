import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { DocumentView } from "../../../apps/workbench/src/generated/DocumentView.ts";
export type EditorControls = ReturnType<typeof editorControls>;
export function editorControls(page: Page, read: () => Promise<DocumentView>) {
  const key = (name: string) => page.keyboard.press(name);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  // Chromium's composition API creates a live preedit. Dispatch the two
  // keyboard event shapes sent by webviews while the IME owns the key.
  async function composingKey(key: string, legacy = false) {
    await page.evaluate(
      ({ key, legacy }) => {
        const event = new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key,
          isComposing: !legacy,
          keyCode: legacy ? 229 : 0,
        });
        if (!event.isComposing && event.keyCode !== 229)
          throw new Error("Missing composition flag");
        document.activeElement!.dispatchEvent(event);
      },
      { key, legacy },
    );
  }
  const revision = async () => (await read()).revision;
  const commit = async (
    action: () => Promise<void>,
    op: "edit" | "undo" | "redo" = "edit",
  ) => {
    const before = await revision();
    const changed = page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/command") &&
        res.request().postDataJSON().op === op,
    );
    const [result] = await Promise.all([changed, action()]);
    assert(result.ok(), await result.text());
    const historyButton = op === "undo" ? "重做" : "撤销";
    await page
      .locator(`.editor-toolbar [aria-label="${historyButton}"]:enabled`)
      .waitFor();
    const doc = await read();
    assert.notEqual(doc.revision, before);
    return doc.circuits[0];
  };
  const surface = page.locator(".canvas > svg");
  const pointOnCanvas = async (location: { x: number; y: number }) =>
    await surface.evaluate((svg, point) => {
      const p = new DOMPoint(point.x, point.y).matrixTransform(
        (svg as SVGGraphicsElement).getScreenCTM()!,
      );
      return [p.x, p.y];
    }, location);
  return {
    page,
    read,
    key,
    button,
    revision,
    commit,
    pointOnCanvas,
    composingKey,
  };
}
