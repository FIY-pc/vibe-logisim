import { useLayoutEffect } from "react";
import type { RunAction } from "./actions";
import { SimulationTransport } from "./SimulationControls";
import { SpeedControl } from "./SpeedControl";
import { defaultSpeed, requestedFrequency } from "./clockSpeed";
import { simulationStatus } from "./store";
import {
  useNotices,
  useSettings,
  useShell,
  useSimulation,
  useSimulationState,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** Window-wide run, step, reset and clock speed controls. */
export function SimulationTransportRegion({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { actions, stores } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const state = useSimulationState();
  const pending = useShell((shell) => shell.pending);
  const panel = useShell((shell) => shell.panelClock);
  const shortcuts = useSettings((settings) => settings.labels);
  const onError = useNotices((notices) => notices.onError);
  const status = simulationStatus(state, view);
  const simulation = actions.simulation;
  const artwork =
    status.current && panel?.runId === state.run?.runId ? panel : undefined;
  const opening = doc && stores.documents.getState().opening(doc.id);
  const selected = useSimulation((s) =>
    opening ? s.speeds.get(opening) : undefined,
  );
  const disabled = Boolean(pending || artwork?.busy);
  const preset = artwork?.frequency;
  const initialize =
    !selected &&
    !disabled &&
    !status.running &&
    status.ticks === 0 &&
    status.frequency === defaultSpeed.limit;
  useLayoutEffect(() => {
    if (initialize && preset)
      void simulation.changeFrequency(view, preset, "preset").catch(onError);
  }, [initialize, preset, simulation, view, onError]);
  if (!doc || !circuit) return null;
  const dispatch = async (action: RunAction) => {
    const starting = action === "toggle-clock" && !status.running;
    if ((await simulation.run(view, action)) && starting)
      artwork?.focusKeys?.();
  };
  const speed =
    status.frequency && status.frequency !== requestedFrequency(selected)
      ? { limit: status.frequency, full: false }
      : (selected ?? defaultSpeed);
  return (
    <SimulationTransport
      status={status}
      shortcuts={shortcuts}
      run={(action) => void dispatch(action).catch(onError)}
      disabled={disabled}
      speed={
        <SpeedControl
          key={view.scope}
          open={open}
          onOpenChange={onOpenChange}
          disabled={disabled || !!status.unavailable}
          active={status.current}
          running={status.running}
          speed={speed}
          actual={
            status.running ? state.frame?.clock.actualFrequency : undefined
          }
          change={(limit, full) =>
            simulation.changeFrequency(view, limit, full ? "full" : "limit")
          }
        />
      }
    />
  );
}
