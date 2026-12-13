import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import type { LogicDraft } from "../generated/LogicDraft";

const pageSize = 16;

/** Keep a single tab stop for the editable cells. Arrows and page keys
 * follow the selected column across page changes. The page buttons keep
 * focus themselves, so a repeated press there remains predictable. */
export function useTableCursor({ inputs, outputs }: LogicDraft) {
  const rows = 2 ** Math.min(inputs.length, 10);
  const count = outputs.length;
  const [cursor, setCursor] = useState({ row: 0, column: 0 });
  const active = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const row = Math.min(rows - 1, cursor.row);
  const column = Math.max(0, Math.min(count - 1, cursor.column));
  const first = row - (row % pageSize);
  const last = Math.min(first + pageSize, rows);

  function go(r: number, c: number) {
    pending.current = true;
    setCursor({
      row: Math.max(0, Math.min(rows - 1, r)),
      column: Math.max(0, Math.min(count - 1, c)),
    });
  }
  useLayoutEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    active.current?.focus({ preventScroll: true });
    active.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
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
    restore: () => go(row, column),
    navigate,
    page(delta: number) {
      setCursor({ row: first + delta * pageSize, column });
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
