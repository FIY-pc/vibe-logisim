import { useWorkbench } from "../app/provider";
import { EditorToolbarRegion } from "./EditorToolbarRegion";
import type { PlacementState } from "./usePlacement";
import { useView, useSelection, useShell } from "../app/hooks";
import { Button } from "../design/ui";
import { SlidersHorizontal } from "lucide-react";
import { showExplorer } from "../shell/store";
import { PartWarning, differentPinout, pinoutWarning } from "./PartWarning";
import { PlacementControls } from "./PlacementControls";

/** The editing tools belong to the visible circuit panes. */
export function WorkbenchTools({ placement }: { placement: PlacementState }) {
  const { doc, circuit } = useView();
  const { stores } = useWorkbench();
  const focusCircuit = () => stores.files.getState().setEditorFocus("circuit");
  const reveal = useShell((state) => state.revealInspector);
  const needsInspector = useShell(
    (state) => !showExplorer(state) || state.layout.inspectorCollapsed,
  );
  const selection = useSelection();
  if (!doc || !circuit) return null;
  const warning =
    needsInspector &&
    !placement.tool &&
    selection.length === 1 &&
    differentPinout(
      doc,
      circuit.components.find((part) => part.id === selection[0]) ?? null,
    );
  return (
    <>
      <div
        className="workbench-tools"
        onPointerDownCapture={focusCircuit}
        onFocusCapture={focusCircuit}
      >
        <div className="editing-tools">
          <EditorToolbarRegion />
        </div>
        {placement.tool && <PlacementControls placement={placement} />}
        {needsInspector && (placement.tool || selection.length > 0) && (
          <Button
            variant="ghost"
            color="gray"
            onClick={reveal}
            aria-label={warning ? "查看属性 · " + pinoutWarning : "查看属性"}
            className={warning ? "pinout-warning" : "tool-inspector"}
            data-tip={warning ? pinoutWarning : undefined}
          >
            <SlidersHorizontal aria-hidden />
            {warning ? (
              <span>
                7402 输出脚<small> · 2.15 与 2.16 不同</small>
              </span>
            ) : (
              <span>属性</span>
            )}
          </Button>
        )}
      </div>
      {needsInspector && placement.tool && (
        <PartWarning doc={doc} part={placement.tool} />
      )}
      {placement.tool && placement.error && needsInspector && (
        <div role="alert" className="part-warning">
          {placement.error}
          <Button variant="ghost" onClick={reveal}>
            查看属性
          </Button>
        </div>
      )}
    </>
  );
}
