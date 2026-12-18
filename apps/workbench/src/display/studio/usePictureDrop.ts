import { useEffectEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useImageDrop } from "../../shared/useImageDrop";
import { paperPoint } from "./PlacementTools";

type Point = { x: number; y: number };

export async function readDroppedPicture(path: string) {
  const data = await invoke<ArrayBuffer>("read_display_drop", { path });
  const name = path.split(/[\\/]/).pop()!;
  const type = /\.jpe?g$/i.test(name)
    ? "image/jpeg"
    : /\.webp$/i.test(name)
      ? "image/webp"
      : "image/png";
  return new File([data], name, { type });
}

export function usePictureDrop(
  paper: RefObject<HTMLDivElement | null>,
  add: (file: File | string, at: Point) => void,
  report: (message: string) => void,
) {
  const addCurrent = useEffectEvent(add);
  useImageDrop(
    paper,
    true,
    paperPoint,
    (file, at) => {
      // A file drop, unlike pressing the toolbar button, need not blur an
      // active edit. Capture its committed definition before adding a layer.
      const editor = paper.current?.closest(".display-editor");
      const field = editor?.querySelector<HTMLElement>(".ds-properties :focus");
      if (field) flushSync(() => field.blur());
      const invalid = editor?.querySelector<HTMLElement>(
        '.ds-properties [aria-invalid="true"]',
      );
      if (invalid) {
        invalid.focus();
        return;
      }
      addCurrent(file, at);
    },
    report,
  );
}
