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
  return (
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
          aria-label="查看属性"
        >
          <SlidersHorizontal aria-hidden />
          属性
        </Button>
      )}
    </div>
  );
}
