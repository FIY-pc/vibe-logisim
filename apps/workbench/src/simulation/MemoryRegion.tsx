import { MemoryPanel } from "./MemoryPanel";
import { live, samePath } from "./store";
import { libraryDescriptor } from "../editor/componentLabels";
import { within } from "../workspace/paths";
import {
  useFiles,
  useSimulation,
  useSimulationState,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** The open memory component's contents editor. */
export function MemoryRegion() {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const state = useSimulationState();
  const memory = useSimulation((store) => store.memory);
  const page = useSimulation((store) => store.page);
  const folder = useFiles((store) => store.folder);
  if (!doc || !circuit) return null;
  const component =
    memory &&
    memory.documentId === doc.id &&
    memory.circuit === circuit.name &&
    memory.root === view.root &&
    samePath(memory.instance, view.instance)
      ? circuit.components.find(
          (item) =>
            item.id === memory.id &&
            item.name === memory.name &&
            libraryDescriptor(doc, item.library) === "#Memory",
        )
      : undefined;
  if (!component) return null;
  // A RAM belongs to the run: the panel reads it only while the canvas shows
  // the run, the same condition that lets the canvas take input.
  const shown = live(state, view);
  const simulating = actions.simulation;
  return (
    <MemoryPanel
      key={JSON.stringify([
        doc.id,
        circuit.name,
        view.root,
        view.instance,
        component.id,
        component.name,
        component.attributes.addrWidth,
        component.attributes.dataWidth,
      ])}
      doc={doc}
      circuit={circuit.name}
      component={component}
      live={Boolean(shown)}
      page={page?.componentId === component.id ? page : null}
      state={state.frame?.clock.running ? "时钟运行" : "时钟暂停"}
      ticks={state.frame?.clock.ticks}
      designSaved={!doc.dirty}
      start={() => simulating.run(view, "start")}
      readPage={(offset) =>
        simulating.readMemory(view, { component, offset, count: 64 })
      }
      writePage={(request) =>
        simulating.writeMemory(view, {
          ...request,
          component,
          count: 64,
        })
      }
      automatic={!!(folder && doc.path && within(folder.path, doc.path))}
      runId={shown?.run.startedAt}
      onClose={() => stores.simulation.getState().setMemory(null)}
    />
  );
}
