import { useRef, useState } from "react";
import { useView } from "../../app/hooks";
import { useWorkbench } from "../../app/provider";
import { TextField } from "../../design/ui";
import type { Component } from "../../shared/types";
import { editScreen } from "./editScreen";
import { validateDisplay, type DisplayDefinition } from "../studio/definition";

/** One edit for both dimensions. The circuit footprint and object coordinates stay put. */
export function Resolution({
  part,
  definition,
}: {
  part: Component;
  definition: DisplayDefinition;
}) {
  const { actions } = useWorkbench();
  const view = useView();
  const [draft, change] = useState(() => definition.size.map(String));
  const [error, report] = useState("");
  const cancelled = useRef(false);
  async function apply() {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const size: [number, number] = [Number(draft[0]), Number(draft[1])];
    if (size.every((n, i) => n === definition.size[i])) return;
    try {
      const next = { ...definition, size };
      validateDisplay(next);
      await actions.editor.edit(view, editScreen(view, part, next));
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <>
      <div
        className="display-resolution"
        role="group"
        aria-label="分辨率"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) void apply();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape" || e.key === "Enter") {
            e.stopPropagation();
            e.preventDefault();
            if (e.key === "Escape") {
              cancelled.current = true;
              change(definition.size.map(String));
              report("");
            }
            (e.target as HTMLElement).blur();
          }
        }}
      >
        <span>分辨率</span>
        {draft.map((n, i) => (
          <TextField.Root
            key={i}
            aria-label={i === 0 ? "画面宽度" : "画面高度"}
            inputMode="numeric"
            value={n}
            onChange={(e) => {
              const v = e.target.value;
              change(draft.map((s, j) => (j === i ? v : s)));
              report("");
            }}
          />
        ))}
        <span aria-hidden="true">×</span>
      </div>
      {error && (
        <p role="alert" className="property-error">
          {error}
        </p>
      )}
    </>
  );
}
