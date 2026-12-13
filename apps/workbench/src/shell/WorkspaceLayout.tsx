import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  Group,
  Panel,
  Separator,
  useGroupRef,
  usePanelRef,
} from "react-resizable-panels";
import * as Tabs from "@radix-ui/react-tabs";
import { PanelsTopLeft, Rows2 } from "lucide-react";
import { IconButton } from "../design/ui";
import { layoutLimits as limits, type ResourceTab } from "./store";
import { useShell } from "../app/hooks";
import { useWorkbench } from "../app/provider";
/** The workspace frame's layout, read from the shell store. */
export function useWorkspaceLayout() {
  const {
    setLayout,
    setSide,
    closeDrawers,
    revealInspector,
    revealFiles,
    revealNavigator,
    workspaceRef,
  } = useWorkbench().stores.shell.getState();
  const layout = useShell((state) => state.layout);
  const narrow = useShell((state) => state.narrow);
  const visible = useShell((state) => state.visible);
  const drawer = useShell((state) => state.drawer);
  return {
    layout,
    setLayout,
    narrow,
    workspace: workspaceRef,
    showExplorer: narrow ? drawer === "rail" : visible.rail,
    showRight: narrow ? drawer === "review" : visible.review,
    setShowExplorer: (v: boolean | ((shown: boolean) => boolean)) =>
      setSide("rail", v),
    setShowRight: (v: boolean | ((shown: boolean) => boolean)) =>
      setSide("review", v),
    closeDrawers,
    revealInspector,
    revealFiles,
    revealNavigator,
  };
}
export type WorkspaceLayout = ReturnType<typeof useWorkspaceLayout>;
/** Panel geometry belongs to the resize library; the shell owns visibility and
 * the user's preferred pixel widths. Keep children mounted across drawer mode. */
export function WorkspacePanels({
  layout,
  rail,
  railAvailable = true,
  reviewAvailable = true,
  children,
  review,
}: {
  layout: WorkspaceLayout;
  rail: ReactNode;
  railAvailable?: boolean;
  reviewAvailable?: boolean;
  children: ReactNode;
  review: ReactNode;
}) {
  const initial = useRef(layout.layout).current;
  const group = useRef<HTMLDivElement>(null);
  const groupApi = useGroupRef();
  const previousFrame = useRef("");
  const railOpen = railAvailable && !layout.narrow && layout.showExplorer;
  const reviewOpen = reviewAvailable && !layout.narrow && layout.showRight;
  return (
    <div className="workspace" ref={layout.workspace}>
      {layout.narrow &&
        ((railAvailable && layout.showExplorer) ||
          (reviewAvailable && layout.showRight)) && (
          <button
            className="workspace-shade"
            aria-label="关闭侧栏"
            onClick={layout.closeDrawers}
          />
        )}
      <Group
        id="workspace-columns"
        elementRef={group}
        groupRef={groupApi}
        className="workspace-columns"
        style={{ overflow: "visible" }}
        disabled={layout.narrow}
        onLayoutChanged={(sizes, { isUserInteraction, requestedLayout }) => {
          const element = group.current;
          if (!element) return;
          const separators = Array.from(element.children).filter((child) =>
            child.hasAttribute("data-separator"),
          );
          const available =
            element.clientWidth -
            separators.reduce(
              (sum, child) => sum + (child as HTMLElement).offsetWidth,
              0,
            );
          if (!available) return;
          const frame = `${available}:${railOpen}:${reviewOpen}`;
          if (!isUserInteraction && previousFrame.current !== frame) {
            previousFrame.current = frame;
            // Restore the requested pixels when the drawer/visibility context
            // changes; the library applies all current constraints.
            const rail = railOpen ? (layout.layout.rail / available) * 100 : 0;
            const review = reviewOpen
              ? (layout.layout.review / available) * 100
              : 0;
            // Wait for Panel registration to publish the new constraints.
            queueMicrotask(() => {
              if (previousFrame.current === frame)
                groupApi.current?.setLayout({
                  rail,
                  editor: 100 - rail - review,
                  review,
                });
            });
            return;
          }
          previousFrame.current = frame;
          if (!isUserInteraction || layout.narrow) return;
          const pixelsPerPercent = available / 100;
          const requested = requestedLayout ?? sizes;
          layout.setLayout((old) => ({
            ...old,
            ...(railOpen ? { rail: requested.rail * pixelsPerPercent } : {}),
            ...(reviewOpen
              ? { review: requested.review * pixelsPerPercent }
              : {}),
          }));
        }}
      >
        <Panel
          id="rail"
          className="workspace-side"
          style={{ overflow: "visible" }}
          defaultSize={initial.rail}
          minSize={railOpen ? limits.rail[0] : 0}
          maxSize={railOpen ? limits.rail[1] : 0}
          groupResizeBehavior="preserve-pixel-size"
        >
          {rail}
        </Panel>
        <Separator
          className="panel-resizer"
          aria-label="调整项目栏宽度"
          disabled={!railOpen}
          style={{ display: railOpen ? undefined : "none" }}
        />
        <Panel
          id="editor"
          className="workspace-center"
          minSize={layout.narrow ? 0 : 440}
        >
          {children}
        </Panel>
        <Separator
          className="panel-resizer"
          aria-label="调整工作栏宽度"
          disabled={!reviewOpen}
          style={{ display: reviewOpen ? undefined : "none" }}
        />
        <Panel
          id="review"
          className="workspace-side"
          style={{
            overflow: "visible",
            visibility: reviewAvailable ? undefined : "hidden",
          }}
          inert={!reviewAvailable}
          defaultSize={initial.review}
          minSize={reviewOpen ? limits.review[0] : 0}
          maxSize={reviewOpen ? limits.review[1] : 0}
          groupResizeBehavior="preserve-pixel-size"
        >
          {review}
        </Panel>
      </Group>
    </div>
  );
}

