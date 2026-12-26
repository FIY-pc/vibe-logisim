import type { CaptureSelection } from "./canvasReference";
import {
  type CircuitPages,
  navigatePage,
  onePage,
  pageFields,
} from "./circuitPages";
import { createRef, type ReactNode, type RefObject } from "react";
import { createStore } from "zustand/vanilla";
import type { CircuitLocation } from "./location";
import type { ConnectionFocus } from "./connectivity";
import type {
  CatalogGroup,
  Point,
  CatalogTool,
  Document,
  Tool,
} from "../shared/types";
import { standalone, type CircuitPath } from "./circuitPath";
import type { PartDrag } from "./usePartDrop";
import type { PlacementState } from "./usePlacement";
import { createCounter, type Counter } from "../shared/counter";
import { field, type Update } from "../shared/setter";

/** Selected object ids. They apply only in the view scope they were chosen in
 * (document, revision and circuit), so any revision change clears them. */
export interface Selected {
  scope: string;
  ids: string[];
}
/** The XML source dialog's draft of one document revision. */
export interface SourceDraft {
  xml: string;
  /** The XML as read, to tell whether the draft has changes. */
  original: string;
  id: string;
  name: string;
  revision: string;
  circuit: string;
  error?: string;
}
/** An object to reveal on the canvas; a new token reveals it again. */
export interface FocusTarget {
  point?: Point;
  documentId: string;
  revision: string;
  circuit: string;
  id: string;
  token: number;
}
export type FindMode = "component" | "circuit";

export interface LogicTarget {
  /** Explicit menu request. Shortcuts and the canvas infer it from the pins. */
  intent?: "generate" | "compare";
  opening?: symbol;
  outputs?: string[];
  id: string;
  revision: string;
  circuit: string;
  path: string | null;
}

export interface DisplayTarget {
  opening: symbol;
  viewport: CircuitPages["left"]["shown"]["viewport"];
  id: string;
  mode: "edit" | "inspect";
}
export interface EditorState extends CircuitPath {
  display: DisplayTarget | null;
  setDisplay(target: DisplayTarget | null): void;
  pages: CircuitPages;
  setPages(pages: CircuitPages): void;
  tool: Tool;
  /** The catalog tool being placed. */
  place: CatalogTool | null;
  /** The component catalog of the shown circuit. */
  catalog: CatalogGroup[];
  /** The component palette's filter. */
  search: string;
  selected: Selected;
  /** The active canvas still owns an unfinished gesture or command. */
  canvasBusy: boolean;
  setCanvasBusy(busy: boolean): void;
  /** Changes whenever the canvas should fit its content. */
  fitToken: number;
  /** Canvas commands requested outside the canvas. */
  duplicateRequest: number;
  deleteRequest: { token: number; ids: string[] };
  /** The canvas's connection focus, by view scope. */
  canvasObservation: { scope: string; focus: ConnectionFocus | null };
  source: SourceDraft | null;
  /** Signal paths the canvas renders into the review panel's connections tab. */
  signalView: ReactNode;
  /** The circuit list's filter. */
  circuitSearch: string;
  showGrid: boolean;
  /** The open find dialog. */
  find: FindMode | null;
  focusTarget: FocusTarget | null;
  location: CircuitLocation | null;
  /** Whether the new-circuit prompt is open. */
  circuitPrompt: boolean;
  /** Whether the rename-circuit prompt is open. */
  renameCircuit: boolean;
  /** The circuit whose interface editor is open. */
  logicTarget: LogicTarget | null;
  interfaceTarget: { doc: Document; circuit: string } | null;
  /** Bumped by every navigation. Edits, source reads and simulation actions
   * that started before a navigation do not apply their results after it. */
  navigation: Counter;
  /** Bumped by every source read and by Escape: only the latest read opens. */
  sourceRequest: Counter;
  /** Receives the next gesture after explicitly choosing a tool or part. */
  captureSelection: RefObject<CaptureSelection | null>;
  canvas: RefObject<HTMLDivElement | null>;
  /** The component palette's search input. */
  searchInput: RefObject<HTMLInputElement | null>;
  /** The circuit list's search input. */
  circuitSearchInput: RefObject<HTMLInputElement | null>;
  /** The placement as last rendered, for the rotate shortcut. Not reactive. */
  placement: { current: PlacementState | null };
  /** The mounted canvas accepts a pointer from a palette or toolbar button. */
  partDrag: PartDrag;
  /** Shows a circuit itself, outside any instance. */
  setCircuitName(name: Update<string>): void;
  /** Opens a resolved path. The user can navigate before starting a run. */
  showPath(path: CircuitPath): void;
  setTool(tool: Update<Tool>): void;
  setPlace(place: Update<CatalogTool | null>): void;
  setCatalog(catalog: Update<CatalogGroup[]>): void;
  setSearch(search: Update<string>): void;
  setSelected(selected: Update<Selected>): void;
  requestFit(): void;
  requestDuplicate(): void;
  requestDelete(ids: string[]): void;
  setCanvasObservation(
    observation: Update<EditorState["canvasObservation"]>,
  ): void;
  setSource(source: Update<SourceDraft | null>): void;
  setSignalView(view: ReactNode): void;
  setCircuitSearch(search: Update<string>): void;
  setShowGrid(shown: Update<boolean>): void;
  setFind(find: Update<FindMode | null>): void;
  setFocusTarget(target: Update<FocusTarget | null>): void;
  setCircuitPrompt(open: Update<boolean>): void;
  setRenameCircuit(open: Update<boolean>): void;
  setLogicTarget(target: LogicTarget | null): void;
  setInterfaceTarget(target: Update<EditorState["interfaceTarget"]>): void;
}

