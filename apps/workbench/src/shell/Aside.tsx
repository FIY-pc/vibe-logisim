import { useWorkspaceLayout } from "./WorkspaceLayout";
import { useEffect, useState } from "react";
import { panelRoot } from "../simulation/store";
import { useShell, useView, useFiles, useSimulation } from "../app/hooks";
import { ChangesRegion } from "../history/ChangesRegion";
import { ChatRegion } from "../conversation/ChatRegion";
import { PeripheralPanel } from "../peripherals/PeripheralPanel";
import { ConnectionsPanel } from "../editor/ConnectionsPanel";

export function Aside() {
  const layout = useWorkspaceLayout();
  const right = useShell((state) => state.right);
  const view = useView();
  const { doc } = view;
  const request = useShell((s) => s.panelRequest);
  const root = useSimulation((s) => panelRoot(s, view));
  const folder = useFiles((state) => state.folder);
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
      tabIndex={layout.narrow ? -1 : undefined}
      aria-label={
        right === "chat"
          ? "AI 助手面板"
          : right === "changes"
            ? "改动面板"
            : right === "peripherals"
              ? "外设面板"
              : "信号追踪面板"
      }
      className={"right-panel" + (layout.narrow ? " workspace-drawer" : "")}
      style={{
        display: layout.showRight ? undefined : "none",
      }}
    >
      {right === "peripherals" &&
        request?.documentId === doc?.id &&
        request?.root === root &&
        layout.showRight && <PeripheralPanel />}
      <ConnectionsPanel />
      <ChangesRegion />
      {(chatVisible || opened) && <ChatRegion />}
    </aside>
  );
}
