import { useEffect, useLayoutEffect } from "react";
import { WorkbenchTheme } from "./design/Theme";
import { useFeedback } from "./shell/Feedback";
import { useWorkspaceLayout, WorkspacePanels } from "./shell/WorkspaceLayout";
import { usePlacement } from "./editor/usePlacement";
import { WorkbenchTools } from "./editor/WorkbenchTools";
import { readingOnly } from "./workspace/filesStore";
import { CircuitDragLayer } from "./editor/useCircuitDrag";
import { CircuitWorkspace } from "./editor/CircuitWorkspace";
import { CircuitPrompts } from "./editor/CircuitPrompts";
import { FindRegion } from "./editor/FindRegion";
import { LogicDialogRegion } from "./editor/LogicDialog";
import { InterfaceEditorRegion } from "./editor/InterfaceEditorRegion";
import { SourceDialog } from "./editor/SourceDialog";
import { Aside } from "./shell/Aside";
import { DecisionRegion } from "./shell/DecisionRegion";
import { ErrorBar, Notice } from "./shell/Notices";
import { Rail } from "./shell/Rail";
import { Titlebar } from "./shell/Titlebar";
import { CaptureNotice } from "./simulation/CaptureNotice";
import { MemoryRegion } from "./simulation/MemoryRegion";
import { ObservationsRegion } from "./simulation/ObservationsRegion";
import { SimulationAlerts } from "./simulation/SimulationAlerts";
import { SimulationDock } from "./simulation/SimulationDock";
import { FeedbackDialogRegion } from "./shell/FeedbackDialogRegion";
import {
  DocumentWorkspace,
  DocumentPanes,
} from "./workspace/DocumentWorkspace";
import { FolderPrompt } from "./workspace/FolderPrompt";
import { NewFilePrompt } from "./workspace/NewFilePrompt";
import { ProjectInfoRegion } from "./workspace/ProjectInfoRegion";
import { SourceNotices } from "./workspace/SourceNotices";
import { UploadInput } from "./workspace/UploadInput";
import { Welcome } from "./workspace/Welcome";
import { Tooltips } from "./shared/Tooltips";
import { useEditor, useFiles, useView } from "./app/hooks";
import {
  useOwnWorkbench,
  useWorkbench,
  WorkbenchProvider,
} from "./app/provider";

export function App() {
  const workbench = useOwnWorkbench();
  useEffect(() => workbench.start(), [workbench]);
  useEffect(withoutPageMenu, []);
  return (
    <WorkbenchTheme>
      <WorkbenchProvider value={workbench}>
        <CircuitDragLayer>
          <Shell />
        </CircuitDragLayer>
        <Tooltips />
      </WorkbenchProvider>
    </WorkbenchTheme>
  );
}

/** Short-lived messages: over the canvas just above its toolbar, or at the
 * bottom of the start page. */
function Toasts() {
  return (
    <div className="toasts">
      <Notice />
      <CaptureNotice />
    </div>
  );
}

/** Right-clicking where the app has no menu of its own shows nothing, as in
 * other desktop apps, rather than the web view's back/reload/inspect menu.
 * Text fields and selected text keep the platform's copy and paste menu. */
function withoutPageMenu() {
  const suppress = (event: MouseEvent) => {
    if (event.defaultPrevented) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest(
        "input, textarea, [contenteditable]:not([contenteditable='false'])",
      )
    )
      return;
    if (!window.getSelection()?.isCollapsed) return;
    event.preventDefault();
  };
  window.addEventListener("contextmenu", suppress);
  return () => window.removeEventListener("contextmenu", suppress);
}

/** The workbench frame and its regions, in document order. The placement
 * preview and the update check live here because several regions use them;
 * their effects run after every region's effects and before `start`. */
function Shell() {
  const { stores } = useWorkbench();
  const { doc, circuit } = useView();
  const folder = useFiles((state) => state.folder);
  const place = useEditor((state) => state.place);
  const placement = usePlacement(doc, circuit, place);
  useLayoutEffect(() => {
    stores.editor.getState().placement.current = placement;
  });
  const { setNotice, onError } = stores.notices.getState();
  const feedback = useFeedback(setNotice, onError);
  const reading = useFiles(readingOnly);
  const layout = useWorkspaceLayout();
  return (
    <div
      className="app"
      data-workspace={doc ? "circuit" : folder ? "folder" : "empty"}
    >
      <FolderPrompt />
      <NewFilePrompt />
      <UploadInput />
      <DocumentWorkspace>
        <Titlebar feedback={feedback} />
        {!reading && doc && circuit && <WorkbenchTools placement={placement} />}
        <WorkspacePanels
          layout={layout}
          railAvailable={Boolean(doc || folder)}
          reviewAvailable={Boolean(doc || folder)}
          rail={<Rail placement={placement} />}
          review={<Aside />}
        >
          <DocumentPanes>
            <main className="editor">
              {doc && circuit ? (
                <>
                  <SourceNotices />
                  <div className="canvas-surface">
                    <div className="canvas-bottom">
                      <Toasts />
                    </div>
                    <CircuitWorkspace placement={placement} />
                  </div>
                  <SimulationAlerts />
                  <SimulationDock />
                  <MemoryRegion />
                </>
              ) : (
                <>
                  <Welcome />
                  <Toasts />
                </>
              )}
            </main>
          </DocumentPanes>
        </WorkspacePanels>
      </DocumentWorkspace>
      <ErrorBar />
      <FeedbackDialogRegion feedback={feedback} />
      <DecisionRegion />
      <ObservationsRegion />
      <LogicDialogRegion />
      <InterfaceEditorRegion />
      <CircuitPrompts />
      <SourceDialog />
      <FindRegion />
      <ProjectInfoRegion />
    </div>
  );
}
