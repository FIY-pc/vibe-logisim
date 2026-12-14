import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { desktop } from "../shared/transport";
import { nativeDropPoint } from "../workspace/useFileDragHover";
import type { LogicFields } from "./logicDraft";
import { readTableFile, type TableSheet } from "./logicTableFile";

type Status = { loading?: boolean; error?: string; sheets?: TableSheet[] };

export function useTableDrop(
  area: RefObject<HTMLTextAreaElement | null>,
  enabled: boolean,
  fields: LogicFields,
  onText: (text: string) => void,
) {
  const [hover, setHover] = useState(false);
  const [status, setStatus] = useState<Status>();
  const current = useRef<AbortController | null>(null);
  const apply = useRef(onText);
  useLayoutEffect(() => {
    apply.current = onText;
  });
  function clear() {
    current.current?.abort();
    current.current = null;
    setStatus(undefined);
  }
  function choose(sheet: TableSheet, sheets: TableSheet[] | undefined) {
    if ("error" in sheet) return setStatus({ error: sheet.error, sheets });
    clear();
    apply.current(sheet.text);
  }
  // Edits, navigation, closing the dialog and a second drop all retire
  // pending reads. A large workbook must never replace more recent work.
  useLayoutEffect(() => {
    clear();
    return () => current.current?.abort();
  }, [fields, enabled]);

  useEffect(() => {
    const control = area.current;
    if (!enabled || !control) return;
    // Include the drop hint and field chrome. Hit-test the visible element
    // so an open menu in front of the editor cannot accept a drop behind it.
    const zone = control.closest(".logic-table-drop") ?? control;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    async function receive(files: (string | File)[]) {
      setHover(false);
      clear();
      if (files.length !== 1)
        return setStatus({ error: "一次只能拖入一个真值表文件。" });
      const request = new AbortController();
      current.current = request;
      setStatus({ loading: true });
      try {
        const sheets = await readTableFile(files[0], request.signal);
        if (request.signal.aborted) return;
        if (sheets.length === 1) choose(sheets[0], undefined);
        else setStatus({ sheets });
      } catch (error) {
        if (!request.signal.aborted)
          setStatus({
            error: error instanceof Error ? error.message : String(error),
          });
      }
    }

    if (desktop()) {
      void import("@tauri-apps/api/webview")
        .then(async ({ getCurrentWebview }) => {
          const off = await getCurrentWebview().onDragDropEvent(
            ({ payload }) => {
              if (disposed) return;
              if (payload.type === "leave") return setHover(false);
              const { x, y } = nativeDropPoint(payload.position);
              const over = zone.contains(document.elementFromPoint(x, y));
              setHover(over && payload.type !== "drop");
              if (over && payload.type === "drop") void receive(payload.paths);
            },
          );
          if (disposed) off();
          else unlisten = off;
        })
        .catch(() => {
          if (!disposed)
            setStatus({ error: "无法接收文件，请粘贴真值表文本。" });
        });
    } else {
      // Prevent the browser from opening a file dropped outside the field.
      function drag(event: DragEvent) {
        const data = event.dataTransfer;
        if (!data?.types.includes("Files")) return;
        event.preventDefault();
        const over =
          event.target instanceof Node && zone.contains(event.target);
        if (event.type === "drop") {
          setHover(false);
          if (over) void receive(Array.from(data.files));
        } else {
          data.dropEffect = over ? "copy" : "none";
          setHover(over && event.type !== "dragleave");
        }
      }
      const events = ["dragover", "dragleave", "drop"] as const;
      for (const event of events) window.addEventListener(event, drag);
      unlisten = () => {
        for (const event of events) window.removeEventListener(event, drag);
      };
    }
    return () => {
      disposed = true;
      unlisten?.();
      setHover(false);
    };
  }, [enabled, area]);
  return {
    hover,
    status,
    clear,
    choose: (sheet: TableSheet) => choose(sheet, status?.sheets),
  };
}
