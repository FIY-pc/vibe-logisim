import { useLayoutEffect, useRef, useMemo } from "react";
import { flushSync } from "react-dom";
import * as Tabs from "@radix-ui/react-tabs";
import { Group, Panel, Separator } from "react-resizable-panels";
import { ArrowLeftRight, ChevronDown, Columns2, Square, X } from "lucide-react";
import { useEditor, useSimulation, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { Menu, MenuItem } from "../shared/Menu";
import { Button, IconButton } from "../design/ui";
import { CanvasRegion } from "./CanvasRegion";
import { instanceLevels } from "./circuitPath";
import {
  activePage,
  chooseInstance,
  closePage,
  instancesIn,
  mergePages,
  openPage,
  pageKey,
  rootOf,
  type CircuitPage,
  type PageGroup,
  type Side,
} from "./circuitPages";
import type { PlacementState } from "./usePlacement";

// Radix also uses each value in aria-controls. Circuit names can contain spaces.
const tabId = (page: CircuitPage) => encodeURIComponent(pageKey(page));

/** If more than one instance can provide values, let the user choose.
 * Opening a concrete part directly from its parent always works, even
 * for a design too large to enumerate all paths in a drop-down. */
function InstancePicker({ page }: { page: CircuitPage }) {
  const { actions } = useWorkbench();
  const view = useView();
  const { doc } = view;
  const run = useSimulation((state) => state.run);
  const pages = useEditor((state) => state.pages);
  const paths = useMemo(
    () =>
      doc &&
      run &&
      doc.id === run.documentId &&
      doc.revision === run.revision &&
      rootOf(page) !== run.rootCircuit
        ? instancesIn(doc, run.rootCircuit, page.circuitName, 33)
        : [],
    [doc, run, page],
  );
  if (!paths.length || !doc) return null;
  return (
    <Menu
      label="选择实例"
      trigger={
        <>
          选择实例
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
  const active = side === pages.focus;
  const { tabs, shown } = group;
  const strip = useRef<HTMLDivElement>(null);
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
    if (activePage(pages) !== page)
      navigation.showPages(view, openPage(pages, page));
  };
  const close = (page: CircuitPage) =>
    navigation.showPages(view, closePage(pages, page));
  const selectCanvas = (target: EventTarget) => {
    // The very first pointer press must edit the correct sheet. Do not
    // activate on hover or wheel: each view can be zoomed independently.
    if (!active && target instanceof Element && target.closest(".canvas"))
      flushSync(() => {
        const { place, setPlace } = stores.editor.getState();
        choose(shown);
        // A toolbar tool belongs to the next gesture, which may start
        // in either pane. Loading the template still uses its destination.
        if (place) setPlace(place);
      });
  };
  useLayoutEffect(() => {
    strip.current
      ?.querySelector('[aria-selected="true"]')
      ?.parentElement?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
      });
  }, [shown]);
  return (
    <Tabs.Root
      className="circuit-pane"
      data-side={side}
      data-active={active}
      value={tabId(shown)}
      onValueChange={(key) => {
        const page = tabs.find((t) => tabId(t) === key);
        if (page) choose(page);
      }}
    >
      <header className="circuit-tab-bar">
        <Tabs.List
          className="circuit-tabs"
          aria-label={
            pages.right
              ? side === "left"
                ? "左侧电路"
                : "右侧电路"
              : "已打开的电路"
          }
          ref={strip}
          onWheel={(e) => {
            if (!e.deltaX && !e.ctrlKey) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {tabs.map((page) => {
            const key = tabId(page);
            const { label, title } = labels.get(page)!;
            return (
              <div
                className="circuit-tab"
                key={key}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    close(page);
                  }
                }}
              >
                <Tabs.Trigger
                  value={key}
                  data-tip={title}
                  onClick={() => {
                    if (page === shown) choose(page);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Delete") {
                      e.preventDefault();
                      close(page);
                    }
                  }}
                >
                  <span>{label}</span>
                </Tabs.Trigger>
                <IconButton
                  aria-label={`关闭标签页 ${label}`}
                  data-tip="关闭标签页"
                  onClick={() => close(page)}
                >
                  <X size={13} />
                </IconButton>
              </div>
            );
          })}
        </Tabs.List>
        <InstancePicker page={shown} />
        {!pages.right ? (
          <Button
            color="gray"
            variant="ghost"
            aria-label="并排显示"
            data-tip="在右侧显示当前电路"
            onClick={() => navigation.openBeside(view, shown)}
          >
            <Columns2 size={15} />
            并排显示
          </Button>
        ) : side === "left" ? (
          <IconButton
            aria-label="交换左右电路"
            data-tip="交换左右电路"
            onClick={() => {
              if (pages.right)
                navigation.showPages(view, {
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
      </header>
      <Tabs.Content
        tabIndex={-1}
        className="circuit-page"
        value={tabId(shown)}
        onPointerDownCapture={(e) => selectCanvas(e.target)}
        onFocusCapture={(e) => selectCanvas(e.target)}
      >
        <CanvasRegion
          key={pageKey(shown)}
          placement={placement}
          active={active}
          page={shown}
        />
      </Tabs.Content>
    </Tabs.Root>
  );
}

export function CircuitWorkspace({ placement }: { placement: PlacementState }) {
  const pages = useEditor((state) => state.pages);
  if (!pages.right && pages.left.tabs.length === 1)
    return (
      <CanvasRegion
        key={pageKey(pages.left.shown)}
        placement={placement}
        page={pages.left.shown}
      />
    );
  const left = (
    <CircuitPane group={pages.left} side="left" placement={placement} />
  );
  if (!pages.right) return left;
  return (
    <Group className="circuit-panes" id="circuit-panes">
      <Panel id="left-circuit" defaultSize="50%" minSize="20%">
        {left}
      </Panel>
      <Separator className="panel-resizer" aria-label="调整两侧电路宽度" />
      <Panel id="right-circuit" defaultSize="50%" minSize="20%">
        <CircuitPane group={pages.right} side="right" placement={placement} />
      </Panel>
    </Group>
  );
}
