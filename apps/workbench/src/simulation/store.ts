import { createStore } from "zustand/vanilla";
import type { ClockSpeed } from "./clockSpeed";
import type {
  Peripheral,
  CheckEngine,
  ClockState,
  EndedInfo,
  FallbackTarget,
  LiveComponent,
  LiveEngine,
  MemoryPage,
  ObservationRecord,
  PaintEvent,
  RunInfo,
  TraceDelta,
} from "../../../../sdk/typescript/index.ts";
import { simulationPath, type CircuitPage } from "../editor/circuitPages";
import type { View } from "../app/view";
import type { Component } from "../shared/types";
import { field, type Update } from "../shared/setter";

/** The memory component whose panel is open: its id survives the revisions a
 * ROM write makes, so the panel stays on it. */
export interface MemoryTarget {
  documentId: string;
  circuit: string;
  root: string;
  instance: string[];
  name: string;
  id: string;
}

/** The observations dialog's scope, and the record to show first. */
export interface ObservationsTarget {
  documentId: string;
  initial?: string;
}

/** An input the user operated whose effect no frame shows yet. It clears
 * once a frame has taken its command (`sequence`), or when the command
 * failed. */
export interface PendingInput {
  key: number;
  componentId: string;
  sequence?: number;
}

/** One op of a component's picture (the editor's symbol ops). */
export type PaintOp = PaintEvent["ops"][number];

/** The run's picture of the instance it shows: wires and junctions by
 * geometry with their color, each component's ops by id. Each frame's paint
 * is laid over it in place; a new object with the next `version` marks each
 * change. */
export interface LivePaint {
  /** `[x1, y1, x2, y2, color]` by `x1,y1,x2,y2`. */
  wires: Map<string, readonly [number, number, number, number, string]>;
  /** `[x, y, color]` by `x,y`. */
  dots: Map<string, readonly [number, number, string]>;
  components: Map<string, PaintOp[]>;
  /** Every op and op list numbered since the picture started, by number: a
   * component that goes back to a look it had gets the same list. */
  ops: PaintOp[];
  lists: PaintOp[][];
  version: number;
}

/** What the newest frame shows, and the clock as of it. */
export interface FrameHeader {
  rootCircuit?: string;
  circuit: string;
  instancePath: string[];
  /** The number of commands the run had taken. */
  commandSequence: number;
  clock: ClockState;
}

/** Read-only picture of the second visible instance sampled in the same tick. */
export interface MirrorView {
  rootCircuit?: string;
  circuit: string;
  instancePath: string[];
  paint: LivePaint;
  components: Record<string, LiveComponent>;
}

/** The run as the `simulation` events describe it, which only `onEvent`
 * writes, and the window's own state around it. */
export interface SimulationState {
  /** The run, whichever document and circuit it belongs to. */
  run: RunInfo | null;
  /** Navigation accepted by the host may still be waiting on its frame. */
  navigating: boolean;
  frame: FrameHeader | null;
  mirror: MirrorView | null;
  peripheral: Peripheral | null;
  /** The shown instance's components as of the newest frame, by id. */
  components: Record<string, LiveComponent>;
  paint: LivePaint | null;
  /** The waveform of the shown instance. A new id starts a new one. */
  trace: TraceDelta | null;
  /** The RAM page the run reports. */
  page: MemoryPage | null;
  /** How the last run ended, until a new one starts. */
  ended: (EndedInfo & { refreshing?: boolean }) | null;
  /** Why the last request failed, until the next one succeeds. */
  error: string;
  /** Independent circuits the current run cannot simulate, by root name. */
  unavailableRoots: ReadonlyMap<string, UnavailableRoot>;
  /** An attempted input opens the same explanation as the tab affordance. */
  explainPage: CircuitPage | null;
  pending: PendingInput[];
  /** The button held down on the canvas or in the inspector. */
  pressed: string | null;
  /** Changing this preference never interrupts the active run. */
  engineChoice: CheckEngine;
  chooseEngine(engine: CheckEngine): void;
  /** Clock limit per opened document, discarded when that document closes. */
  speeds: Map<symbol, ClockSpeed>;
  /** The memory component whose panel is open. */
  memory: MemoryTarget | null;
  /** The last kept observation, offered in a notice. */
  lastCapture: ObservationRecord | null;
  /** The observations dialog, when open. */
  observations: ObservationsTarget | null;
  setMemory(memory: Update<MemoryTarget | null>): void;
  setLastCapture(record: Update<ObservationRecord | null>): void;
  setObservations(target: Update<ObservationsTarget | null>): void;
}

export interface UnavailableRoot {
  reason: string;
  target?: FallbackTarget;
}

export const initialRun = () => ({
  run: null,
  navigating: false,
  frame: null,
  mirror: null,
  peripheral: null,
  components: {},
  paint: null,
  trace: null,
  page: null,
  ended: null,
  error: "",
  unavailableRoots: new Map<string, UnavailableRoot>(),
  explainPage: null,
  pending: [],
  pressed: null,
});

const engineKey = "vibe.simulation.auto";
function savedEngine(): CheckEngine {
  try {
    return localStorage.getItem(engineKey) === "0" ? "compatibility" : "auto";
  } catch {
    return "auto";
  }
}

