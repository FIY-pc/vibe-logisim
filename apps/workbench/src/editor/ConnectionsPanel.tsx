import { ReviewClose } from "../shell/ReviewClose";
import { useEditor, useShell } from "../app/hooks";

/** Opened from the circuit menu, a wire or a component. */
export function ConnectionsPanel() {
  const right = useShell((state) => state.right);
  const signalView = useEditor((state) => state.signalView);
  if (right !== "connections") return null;
  return (
    <>
      <div className="trace-heading">
        信号追踪
        <ReviewClose />
      </div>
      {signalView || (
        <div className="quiet-empty">
          选中元件或导线后，Ctrl+点击信号可定位来源。
        </div>
      )}
    </>
  );
}
