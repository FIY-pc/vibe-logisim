import type { PlacementState } from "./usePlacement";
import { useView, useSelection, useEditor, useShell } from "../app/hooks";
import {
  InstanceStatus,
  ParentInstanceButton,
} from "../simulation/InstanceBar";
import { SimulationTransportRegion } from "../simulation/SimulationTransportRegion";
import { Button } from "../design/ui";
import { SlidersHorizontal } from "lucide-react";
import { showExplorer } from "../shell/store";
import { fullText } from "../shared/Tooltips";
import { PartWarning, differentPinout, pinoutWarning } from "./PartWarning";
import { PlacementControls } from "./PlacementControls";

/** The bar above the canvas: where the shown circuit is, its commands, the
 * component being placed and the simulation instance shown. */
export function Breadcrumbs({ placement }: { placement: PlacementState }) {
  const { doc, circuit } = useView();
  const reveal = useShell((state) => state.revealInspector);
  const needsInspector = useShell(
    (state) => !showExplorer(state) || state.layout.inspectorCollapsed,
  );
  const selection = useSelection();
  const tool = useEditor((state) => state.tool);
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
      <div className="breadcrumbs">
        <ParentInstanceButton />
        <strong {...fullText(circuit.name)}>{circuit.name}</strong>
        <InstanceStatus />
        <span className="breadcrumbs-spacer" />
        {placement.tool ? (
          <PlacementControls placement={placement} />
        ) : (
          <>
            {!selection.length && tool === "select" && (
              <span className="tool-hint">拖动端口连线 · 拖动元件移动</span>
            )}
            <SimulationTransportRegion />
          </>
        )}
        {needsInspector && (placement.tool || selection.length > 0) && (
          <Button
            variant="ghost"
            color="gray"
            onClick={reveal}
            aria-label={warning ? "查看属性 · " + pinoutWarning : "查看属性"}
            className={warning ? "pinout-warning" : undefined}
            data-tip={warning ? pinoutWarning : undefined}
          >
            <SlidersHorizontal aria-hidden />
            {warning ? (
              <span>
                7402 输出脚<small> · 2.15 与 2.16 不同</small>
              </span>
            ) : (
              "属性"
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