export function createSimulationStore() {
  return createStore<SimulationState>()((set) => ({
    ...initialRun(),
    speeds: new Map(),
    engineChoice: savedEngine(),
    chooseEngine(engineChoice) {
      try {
        localStorage.setItem(engineKey, engineChoice === "auto" ? "1" : "0");
      } catch {
        // Private browsing may only keep this choice in memory.
      }
      set({ engineChoice });
    },
    memory: null,
    lastCapture: null,
    observations: null,
    setMemory: field(set, "memory"),
    setLastCapture: field(set, "lastCapture"),
    setObservations: (update) =>
      set((state) => {
        const observations =
          typeof update === "function" ? update(state.observations) : update;
        return {
          observations,
          lastCapture:
            observations &&
            observations.documentId === state.lastCapture?.documentId
              ? null
              : state.lastCapture,
        };
      }),
  }));
}

type Shown = Pick<View, "doc" | "circuit" | "instance" | "root">;
export const samePath = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** The run and frame the canvas shows: the run is of the shown document
 * revision and its newest frame shows the shown circuit and instance. Only
 * then does the canvas show live values and take input. */
export function live(
  {
    run,
    frame,
    navigating,
  }: Pick<SimulationState, "run" | "frame" | "navigating">,
  { doc, circuit, instance, root }: Shown,
): { run: RunInfo; frame: FrameHeader } | null {
  return !navigating &&
    run &&
    frame &&
    doc &&
    circuit &&
    run.documentId === doc.id &&
    run.revision === doc.revision &&
    (frame.rootCircuit ?? run.rootCircuit) === root &&
    frame.circuit === circuit.name &&
    samePath(frame.instancePath, instance)
    ? { run, frame }
    : null;
}

/** The clock is shared by the open revision. Component input must still
 * check the exact root and instance with live(). */
export function ofView(
  { run }: Pick<SimulationState, "run">,
  { doc, circuit }: Shown,
): boolean {
  return Boolean(
    run &&
    doc &&
    circuit &&
    run.documentId === doc.id &&
    run.revision === doc.revision,
  );
}

/** The artwork remains attached to the same machine across page changes. */
export function panelRoot(state: Pick<SimulationState, "run">, view: Shown) {
  return ofView(state, view) ? state.run?.rootCircuit : view.doc?.main;
}

/** Only legacy inputs are read from the artwork. Its ids are local to the
 * launch root and may also occur on another sheet or in every instance. */
export function mouseReading(
  state: SimulationState,
  view: Shown,
  component: Component,
) {
  if (!live(state, view)) return;
  const part = state.components[component.id];
  if (component.name === "Constant") return part?.ports[0];
  if (!view.instance.length && view.root === panelRoot(state, view))
    return part?.input ?? state.peripheral?.pins[component.id]?.bits;
}

export function resolvedView(view: View, run: RunInfo | null) {
  const { doc, circuit, ancestors } = view;
  const root = panelRoot({ run }, view);
  return !!(
    doc &&
    circuit &&
    root &&
    simulationPath(doc, root, { circuitName: circuit.name, ancestors })
  );
}

/** A mirror never grants permission to send commands or change the main view. */
export function mirrored(
  state: Pick<SimulationState, "run" | "mirror">,
  view: Shown,
) {
  const { mirror } = state;
  return mirror &&
    ofView(state, view) &&
    (mirror.rootCircuit ?? state.run?.rootCircuit) === view.root &&
    mirror.circuit === view.circuit?.name &&
    samePath(mirror.instancePath, view.instance)
    ? mirror
    : null;
}

/** What the simulation controls show for the shown view. */
export interface SimulationStatus {
  /** A run exists, of any document. */
  exists: boolean;
  /** The run is the view's (`ofView`). */
  current: boolean;
  /** The propagator driving this revision, independent of the next start. */
  engine?: LiveEngine;
  fallbackReason?: string;
  fallbackTarget?: FallbackTarget;
  /** The canvas shows the run (`live`). */
  live: boolean;
  /** The shown page can only be viewed as a drawing in this run. */
  unavailable?: boolean;
  running: boolean;
  automatic: boolean;
  ticks: number | undefined;
  /** The run's clock frequency. */
  frequency: number | undefined;
  /** The circuit the run started from. */
  circuit: string | undefined;
  /** The run of this document ended because the document changed. */
  stale: boolean;
  /** A replacement for the edited root is pending. Stop cancels it. */
  refreshing?: boolean;
}

export function simulationStatus(
  state: Pick<
    SimulationState,
    "run" | "frame" | "ended" | "navigating" | "unavailableRoots"
  >,
  view: Shown,
): SimulationStatus {
  const { run, frame, ended } = state;
  const current = ofView(state, view);
  const clock = current ? frame?.clock : undefined;
  const stale = Boolean(
    !run &&
    view.doc &&
    ended?.reasonCode === "revision-changed" &&
    ended.documentId === view.doc.id,
  );
  return {
    exists: Boolean(run),
    current,
    // A run explicitly started with the original engine can omit the field.
    engine: clock ? (run?.engine ?? "compatibility") : undefined,
    fallbackReason:
      clock && run?.engine === "compatibility" ? run.fallbackReason : undefined,
    fallbackTarget:
      clock && run?.engine === "compatibility" ? run.fallbackTarget : undefined,
    live: Boolean(live(state, view)),
    unavailable:
      current && !!view.root && state.unavailableRoots.has(view.root),
    running: Boolean(clock?.running),
    automatic: clock?.automatic !== false,
    ticks: clock?.ticks,
    frequency: run ? clock?.frequency : undefined,
    circuit: current ? run?.rootCircuit : view.doc?.main,
    stale,
    refreshing: stale && !!ended?.refreshing,
  };
}
