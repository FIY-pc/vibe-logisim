import {
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  type ReactNode,
} from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { Group, Panel, Separator, useGroupRef } from "react-resizable-panels";
import {
  AlertTriangle,
  CircuitBoard,
  ChevronDown,
  Check,
  Columns2,
  FileText,
  Square,
  X,
} from "lucide-react";
import { Menu, MenuItem } from "../shared/Menu";
import { IconButton } from "../design/ui";
import { useDocuments, useFiles, useShell, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { requiresCopy } from "./documents";
import { FilePreviewRegion } from "./FilePreviewRegion";
import { readerKey } from "./reader/types";

function revealTab(element: Element | null) {
  element?.closest(".document-tab")?.scrollIntoView({
    block: "nearest",
    inline: "nearest",
  });
}

/** File navigation lives in the title bar. Keeping a common tabs root lets
 * the reader and circuit remain mounted when switching files or splitting. */
function useDocumentLayout() {
  const view = useView();
  const { doc } = view;
  const preview = useFiles((state) => state.preview);
  const focus = useFiles((state) => state.editorFocus);
  const mode = useFiles((state) => state.readerMode);
  const split = mode === "split" && !!doc && !!preview;
  const materialActive = !!preview && (focus === "material" || !doc);
  const showCircuit = split || !materialActive;
  const showMaterial = !!preview && (split || materialActive);
  const circuitKey = `circuit:${doc?.id ?? "empty"}`;
  const materialKey = preview
    ? `material:${readerKey(preview)}`
    : "material:empty";
  const activeKey = materialActive ? materialKey : circuitKey;

  const { stores, actions } = useWorkbench();
  const docs = useDocuments((state) => state.docs);
  const readers = useFiles((state) => state.readers);
  const files = stores.files.getState();
  const activate = (key: string) => {
    if (key.startsWith("circuit:")) {
      const target = docs.find((item) => `circuit:${item.id}` === key);
      if (target) actions.navigation.activateDocument(view, target);
    } else {
      const target = readers.find(
        (item) => `material:${readerKey(item)}` === key,
      );
      if (target) {
        stores.notices.getState().clearFileError("open");
        files.setPreview(target);
        void actions.workspace.checkReader(target);
      }
    }
  };

  return {
    activate,
    docs,
    readers,
    files,
    doc,
    preview,
    split,
    showCircuit,
    showMaterial,
    circuitKey,
    materialKey,
    activeKey,
  };
}

export function DocumentWorkspace({ children }: { children: ReactNode }) {
  const { activeKey, split, activate } = useDocumentLayout();
  return (
    <Tabs.Root
      className="document-workspace"
      value={activeKey}
      onValueChange={activate}
      activationMode="manual"
      data-layout={split ? "split" : "single"}
    >
      {children}
    </Tabs.Root>
  );
}

export function DocumentTabs() {
  const { actions } = useWorkbench();
  const { doc, preview, activeKey, split, activate, docs, readers, files } =
    useDocumentLayout();
  const sourceStatuses = useDocuments((state) => state.sourceStatuses);
  const pending = useShell((state) => state.pending);
  const [overflow, setOverflow] = useState(false);
  const picker = useRef<HTMLButtonElement>(null);
  const tabList = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tabs = tabList.current;
    if (!tabs) return;
    const revealActive = () => {
      // Include the space the picker would give back if we hid it.
      const reclaimed = picker.current
        ? picker.current.offsetWidth +
          (parseFloat(getComputedStyle(tabs.parentElement!).columnGap) || 0)
        : 0;
      // Fit a whole number of tabs. A partial close button at either
      // edge would be easy to mistake for the adjacent file's action.
      const minimum = parseFloat(
        getComputedStyle(tabs).getPropertyValue("--tab-min"),
      );
      const slots = Math.max(1, Math.floor(tabs.clientWidth / minimum));
      if (minimum > 0) {
        setOverflow(
          tabs.children.length > 1 &&
            tabs.children.length * minimum > tabs.clientWidth + reclaimed + 1,
        );
        tabs.style.setProperty("--tab-slot", 100 / slots + "%");
        const width = tabs.clientWidth / slots;
        if (width)
          tabs.scrollLeft = Math.round(tabs.scrollLeft / width) * width;
      }
      revealTab(tabs.querySelector('[role="tab"][data-state="active"]'));
    };
    revealActive();
    const resize = new ResizeObserver(revealActive);
    resize.observe(tabs);
    for (const tab of tabs.children) resize.observe(tab);
    // Compact tab strips scroll without a track over their labels. Support
    // both a mouse wheel and a trackpad; leave browser zoom gestures alone.
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      const delta =
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
          ? event.deltaX
          : event.deltaY;
      const unit =
        event.deltaMode === 1
          ? parseFloat(getComputedStyle(tabs).lineHeight) || 16
          : event.deltaMode === 2
            ? tabs.clientWidth
            : 1;
      const before = tabs.scrollLeft;
      tabs.scrollLeft += delta * unit;
      if (tabs.scrollLeft !== before) event.preventDefault();
    };
    tabs.addEventListener("wheel", wheel, { passive: false });
    return () => {
      resize.disconnect();
      tabs.removeEventListener("wheel", wheel);
    };
  }, [activeKey, docs.length, readers.length]);

  return (
    <div className="document-header">
      <Tabs.List
        ref={tabList}
        className="document-tabs"
        data-overflow={overflow}
        aria-label="打开的文档"
        onFocusCapture={(event) => revealTab(event.target)}
      >
        {docs.map((item) => (
          <div className="document-tab" key={`circuit:${item.id}`}>
            <Tabs.Trigger
              value={`circuit:${item.id}`}
              title={item.path || item.name}
            >
              {requiresCopy({ sourceStatuses }, item) ? (
                <AlertTriangle
                  size={16}
                  aria-label="原文件已变化或无法读取"
                  color="var(--amber-11)"
                />
              ) : (
                <CircuitBoard size={16} />
              )}
              <span className="document-tab-name">{item.name}</span>
              {item.dirty && (
                <span
                  className="dirty-dot"
                  role="img"
                  aria-label="有未保存的修改"
                />
              )}
            </Tabs.Trigger>
            <IconButton
              aria-label={`关闭文档 ${item.name}`}
              disabled={!!pending}
              onClick={() => actions.workspace.requestClose(item)}
            >
              <X size={16} />
            </IconButton>
          </div>
        ))}
        {readers.map((file) => (
          <div className="document-tab" key={`material:${readerKey(file)}`}>
            <Tabs.Trigger
              value={`material:${readerKey(file)}`}
              title={file.path || file.name}
            >
              {file.snapshot ? (
                <AlertTriangle
                  size={16}
                  aria-label="正在显示旧版资料"
                  color="var(--amber-11)"
                />
              ) : (
                <FileText size={16} />
              )}
              <span className="document-tab-name">{file.name}</span>
            </Tabs.Trigger>
            <IconButton
              aria-label={`关闭文档 ${file.name}`}
              onClick={() => files.closeReader(readerKey(file))}
            >
              <X size={16} />
            </IconButton>
          </div>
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
          {[
            ...docs.map((item) => ({
              item,
              key: "circuit:" + item.id,
              icon: <CircuitBoard />,
            })),
            ...readers.map((item) => ({
              item,
              key: "material:" + readerKey(item),
              icon: <FileText />,
            })),
          ].map(({ item, key, icon }) => (
            <MenuItem
              key={key}
              icon={key === activeKey ? <Check /> : icon}
              title={item.path || item.name}
              onSelect={() => activate(key)}
            >
              {item.name}
            </MenuItem>
          ))}
        </Menu>
      )}
      {doc && preview && (
        <IconButton
          aria-label={split ? "单栏查看" : "并排查看电路与资料"}
          data-tip={split ? "单栏查看" : "并排查看电路与资料"}
          aria-pressed={split}
          onClick={() => files.setReaderMode(split ? "single" : "split")}
        >
          {split ? <Square size={16} /> : <Columns2 size={16} />}
        </IconButton>
      )}
    </div>
  );
}

