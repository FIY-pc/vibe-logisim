import { memo, useLayoutEffect, useRef, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import * as Tabs from "@radix-ui/react-tabs";
import { Group, Panel, Separator } from "react-resizable-panels";
import {
  ArrowLeftRight,
  CornerUpLeft,
  ChevronDown,
  Columns2,
  ListTree,
  Maximize,
  Minus,
  Plus,
  Square,
  X,
} from "lucide-react";
import { useEditor, useSettings, useSimulation, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { Menu, MenuItem } from "../shared/Menu";
import {
  DocumentStrip,
  ReaderContent,
  ReaderSplit,
  useDocumentTabs,
} from "../workspace/DocumentWorkspace";
import { PaneSimulation } from "../simulation/PaneSimulation";
import { InstancePath } from "../simulation/InstanceBar";
import type { ZoomRequest } from "./Canvas";
import { Button, IconButton } from "../design/ui";
import { backFromLocation } from "./location";
import { CanvasRegion } from "./CanvasRegion";
import { instanceLevels } from "./circuitPath";
import {
  activePage,
  chooseInstance,
  closePage,
  mergePages,
  navigatePage,
  pageKey,
  rootOf,
  simulationInstances,
  simulationPath,
  type CircuitPage,
  type PageGroup,
  type Side,
} from "./circuitPages";
import { useCircuitDrag } from "./useCircuitDrag";
import type { PlacementState } from "./usePlacement";

// Radix also uses each value in aria-controls. Circuit names can contain spaces.
const tabId = (page: CircuitPage) => encodeURIComponent(pageKey(page));

// Reporting a new zoom percentage to the header should not draw the canvas twice.
const PaneCanvas = memo(CanvasRegion);

/** If more than one instance can provide values, let the user choose.
 * Opening a concrete part directly from its parent always works, even
 * for a design too large to enumerate all paths in a drop-down. */
function InstancePicker({ page }: { page: CircuitPage }) {
  const { actions } = useWorkbench();
  const view = useView();
  const { doc } = view;
  const run = useSimulation((state) => state.run);
  const pages = useEditor((state) => state.pages);
  const root =
    doc && run && doc.id === run.documentId && doc.revision === run.revision
      ? run.rootCircuit
      : doc?.main;
  const paths = useMemo(
    () =>
      doc && root && !simulationPath(doc, root, page)
        ? simulationInstances(doc, root, rootOf(page), 33).map((prefix) => ({
            circuitName: page.circuitName,
            ancestors: [...prefix.ancestors, ...page.ancestors],
          }))
        : [],
    [doc, root, page],
  );
  if (!paths.length || !doc) return null;
  return (
    <Menu
      label="选择实例"
      className="circuit-instance-picker"
      title="选择实例"
      trigger={
        <>
          <ListTree aria-hidden />
          <span>选择实例</span>
          <ChevronDown size={14} />
        </>
      }
      align="end"
    >
      {paths.slice(0, 32).map((path) => {
        const label = instanceLevels(doc, path)
          .map((level) => level.text)
          .join(" › ");
        return (
          <MenuItem
            key={pageKey(path)}
            title={label}
            onSelect={() =>
              actions.navigation.showPages(
                view,
                chooseInstance(pages, page, path),
              )
            }
          >
            {label}
          </MenuItem>
        );
      })}
      {paths.length > 32 && (
        <MenuItem disabled>更多实例可从上层电路打开</MenuItem>
      )}
    </Menu>
  );
}

function ZoomMenu({
  label,
  active,
  zoom,
  request,
}: {
  label: string;
  active: boolean;
  zoom: number;
  request: (command: ZoomRequest) => void;
}) {
  const fit = useSettings((state) => state.labels.fit);
  return (
    <Menu
      className="circuit-zoom"
      label={`缩放 ${label}`}
      title={`缩放 ${label}`}
      trigger={
        <>
          <span>{Math.round(zoom * 100)}%</span>
          <ChevronDown aria-hidden />
        </>
      }
    >
      <MenuItem
        icon={<Plus />}
        disabled={zoom >= 8}
        onSelect={() => request({ factor: 1.2 })}
      >
        放大
      </MenuItem>
      <MenuItem
        icon={<Minus />}
        disabled={zoom <= 0.05}
        onSelect={() => request({ factor: 1 / 1.2 })}
      >
        缩小
      </MenuItem>
      <MenuItem
        icon={<Maximize />}
        shortcut={active ? fit : null}
        onSelect={() => request({ fit: true })}
      >
        适合窗口
      </MenuItem>
    </Menu>
  );
}

function CircuitPane({
  side,
  group,
  placement,
}: {
  side: Side;
  group: PageGroup;
  placement: PlacementState;
}) {
  const { actions, stores } = useWorkbench();
  const { navigation } = actions;
  const view = useView();
  const pages = useEditor((state) => state.pages);
  const documents = useDocumentTabs(side);
  const { reading, readerValue, materialFocus } = documents;
  const active = !reading && side === pages.focus;
  const drag = useCircuitDrag(view, pages);
  const { tabs, shown } = group;
  const display = useEditor((s) => s.display?.viewport === shown.viewport);
  const located = useEditor((s) => s.location?.page === shown);
  const lastSheet = !pages.right && tabs.length === 1;
  const single = lastSheet && !documents.multiple;
  const value = reading && readerValue ? readerValue : tabId(shown);
  const [zoom, setZoom] = useState(1);
  const [zoomRequest, requestZoom] = useState<ZoomRequest>();
  const pane = useRef<HTMLDivElement>(null);
  const labels = useMemo(() => {
    const paths = new Map(
      [...pages.left.tabs, ...(pages.right?.tabs ?? [])].map((page) => [
        page,
        view.doc
          ? instanceLevels(view.doc, page).map((level) => level.text)
          : [page.circuitName],
      ]),
    );
    return new Map(
      [...paths].map(([page, path]) => {
        // A short caption normally suffices. Reveal more ancestors only
        // when two tabs end in the same name, such as identical ALUs.
        let count = 1;
        while (
          count < path.length &&
          [...paths].some(
            ([other, parts]) =>
              page !== other &&
              parts.slice(-count).join(" › ") ===
                path.slice(-count).join(" › "),
          )
        )
          count++;
        return [
          page,
          { label: path.slice(-count).join(" › "), title: path.join(" › ") },
        ];
      }),
    );
  }, [pages, view.doc]);
  const choose = (page: CircuitPage) => {
    // Focus may already have selected it through Radix before the click.
    const current = stores.editor.getState().pages;
    if (activePage(current) !== page)
      navigation.showPages(view, navigatePage(current, page));
    else if (stores.files.getState().editorFocus !== "circuit")
      stores.files.getState().showCircuit(side);
  };
  const close = (page: CircuitPage) => {
    if (lastSheet) {
      if (!documents.pending && view.doc)
        actions.workspace.requestClose(view.doc);
    } else navigation.showPages(view, closePage(pages, page));
  };
  const selectCanvas = (target: EventTarget) => {
    // The very first pointer press must edit the correct sheet. Do not
    // activate on hover or wheel: each view can be zoomed independently.
    if (
      !active &&
      target instanceof Element &&
      target.closest(".canvas,.display-page")
    )
      flushSync(() => {
        const { place, setPlace } = stores.editor.getState();
        choose(shown);
        // A toolbar tool belongs to the next gesture, which may start
        // in either pane. Loading the template still uses its destination.
        if (place) setPlace(place);
      });
  };
  // When a document is displayed over the other drawing, the drawing
  // tools follow this panel across splitter and workspace resizes.
  useLayoutEffect(() => {
    const current = pane.current;
    const editor = current?.closest<HTMLElement>(".editor");
    if (side !== "right" || !current || !editor) return;
    const measure = () =>
      editor.style.setProperty(
        "--drawing-width",
        current.getBoundingClientRect().width + "px",
      );
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(current);
    return () => {
      resize.disconnect();
      editor.style.removeProperty("--drawing-width");
    };
  }, [side]);
  const sheets = tabs.map((page) => ({
    key: tabId(page),
    name: labels.get(page)!.label,
    title: labels.get(page)!.title,
    activate: () => choose(page),
  }));
  return (
    <Tabs.Root
      ref={pane}
      className="circuit-pane"
      data-side={side}
      data-active={reading ? materialFocus : active && !materialFocus}
      data-material={reading}
      data-single={single}
      value={value}
      onValueChange={(key) =>
        [...sheets, ...documents.tabs]
          .find((tab) => tab.key === key)
          ?.activate()
      }
    >
      <header className="circuit-tab-bar">
        <DocumentStrip
          label={
            pages.right
              ? side === "left"
                ? "左侧标签页"
                : "右侧标签页"
              : "打开的文档"
          }
          active={value}
          sheets={sheets}
          sheetIndex={documents.sheetIndex}
          files={documents.tabs}
        >
          {tabs.map((page) => {
            const key = tabId(page);
            const { label, title } = labels.get(page)!;
            return (
              <div
                className="circuit-tab document-tab"
                key={key}
                onAuxClick={(e) => {
                  if (!single && e.button === 1) {
                    e.preventDefault();
                    close(page);
                  }
                }}
              >
                <Tabs.Trigger
                  value={key}
                  title={view.doc?.path || view.doc?.name}
                  data-tip={title}
                  {...drag(page, () => choose(page), label)}
                  onKeyDown={(e) => {
                    if (!single && e.key === "Delete") {
                      e.preventDefault();
                      close(page);
                    }
                  }}
                >
                  <span className="document-tab-name">{label}</span>
                </Tabs.Trigger>
                {!reading && page === shown && page.ancestors.length > 0 && (
                  <InstancePath page={page} side={side} label={label} />
                )}
                {!single && (
                  <IconButton
                    aria-label={
                      lastSheet
                        ? `关闭文档 ${view.doc?.name}`
                        : `关闭标签页 ${label}`
                    }
                    disabled={lastSheet && documents.pending}
                    data-tip="关闭标签页"
                    onClick={() => close(page)}
                  >
                    <X size={13} />
                  </IconButton>
                )}
              </div>
            );
          })}
        </DocumentStrip>
        {!reading && (
          <>
            <PaneSimulation page={shown} side={side} />
            {located && (
              <Button
                className="location-back"
                variant="ghost"
                aria-label="回到原处"
                data-tip="回到原处 (Esc)"
                onClick={() => backFromLocation(stores)}
              >
                <CornerUpLeft size={15} />
                <span>回到原处</span>
              </Button>
            )}
            <InstancePicker page={shown} />
            {!display && (
              <ZoomMenu
                label={labels.get(shown)!.label}
                active={active}
                zoom={zoom}
                request={requestZoom}
              />
            )}
            {lastSheet ? null : !pages.right ? (
              <IconButton
                aria-label="并排显示"
                data-tip="在右侧显示当前电路"
                onClick={() => navigation.openBeside(view, shown)}
              >
                <Columns2 size={15} />
              </IconButton>
            ) : side === "left" ? (
              <IconButton
                aria-label="交换左右电路"
                data-tip="交换左右电路"
                onClick={() => {
                  if (pages.right)
                    navigation.showPages(view, {
                      ...pages,
                      left: pages.right,
                      right: pages.left,
                      focus: active ? "right" : "left",
                    });
                }}
              >
                <ArrowLeftRight size={15} />
              </IconButton>
            ) : (
              <IconButton
                aria-label="合并标签页"
                data-tip="合并标签页"
                onClick={() => navigation.showPages(view, mergePages(pages))}
              >
                <Square size={15} />
              </IconButton>
            )}
          </>
        )}
        {!pages.right && readerValue && <ReaderSplit split={false} />}
      </header>
      {readerValue && <ReaderContent value={readerValue} visible={reading} />}
      <Tabs.Content
        tabIndex={-1}
        className="circuit-page"
        value={tabId(shown)}
        onPointerDownCapture={(e) => {
          stores.files.getState().setEditorFocus("circuit");
          selectCanvas(e.target);
        }}
        onFocusCapture={(e) => {
          stores.files.getState().setEditorFocus("circuit");
          selectCanvas(e.target);
        }}
      >
        <PaneCanvas
          key={pageKey(shown)}
          placement={placement}
          active={active}
          zoomRequest={zoomRequest}
          onZoomChange={setZoom}
          page={shown}
        />
      </Tabs.Content>
    </Tabs.Root>
  );
}

export function CircuitWorkspace({ placement }: { placement: PlacementState }) {
  const pages = useEditor((state) => state.pages);
  const left = (
    <CircuitPane group={pages.left} side="left" placement={placement} />
  );
  if (!pages.right) return left;
  return (
    <Group className="circuit-panes" id="circuit-panes">
      <Panel id="left-circuit" defaultSize="50%" minSize={215}>
        {left}
      </Panel>
      <Separator className="panel-resizer" aria-label="调整两侧电路宽度" />
      <Panel id="right-circuit" defaultSize="50%" minSize={215}>
        <CircuitPane group={pages.right} side="right" placement={placement} />
      </Panel>
    </Group>
  );
}
