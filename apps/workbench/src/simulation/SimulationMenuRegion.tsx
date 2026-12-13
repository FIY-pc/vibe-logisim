import { useState, useEffect } from "react";
import { VectorCheck } from "./VectorCheck";
import { SimulationMenu } from "./SimulationControls";
import { simulationStatus } from "./store";
import {
  useDocuments,
  useNotices,
  useSettings,
  useShell,
  useSimulation,
  useSimulationState,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** The titlebar's simulation menu for the shown circuit. */
export function SimulationMenuRegion() {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit, scope } = view;
  const docs = useDocuments((state) => state.docs);
  const state = useSimulationState();
  const frequency = useSimulation((simulation) => simulation.frequency);
  const pending = useShell((shell) => shell.pending);
  const shortcuts = useSettings((settings) => settings.labels);
  const onError = useNotices((notices) => notices.onError);
  const [check, setCheck] = useState<string>();
  useEffect(() => setCheck(undefined), [scope]);
  if (!doc || !circuit) return null;
  const status = simulationStatus(state, view);
  const { run } = state;
  const { simulation, navigation } = actions;
  return (
    <>
      <SimulationMenu
        onCheck={() => setCheck(scope)}
        contextKey={scope}
        circuitName={circuit.name}
        status={status}
        frequency={status.frequency ?? frequency}
        shortcuts={shortcuts}
        disabled={Boolean(pending)}
        run={(action) => void simulation.run(view, action).catch(onError)}
        capture={async () => {
          await simulation.capture(view);
        }}
        onError={onError}
        onObservations={() =>
          stores.simulation.getState().setObservations({ documentId: doc.id })
        }
        onFrequencyChange={async (value) => {
          await simulation.changeFrequency(view, value);
        }}
        onReturnToSimulation={
          run &&
          !status.live &&
          docs.some(
            (item) =>
              item.id === run.documentId && item.revision === run.revision,
          )
            ? () => navigation.returnToSimulation(view)
            : undefined
        }
      />
      {check === scope && (
        <VectorCheck
          key={scope}
          doc={doc}
          circuit={circuit}
          onClose={() => setCheck(undefined)}
        />
      )}
    </>
  );
}
