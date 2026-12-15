import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { Group, Panel, Separator } from "react-resizable-panels";
import {
  AlertTriangle,
  CircuitBoard,
  ChevronDown,
  Check,
  PanelRight,
  FileText,
  Square,
  X,
} from "lucide-react";
import { Menu, MenuItem } from "../shared/Menu";
import { IconButton } from "../design/ui";
import {
  useDocuments,
  useEditor,
  useFiles,
  useShell,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { readingOnly } from "./filesStore";
import { requiresCopy } from "./documents";
import { FilePreviewRegion } from "./FilePreviewRegion";
import { readerKey } from "./reader/types";

interface Tab {
  key: string;
  title: string;
  name: string;
  icon?: ReactNode;
  activate(): void;
}
interface FileTab extends Tab {
  close(): void;
  dirty?: boolean;
  disabled?: boolean;
}

export function DocumentWorkspace({ children }: { children: ReactNode }) {
  const { actions, stores } = useWorkbench();
  const view = useView();
  const pages = useEditor((state) => state.pages);
  const mode = useFiles((state) => state.readerMode);
  const reading = useFiles(readingOnly);
  const materialOnly = useFiles((state) => !!state.preview && !view.doc);

  const workspace = useRef<HTMLDivElement>(null);
  const focusedFile = useRef<Element | null>(null);
  // A file trigger disappears when its sheets take its place. Restore
  // keyboard focus to the selected sheet so arrow navigation can continue.
  useLayoutEffect(() => {
    const previous = focusedFile.current;
    if (!previous || previous.isConnected) return;
    focusedFile.current = null;
    if (document.activeElement === document.body)
      workspace.current
        ?.querySelector<HTMLElement>(
          '.circuit-pane[data-active="true"] .circuit-tab [aria-selected="true"]',
        )
        ?.focus({ preventScroll: true });
  }, [view.doc?.id]);

  // The reader occupies the left group. All drawing commands must already
  // target the remaining sheet before the next pointer or keyboard gesture.
  useLayoutEffect(() => {
    if (materialOnly) {
      stores.files.setState({ readerMode: "single", editorFocus: "material" });
      return;
    }
    if (mode !== "pane") return;
    const files = stores.files.getState();
    if (!pages.right) {
      files.setReaderMode("single");
    } else if (pages.focus === "left") {
      actions.navigation.showPages(view, { ...pages, focus: "right" });
      files.setEditorFocus("material");
    }
  }, [materialOnly, mode, pages, view, actions, stores]);
  return (
    <div
      ref={workspace}
      onFocusCapture={(event) => {
        focusedFile.current = event.target.closest('.file-tab [role="tab"]');
      }}
      className="document-workspace"
      data-layout={mode}
      data-reading={reading}
    >
      {children}
    </div>
  );
}

/** A circuit file is represented by its actual sheets. Only other files
 * need a file-level tab. Materials normally live alongside the left sheets. */
export function useDocumentTabs(group: "left" | "right" | "reader") {
  const { actions, stores } = useWorkbench();
  const view = useView();
  const { doc } = view;
  const docs = useDocuments((state) => state.docs);
  const sourceStatuses = useDocuments((state) => state.sourceStatuses);
  const pending = useShell((state) => state.pending);
  const readers = useFiles((state) => state.readers);
  const preview = useFiles((state) => state.preview);
  const mode = useFiles((state) => state.readerMode);
  const focus = useFiles((state) => state.editorFocus);
  const files = stores.files.getState();
  const split = mode === "split" && !!doc && !!preview;
  const withReader = group === "reader" || (group === "left" && !split);
  const reading =
    withReader &&
    !!preview &&
    (group === "reader" || mode === "pane" || focus === "material");
  const readerValue =
    withReader && preview
      ? "material:" + encodeURIComponent(readerKey(preview))
      : null;
  const tabs: FileTab[] = [];
  let sheetIndex = 0;
  if (group === "left") {
    for (const item of docs) {
      if (item.id === doc?.id) {
        sheetIndex = tabs.length;
        continue;
      }
      tabs.push({
        key: "circuit:" + encodeURIComponent(item.id),
        name: item.name,
        title: item.path || item.name,
        dirty: item.dirty,
        disabled: !!pending,
        icon: requiresCopy({ sourceStatuses }, item) ? (
          <AlertTriangle
            size={15}
            aria-label="原文件已变化或无法读取"
            color="var(--amber-11)"
          />
        ) : (
          <CircuitBoard size={15} />
        ),
        activate() {
          if (stores.documents.getState().active !== item.id)
            actions.navigation.activateDocument(view, item);
        },
        close: () => actions.workspace.requestClose(item),
      });
    }
  }
  if (withReader) {
    for (const file of readers) {
      tabs.push({
        key: "material:" + encodeURIComponent(readerKey(file)),
        name: file.name,
        title: file.path || file.name,
        icon: file.snapshot ? (
          <AlertTriangle
            size={15}
            aria-label="正在显示旧版资料"
            color="var(--amber-11)"
          />
        ) : (
          <FileText size={15} />
        ),
        activate() {
          stores.notices.getState().clearFileError("open");
          files.setPreview(file);
          void actions.workspace.checkReader(file);
        },
        close: () => files.closeReader(readerKey(file)),
      });
    }
  }
  return {
    tabs,
    sheetIndex,
    reading,
    readerValue,
    split,
    materialFocus: focus === "material",
    multiple: docs.length > 1 || !!preview,
    pending: !!pending,
  };
}

function FileTrigger({ tab }: { tab: FileTab }) {
  const { stores } = useWorkbench();
  return (
    <div
      className="document-tab file-tab"
      onAuxClick={(event) => {
        if (event.button === 1 && !tab.disabled) {
          event.preventDefault();
          tab.close();
        }
      }}
    >
      <Tabs.Trigger
        value={tab.key}
        title={tab.title}
        onClick={(event) => {
          if (event.currentTarget.getAttribute("aria-selected") === "true")
            stores.files.getState().setEditorFocus("material");
        }}
        onKeyDown={(event) => {
          if (event.key === "Delete" && !tab.disabled) {
            event.preventDefault();
            tab.close();
          }
        }}
      >
        {tab.icon}
        <span className="document-tab-name">{tab.name}</span>
        {tab.dirty && (
          <span className="dirty-dot" role="img" aria-label="有未保存的修改" />
        )}
      </Tabs.Trigger>
      <IconButton
        aria-label={`关闭文档 ${tab.name}`}
        disabled={tab.disabled}
        onClick={tab.close}
      >
        <X size={13} />
      </IconButton>
    </div>
  );
}

/** One roving tab list and one overflow menu for the whole group. */
export function DocumentStrip({
  label,
  active,
  sheets = [],
  sheetIndex = 0,
  files,
  children,
}: {
  label: string;
  active: string;
  sheets?: Tab[];
  sheetIndex?: number;
  files: FileTab[];
  children?: ReactNode;
}) {
  const [overflow, setOverflow] = useState(false);
  const picker = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Expanding a file into its sheet tabs must not reorder open files.
  const before = files.slice(0, sheetIndex);
  const after = files.slice(sheetIndex);
  const count = sheets.length + files.length;
  useLayoutEffect(() => {
    const tabs = list.current;
    if (!tabs) return;
    const measure = () => {
      // Include the control's own width to prevent hysteresis after resizing.
      const extra = picker.current
        ? picker.current.offsetWidth +
          (parseFloat(getComputedStyle(tabs.parentElement!).columnGap) || 0)
        : 0;
      setOverflow(count > 1 && tabs.scrollWidth > tabs.clientWidth + extra + 1);
      tabs
        .querySelector('[aria-selected="true"]')
        ?.parentElement?.scrollIntoView?.({
          block: "nearest",
          inline: "nearest",
        });
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(tabs);
    for (const tab of tabs.children) resize.observe(tab);
    return () => resize.disconnect();
  }, [active, count]);
  return (
    <>
      <Tabs.List
        ref={list}
        className={`document-tabs${sheets.length ? " circuit-tabs" : ""}`}
        data-overflow={overflow}
        aria-label={label}
        onFocusCapture={(event) =>
          event.target.closest(".document-tab")?.scrollIntoView?.({
            block: "nearest",
            inline: "nearest",
          })
        }
        onWheel={(event) => {
          if (event.ctrlKey || event.metaKey || event.deltaX) return;
          const tabs = event.currentTarget;
          const before = tabs.scrollLeft;
          tabs.scrollLeft += event.deltaY;
          if (tabs.scrollLeft === before && tabs.parentElement)
            tabs.parentElement.scrollLeft += event.deltaY;
        }}
      >
        {before.map((tab) => (
          <FileTrigger key={tab.key} tab={tab} />
        ))}
        {children}
        {after.map((tab) => (
          <FileTrigger key={tab.key} tab={tab} />
        ))}
      </Tabs.List>
      {overflow && (
        <Menu
          className="document-picker"
          triggerRef={picker}
          label="切换文件"
          title="切换文件"
          trigger={<ChevronDown />}
        >
          {[...before, ...sheets, ...after].map((tab) => (
            <MenuItem
              key={tab.key}
              icon={
                tab.key === active ? <Check /> : (tab.icon ?? <CircuitBoard />)
              }
              title={tab.title}
              onSelect={tab.activate}
            >
              {tab.name}
            </MenuItem>
          ))}
        </Menu>
      )}
    </>
  );
}

export function ReaderSplit({ split }: { split: boolean }) {
  const { stores } = useWorkbench();
  const label = split ? "单栏查看" : "并排查看电路与资料";
  return (
    <IconButton
      aria-label={label}
      data-tip={label}
      aria-pressed={split}
      onClick={() =>
        stores.files.getState().setReaderMode(split ? "single" : "split")
      }
    >
      {split ? <Square size={15} /> : <PanelRight size={15} />}
    </IconButton>
  );
}

export function ReaderContent({
  value,
  visible,
}: {
  value: string;
  visible: boolean;
}) {
  const { stores } = useWorkbench();
  const focus = () => stores.files.getState().setEditorFocus("material");
  return (
    <Tabs.Content
      value={value}
      forceMount
      hidden={!visible}
      className="document-content"
      onPointerDownCapture={focus}
      onFocusCapture={focus}
    >
      <FilePreviewRegion />
    </Tabs.Content>
  );
}

function ReaderPane() {
  const { tabs, readerValue, split, materialFocus } = useDocumentTabs("reader");
  if (!readerValue) return null;
  return (
    <Tabs.Root
      className="reader-pane"
      data-active={materialFocus}
      data-material="true"
      value={readerValue}
      onValueChange={(key) => tabs.find((tab) => tab.key === key)?.activate()}
    >
      <header className="reader-tab-bar">
        <DocumentStrip active={readerValue} label="打开的资料" files={tabs} />
        {split && <ReaderSplit split />}
      </header>
      <ReaderContent value={readerValue} visible />
    </Tabs.Root>
  );
}

export function DocumentPanes({ children }: { children: ReactNode }) {
  const { stores } = useWorkbench();
  const { doc } = useView();
  const preview = useFiles((state) => state.preview);
  const split =
    useFiles((state) => state.readerMode === "split") && !!preview && !!doc;
  const files = stores.files.getState();
  if (!doc && preview) return <ReaderPane />;
  return (
    <Group
      className="document-panes"
      id="document-panes"
      disabled={!split}
      onLayoutChanged={(sizes, { isUserInteraction }) => {
        if (split && isUserInteraction) files.setReaderShare(sizes.material);
      }}
    >
      <Panel id="circuit" className="document-pane" minSize={split ? "25%" : 0}>
        <div className="document-content">{children}</div>
      </Panel>
      {split && (
        <>
          <Separator
            className="panel-resizer"
            aria-label="调整电路与资料宽度"
          />
          <Panel
            id="material"
            className="document-pane"
            defaultSize={`${files.readerShare}%`}
            minSize="25%"
          >
            <ReaderPane />
          </Panel>
        </>
      )}
    </Group>
  );
}
