import { isDisplayCircuit } from "../display/device";
import { useWorkspaceLayout, WorkspaceRail } from "./WorkspaceLayout";
import type { PlacementState } from "../editor/usePlacement";
import { useFiles, useShell, useView, useSelection } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { CircuitSearch } from "../editor/CircuitSearch";
import { InspectorActions, InspectorRegion } from "../editor/InspectorRegion";
import { PaletteRegion } from "../editor/PaletteRegion";
import { readingOnly } from "../workspace/filesStore";
import { DocumentList } from "../workspace/DocumentList";
import { FilesRegion } from "../workspace/FilesRegion";
import { NavigatorActions } from "../workspace/NavigatorActions";

/** The project rail: files and components, the open documents and circuits,
 * and the inspector. */
export function Rail({ placement }: { placement: PlacementState }) {
  const { stores } = useWorkbench();
  const layout = useWorkspaceLayout();
  const { doc } = useView();
  const folder = useFiles((state) => state.folder);
  const reading = useFiles(readingOnly);
  const resourceTab = useShell((state) => state.resourceTab);
  const selection = useSelection();
  const preferred =
    !doc || folder
      ? "files"
      : doc.circuits.filter((c) => !isDisplayCircuit(c)).length > 1
        ? "circuits"
        : "components";
  return (
    <WorkspaceRail
      layout={layout}
      hasCircuit={Boolean(doc)}
      hasInspector={!!placement.tool || selection.length > 0}
      pageCount={doc?.circuits.filter((c) => !isDisplayCircuit(c)).length ?? 0}
      resourceTab={resourceTab ?? preferred}
      reading={reading}
      onReturn={() => {
        stores.files.getState().showCircuit();
        stores.shell.getState().revealInspector();
      }}
      onResourceTab={(tab) => {
        if (reading && tab !== "files") stores.files.getState().showCircuit();
        stores.shell.getState().setResourceTab(tab);
      }}
      files={<FilesRegion />}
      palette={<PaletteRegion />}
      navigation={
        <>
          <CircuitSearch /> <DocumentList />
        </>
      }
      navigatorActions={<NavigatorActions />}
      inspectorActions={<InspectorActions />}
      inspector={<InspectorRegion placement={placement} />}
    />
  );
}
