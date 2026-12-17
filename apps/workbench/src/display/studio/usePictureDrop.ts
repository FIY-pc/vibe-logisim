import { useEffect, useEffectEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { desktop } from "../../shared/transport";
import { nativeDropPoint } from "../../workspace/useFileDragHover";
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
  const addPicture = useEffectEvent(add);
  useEffect(() => {
    const zone = paper.current;
    if (!zone) return;
    function receive(files: (File | string)[], at: Point) {
      if (files.length !== 1) return report("请一次拖入一张图片");
      // A file drop, unlike pressing the toolbar button, need not blur an
      // active edit. Capture its committed definition before adding a layer.
      const editor = zone?.closest(".display-editor");
      const field = editor?.querySelector<HTMLElement>(".ds-properties :focus");
      if (field) flushSync(() => field.blur());
      const invalid = editor?.querySelector<HTMLElement>(
        '.ds-properties [aria-invalid="true"]',
      );
      if (invalid) {
        invalid.focus();
        return;
      }
      addPicture(files[0], at);
    }
    const clear = () => {
      delete zone.dataset.drop;
    };
    const hit = (x: number, y: number, drop: boolean) => {
      const at = zone.contains(document.elementFromPoint(x, y))
        ? paperPoint(zone, x, y)
        : undefined;
      if (!at || drop) clear();
      else if (!zone.dataset.drop) zone.dataset.drop = "true";
      return at;
    };

    if (desktop()) {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void import("@tauri-apps/api/webview")
        .then(async ({ getCurrentWebview }) => {
          const off = await getCurrentWebview().onDragDropEvent(
            ({ payload }) => {
              if (disposed) return;
              if (payload.type === "leave") return clear();
              const { x, y } = nativeDropPoint(payload.position);
              const at = hit(x, y, payload.type === "drop");
              if (at && payload.type === "drop") receive(payload.paths, at);
            },
          );
          if (disposed) off();
          else unlisten = off;
        })
        .catch(() => {
          if (!disposed) report("无法接收拖入的文件，请用图片按钮添加");
        });
      return () => {
        disposed = true;
        unlisten?.();
        clear();
      };
    }

    function drag(event: DragEvent) {
      const data = event.dataTransfer;
      if (!data?.types.includes("Files")) return;
      // A miss must never navigate the browser away from the open circuit.
      event.preventDefault();
      const drop = event.type === "drop";
      const at = hit(event.clientX, event.clientY, drop);
      if (!at) return;
      if (drop) receive(Array.from(data.files), at);
      else data.dropEffect = "copy";
    }
    const leave = (event: DragEvent) => {
      const next = event.relatedTarget;
      if (!(next instanceof Node && zone.contains(next))) clear();
    };
    window.addEventListener("dragover", drag);
    window.addEventListener("drop", drag);
    window.addEventListener("dragleave", leave);
    return () => {
      window.removeEventListener("dragover", drag);
      window.removeEventListener("drop", drag);
      window.removeEventListener("dragleave", leave);
      clear();
    };
  }, [paper, report]);
}
