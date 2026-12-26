import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useWorkbench } from "../../app/provider";
import { currentView, type View, viewOf } from "../../app/view";
import { useSettings, useShell, useSimulation } from "../../app/hooks";
import type { DisplayTarget } from "../../editor/store";
import type { Component, Document } from "../../shared/types";
import { Button } from "../../design/ui";
import { isDisplay } from "../device";
import { editScreen } from "./editScreen";
import {
  DisplayEditor,
  DisplaySurface,
  type DisplayDefinition,
} from "../studio";
import { MouseSurface } from "./MouseControl";
import { useScreen } from "./Screen";
import { useDisplayResources } from "./resources";

export function DisplayPage({
  active,
  doc,
  view,
  part,
  target,
}: {
  active: boolean;
  doc: Document;
  view: View;
  part: Component;
  target: DisplayTarget;
}) {
  const { stores, actions } = useWorkbench();
  const { editor } = actions;
  const root = useRef<HTMLDivElement>(null);
  const { definition, values, error } = useScreen(part);
  const [draft, setDraft] = useState<DisplayDefinition>();
  const drawing = draft ?? definition;
  const { images, importImage } = useDisplayResources(doc, drawing);
  const saveKey = useSettings((s) => s.bindings.save);
  const busy = useShell((s) => s.pending);
  const running = useSimulation((s) => !!s.frame?.clock.running);
  const hasTicks = useSimulation((s) => !!s.frame?.clock.ticks);
  const circuitName = view.circuit!.name;
  const editing = target.mode === "edit";
  useLayoutEffect(() => {
    if (active) root.current?.focus({ preventScroll: true });
  }, []);
  const back = () => {
    const state = stores.editor.getState();
    if (state.display !== target) return;
    state.setDisplay(null);
    editor.select(currentView(stores), [part.id]);
    requestAnimationFrame(() => {
      if (!stores.editor.getState().display) editor.focusCanvas();
    });
  };

  // Only the unacknowledged rendering is local. Display edits and history
  // both commit against the original circuit, in the order requested.
  const change = async (next: DisplayDefinition) => {
    if (stores.editor.getState().display !== target) return;
    setDraft(next);
    await editor.inOrder(
      doc,
      async (current) => {
        const base = viewOf([current], doc.id, circuitName, view.ancestors);
        const component = base.circuit?.components.find(
          (c) => c.id === part.id && isDisplay(c),
        );
        if (!component || base.circuit?.name !== circuitName)
          throw new Error("电路已更改，请重新检查画面。");
        let revision = current.revision;
        await editor.edit(base, editScreen(base, component, next), (r) => {
          revision = r;
        });
        return revision;
      },
      target,
    );
    setDraft((latest) => (latest === next ? undefined : latest));
  };

  return (
    <div
      className="display-page"
      ref={root}
      tabIndex={-1}
      aria-label={editing ? "编辑画面" : "放大查看"}
      onKeyDown={(e) => {
        if (
          e.defaultPrevented ||
          e.nativeEvent.isComposing ||
          (e.target as Element).closest(
            'input,textarea,select,[contenteditable="true"]',
          )
        )
          return;
        if (e.key === "Escape" || (e.key === "ArrowLeft" && e.altKey)) {
          e.preventDefault();
          back();
        }
      }}
    >
      {drawing && editing ? (
        <DisplayEditor
          definition={drawing}
          values={values}
          hasTicks={hasTicks}
          running={running}
          images={images}
          importImage={async (file) => {
            // A drop can commit the focused field in the same event. Import
            // against its acknowledged revision, never an unrelated edit.
            if (!draft) return importImage(file);
            const revision = await editor.inOrder(
              doc,
              async (current) => current.revision,
              target,
            );
            if (!revision || stores.editor.getState().display !== target)
              return null;
            return importImage(file, revision);
          }}
          onChange={change}
          saveKey={active ? saveKey : null}
          onSave={async () => {
            // A text commit starts a native edit. Wait for this opening's
            // accepted revision, and keep later edits behind its file write.
            const applied = await editor.inOrder(
              doc,
              async (current) => {
                await actions.workspace.save({ ...view, doc: current });
                return current.revision;
              },
              target,
            );
            return applied !== undefined;
          }}
          onBack={back}
          onUndo={
            !busy && doc.canUndo
              ? () => editor.history(view, "undo")
              : undefined
          }
          onRedo={
            !busy && doc.canRedo
              ? () => editor.history(view, "redo")
              : undefined
          }
        />
      ) : (
        <>
          <header>
            <Button variant="ghost" onClick={back}>
              <ArrowLeft size={14} />
              返回电路
            </Button>
          </header>
          {drawing ? (
            <div className="display-zoom">
              <div
                className="display-fit"
                style={{
                  aspectRatio: drawing.size.join(" / "),
                  width: `min(100cqw, calc(100cqh * ${drawing.size[0]} / ${drawing.size[1]}))`,
                }}
              >
                <DisplaySurface
                  definition={drawing}
                  values={values}
                  images={images}
                />
                {active && (
                  <MouseSurface display={part.id} size={drawing.size} />
                )}
              </div>
            </div>
          ) : (
            <p role="alert">{error}</p>
          )}
        </>
      )}
    </div>
  );
}