const gridKey = "vibe.canvas.grid";
function savedGrid() {
  try {
    return localStorage.getItem(gridKey) === "1";
  } catch {
    return false;
  }
}

export function createEditorStore() {
  return createStore<EditorState>()((set) => ({
    ...pageFields(onePage("main")),
    display: null,
    setDisplay: (display) => set({ display }),
    tool: "select",
    place: null,
    catalog: [],
    search: "",
    selected: { scope: "", ids: [] },
    canvasBusy: false,
    setCanvasBusy: (canvasBusy) => set({ canvasBusy }),
    fitToken: 0,
    duplicateRequest: 0,
    deleteRequest: { token: 0, ids: [] },
    canvasObservation: { scope: "", focus: null },
    source: null,
    signalView: null,
    circuitSearch: "",
    showGrid: savedGrid(),
    find: null,
    location: null,
    focusTarget: null,
    circuitPrompt: false,
    renameCircuit: false,
    logicTarget: null,
    interfaceTarget: null,
    navigation: createCounter(),
    sourceRequest: createCounter(),
    captureSelection: createRef<CaptureSelection>(),
    canvas: createRef<HTMLDivElement>(),
    searchInput: createRef<HTMLInputElement>(),
    circuitSearchInput: createRef<HTMLInputElement>(),
    placement: { current: null },
    partDrag: { current: null },
    setCircuitName: (name) =>
      set((state) => ({
        ...pageFields(
          navigatePage(
            state.pages,
            standalone(
              typeof name === "function" ? name(state.circuitName) : name,
            ),
          ),
        ),
        place: null,
        focusTarget: null,
      })),
    showPath: (path) =>
      set((state) => ({
        ...pageFields(navigatePage(state.pages, path)),
        place: null,
        focusTarget: null,
      })),
    setPages: (pages) =>
      set({ ...pageFields(pages), place: null, focusTarget: null }),
    setTool: field(set, "tool"),
    setPlace: field(set, "place"),
    setCatalog: field(set, "catalog"),
    setSearch: field(set, "search"),
    setSelected: field(set, "selected"),
    requestFit: () => set((state) => ({ fitToken: state.fitToken + 1 })),
    requestDuplicate: () =>
      set((state) => ({ duplicateRequest: state.duplicateRequest + 1 })),
    requestDelete: (ids) =>
      set((state) => ({
        deleteRequest: { token: state.deleteRequest.token + 1, ids },
      })),
    setCanvasObservation: field(set, "canvasObservation"),
    setSource: field(set, "source"),
    setSignalView: (signalView) => set({ signalView }),
    setCircuitSearch: field(set, "circuitSearch"),
    setShowGrid: (update) =>
      set(({ showGrid }) => {
        const next = typeof update === "function" ? update(showGrid) : update;
        try {
          localStorage.setItem(gridKey, next ? "1" : "0");
        } catch {
          // Keep the toggle usable if storage is unavailable.
        }
        return { showGrid: next };
      }),
    setFind: field(set, "find"),
    setFocusTarget: field(set, "focusTarget"),
    setCircuitPrompt: field(set, "circuitPrompt"),
    setRenameCircuit: field(set, "renameCircuit"),
    setLogicTarget: field(set, "logicTarget"),
    setInterfaceTarget: field(set, "interfaceTarget"),
  }));
}
