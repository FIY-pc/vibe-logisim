import type { Stores } from "../app/createWorkbench";
import type { View } from "../app/view";
import type { LiveComponent } from "../generated/LiveComponent";
import { live } from "./store";

export interface AssignmentReceipt {
  runId: string;
  startedAt: number;
  commandSequence: number;
}

/** An acknowledgement and its frame can arrive in either order. Read the
 * merged state, and reject a frame after an intervening command or restart.
 * Observing the existing run must not reset it to make an output agree. */
export function observeAssignment(
  store: Stores["simulation"],
  view: View,
  pins: Record<string, boolean>,
  receipt: AssignmentReceipt,
) {
  return new Promise<Record<string, LiveComponent>>((resolve, reject) => {
    const finish = (error?: string) => {
      clearTimeout(timer);
      unsubscribe();
      if (error) reject(new Error(error));
      else resolve(store.getState().components);
    };
    const inspect = () => {
      const state = store.getState();
      const current = live(state, view);
      if (!current || current.run.runId !== receipt.runId) return;
      const { run, frame } = current;
      if (frame.commandSequence < receipt.commandSequence) return;
      if (
        run.documentPath !== view.doc?.path ||
        (frame.rootCircuit ?? run.rootCircuit) !== view.circuit?.name ||
        frame.commandSequence !== receipt.commandSequence ||
        Object.entries(pins).some(
          ([id, high]) => state.components[id]?.input !== (high ? "1" : "0"),
        )
      ) {
        finish("仿真输入已变化，无法确认本次结果。");
        return;
      }
      const { clock } = frame;
      if (
        clock.pending ||
        clock.running ||
        clock.oscillating ||
        clock.failure ||
        !clock.automatic
      ) {
        finish("已送入输入，但电路没有稳定。请在画布检查仿真状态。");
        return;
      }
      finish();
    };
    const unsubscribe = store.subscribe(inspect);
    const timer = setTimeout(
      () => finish("输入已送出，未能确认对应的仿真画面。请关闭后查看画布。"),
      6000,
    );
    inspect();
  });
}
