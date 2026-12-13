import { useWorkspaceLayout } from "./WorkspaceLayout";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { IconButton } from "../design/ui";
import { useShell, useView, useFiles } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { readingOnly } from "../workspace/filesStore";
import { ChangesRegion } from "../history/ChangesRegion";
import { ChatRegion } from "../conversation/ChatRegion";
import { ConnectionsPanel } from "../editor/ConnectionsPanel";

const panelTabs = [
  ["chat", "对话"],
  ["connections", "连接"],
  ["changes", "改动"],
] as const;

/** The review panel and its conversation, connections and changes tabs. */
export function Aside() {
  const { stores } = useWorkbench();
  const layout = useWorkspaceLayout();
  const right = useShell((state) => state.right);
  const { setRight } = stores.shell.getState();
  const { doc } = useView();
  const folder = useFiles((state) => state.folder);
  const reading = useFiles(readingOnly);
  const tabs = doc && !reading ? panelTabs : panelTabs.slice(0, 1);
  // Opening a circuit or tracing a connection never starts the assistant.
  // Keep the composer, attachments and active turn alive after the first open.
  const chatVisible =
    Boolean(doc || folder) && layout.showRight && right === "chat";
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (chatVisible) setOpened(true);
  }, [chatVisible]);
  return (
    <aside
      id="workspace-review"
      className={"right-panel" + (layout.narrow ? " workspace-drawer" : "")}
      style={{
        display: layout.showRight ? undefined : "none",
      }}
    >
      <div className="review-heading">
        <div className="panel-tabs" role="tablist" aria-label="工作栏">
          {tabs.map(([id, label], index) => (
            <button
              key={id}
              role="tab"
              aria-selected={right === id}
              tabIndex={right === id ? 0 : -1}
              className={right === id ? "active" : ""}
              onClick={() => setRight(id)}
              onKeyDown={(event) => {
                const step =
                  event.key === "ArrowRight"
                    ? 1
                    : event.key === "ArrowLeft"
                      ? -1
                      : 0;
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? tabs.length - 1
                      : step
                        ? (index + step + tabs.length) % tabs.length
                        : -1;
                if (next < 0) return;
                event.preventDefault();
                setRight(tabs[next][0]);
                (
                  event.currentTarget.parentElement?.children[next] as
                    HTMLElement | undefined
                )?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <IconButton
          variant="ghost"
          color="gray"
          data-tip="收起工作栏"
          aria-label="收起工作栏"
          onClick={() => layout.setShowRight(false)}
        >
          <X size={16} />
        </IconButton>
      </div>
      <ConnectionsPanel />
      <ChangesRegion />
      {(chatVisible || opened) && <ChatRegion />}
    </aside>
  );
}
