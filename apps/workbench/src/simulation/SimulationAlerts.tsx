import { live, ofView, resolvedView } from "./store";
import { Button } from "../design/ui";
import { useWorkbench } from "../app/provider";
import { useSimulation, useSimulationState, useView } from "../app/hooks";

/** The shown simulation's failure and oscillation alerts. */
export function SimulationAlerts() {
  const { actions } = useWorkbench();
  const state = useSimulationState();
  const error = useSimulation((s) => s.error);
  const view = useView();
  if (!ofView(state, view)) return null;
  const clock = state.frame?.clock;
  const active = view.root && state.unavailableRoots.has(view.root);
  const retry =
    error &&
    !active &&
    !state.navigating &&
    !live(state, view) &&
    resolvedView(view, state.run);
  return (
    <>
      {retry && (
        <Button variant="soft" onClick={actions.simulation.retryNavigation}>
          重试进入实例
        </Button>
      )}
      {clock?.failure && (
        <p className="dialog-error" role="alert">
          {clock.failure.message}
        </p>
      )}
      {clock?.oscillating && (
        <p className="dialog-error" role="alert">
          电路发生振荡，时钟已暂停
        </p>
      )}
    </>
  );
}
