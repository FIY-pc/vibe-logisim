import { Popover } from "@radix-ui/themes";
import { LocateFixed } from "lucide-react";
import type { FallbackTarget } from "../../../../sdk/typescript/index.ts";
import { useWorkbench } from "../app/provider";
import { useSimulation, useView } from "../app/hooks";
import { currentView } from "../app/view";
import { ActionRow } from "../design/ui";
import type { Side } from "../editor/circuitPages";
import { componentLabel } from "../editor/componentLabels";
import { showLocation } from "../editor/location";
import { resolveFallback } from "./fallback";

/** Only a structured, current target makes the explanation interactive. */
export function EngineReason({
  target,
  reason,
  side,
}: {
  target: FallbackTarget;
  reason: string;
  side?: Side;
}) {
  const { stores } = useWorkbench();
  const run = useSimulation((s) => s.run);
  const { doc } = useView();
  const resolved = resolveFallback(doc, target);
  if (!run || !resolved) return <p>{reason}</p>;
  const { part, path } = resolved;
  const kind = componentLabel(resolved.doc, part);
  const label = part.attributes.label?.trim();
  const title = label && label !== kind ? `${kind}「${label}」` : kind;
  const { x, y } = part.location;
  const coordinate = `（${x}, ${y}）`;
  const opening = stores.documents.getState().opening(target.documentId);
  const locate = () => {
    const view = currentView(stores);
    const current = stores.simulation.getState().run;
    const dest = resolveFallback(view.doc, target);
    if (
      !opening ||
      stores.documents.getState().opening(target.documentId) !== opening ||
      !dest?.path ||
      current?.runId !== run.runId ||
      current.revision !== target.revision
    ) {
      stores.notices.getState().setNotice("当前电路或运行已变化，无法定位。");
      return;
    }
    showLocation(
      stores,
      {
        id: target.documentId,
        revision: target.revision,
        root: target.rootCircuit,
        instance: dest.path.ancestors.map((step) => step.id),
        circuit: target.circuit,
        items: [{ kind: "component", id: part.id, x, y, width: 0, height: 0 }],
      },
      false,
      side ?? stores.editor.getState().pages.focus,
    );
  };
  return (
    <>
      <p>{target.reason.replace(/。$/, "")}。</p>
      {path ? (
        <Popover.Close>
          <ActionRow
            className="engine-location"
            aria-label={`定位${target.circuit}中的${title}`}
            onClick={() => requestAnimationFrame(locate)}
          >
            <LocateFixed size={15} aria-hidden />
            <span>
              {target.circuit}
              <span className="engine-chevron">›</span>
              {title}
            </span>
            <span className="engine-coordinates">{coordinate}</span>
          </ActionRow>
        </Popover.Close>
      ) : (
        <p>
          「{target.circuit}」中的{title}
          <span className="engine-coordinates">{coordinate}</span>有多个实例。
        </p>
      )}
    </>
  );
}
