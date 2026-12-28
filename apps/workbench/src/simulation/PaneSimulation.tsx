import { Popover } from "@radix-ui/themes";
import { useEffect, useId } from "react";
import { ArrowLeft, Info } from "lucide-react";
import {
  useDocuments,
  useEditor,
  useFiles,
  useSimulation,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { Button, Heading } from "../design/ui";
import {
  activePage,
  otherPage,
  rootOf,
  type CircuitPage,
  type Side,
} from "../editor/circuitPages";
import { keepKeys } from "../shared/layer";
import { tip } from "../shared/Tooltips";
import { ofView, samePath, type UnavailableRoot } from "./store";
import { EngineReason } from "./EngineReason";
import { originalRequired } from "./fallback";

export function PaneSimulation({
  page,
  side,
}: {
  page: CircuitPage;
  side: Side;
}) {
  const view = useView();
  const run = useSimulation((s) => s.run);
  const denied = useSimulation((s) => s.unavailableRoots.get(rootOf(page)));
  if (!run || !denied || !ofView({ run }, view)) return null;
  return <Restriction key={run.runId} page={page} side={side} {...denied} />;
}

function Restriction({
  page,
  side,
  reason,
  target,
}: {
  page: CircuitPage;
  side: Side;
} & UnavailableRoot) {
  const { actions, stores } = useWorkbench();
  const view = useView();
  const pages = useEditor((s) => s.pages);
  const covered = useFiles((s) => s.readerMode === "pane");
  const issue = useDocuments((s) => s.compatibilityIssue);
  const peer = !covered && otherPage(pages);
  const description = useId();
  const open = useSimulation((s) => s.explainPage === page);
  const setOpen = (next: boolean) =>
    stores.simulation.setState({ explainPage: next ? page : null });
  useEffect(
    () => () => {
      if (stores.simulation.getState().explainPage === page)
        stores.simulation.setState({ explainPage: null });
    },
    [stores, page],
  );
  const back = useSimulation(({ run, frame }) => {
    if (!run || !frame || activePage(pages) !== page) return;
    if (
      peer &&
      rootOf(peer) === (frame.rootCircuit ?? run.rootCircuit) &&
      peer.circuitName === frame.circuit &&
      samePath(
        peer.ancestors.map((a) => a.id),
        frame.instancePath,
      )
    )
      return;
    return frame.circuit;
  });
  return (
    <>
      {back && (
        <Button
          variant="ghost"
          className="back-to-live"
          aria-label={`返回${back}`}
          {...tip(`返回「${back}」`)}
          onClick={() => actions.navigation.returnToSimulation(view)}
        >
          <ArrowLeft size={14} aria-hidden />
          <span>返回「{back}」</span>
        </Button>
      )}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger>
          <Button
            variant="ghost"
            className="pane-sim-off"
            aria-label="未参与仿真，查看原因"
          >
            <span>未参与仿真</span>
            <span>未仿真</span>
            <Info size={14} aria-hidden />
          </Button>
        </Popover.Trigger>
        <Popover.Content
          className="engine-reason"
          width="320px"
          maxHeight="var(--radix-popover-content-available-height)"
          align="end"
          sideOffset={6}
          collisionPadding={10}
          aria-label="未参与仿真"
          aria-describedby={description}
          onKeyDown={keepKeys}
        >
          <Heading as="h2">「{page.circuitName}」未参与仿真</Heading>
          <div id={description}>
            {target ? (
              <EngineReason target={target} reason={reason} side={side} />
            ) : (
              <p>{reason}</p>
            )}
          </div>
          {issue ? (
            <p>{originalRequired(issue)}</p>
          ) : (
            <div className="join-actions">
              <Button
                variant="soft"
                onClick={() => {
                  setOpen(false);
                  actions.simulation.askRestart(page);
                }}
              >
                {peer ? "一起运行…" : "运行这张图…"}
              </Button>
            </div>
          )}
        </Popover.Content>
      </Popover.Root>
    </>
  );
}
