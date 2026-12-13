import { quickParts } from "./palette";
import { EditorToolbar } from "./EditorToolbar";
import {
  useEditor,
  useSelection,
  useSettings,
  useShell,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** Tools, history, deletion, zoom and grid for the shown circuit. */
export function EditorToolbarRegion() {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc } = view;
  const selection = useSelection();
  const tool = useEditor((state) => state.tool);
  const place = useEditor((state) => state.place);
  const zoom = useEditor((state) => state.zoom);
  const showGrid = useEditor((state) => state.showGrid);
  const catalog = useEditor((state) => state.catalog);
  const pending = useShell((state) => state.pending);
  const shortcuts = useSettings((state) => state.labels);
  if (!doc) return null;
  const {
    setTool,
    setPlace,
    requestFit,
    requestZoom,
    requestDelete,
    requestDuplicate,
    setShowGrid,
  } = stores.editor.getState();
  const editing = actions.editor;
  return (
    <EditorToolbar
      parts={quickParts(doc, catalog)}
      dragTarget={stores.editor.getState().partDrag}
      onPart={(part) => editing.startPlacing(view, part)}
      onBrowse={editing.browseParts}
      tool={tool}
      place={place}
      shortcuts={shortcuts}
      pending={pending}
      canUndo={doc.canUndo}
      canRedo={doc.canRedo}
      hasSelection={Boolean(selection.length)}
      onTool={setTool}
      onCancelPlace={() => setPlace(null)}
      onHistory={(op) => editing.history(view, op)}
      onDuplicate={() => {
        setTool("select");
        requestDuplicate();
      }}
      onDelete={() => requestDelete(selection)}
      onFit={requestFit}
      zoom={zoom}
      onZoom={requestZoom}
      showGrid={showGrid}
      onToggleGrid={() => setShowGrid((shown) => !shown)}
    />
  );
}
