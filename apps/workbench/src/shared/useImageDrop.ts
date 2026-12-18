import { useEffect, useEffectEvent, type RefObject } from "react";
import { desktop } from "./transport";
import { nativeDropPoint } from "../workspace/useFileDragHover";

// Browser drops carry files. The desktop webview supplies paths in native coordinates.
export function useImageDrop<T>(
  surface: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  target: (zone: HTMLDivElement, x: number, y: number) => T | undefined,
  add: (file: File | string, at: T) => void,
  report: (message: string) => void,
  highlight?: (at?: T) => void,
) {
  const find = useEffectEvent(target);
  const addPicture = useEffectEvent(add);
  const show = useEffectEvent((at?: T) => highlight?.(at));
  const fail = useEffectEvent(report);
  useEffect(() => {
    const zone = surface.current;
    if (!enabled || !zone) return;
    function receive(files: (File | string)[], at: T) {
      if (files.length !== 1) return fail("请一次拖入一张图片");
      addPicture(files[0], at);
    }
    const clear = () => {
      delete zone.dataset.drop;
      show();
    };
    const hit = (x: number, y: number, drop: boolean) => {
      const at = zone.contains(document.elementFromPoint(x, y))
        ? find(zone, x, y)
        : undefined;
      if (!at || drop) clear();
      else {
        zone.dataset.drop = "true";
        show(at);
      }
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
          if (!disposed) fail("无法接收拖入的图片");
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
  }, [surface, enabled]);
}
