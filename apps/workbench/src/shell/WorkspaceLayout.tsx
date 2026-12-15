import { isComposing } from "../shared/shortcuts";
import { X } from "lucide-react";
import { IconButton } from "../design/ui";
import { useRailTabs, resourceTitles } from "./useRailTabs";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  Group,
  Panel,
  Separator,
  useGroupRef,
  usePanelRef,
} from "react-resizable-panels";
import * as Tabs from "@radix-ui/react-tabs";
import { layoutLimits as limits, type ResourceTab } from "./store";
import { useShell } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { focusOrigin, modalSelector, returnFocusTo } from "../shared/Dialog";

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

function useDrawerFocus(
  group: React.RefObject<HTMLDivElement | null>,
  drawer: string | null,
) {
  // The assistant and change history share one drawer element.
  const reviewTab = useShell((s) =>
    drawer === "workspace-review" ? s.right : null,
  );
  const currentDrawer = useRef<HTMLElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const root = group.current;
    if (!root) return;
    const active = root.ownerDocument.activeElement;
    const next = drawer ? root.querySelector<HTMLElement>("#" + drawer) : null;
    const last = currentDrawer.current;
    currentDrawer.current = next;
    const dialog = active?.closest<HTMLElement>(modalSelector);
    if (next) {
      if (active && next.contains(active)) return;
      if (dialog) {
        // Settings can reveal and hide a drawer again before closing.
        returnFocusTo(dialog, currentDrawer);
      } else {
        if (!last || active?.matches('[aria-controls="workspace-review"]'))
          opener.current = focusOrigin(active);
        next.focus({ preventScroll: true });
      }
    } else if (last) {
      const target = opener.current;
      opener.current = null;
      if (dialog && target?.isConnected && !last.getClientRects().length) {
        returnFocusTo(dialog, target);
        return;
      }
      if (
        active !== document.body &&
        (!last.contains(active) || last.getClientRects().length)
      )
        return;
      if (target?.isConnected && !target.closest("[hidden],[inert]"))
        target.focus({ preventScroll: true });
      if (
        document.activeElement === document.body ||
        last.contains(document.activeElement)
      )
        root
          .querySelector<HTMLElement>(".canvas:not([data-background])")
          ?.focus({ preventScroll: true });
    }
  }, [drawer, group, reviewTab]);

  useLayoutEffect(() => {
    const panel = drawer ? group.current?.querySelector("#" + drawer) : null;
    if (!panel) return;
    // The edited field can end up below the split, even when only height changes.
    const observer = new ResizeObserver(() => {
      const active = document.activeElement;
      if (active && active !== panel && panel.contains(active))
        active.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [drawer, group]);
}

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
  const drawer = !layout.narrow
    ? null
    : railAvailable && layout.showExplorer
      ? "workspace-projects"
      : reviewAvailable && layout.showRight
        ? "workspace-review"
        : null;
  // The titlebar stays available above the shade. Keep both panels mounted
  // (including unfinished fields), but exclude the covered editor from Tab
  // navigation and from pointer or keyboard edits.
  useDrawerFocus(group, drawer);
  return (
    <div
      className="workspace"
      ref={layout.workspace}
      onKeyDown={
        drawer
          ? (event) => {
              if (
                event.key !== "Escape" ||
                event.defaultPrevented ||
                isComposing(event.nativeEvent) ||
                !event.currentTarget.contains(event.target as Node)
              )
                return;
              event.preventDefault();
              layout.closeDrawers();
            }
          : undefined
      }
    >
      {drawer && (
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
          inert={!!drawer}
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
 * lower area optionally keeps one of the three visible. */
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
  const { resourceOrder, docked, inspectorHeight, navigationHeight } =
    layout.layout;
  const inspectorCollapsed = reading || layout.layout.inspectorCollapsed;
  const split = hasCircuit && !reading ? docked : null;
  const top = resourceOrder.filter((id) => id !== split);
  const tab =
    !hasCircuit || reading
      ? "files"
      : resourceTab === split
        ? top[0]
        : resourceTab;
  const tabs = useRailTabs(layout, tab, onResourceTab, hasCircuit && !reading);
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
      {split !== "circuits" && (
        <header>
          <span>电路 · {pageCount}</span>
          <div>{navigatorActions}</div>
        </header>
      )}
      <div className="rail-section-content">{navigation}</div>
    </section>
  );
  const content = {
    files,
    components: hasCircuit && palette,
    circuits: hasCircuit && pages,
  };
  return (
    <aside
      id="workspace-projects"
      tabIndex={layout.narrow ? -1 : undefined}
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
            {...tabs.events}
            value={tab}
            onValueChange={(id) => onResourceTab(id as ResourceTab)}
          >
            {hasCircuit && (
              <div className="rail-heading">
                <Tabs.List className="resource-tabs" aria-label="项目资源">
                  {top.map((id) => (
                    <Tabs.Trigger
                      key={id}
                      value={id}
                      {...tabs.handle(id)}
                      data-insert={
                        (tabs.drop &&
                          "before" in tabs.drop &&
                          tabs.drop.before === id) ||
                        undefined
                      }
                    >
                      {resourceTitles[id]}
                    </Tabs.Trigger>
                  ))}
                  {tabs.drop && "before" in tabs.drop && !tabs.drop.before && (
                    <span className="rail-insert-end" />
                  )}
                </Tabs.List>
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
                {top.map((id) => (
                  <Tabs.Content
                    key={id}
                    forceMount
                    hidden={tab !== id}
                    value={id}
                    tabIndex={-1}
                    className={`rail-section resource-pane${id === "files" ? " rail-files" : ""}`}
                  >
                    {content[id]}
                  </Tabs.Content>
                ))}
              </Panel>
              {split && (
                <>
                  <Separator
                    className="row-resizer"
                    aria-label="调整分栏高度"
                  />
                  <Panel
                    id="pages"
                    className="rail-section-panel"
                    minSize={95}
                    defaultSize={`${navigationHeight * 100}%`}
                  >
                    <section className="rail-section rail-docked">
                      <header>
                        <button type="button" {...tabs.handle(split)}>
                          {resourceTitles[split]}
                          {split === "circuits" && ` · ${pageCount}`}
                        </button>
                        {split === "circuits" && <div>{navigatorActions}</div>}
                        <IconButton
                          variant="ghost"
                          color="gray"
                          data-tip="合并到上方"
                          aria-label="合并到上方"
                          onClick={() => tabs.merge(split)}
                        >
                          <X size={14} />
                        </IconButton>
                      </header>
                      <div
                        className={`resource-pane${split === "files" ? " rail-files" : ""}`}
                      >
                        {content[split]}
                      </div>
                    </section>
                  </Panel>
                </>
              )}
            </Group>
            {tabs.drop && (
              <div
                aria-hidden
                className={`rail-drop ${"below" in tabs.drop ? "below" : "above"}`}
              >
                {"below" in tabs.drop ? "放在下方" : "放到标签栏"}
              </div>
            )}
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
