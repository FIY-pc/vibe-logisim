import { paintFrame, type Frame, type Live } from "./paint";

/** The whole frozen picture, with no cursor or proposed edits. The displayed
 * canvas may still be waiting for a refresh or already show a later tick. */
export function observationPicture(
  parent: HTMLElement,
  viewport: Pick<
    Frame,
    "view" | "scene" | "width" | "height" | "accelerateCanvas"
  >,
  live: Live,
): string {
  const canvas = document.createElement("canvas");
  // Text metrics on a detached canvas can differ from the editor's even
  // with the same CSS font. Inherit the same language, scale and styles.
  if (!parent.isConnected) throw new Error("画布已关闭，请重新留存。");
  canvas.style.visibility = "hidden";
  parent.append(canvas);
  try {
    if (!canvas.getContext("2d")) throw new Error("无法绘制仿真画面。");
    paintFrame(
      canvas,
      {
        ...viewport,
        live,
        hidden: new Set(),
        added: [],
        ghosts: [],
        moved: null,
      },
      window.devicePixelRatio || 1,
    );
    // Use the same source-over composition as the displayed picture over
    // white. A destination-over fill rounds translucent edges differently.
    const copy = document.createElement("canvas");
    copy.width = canvas.width;
    copy.height = canvas.height;
    const ctx = copy.getContext("2d");
    if (!ctx) throw new Error("无法绘制仿真画面。");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, copy.width, copy.height);
    ctx.drawImage(canvas, 0, 0);
    return copy.toDataURL("image/png");
  } finally {
    canvas.remove();
  }
}
