import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import type { LogicDraft } from "../../../../sdk/typescript/index.ts";

const pageSize = 16;

/** Keep a single tab stop for the editable cells. Arrows and page keys
 * follow the selected column across page changes. */
export function useTableCursor({ inputs, outputs }: LogicDraft) {
  const rows = 2 ** Math.min(inputs.length, 10);
  const count = outputs.length;
  const [cursor, setCursor] = useState({ row: 0, column: 0 });
  const active = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const pending = useRef<"cell" | HTMLButtonElement | null>(null);
  const row = Math.min(rows - 1, cursor.row);
  const column = Math.max(0, Math.min(count - 1, cursor.column));
  const first = row - (row % pageSize);
  const last = Math.min(first + pageSize, rows);

  function go(r: number, c: number) {
    pending.current = "cell";
    setCursor({
      row: Math.max(0, Math.min(rows - 1, r)),
      column: Math.max(0, Math.min(count - 1, c)),
    });
  }
  useLayoutEffect(() => {
    const target = pending.current;
    pending.current = null;
    if (!target) return;
    // Allow another keyboard activation on a repeatable action. Pointer
    // clicks and controls that became disabled return to the shown cell.
    if (target !== "cell" && target.isConnected && !target.disabled) return;
    const element = active.current ?? frame.current;
    element?.focus({ preventScroll: true });
    element?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [cursor]);

  function navigate(event: KeyboardEvent, r: number, c: number) {
    if (event.altKey) return;
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && event.key !== "Home" && event.key !== "End") return;
    switch (event.key) {
      case "ArrowDown":
        go(r + 1, c);
        break;
      case "ArrowUp":
        go(r - 1, c);
        break;
      case "ArrowRight":
        go(r, c + 1);
        break;
      case "ArrowLeft":
        go(r, c - 1);
        break;
      case "PageDown":
        go(r + pageSize, c);
        break;
      case "PageUp":
        go(r - pageSize, c);
        break;
      case "Home":
        go(ctrl ? 0 : r, 0);
        break;
      case "End":
        go(ctrl ? rows - 1 : r, count - 1);
        break;
      default:
        return;
    }
    event.preventDefault();
  }
  return {
    rows,
    first,
    last,
    row,
    column,
    go,
    reset() {
      if (frame.current) frame.current.scrollTop = 0;
      setCursor({ row: 0, column: 0 });
    },
    restore: () => go(row, column),
    navigate,
    frame,
    afterAction(event: MouseEvent<HTMLButtonElement>, pages = 0) {
      if (pages && frame.current) frame.current.scrollTop = 0;
      go(pages ? first + pages * pageSize : row, column);
      if (event.detail === 0) pending.current = event.currentTarget;
    },
    cell(r: number, c: number) {
      const current = row === r && c === column;
      return {
        ref: current ? active : undefined,
        tabIndex: current ? 0 : -1,
        onFocus() {
          if (!current) setCursor({ row: r, column: c });
        },
      };
    },
  };
}
