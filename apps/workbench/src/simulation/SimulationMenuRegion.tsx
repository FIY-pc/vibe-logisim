import { useState, useEffect } from "react";
import { quickParts } from "../editor/palette";
import { VectorCheck } from "./VectorCheck";
import { CompatibilityProblem } from "./CheckEngineChoice";
import { SimulationMenu } from "./SimulationControls";
import { simulationStatus } from "./store";
import {
  useDocuments,
  useEditor,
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
  const issue = useDocuments((state) => state.compatibilityIssue);
  const docs = useDocuments((state) => state.docs);
  const catalog = useEditor((state) => state.catalog);
  const state = useSimulationState();
  const frequency = useSimulation((simulation) => simulation.frequency);
  const engineChoice = useSimulation((simulation) => simulation.engineChoice);
  const pending = useShell((shell) => shell.pending);
  const shortcuts = useSettings((settings) => settings.labels);
  const onError = useNotices((notices) => notices.onError);
  const [check, setCheck] = useState<string>();
  useEffect(() => setCheck(undefined), [scope]);
  if (!doc || !circuit) return null;
  const status = simulationStatus(state, view);
  const { run } = state;
  const { simulation, navigation } = actions;
  const parts = check === scope && !pending ? quickParts(doc, catalog) : [];
  function placement(role: "input" | "output") {
    const pin = parts.find((part) => part.pinRole === role && !part.disabled);
    if (pin)
      return () => {
        setCheck(undefined);
        actions.editor.startPlacing(view, { ...pin, quick: true });
      };
  }
  return (
    <CompatibilityProblem value={issue}>
      <SimulationMenu
        onPanel={() => simulation.openPanel(view)}
        onCheck={() => setCheck(scope)}
        prepareStart={simulation.prepareStart}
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
        engineChoice={engineChoice}
        activeEngine={run?.engine}
        onApply={async (value, engine) => {
          if (
            value !== (status.frequency ?? frequency) &&
            !(await simulation.changeFrequency(view, value))
          )
            throw new Error("未能更新时钟频率，请检查当前仿真。");
          if (!issue) stores.simulation.getState().chooseEngine(engine);
        }}
        onReturnToSimulation={
          run &&
          !status.current &&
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
          onCompare={
            pending
              ? undefined
              : () => {
                  setCheck(undefined);
                  actions.editor.openLogic(view, "compare");
                }
          }
          onPlaceInput={placement("input")}
          onPlaceOutput={placement("output")}
          onClose={() => setCheck(undefined)}
        />
      )}
    </CompatibilityProblem>
  );
}
