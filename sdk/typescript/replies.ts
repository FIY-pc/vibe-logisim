import type {
  AutoSaveMode,
  ConnectionFocus,
  DocumentView,
  DocumentSummary,
  DocumentChange,
  EditResult,
  HistoryList,
  HistoryReview,
  InterfacePreview,
  InterfaceRead,
  InputEvent,
  LogicComparison,
  LogicPreview,
  LogicRead,
  MemoryPage,
  MovePreview,
  ObservationRecord,
  ObservationSummary,
  PaintEvent,
  RecentProject,
  Request,
  RunInfo,
  SourceStatus,
} from "./index.ts";

interface Experiment {
  documentId: string;
  revision: string;
  circuit: string;
  isolated: true;
  engine?: "rust" | "compatibility";
  runtime: { runtimeVersion: string };
  fallbackReason?: string;
}

/** Isolated host vector results. Rows lacking expectations count as `unchecked`. */
export interface VectorResult extends Experiment {
  passed: number;
  failed: number;
  unchecked: number;
  rows: {
    index: number;
    inputs: Values;
    expected: Values;
    outputs: Record<string, { bits: string; value: number | null }>;
    oscillating: boolean;
    status: "passed" | "failed" | "unchecked";
  }[];
}

/**
 * Isolated host trace. Compare `completed` and `requestedTicks` before consuming
 * samples.
 */
export interface TraceResult extends Experiment {
  completed: boolean;
  requestedTicks: number;
  samples: {
    tick: number;
    oscillating: boolean;
    signals: Record<string, { bits: string; value: number | null }>;
  }[];
}

/** Host reading with raw bits and a nullable unsigned interpretation. */
export type Reading = { value: number | null; bits: string | null };
/** Host inputs or expected values by signal name. */
export type Values = Record<string, number>;
/** One measured case in a host vector report, including oscillation status. */
export type Vector = {
  inputs: Values;
  expected: Values;
  outputs: Record<string, Reading>;
  oscillating: boolean;
  status: "passed" | "failed";
};
/** A watch resolved to a component ID and zero-based port index. */
export type ResolvedWatch = {
  pin?: string;
  driver?: string;
  component: string;
  port: number;
};
/** A timed expectation with observed bits or an `unreached` status. */
export type Assertion = Reading &
  ResolvedWatch & {
    tick: number;
    expected: number;
    status: "passed" | "failed" | "unreached";
  };
/**
 * Serializable host timing plan with expected readings. For the executable Node
 * `Sequence` class use the `/node` entry point.
 */
export type Sequence = {
  ticks: number;
  inputs?: Values;
  events?: InputEvent[];
  watches: ((
    { pin: string } | { driver: string } | { component: string; port: number }
  ) & {
    expected: { tick: number; value: number }[];
  })[];
};
/**
 * Isolated check on a desktop document revision. Narrow by `kind` to read vector rows
 * or timing assertions.
 */
export type CaseResult = {
  document: string;
  origin: "desktop";
  dirty: boolean;
  revision: string;
  dependencies: string;
  circuit: string;
  engine: "rust" | "compatibility";
  isolated: true;
  completed: boolean;
  targets: ResolvedWatch[];
  passed: number;
  failed: number;
} & (
  | { kind: "vectors"; rows: Vector[] }
  | {
      kind: "timing";
      plan: Required<Sequence>;
      checks: Assertion[];
      requestedTicks: number;
      unreached: number;
      status: "passed" | "failed" | "incomplete";
      throughTick: number;
      oscillating: boolean;
    }
);

/** Currently open host folder and any history or recent-project warnings. */
export interface ProjectFolder {
  historyWarning?: string;
  recentWarning?: string;
  id: string;
  path: string;
  name: string;
}
/** A file or directory in a host folder listing. */
export interface FolderEntry {
  name: string;
  path: string;
  directory: boolean;
  size: number;
}
/** Notes the host attaches to a document returned by a mutation. */
export type DocumentResult = DocumentView & {
  historyWarning?: string;
  referenceWarning?: string;
  saveError?: string;
};