export function DocumentPanes({ children }: { children: ReactNode }) {
  const { stores } = useWorkbench();
  const { split, showMaterial, showCircuit, circuitKey, materialKey } =
    useDocumentLayout();
  const files = stores.files.getState();
  const group = useGroupRef();
  useEffect(() => {
    let current = true;
    // The panels publish their new constraints before changing the layout.
    queueMicrotask(() => {
      if (!current) return;
      const material = split
        ? stores.files.getState().readerShare
        : showMaterial
          ? 100
          : 0;
      group.current?.setLayout({ circuit: 100 - material, material });
    });
    return () => {
      current = false;
    };
  }, [split, showMaterial, group, stores]);

  return (
    <Group
      className="document-panes"
      id="document-panes"
      groupRef={group}
      disabled={!split}
      onLayoutChanged={(sizes, { isUserInteraction }) => {
        if (split && isUserInteraction) files.setReaderShare(sizes.material);
      }}
    >
      <Panel
        id="circuit"
        className="document-pane"
        defaultSize="50%"
        minSize={split ? "25%" : 0}
        maxSize={showCircuit ? undefined : 0}
      >
        <Tabs.Content
          value={circuitKey}
          forceMount
          hidden={!showCircuit}
          className="document-content"
          onPointerDownCapture={(event) => {
            // A tab drag can be cancelled while the reader remains active.
            if (!(event.target as Element).closest("[data-circuit-drag]"))
              files.showCircuit();
          }}
          onFocusCapture={() => files.showCircuit()}
        >
          {children}
        </Tabs.Content>
      </Panel>
      <Separator
        className="panel-resizer"
        aria-label="调整电路与资料宽度"
        disabled={!split}
        style={{ display: split ? undefined : "none" }}
      />
      <Panel
        id="material"
        className="document-pane"
        defaultSize="50%"
        minSize={split ? "25%" : 0}
        maxSize={showMaterial ? undefined : 0}
      >
        <Tabs.Content
          value={materialKey}
          forceMount
          hidden={!showMaterial}
          className="document-content"
          onPointerDownCapture={() => files.setEditorFocus("material")}
          onFocusCapture={() => files.setEditorFocus("material")}
        >
          <FilePreviewRegion />
        </Tabs.Content>
      </Panel>
    </Group>
  );
}
