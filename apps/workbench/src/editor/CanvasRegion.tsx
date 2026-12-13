import { CanvasCommands } from "./CanvasCommands";
import { Canvas } from "./Canvas";
import type { PlacementState } from "./usePlacement";
import { live } from "../simulation/store";
import {
  useEditor,
  useNotices,
  useSelection,
  useSettings,
  useSimulation,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** The shown circuit's canvas. */
export function CanvasRegion({ placement }: { placement: PlacementState }) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const selection = useSelection();
  const accelerateCanvas = useSettings((state) => state.accelerateCanvas);
  const tool = useEditor((state) => state.tool);
  const place = useEditor((state) => state.place);
  const fitToken = useEditor((state) => state.fitToken);
  const zoomRequest = useEditor((state) => state.zoomRequest);
  const duplicateRequest = useEditor((state) => state.duplicateRequest);
  const deleteRequest = useEditor((state) => state.deleteRequest);
  const showGrid = useEditor((state) => state.showGrid);
  const focusTarget = useEditor((state) => state.focusTarget);
  // An acknowledgement, clock readout or waveform alone needs no canvas update.
  const paint = useSimulation((state) =>
    live(state, view) ? state.paint : null,
  );
  const pending = useSimulation((state) => state.pending);
  const pressed = useSimulation((state) => state.pressed);
  const onError = useNotices((state) => state.onError);
  if (!doc || !circuit) return null;
  const opening = stores.documents.getState().opening(doc.id);
  const current = () => {
    const docs = stores.documents.getState();
    return (
      docs.active === doc.id &&
      docs.opening(doc.id) === opening &&
      docs.docs.some(
        (d) =>
          d.id === doc.id && d.revision === doc.revision && d.path === doc.path,
      )
    );
  };
  const { setZoom, setCanvasObservation, setPlace, setSignalView } =
    stores.editor.getState();
  const { editor: editing, simulation: simulating, navigation } = actions;
  return (
    <Canvas
      key={`${doc.id}:${circuit.name}`}
      commands={(insert) => <CanvasCommands insert={insert} />}
      canvasRef={stores.editor.getState().canvas}
      partDrag={stores.editor.getState().partDrag}
      onStartPart={(part) => editing.startPlacing(view, part)}
      accelerateCanvas={accelerateCanvas}
      doc={doc}
      circuit={circuit}
      tool={tool}
      selection={selection}
      setSelection={(s) => editing.select(view, s)}
      place={place}
      edit={(change) => editing.edit(view, change)}
      live={paint}
      onRecorder={paint ? simulating.setRecorder : undefined}
      pending={paint ? pending.map((item) => item.componentId) : []}
      pressed={paint ? pressed : null}
      onPoke={(component, point) =>
        void simulating.poke(view, component, point)
      }
      onPress={(component) => simulating.press(view, component)}
      onRelease={() => simulating.release()}
      onError={(error, about) => {
        // Background reads can settle after Save As has closed the workspace.
        if (!about || current()) onError(error, about);
      }}
      onStale={() => {
        if (current()) stores.documents.getState().reread(doc.id);
      }}
      fitToken={fitToken}
      zoomRequest={zoomRequest}
      duplicateRequest={duplicateRequest}
      deleteRequest={deleteRequest}
      onZoomChange={setZoom}
      onObservation={setCanvasObservation}
      showGrid={showGrid}
      placement={placement}
      onCancelPlace={() => setPlace(null)}
      onPlace={(revision, change, beforeApply, single) =>
        editing.placeDrawing(
          doc,
          circuit.name,
          revision,
          change,
          beforeApply,
          single,
        )
      }
      focusTarget={
        focusTarget?.documentId === doc.id &&
        focusTarget.revision === doc.revision &&
        focusTarget.circuit === circuit.name
          ? focusTarget
          : null
      }
      onSignalView={setSignalView}
      onSignalOpen={() => {
        stores.shell.getState().setRight("connections");
        stores.shell.getState().setSide("review", true);
      }}
      onOpenMemory={(id) => simulating.openMemory(view, id)}
      onEnterCircuit={(name, id) => navigation.enterCircuit(view, name, id)}
    />
  );
}
