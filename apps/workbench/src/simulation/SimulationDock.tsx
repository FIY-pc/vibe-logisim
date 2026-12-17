import { Button, IconButton } from "../design/ui";
import { X } from "lucide-react";
import { Waveform } from "./Waveform";
import { tip } from "../shared/Tooltips";
import { live, samePath } from "./store";
import { useSimulation, useSimulationState, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** The watched signals of the shown simulation and their waveform. */
export function SimulationDock() {
  const { actions } = useWorkbench();
  const view = useView();
  const { circuit } = view;
  const state = useSimulationState();
  const trace = useSimulation((simulation) => simulation.trace);
  const { run, frame } = state;
  if (!run || !frame || !trace?.signals.length) return null;
  const current = live(state, view);
  // Keep only this instance's cursor and scroll position while its document
  // and run revisions catch up. Never expose a stale reading or controls.
  if (
    !current &&
    (state.navigating ||
      run.documentId !== view.doc?.id ||
      run.revision === view.doc.revision ||
      (frame.rootCircuit ?? run.rootCircuit) !== view.root ||
      frame.circuit !== circuit?.name ||
      !samePath(frame.instancePath, view.instance))
  )
    return null;
  const { recording } = trace;
  if (!recording && !trace.samples.length) return null;
  const labels = Object.fromEntries(
    trace.signals.map((signal) => {
      const component = circuit?.components.find(
        (item) => item.id === signal.componentId,
      );
      return [
        signal.id,
        `${component?.attributes.label || component?.name || signal.componentId} [${signal.port}]`,
      ];
    }),
  );
  return (
    <section
      key={run.runId}
      className="simulation-dock"
      aria-label="观察信号"
      inert={!current}
      style={current ? undefined : { visibility: "hidden" }}
    >
      <header>
        <strong>观察信号</strong>
        <Button
          variant="ghost"
          color="gray"
          onClick={() =>
            void (
              recording
                ? actions.simulation.stopTrace(view)
                : actions.simulation.startTrace(view)
            ).catch(() => {})
          }
        >
          {recording ? "停止记录" : "重新记录"}
        </Button>
        <IconButton
          aria-label="关闭观察信号"
          {...tip("不再观察这些端口")}
          onClick={(event) => {
            // Keyboard focus moves on to the canvas instead of leaving with the panel.
            event.currentTarget
              .closest("main")
              ?.querySelector<HTMLElement>(".canvas:not([data-background])")
              ?.focus({ preventScroll: true });
            actions.simulation.clearWatches(view);
          }}
        >
          <X size={15} />
        </IconButton>
      </header>
      <Waveform key={trace.id} trace={trace} labels={labels} />
    </section>
  );
}
