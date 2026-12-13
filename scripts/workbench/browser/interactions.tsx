import { createRoot } from "react-dom/client";
import "../../../apps/workbench/src/design/foundations.css";
import { WorkbenchTheme } from "../../../apps/workbench/src/design/Theme";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { LogicDialogRegion } from "../../../apps/workbench/src/editor/LogicDialog";
import type { Document } from "../../../apps/workbench/src/shared/types";

const app = createWorkbench();
const doc: Document = {
  id: "empty",
  name: "empty.circ",
  revision: "r1",
  path: null,
  paletteIdentity: "empty",
  dirty: false,
  canUndo: false,
  canRedo: false,
  main: "main",
  libraries: [],
  circuits: [{ name: "main", components: [], wires: [] }],
};
app.stores.documents.getState().update(doc);
app.stores.editor.getState().setLogicTarget({
  id: doc.id,
  revision: doc.revision,
  path: doc.path,
  circuit: doc.main,
});

createRoot(document.getElementById("root")!).render(
  <WorkbenchTheme>
    <WorkbenchProvider value={app}>
      <LogicDialogRegion />
    </WorkbenchProvider>
  </WorkbenchTheme>,
);
