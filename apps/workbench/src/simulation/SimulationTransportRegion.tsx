import { DEFAULT_CLOCK_FREQUENCY } from "../generated/clock";
import type { RunAction } from "./actions";
import { SimulationTransport } from "./SimulationControls";
import { simulationStatus } from "./store";
import {
  useNotices,
  useSettings,
  useShell,
  useSimulationState,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** Window-wide run, step and reset controls. */
export function SimulationTransportRegion() {
  const { actions, stores } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const state = useSimulationState();
  const pending = useShell((shell) => shell.pending);
  const panel = useShell((shell) => shell.panelClock);
  const shortcuts = useSettings((settings) => settings.labels);
  const onError = useNotices((notices) => notices.onError);
  if (!doc || !circuit) return null;
  const status = simulationStatus(state, view);
  const simulation = actions.simulation;
  const artwork =
    status.current && panel?.runId === state.run?.runId ? panel : undefined;
  const speed =
    !status.running && status.frequency === DEFAULT_CLOCK_FREQUENCY
      ? artwork?.frequency
      : undefined;
  const dispatch = async (action: RunAction) => {
    const starting = action === "toggle-clock" && !status.running;
    if (starting && speed) {
      if (!(await simulation.changeFrequency(view, speed))) return;
      if (stores.simulation.getState().run?.runId !== artwork?.runId) return;
    }
    if ((await simulation.run(view, action)) && starting)
      artwork?.focusKeys?.();
  };
  return (
    <SimulationTransport
      status={status}
      shortcuts={shortcuts}
      run={(action) => void dispatch(action).catch(onError)}
      startFrequency={speed}
      disabled={Boolean(pending || artwork?.busy)}
    />
  );
}
