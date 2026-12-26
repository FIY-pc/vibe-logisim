import { invoke } from "@tauri-apps/api/core";
import { desktop } from "../shared/transport";
import type { CanvasReference } from "./canvasReference";

const maxImage = 4 * 1024 * 1024;

function encode(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function quotation(label: string, id: string | null) {
  // User labels are data. Don't create extra lines, markup or apparent IDs.
  const title = label
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/VL#/gi, "VL＃")
    .replace(/[〔〕]/g, "")
    .trim();
  return "〔" + (title || "电路选区") + (id ? " · VL#" + id : "") + "〕";
}

// Some embedded webviews have no async clipboard or deny writes after a
// menu command. Handle just this synthetic copy, without touching focus.
function legacyCopy(text: string) {
  let handled = false;
  const write = (event: ClipboardEvent) => {
    event.stopImmediatePropagation();
    event.preventDefault();
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    handled = true;
  };
  document.addEventListener("copy", write, true);
  try {
    return document.execCommand?.("copy") && handled;
  } finally {
    document.removeEventListener("copy", write, true);
  }
}

let lastCopy = 0;

type ChangeReference = {
  kind: "change";
  id: string;
  revision: string;
  entry: string;
  label: string;
};

// Both copy and explicit chat attachments identify the same frozen selection.
// Only the copy command is allowed to write to the system clipboard.
export async function registerReference(
  data: CanvasReference | ChangeReference,
  image: Promise<Blob | null> | null,
  onError: (error: unknown) => void,
  target: "clipboard" | "codex",
) {
  const capture = image?.catch(() => null);
  const id = desktop()
    ? await invoke<string | null>(
        "copy_reference",
        target === "codex" ? { data, codexOnly: true } : { data },
      ).catch((e) => {
        onError(e);
        return null;
      })
    : null;
  // Keep the image on the local reference. Chat composers can turn
  // clipboard HTML images into a literal "image" before the actual text.
  if (!id) return null;
  const blob = await capture;
  const png =
    blob && blob.size <= maxImage
      ? await encode(blob).catch(() => undefined)
      : undefined;
  if (png)
    await invoke("copy_reference_image", { id, png }).catch((e) => {
      onError(e);
    });
  return id;
}

export function publishReference(
  data: CanvasReference | ChangeReference,
  image: Promise<Blob | null> | null,
  onError: (error: unknown) => void,
): void {
  const serial = ++lastCopy;
  const content = (async () => {
    const id = await registerReference(
      data,
      image,
      (e) => {
        if (serial === lastCopy) onError(e);
      },
      "clipboard",
    );
    return quotation(data.label, id);
  })();
  const publish = async () => {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      // Start the write on the actual keypress. Rendering the image and
      // registering the reference may finish after the window loses focus.
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": content.then(
              (text) => new Blob([text], { type: "text/plain" }),
            ),
          }),
        ]);
        return;
      } catch {
        /* ClipboardItem promises unsupported in some webviews. */
      }
    }
    const excerpt = await content;
    if (serial !== lastCopy || legacyCopy(excerpt)) return;
    if (navigator.clipboard?.writeText)
      return navigator.clipboard.writeText(excerpt);
    if (desktop()) throw new Error("无法写入系统剪贴板。");
  };
  void publish().catch((e) => {
    if (serial === lastCopy) onError(e);
  });
}
