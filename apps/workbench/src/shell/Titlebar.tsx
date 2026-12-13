import { Button, IconButton } from "../design/ui";
import { PanelLeft, MessagesSquare, History } from "lucide-react";
import type { FeedbackController } from "./Feedback";
import { UpdatePopover } from "./UpdatePopover";
import { ExternalConnection } from "../external/ExternalConnection";
import { useWorkspaceLayout } from "./WorkspaceLayout";
import { SimulationMenuRegion } from "../simulation/SimulationMenuRegion";
import { CircuitActions } from "../editor/CircuitActions";
import { FileMenu, SettingsMenu } from "../workspace/FileMenu";
import { FileTitle } from "../workspace/FileTitle";
import { bindingLabel } from "../shared/shortcuts";
import { tip } from "../shared/Tooltips";
import { readingOnly } from "../workspace/filesStore";
import { useFiles, useSettings, useShell, useView } from "../app/hooks";

/** The window's title bar: panel toggles, the file title and the menus. */
export function Titlebar({ feedback }: { feedback: FeedbackController }) {
  const { showExplorer, setShowExplorer, showRight, setShowRight } =
    useWorkspaceLayout();
  const shortcuts = useSettings((state) => state.labels);
  const { doc } = useView();
  const reading = useFiles(readingOnly);
  const right = useShell((state) => state.right);
  const setRight = useShell((state) => state.setRight);
  const toggle = (tab: "chat" | "changes") => {
    setRight(tab);
    setShowRight(!showRight || right !== tab);
  };
  return (
    <header className="titlebar">
      <IconButton
        className="icon-button project-toggle"
        {...tip("展开 / 收起项目栏", shortcuts.rail)}
        aria-label="展开 / 收起项目栏"
        aria-controls="workspace-projects"
        aria-expanded={showExplorer}
        onClick={() => setShowExplorer((shown) => !shown)}
      >
        <PanelLeft size={16} />
      </IconButton>
      <div className="brand">
        <svg aria-hidden="true" viewBox="0 0 38 38">
          <path d="M4 10h10v9h10v9h10" />
          <circle cx="4" cy="10" r="2.3" />
          <circle cx="14" cy="19" r="2.3" />
          <circle cx="24" cy="28" r="2.3" />
          <circle cx="34" cy="28" r="2.3" />
        </svg>
        <span>Vibe Logisim</span>
      </div>
      <nav className="main-menus" aria-label="主菜单">
        <FileMenu />
        {!reading && <CircuitActions />}
        {!reading && <SimulationMenuRegion />}
      </nav>
      <FileTitle />
      <div className="title-actions">
        <UpdatePopover feedback={feedback} />
        <SettingsMenu feedback={feedback} />
        <ExternalConnection />
        {doc && !reading && (
          <Button
            variant={showRight && right === "changes" ? "soft" : "ghost"}
            color="gray"
            className="review-toggle"
            aria-label="改动"
            aria-controls="workspace-review"
            data-tip="改动与恢复"
            aria-expanded={showRight && right === "changes"}
            onClick={() => toggle("changes")}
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
          onClick={() => toggle("chat")}
        >
          <MessagesSquare size={16} />
          <span>AI 助手</span>
        </Button>
      </div>
    </header>
  );
}
