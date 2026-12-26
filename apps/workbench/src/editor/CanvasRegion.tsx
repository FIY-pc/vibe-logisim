import { importButtonIcon } from "../peripherals/ButtonInspector";
import { buttonData, buttonEdit } from "../peripherals/button";
import { MouseSurface } from "../display/canvas/MouseControl";
import { useLayoutEffect } from "react";
import { isDisplay } from "../display/device";
import { DisplayPage } from "../display/canvas/DisplayPage";
import { PictureView } from "../peripherals/Display";
import { currentView as selectedView, viewOf } from "../app/view";
import type { CircuitPage } from "./circuitPages";
import { frameReadings } from "./canvasReference";
import { CanvasCommands } from "./CanvasCommands";
import { Canvas, type ZoomRequest } from "./Canvas";
import type { PlacementState } from "./usePlacement";
import { live, mirrored } from "../simulation/store";
import {
  useDocuments,
  useEditor,
  useNotices,
  useSelection,
  useSettings,
  useSimulation,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** The shown circuit's canvas. */
export function CanvasRegion({
  placement,
  page,
  active = true,
  zoomRequest,
  onZoomChange,
}: {
  placement: PlacementState;
  page?: CircuitPage;
  active?: boolean;
  zoomRequest?: ZoomRequest;
  onZoomChange?: (scale: number) => void;
}) {
  const { stores, actions } = useWorkbench();
  const currentView = useView();
  const view =
    page && currentView.doc && !active
      ? viewOf(
          [currentView.doc],
          currentView.doc.id,
          page.circuitName,
          page.ancestors,
        )
      : currentView;
  const { doc, circuit } = view;
  const selection = useSelection();
  const issue = useDocuments((state) => state.compatibilityIssue);
  const accelerateCanvas = useSettings((state) => state.accelerateCanvas);
  const tool = useEditor((state) => state.tool);
  const place = useEditor((state) => state.place);
  const fitToken = useEditor((state) => state.fitToken);
  const duplicateRequest = useEditor((state) => state.duplicateRequest);
  const deleteRequest = useEditor((state) => state.deleteRequest);
  const showGrid = useEditor((state) => state.showGrid);
  const focusTarget = useEditor((state) => state.focusTarget);
  const location = useEditor((state) =>
    state.location?.page === page ? state.location : null,
  );
  // An acknowledgement, clock readout or waveform alone needs no canvas update.
  const paint = useSimulation((state) =>
    live(state, view) ? state.paint : (mirrored(state, view)?.paint ?? null),
  );
  const pending = useSimulation((state) => state.pending);
  const pressed = useSimulation((state) => state.pressed);
  const onError = useNotices((state) => state.onError);
  const opening = doc && stores.documents.getState().opening(doc.id);
  const display = useEditor((s) => s.display);
  const target = display && display.viewport === page?.viewport && display;
  const screen =
    target &&
    target.opening === opening &&
    circuit?.components.find((c) => c.id === target.id && isDisplay(c));
  useLayoutEffect(() => {
    if (target && !screen) stores.editor.getState().setDisplay(null);
  }, [target, screen, stores]);
  if (!doc || !circuit) return null;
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
  const { setCanvasObservation, setPlace, setSignalView } =
    stores.editor.getState();
  const { editor: editing, simulation: simulating, navigation } = actions;
  return (
    <PictureView.Provider value={view}>
      {target && screen ? (
        <DisplayPage
          key={screen.id}
          active={active}
          target={target}
          part={screen}
          doc={doc}
          view={view}
        />
      ) : (
        <Canvas
          pointerSurface={(camera) => <MouseSurface camera={camera} />}
          onButtonIcon={async (part, file) => {
            const definition = buttonData(doc, part);
            if (!definition) return;
            const icon = await importButtonIcon(doc, file);
            if (
              current() &&
              selectedView(stores).scope === view.scope &&
              definition.icon !== icon
            )
              await editing.edit(
                view,
                buttonEdit(part, { ...definition, icon }),
              );
          }}
          onOpenDisplay={(id, mode) => editing.openDisplay(view, id, mode)}
          compatibilityIssue={issue}
          key={`${doc.id}:${circuit.name}`}
          commands={(insert) => <CanvasCommands insert={insert} />}
          active={active}
          viewport={page?.viewport}
          captureSelection={
            active ? stores.editor.getState().captureSelection : undefined
          }
          canvasRef={active ? stores.editor.getState().canvas : undefined}
          onBusy={active ? stores.editor.getState().setCanvasBusy : undefined}
          partDrag={active ? stores.editor.getState().partDrag : undefined}
          onStartPart={(part) => editing.startPlacing(view, part)}
          accelerateCanvas={accelerateCanvas}
          doc={doc}
          circuit={circuit}
          tool={tool}
          selection={active ? selection : []}
          setSelection={(s) => editing.select(view, s)}
          place={active ? place : null}
          edit={(change) => editing.edit(view, change)}
          live={paint}
          reference={{
            opening: opening ?? undefined,
            ancestors: view.ancestors,
            current,
            read: (picture) =>
              frameReadings(stores.simulation.getState(), view, picture),
          }}
          onRecorder={active && paint ? simulating.setRecorder : undefined}
          pending={
            active && paint ? pending.map((item) => item.componentId) : []
          }
          pressed={active && paint ? pressed : null}
          onPoke={(component, point) =>
            void simulating.poke(view, component, point)
          }
          onPress={(component, pointerId) =>
            simulating.press(view, component, pointerId)
          }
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
          onZoomChange={onZoomChange}
          onObservation={active ? setCanvasObservation : undefined}
          showGrid={showGrid}
          placement={
            active
              ? placement
              : { ...placement, template: null, tool: null, loading: false }
          }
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
          location={location}
          focusTarget={
            active &&
            focusTarget?.documentId === doc.id &&
            focusTarget.revision === doc.revision &&
            focusTarget.circuit === circuit.name
              ? focusTarget
              : null
          }
          onSignalView={active ? setSignalView : undefined}
          onSignalOpen={() => {
            stores.shell.getState().setRight("connections");
            stores.shell.getState().setSide("review", true);
          }}
          onOpenMemory={(id) => simulating.openMemory(view, id)}
          onEnterCircuit={(name, id) => navigation.enterCircuit(view, name, id)}
        />
      )}
    </PictureView.Provider>
  );
}
