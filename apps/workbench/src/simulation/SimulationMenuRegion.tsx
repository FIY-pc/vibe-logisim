import { useState, useEffect } from "react";
import { quickParts } from "../editor/palette";
import type { LoadedCases } from "./caseFile";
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
export function SimulationMenuRegion({
  onSpeed,
  last,
  remember,
}: {
  onSpeed: () => void;
  last?: LoadedCases;
  remember: (value?: LoadedCases) => void;
}) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit, scope } = view;
  const issue = useDocuments((state) => state.compatibilityIssue);
  const docs = useDocuments((state) => state.docs);
  const catalog = useEditor((state) => state.catalog);
  const state = useSimulationState();
  const engineChoice = useSimulation((simulation) => simulation.engineChoice);
  const pending = useShell((shell) => shell.pending);
  const shortcuts = useSettings((settings) => settings.labels);
  const onError = useNotices((notices) => notices.onError);
  const [check, setCheck] = useState<string>();
  useEffect(() => {
    if (
      last &&
      !docs.some(
        (item) =>
          item.id === last.id &&
          item.circuits.some((c) => c.name === last.circuit),
      )
    )
      remember(undefined);
  }, [last, docs, remember]);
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
        onCheck={() => setCheck(scope)}
        prepareStart={simulation.prepareStart}
        contextKey={scope}
        circuitName={circuit.name}
        status={status}
        onSpeed={onSpeed}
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
        onApply={(engine) => {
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
          lastCases={last && last.id === doc.id ? last : undefined}
          rememberCases={remember}
          locate={(id, sheet) => {
            setCheck(undefined);
            navigation.focusObject(view, sheet, id);
          }}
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