/**
 * Identity of a live command. Pass `commandSequence` to `readFrame()` to wait for its
 * effects.
 */
export interface AssignmentReceipt {
  runId: string;
  startedAt: number;
  commandSequence: number;
}

/**
 * Host workspace snapshot. The document entries may be summaries when the request
 * uses `summary: true`.
 */
export interface WorkspaceStatus<D = DocumentView> {
  active: string | null;
  documents: D[];
  autoSaveMode: AutoSaveMode;
  recoveryError: string | null;
  folder: ProjectFolder | null;
  runtime: {
    available: boolean;
    builtinEditor: boolean;
    path?: string;
    message?: string;
    legacyAvailable?: boolean;
    compatibilityPack?: "installed" | "missing" | "incomplete";
  };
}

/** Circuit image and the viewport needed to relate it to circuit coordinates. */
export interface RenderedCircuit {
  image: string;
  viewport: {
    x: number;
    y: number;
    width: number;
    height: number;
    scale: number;
  };
}

type CommandSequence = { commandSequence: number };

// Replies that are independent of the chosen client. The host also accepts
// app-specific requests (for example the assistant's own internal messages).
interface Replies {
  folderOpen: ProjectFolder;
  folderRecent: RecentProject[];
  folderList: {
    folder: ProjectFolder;
    entries: FolderEntry[];
    historyWarning: string | null;
  };
  folderClose: { closed: boolean };
  setAutoSave: AutoSaveMode;
  prepareOpen: null;
  open: DocumentResult;
  import: DocumentResult;
  new: DocumentResult;
  activate: null;
  close: { closed: boolean };
  save: DocumentResult;
  saveTarget: { revision: string | null };
  reload: DocumentResult;
  source: { revision: string; xml: string };
  sourceStatus: SourceStatus;
  edit: EditResult;
  undo: EditResult;
  redo: EditResult;
  movePreview: MovePreview;
  render: RenderedCircuit;
  connections: { focus: ConnectionFocus };
  historyList: HistoryList;
  historyReview: HistoryReview;
  historyRestore: DocumentResult;
  interfaceRead: InterfaceRead;
  interfacePreview: InterfacePreview;
  interfaceApply: DocumentResult;
  logicRead: LogicRead;
  logicPreview: LogicPreview;
  logicCompare: LogicComparison;
  checkCases: CaseResult;
  simulate: VectorResult;
  trace: TraceResult;
  simulationPrepare: null;
  simulationStart: RunInfo;
  simulationRefresh: RunInfo;
  simulationInputs: AssignmentReceipt;
  simulationCommand: CommandSequence;
  simulationNavigate: CommandSequence;
  simulationMirror: CommandSequence;
  simulationStop: { stopped: boolean };
  memory: MemoryPage;
  memoryWrite: DocumentResult;
  observationPrepare: { token: string; paint: PaintEvent };
  observationCapture: ObservationRecord;
  observationList: ObservationSummary[];
  observationGet: ObservationRecord;
}

// A dynamic request can represent either variant, for example a variable
// summary flag. Never type a partial document as the complete editable view.
/**
 * Infer the result of a host request, distinguishing partial document reads and
 * workspace summaries from complete views.
 */
export type Reply<R extends Request> = R extends { op: "read" }
  ? R extends { circuits: string[] }
    ? DocumentChange
    : "circuits" extends keyof R
      ? DocumentChange | DocumentView
      : DocumentView
  : R extends { op: "status" }
    ? R extends { summary: true }
      ? WorkspaceStatus<DocumentSummary>
      : R extends { summary: false }
        ? WorkspaceStatus
        : "summary" extends keyof R
          ? WorkspaceStatus<DocumentSummary> | WorkspaceStatus
          : WorkspaceStatus
    : R extends { op: keyof Replies }
      ? Replies[R["op"]]
      : unknown;