/** Keep the file tree and palette mounted when switching resources. The
 * optional split retains a circuit list alongside either of them. */
export function WorkspaceRail({
  layout,
  hasCircuit,
  hasInspector,
  reading = false,
  onReturn,
  pageCount,
  resourceTab,
  onResourceTab,
  files,
  palette,
  navigation,
  inspector,
  navigatorActions,
  inspectorActions,
}: {
  layout: WorkspaceLayout;
  hasCircuit: boolean;
  hasInspector: boolean;
  reading?: boolean;
  onReturn?: () => void;
  pageCount: number;
  resourceTab: ResourceTab;
  onResourceTab: (tab: ResourceTab) => void;
  files: ReactNode;
  palette: ReactNode;
  navigation: ReactNode;
  inspector: ReactNode;
  navigatorActions: ReactNode;
  inspectorActions: ReactNode;
}) {
  const { splitNavigation, inspectorHeight, navigationHeight } = layout.layout;
  const inspectorCollapsed = reading || layout.layout.inspectorCollapsed;
  const split = hasCircuit && splitNavigation && !reading;
  const tab =
    !hasCircuit || reading
      ? "files"
      : split && resourceTab === "circuits"
        ? "components"
        : resourceTab;
  const details = hasCircuit && hasInspector;
  const inspectorPanel = usePanelRef();
  const wasCollapsed = useRef(inspectorCollapsed);
  useLayoutEffect(() => {
    const restore = wasCollapsed.current && !inspectorCollapsed;
    wasCollapsed.current = inspectorCollapsed;
    if (!restore || !details) return;
    // Restore the previous height without remounting uncommitted fields.
    const panel = inspectorPanel.current;
    queueMicrotask(() => {
      if (
        panel &&
        inspectorPanel.current === panel &&
        panel.getSize().inPixels > 0
      )
        panel.resize(`${inspectorHeight * 100}%`);
    });
  }, [details, inspectorCollapsed, inspectorHeight, inspectorPanel]);
  const pages = (
    <section className="rail-section rail-navigation">
      <header>
        <span>电路 · {pageCount}</span>
        <div>{navigatorActions}</div>
      </header>
      <div className="rail-section-content">{navigation}</div>
    </section>
  );
  const toggleSplit = () => {
    if (resourceTab === "circuits") onResourceTab("components");
    layout.setLayout((old) => ({ ...old, splitNavigation: !split }));
  };
  return (
    <aside
      id="workspace-projects"
      className={`explorer workspace-rail${layout.narrow ? " workspace-drawer" : ""}`}
      style={{ display: layout.showExplorer ? undefined : "none" }}
      aria-label="项目栏"
    >
      <Group
        id="rail-areas"
        orientation="vertical"
        className="rail-areas"
        onLayoutChanged={({ inspector }, { isUserInteraction }) => {
          if (
            isUserInteraction &&
            details &&
            !inspectorCollapsed &&
            inspector > 0 &&
            inspector < 100
          )
            layout.setLayout((old) => ({
              ...old,
              inspectorHeight: inspector / 100,
            }));
        }}
      >
        <Panel
          id="resources"
          minSize={split ? 234 : 110}
          className="rail-section-panel"
        >
          <Tabs.Root
            className="rail-resources"
            value={tab}
            onValueChange={(id) => onResourceTab(id as ResourceTab)}
          >
            {hasCircuit && (
              <div className="rail-heading">
                <Tabs.List className="resource-tabs" aria-label="项目资源">
                  {!split && <Tabs.Trigger value="circuits">电路</Tabs.Trigger>}
                  <Tabs.Trigger value="components">元件</Tabs.Trigger>
                  <Tabs.Trigger value="files">文件</Tabs.Trigger>
                </Tabs.List>
                <IconButton
                  variant="ghost"
                  disabled={reading}
                  aria-label="分栏显示电路列表"
                  aria-pressed={split}
                  data-tip={split ? "恢复单栏浏览" : "在下方同时显示电路列表"}
                  onClick={toggleSplit}
                >
                  {split ? (
                    <PanelsTopLeft aria-hidden />
                  ) : (
                    <Rows2 aria-hidden />
                  )}
                </IconButton>
              </div>
            )}
            <Group
              id="rail-browsers"
              className="rail-browsers"
              orientation="vertical"
              onLayoutChanged={({ pages }, { isUserInteraction }) => {
                if (isUserInteraction && split && pages > 0 && pages < 100)
                  layout.setLayout((old) => ({
                    ...old,
                    navigationHeight: pages / 100,
                  }));
              }}
            >
              <Panel id="browser" minSize={90} className="rail-section-panel">
                <Tabs.Content
                  forceMount
                  hidden={tab !== "files"}
                  value="files"
                  tabIndex={-1}
                  className="rail-section rail-files resource-pane"
                >
                  {files}
                </Tabs.Content>
                <Tabs.Content
                  forceMount
                  hidden={tab !== "components"}
                  value="components"
                  tabIndex={-1}
                  className="rail-section resource-pane"
                >
                  {hasCircuit && palette}
                </Tabs.Content>
                {!split && hasCircuit && (
                  <Tabs.Content
                    forceMount
                    hidden={tab !== "circuits"}
                    value="circuits"
                    tabIndex={-1}
                    className="rail-section resource-pane"
                  >
                    {pages}
                  </Tabs.Content>
                )}
              </Panel>
              {split && (
                <>
                  <Separator
                    className="row-resizer"
                    aria-label="调整资源与电路区域高度"
                  />
                  <Panel
                    id="pages"
                    className="rail-section-panel"
                    minSize={95}
                    defaultSize={`${navigationHeight * 100}%`}
                  >
                    {pages}
                  </Panel>
                </>
              )}
            </Group>
          </Tabs.Root>
        </Panel>
        {details && (
          <>
            <Separator
              className="row-resizer"
              disabled={inspectorCollapsed}
              aria-label="调整浏览区域与属性区域高度"
            />
            <Panel
              id="inspector"
              panelRef={inspectorPanel}
              className="rail-section-panel"
              minSize={inspectorCollapsed ? 44 : 112}
              maxSize={inspectorCollapsed ? 44 : undefined}
              defaultSize={
                inspectorCollapsed ? 44 : `${inspectorHeight * 100}%`
              }
            >
              <section className="rail-section rail-inspector">
                <header>
                  <button
                    className="section-toggle"
                    aria-expanded={!inspectorCollapsed}
                    onClick={
                      reading
                        ? onReturn
                        : () =>
                            layout.setLayout((old) => ({
                              ...old,
                              inspectorCollapsed: !old.inspectorCollapsed,
                            }))
                    }
                  >
                    {reading ? "返回电路查看属性" : "属性与接口"}
                  </button>
                  {!reading && inspectorActions}
                </header>
                <div
                  className="rail-section-content"
                  hidden={inspectorCollapsed}
                >
                  {inspector}
                </div>
              </section>
            </Panel>
          </>
        )}
      </Group>
    </aside>
  );
}
