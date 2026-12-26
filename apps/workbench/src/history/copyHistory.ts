import type { KeyboardEvent as ReactKeyEvent } from "react";
import type { HistoryEntry } from "../../../../sdk/typescript/index.ts";
import type { Document } from "../shared/types";
import { bindingLabel, eventBinding } from "../shared/shortcuts";
import { publishReference } from "../editor/publishReference";

export const copyTip = () => "复制这条记录 (" + bindingLabel("Mod+C") + ")";

export function copyHistory(
  doc: Document,
  entry: HistoryEntry,
  report: (message: string) => void,
) {
  const title = entry.kind === "open" ? "打开文件" : entry.title;
  const label = [
    doc.name,
    title,
    new Date(entry.createdAt).toLocaleString(),
  ].join(" · ");
  report("");
  publishReference(
    {
      kind: "change",
      id: doc.id,
      revision: doc.revision,
      entry: entry.id,
      label,
    },
    null,
    (error) => report(error instanceof Error ? error.message : String(error)),
  );
}

// Leave text ranges and the XML editor's own copy behavior intact. Radix
// portals bubble through React too, even when their DOM is outside the dialog.
export function copyRecordKey(e: ReactKeyEvent<HTMLElement>, copy: () => void) {
  if (
    e.defaultPrevented ||
    eventBinding(e.nativeEvent) !== "Mod+C" ||
    !(e.target instanceof Element) ||
    !e.currentTarget.contains(e.target) ||
    e.target.closest(
      "input, textarea, select, [contenteditable], .cm-editor",
    ) ||
    window.getSelection()?.isCollapsed === false
  )
    return;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) copy();
}
