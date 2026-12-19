import { useEffect, useState } from "react";
import { useLegacyPanel } from "../peripherals/useLegacyPanel";
import { Button } from "../design/ui";
import { MessagesSquare, History, PanelsTopLeft } from "lucide-react";
import type { FeedbackController } from "./Feedback";
import { UpdatePopover } from "./UpdatePopover";
import { ExternalConnection } from "../external/ExternalConnection";
import { useWorkspaceLayout } from "./WorkspaceLayout";
import { InstanceStatus } from "../simulation/InstanceBar";
import { SimulationTransportRegion } from "../simulation/SimulationTransportRegion";
import { SimulationMenuRegion } from "../simulation/SimulationMenuRegion";
import { CircuitActions } from "../editor/CircuitActions";
import { brandIcon, brandName } from "../../brand";
import { Settings } from "./Settings";
import { FileMenu } from "../workspace/FileMenu";
import { FileTitle } from "../workspace/FileTitle";
import { bindingLabel } from "../shared/shortcuts";
import { tip } from "../shared/Tooltips";
import { readingOnly } from "../workspace/filesStore";
import { useWorkbench } from "../app/provider";
import { useFiles, useShell, useView } from "../app/hooks";

/** The window's title bar: panel toggles, the file title and the menus. */
export function Titlebar({ feedback }: { feedback: FeedbackController }) {
  const { showRight, setShowRight, narrow } = useWorkspaceLayout();
  const { actions } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const legacy = useLegacyPanel();
  const reading = useFiles(readingOnly);
  const right = useShell((state) => state.right);
  const setRight = useShell((state) => state.setRight);
  const [speedOpen, setSpeedOpen] = useState(false);
  useEffect(() => setSpeedOpen(false), [view.scope, reading]);
  const toggle = (tab: "chat" | "changes", trigger: HTMLButtonElement) => {
    // A pointer click on WebKit need not focus a button before opening a drawer.
    if (narrow) trigger.focus({ preventScroll: true });
    setRight(tab);
    setShowRight(!showRight || right !== tab);
  };
  return (
    <header className="titlebar">
      <div className="title-document">
        <img
          className="brand"
          src={brandIcon}
          width="22"
          height="22"
          alt={brandName}
          draggable={false}
        />
        <nav className="main-menus" aria-label="主菜单">
          <FileMenu />
          {!reading && <CircuitActions />}
          {!reading && (
            <SimulationMenuRegion onSpeed={() => setSpeedOpen(true)} />
          )}
        </nav>
        <FileTitle />
      </div>
      {doc && circuit && !reading && (
        <div className="simulation-tools">
          <InstanceStatus />
          <SimulationTransportRegion
            open={speedOpen}
            onOpenChange={setSpeedOpen}
          />
        </div>
      )}
      <div className="title-actions">
        <UpdatePopover feedback={feedback} />
        <Settings feedback={feedback} />
        <ExternalConnection />
        {doc && circuit && !reading && legacy && (
          <Button
            variant={showRight && right === "peripherals" ? "soft" : "ghost"}
            color="gray"
            className="review-toggle"
            aria-label="旧版作品"
            aria-controls="workspace-review"
            data-tip="打开已有的旧版作品"
            aria-expanded={showRight && right === "peripherals"}
            onClick={(event) => {
              if (narrow) event.currentTarget.focus({ preventScroll: true });
              if (showRight && right === "peripherals") setShowRight(false);
              else actions.simulation.openPanel(view);
            }}
          >
            <PanelsTopLeft size={16} />
            <span>旧版作品</span>
          </Button>
        )}
        {doc && !reading && (
          <Button
            variant={showRight && right === "changes" ? "soft" : "ghost"}
            color="gray"
            className="review-toggle"
            aria-label="改动"
            aria-controls="workspace-review"
            data-tip="改动与恢复"
            aria-expanded={showRight && right === "changes"}
            onClick={(event) => toggle("changes", event.currentTarget)}
          >
            <History size={16} />
            <span>改动</span>
          </Button>
        )}
        <Button
          variant={showRight && right === "chat" ? "soft" : "ghost"}
          color="gray"
          className="review-toggle"
          {...tip("AI 助手 · 新建对话", bindingLabel("Mod+Shift+O"))}
          aria-label="AI 助手"
          aria-controls="workspace-review"
          aria-expanded={showRight && right === "chat"}
          onClick={(event) => toggle("chat", event.currentTarget)}
        >
          <MessagesSquare size={16} />
          <span>AI 助手</span>
        </Button>
      </div>
    </header>
  );
}
