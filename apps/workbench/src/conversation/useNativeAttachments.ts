import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { desktop } from "../shared/transport";
import { nativeDropPoint } from "../workspace/useFileDragHover";
import { binaryFile } from "../workspace/materialPreview";

// A local path must come from a native selection. A browser File only
// carries a name, which might identify an unrelated file in the project.
async function nativeAttachment(path: string) {
  if (binaryFile(path)) return invoke<string>("chat_file_path", { path });
  if (/\.(png|jpe?g|webp)$/i.test(path)) {
    const image = await invoke<{ name: string; mime: string; data: string }>(
      "read_chat_image",
      { path },
    );
    const bytes = Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0));
    return new File([bytes], image.name, { type: image.mime });
  }
  const bytes = await invoke<ArrayBuffer>("read_chat_material", { path });
  return new File([bytes], path.split(/[\\/]/).at(-1) || "附件");
}

/** The picker and native drops share one path policy and draft lifetime. */
export function useNativeAttachments(
  ready: boolean,
  add: (file: File | string) => void | Promise<void>,
  onError: (error: unknown) => void,
  scope: string,
) {
  const [hovering, setHovering] = useState(false);
  const latest = useRef({ add, onError });
  latest.current = { add, onError };
  const pick = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!ready || !desktop()) return;
    let disposed = false;
    const fail = (error: unknown) => {
      if (!disposed) latest.current.onError(error);
    };
    const attach = (paths: string[]) => {
      if (disposed) return;
      for (const path of paths) {
        void nativeAttachment(path)
          .then((file) => {
            if (!disposed) return latest.current.add(file);
          })
          .catch(fail);
      }
    };
    pick.current = () => {
      void invoke<string[]>("pick_chat_files").then(attach).catch(fail);
    };
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/webview")
      .then(async ({ getCurrentWebview }) => {
        const off = await getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (disposed) return;
          if (payload.type === "leave") {
            setHovering(false);
            return;
          }
          const { x, y } = nativeDropPoint(payload.position);
          const target = document
            .elementFromPoint(x, y)
            ?.closest("[data-image-drop]");
          setHovering(Boolean(target) && payload.type !== "drop");
          if (!target || payload.type !== "drop") return;
          attach(payload.paths);
        });
        if (disposed) off();
        else unlisten = off;
      })
      .catch(fail);
    return () => {
      disposed = true;
      pick.current = null;
      unlisten?.();
      setHovering(false);
    };
  }, [ready, scope]);
  return { hovering, choose: () => pick.current?.() };
}
