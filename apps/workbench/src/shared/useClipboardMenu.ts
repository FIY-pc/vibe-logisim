import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { desktop } from "./transport";
import { isMac } from "./shortcuts";

type ClipboardAction = "cut" | "copy" | "paste";
interface Owner {
  ownsFocus: () => boolean;
  run: (action: ClipboardAction) => void;
  onError: (error: unknown) => void;
}

// One Edit menu per window. Switching directly between the tree and the
// canvas must not let the old owner's blur restore the text editing menu.
const owners = new Set<{ current: Owner }>();
const focusedOwner = () => {
  for (const owner of owners)
    if (owner.current.ownsFocus()) return owner.current;
};
function connect(onError: Owner["onError"]) {
  let stopped = false;
  let focused = false;
  const sync = () => {
    const next = !stopped && Boolean(focusedOwner());
    if (next === focused) return;
    focused = next;
    void invoke("file_clipboard_focus", { focused }).catch(onError);
  };
  const unlisten = listen<ClipboardAction>("file-clipboard", ({ payload }) => {
    if (!stopped) focusedOwner()?.run(payload);
  });
  void unlisten.then(sync).catch(onError);
  document.addEventListener("focusin", sync);
  const blur = () => queueMicrotask(sync);
  document.addEventListener("focusout", blur);
  return {
    sync,
    stop() {
      stopped = true;
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", blur);
      sync();
      void unlisten.then((off) => off()).catch(() => {});
    },
  };
}

let menu: ReturnType<typeof connect> | undefined;
/** macOS menu accelerators can consume Cmd+X/C/V before DOM keydown. */
export function useClipboardMenu(
  ownsFocus: Owner["ownsFocus"],
  run: Owner["run"],
  onError: Owner["onError"],
) {
  const latest = useRef({ ownsFocus, run, onError });
  latest.current = { ownsFocus, run, onError };
  useEffect(() => {
    if (!desktop() || !isMac()) return;
    owners.add(latest);
    menu ??= connect(onError);
    menu.sync();
    return () => {
      owners.delete(latest);
      if (owners.size) menu?.sync();
      else {
        menu?.stop();
        menu = undefined;
      }
    };
  }, []);
}
