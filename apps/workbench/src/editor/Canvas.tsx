import {
  blankButton,
  buttonData,
  buttonEdit,
  resizeButton,
  type ButtonDefinition,
  type ButtonGrip,
} from "../peripherals/button";
import { useButtonInput } from "../peripherals/useButtonInput";
import { useImageDrop } from "../shared/useImageDrop";
import { CanvasButton } from "./CanvasButton";
import { buttonSymbol } from "./buttonSymbol";
import type { Corner, ScreenPlacement } from "../display/screenLayout";
import {
  displayDefinition,
  displaySymbol,
  editDisplay,
  isDisplay,
  screenDrag,
} from "../display/device";
import { Screen } from "../display/canvas/Screen";
import { useExtensionNotice, OriginNotice } from "./ExtensionNotice";
import { mouseIndex } from "../peripherals/mouse";
import { mouseArea, screenArea, translated } from "../peripherals/mouseArea";
import {
  initialPad,
  padDrag,
  padEdit,
  screenTargets,
  type PadPreview,
} from "./mouseLayout";
import { MouseHint, drawMouse, PadFace } from "./MousePad";
import { mouseGhost, mouseSymbol, mouseConnections } from "./mouseSymbol";
import { CanvasDisplay } from "../peripherals/Display";
import { displayBounds, isPictureDevice } from "../peripherals/picture";
import {
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { SymbolKey } from "../../../../sdk/typescript/index.ts";
import type {
  Bounds,
  CatalogTool,
  Circuit,
  Component,
  Document,
  Edit,
  Point,
  Tool,
} from "../shared/types";
import type { DocumentRevision } from "../shared/notices";
import { ContextMenu } from "../shared/ContextMenu";
import {
  canvasReference,
  type ReferenceSource,
  type CaptureSelection,
} from "./canvasReference";
import { referencePicture, type Painted } from "./referencePicture";
import { publishReference } from "./publishReference";
import { CanvasPicture } from "./CanvasPicture";
import type { CircuitLocation } from "./location";
import { LocationHalo, revealLocation } from "./LocationHalo";
import { snap } from "./grid";
import { Connections } from "./Connections";
import { SelectionConnections } from "./SelectionConnections";
import {
  connectionIndex,
  portSignal,
  signalTrace,
  wireSignal,
  type ConnectionFocus,
  type ConnectionPeer,
  type SignalTarget,
} from "./connectivity";
import {
  fitView,
  hitTest,
  insideBox,
  selectionBounds,
  straightWireGroups,
  zoomAt,
  type View,
} from "./geometry";
import { buildScene, program, type Frame, type Live } from "./paint";
import { observationPicture } from "./observationPicture";
import {
  symbolId,
  componentKey,
  templateKey,
  useSymbols,
  type SymbolEntry,
} from "./symbols";
import { useMovePreview } from "./useMovePreview";
import { useConnections, type ConnectionSeeds } from "./useConnections";
import type { PlacementState, PlacementTemplate } from "./usePlacement";
import { PartPicker } from "./PartPicker";
import { type PartDrag, overCanvas, usePartDrop } from "./usePartDrop";
import { usePlacementQueue, type PlaceDrawing } from "./usePlacementQueue";
import { eventBinding, isComposing } from "../shared/shortcuts";
import {
  type PastePreview,
  snapshot,
  useCanvasClipboard,
} from "./useCanvasClipboard";
import type { CompatibilityIssue } from "../workspace/documents";
import { CompatibilityNotice } from "./CompatibilityNotice";

/** A menu command is scoped to its own pane, even when another pane has focus. */
export type ZoomRequest = { factor: number } | { fit: true };

interface Props {
  compatibilityIssue?: CompatibilityIssue;
  pointerSurface?: (camera: View) => ReactNode;
  commands?: (insert: () => void) => ReactNode;
  active?: boolean;
  viewport?: { current?: View; visible?: View };
  canvasRef?: RefObject<HTMLDivElement | null>;
  onBusy?: (busy: boolean) => void;
  partDrag?: PartDrag;
  onStartPart?: (tool: CatalogTool) => void;
  accelerateCanvas?: boolean;
  doc: Document;
  circuit: Circuit;
  tool: Tool;
  selection: string[];
  setSelection: (s: string[]) => void;
  place: CatalogTool | null;
  edit: (e: Edit) => Promise<void>;
  /** The run's picture of the shown instance, as the runtime drew it, when
   * the canvas shows the run rather than the definition. */
  live: Live | null;
  captureSelection?: React.RefObject<CaptureSelection | null>;
  reference?: ReferenceSource;
  /** Draw a frozen run using the current viewport and document geometry. */
  onRecorder?: (draw: ((picture: Live) => string) | null) => void;
  /** Components of the run whose input the user changed, until a frame shows it. */
  pending: string[];
  /** The button held down in the run. */
  pressed: string | null;
  /** Operates a component of the run: the poke tool, a button press and its
   * point, or an open memory. */
  onPoke: (component: Component, point: Point) => void;
  onPress: (component: Component, pointerId?: number) => (() => void) | void;
  onRelease: () => void;
  /** Shows a failure; a failed picture or connection read names the
   * document revision it read, so the failure goes when the document moves on. */
  onError: (e: unknown, about?: DocumentRevision) => void;
  /** A picture or connection read was refused because the host's document
   * moved on (another revision exists); read the workspace again. */
  onStale?: () => void;
  fitToken: number;
  zoomRequest?: ZoomRequest;
  duplicateRequest?: number;
  /** A deletion asked for outside the canvas (the toolbar); committed here
   * like the Delete key, so the objects leave the picture at once. */
  deleteRequest?: { token: number; ids: string[] };
  onZoomChange?: (zoom: number) => void;
  onObservation?: (observation: {
    scope: string;
    focus: ConnectionFocus | null;
  }) => void;
  showGrid?: boolean;
  placement: PlacementState;
  onPlace: PlaceDrawing;
  onCancelPlace: () => void;
  location?: CircuitLocation | null;
  focusTarget?: { id: string; token: number; point?: Point } | null;
  onOpenMemory: (id: string) => void;
  onButtonIcon?: (part: Component, file: File | string) => Promise<void>;
  onOpenDisplay?: (id: string, mode: "edit" | "inspect") => void;
  onEnterCircuit: (name: string, id: string) => void;
  onSignalView?: (view: ReactNode) => void;
  onSignalOpen?: () => void;
}

/** What a gesture shows changed before the document does. */
interface Overlay {
  /** Objects not drawn where they are: moved, deleted or rerouted. */
  hide: string[];
  button?: { id: string; definition: ButtonDefinition };
  screen?: { id: string; position: ScreenPlacement };
  pad?: PadPreview;
  /** Objects drawn displaced by `delta`. */
  move: string[];
  delta: Point;
  /** The wires Logisim's move gesture adds for a drag. */
  lines: { from: Point; to: Point }[];
  /** Where the drag leaves an end unconnected, before the move. */
  unconnected: Point[];
}
const still: Point = { x: 0, y: 0 };
const none: Frame["ghosts"] = [];
const route = (a: Point, b: Point): Point[] =>
  [a, { x: b.x, y: a.y }, b].filter(
    (p, i, arr) => i === 0 || p.x !== arr[i - 1].x || p.y !== arr[i - 1].y,
  );

export function Canvas({
  compatibilityIssue,
  pointerSurface,
  commands,
  active = true,
  viewport,
  canvasRef,
  onBusy,
  partDrag,
  onStartPart,
  accelerateCanvas = true,
  doc,
  circuit,
  tool,
  selection,
  setSelection,
  place,
  edit,
  live,
  reference,
  captureSelection,
  onRecorder,
  pending,
  pressed,
  onPoke,
  onPress,
  onRelease,
  onError,
  onStale,
  fitToken,
  zoomRequest,
  duplicateRequest,
  deleteRequest,
  onZoomChange,
  onObservation,
  showGrid = true,
  placement,
  onPlace,
  onCancelPlace,
  location,
  focusTarget,
  onButtonIcon,
  onOpenDisplay,
  onEnterCircuit,
  onSignalView,
  onSignalOpen,
  onOpenMemory,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  useImperativeHandle(canvasRef, () => container.current!, []);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<View>(
    viewport?.current ?? { x: -40, y: -40, scale: 1 },
  );
  useLayoutEffect(() => {
    onZoomChange?.(view.scale);
  }, [view.scale, onZoomChange]);
  const visible = {
    x: view.x,
    y: view.y,
    width: size.width / view.scale,
    height: size.height / view.scale,
  };
  const template = placement.template;
  const [heldSpace, setHeldSpace] = useState(false);
  const spaceHeld = useRef(false);
  const stale = () => onStale?.();
  const { previews, enqueue, pendingLines, commitWire, ownRevision } =
    usePlacementQueue({
      doc,
      visible,
      circuit,
      place,
      placement,
      onPlace,
      onCancelPlace,
      onError: (error) => {
        // A drag may already be extending a preview that was rejected.
        wireGesture.current = null;
        setWire([]);
        onError(error);
      },
    });

  // The picture: every kind's recorded drawing, asked for once per document.
  const [preview, setPreview] = useState<PastePreview | null>(null);
  const ghostKey = place && !template?.preview ? templateKey(template) : null;
  const extra = useMemo(() => {
    const keys = new Map<string, SymbolKey>();
    for (const key of [
      ghostKey,
      ...(preview?.components
        .filter((c) => !isDisplay(c) && !buttonData(doc, c))
        .map(componentKey) ?? []),
      ...previews.map((p) =>
        p.template?.preview ? null : templateKey(p.template),
      ),
    ])
      if (key) keys.set(symbolId(key), key);
    return [...keys.values()];
  }, [ghostKey, previews, preview]);
  const symbols = useSymbols(doc, circuit, extra, onError, stale);
  // A component whose new kind is still being asked for keeps its last picture.
  const lastDrawn = useRef(
    new Map<string, { kind: string; entry: SymbolEntry }>(),
  );
  const mice = useMemo(
    () => mouseIndex(doc, circuit.components),
    [doc, circuit],
  );
  const keycaps = useMemo(() => {
    const result = new Map<string, Component>();
    for (const c of circuit.components)
      if (buttonData(doc, c)) result.set(c.id, c);
    return result;
  }, [circuit, doc.libraries]);
  const [writing, setWriting] = useState<string>();
  const [dropKey, setDropKey] = useState<string>();
  const buttons = useButtonInput({
    active: active && tool === "poke" && !place && !preview,
    container,
    doc,
    circuit,
    onPress,
    onRelease,
  });
  const displays = useMemo(
    () =>
      circuit.components.filter((p) => isDisplay(p) || isPictureDevice(doc, p)),
    [doc, circuit],
  );
  const pads = useMemo(
    () =>
      new Map(mice.groups.map((group) => [group, mouseArea(group, displays)])),
    [mice, displays],
  );
  const targetsForPad = useMemo(
    () => (mice.groups.length ? screenTargets(displays) : []),
    [mice, displays],
  );
  const selectedParts = useMemo(
    () => mice.expand(selection),
    [mice, selection],
  );
  const scene = useMemo(() => {
    const previous = lastDrawn.current;
    const next = new Map<string, { kind: string; entry: SymbolEntry }>();
    const built = buildScene(
      circuit,
      (component) => {
        const button = buttonData(doc, component);
        if (button) return buttonSymbol(button);
        const mouse = mice.byId.get(component.id);
        if (mouse) {
          const area = pads.get(mouse)!;
          return mouseSymbol(
            mouse,
            component,
            area.screen ? undefined : area.bounds,
          );
        }
        if (isDisplay(component))
          return {
            picture: displaySymbol(displayDefinition(component) ?? undefined),
            definition: null,
            error: "",
          };
        const kind = `${component.library ?? ""}\n${component.name}`;
        const kept = previous.get(component.id);
        const entry =
          symbols.get(component) ??
          (kept?.kind === kind ? kept.entry : undefined) ??
          symbols.latest(component);
        if (entry?.picture && isPictureDevice(doc, component)) {
          const picture = {
            ...entry.picture,
            fixed: true,
            bounds: displayBounds,
            ink: displayBounds,
            ops: [],
          };
          return { ...entry, picture };
        }
        if (entry) next.set(component.id, { kind, entry });
        return entry;
      },
      symbols.widthErrors,
      pendingLines,
    );
    lastDrawn.current = next;
    return built;
    // `symbols.version` changes with every answer.
  }, [
    doc,
    circuit,
    mice,
    pads,
    symbols.version,
    symbols.widthErrors,
    pendingLines,
  ]);
  const wireGroups = useMemo(() => straightWireGroups(scene), [scene]);
  const selectionBoxes = useMemo(
    () => selectionBounds(scene, selection, wireGroups),
    [scene, selection, wireGroups],
  );
  // The first picture of a circuit waits until all its kinds are known.
  const shown = useRef(false);
  if (symbols.ready) shown.current = true;

  const [signal, setSignal] = useState<SignalTarget | null>(null);
  /** A Ctrl+click: the ports within `radius` of `point`, else object `id`. */
  const [traceRequest, setTraceRequest] = useState<{
    point: Point;
    radius: number;
    id: string | null;
    scope: string;
  } | null>(null);
  // The selection's connections and a traced click's are read; a traced
  // signal's nets are already in what was read.
  const seeds = useMemo((): ConnectionSeeds => {
    const wires = new Set(circuit.wires.map((w) => w.id));
    const components = new Set(circuit.components.map((c) => c.id));
    const ids = [...new Set([...selectedParts, traceRequest?.id ?? ""])];
    const { point, radius } = traceRequest ?? {};
    return {
      components: ids.filter((id) => components.has(id)),
      wires: ids.filter((id) => wires.has(id)),
      // The runtime takes whole points; a wider radius keeps every port near the click.
      point:
        point && radius
          ? {
              x: Math.round(point.x),
              y: Math.round(point.y),
              radius: radius + 1,
            }
          : null,
    };
  }, [circuit, selectedParts.join(","), traceRequest]);
  const observation = useConnections(doc, circuit, seeds, onError, stale);
  const { scope: observationScope } = observation;
  const focus = useMemo(
    () => mouseConnections(observation.focus, mice),
    [observation.focus, mice],
  );
  useEffect(() => {
    onObservation?.({ scope: observationScope, focus: observation.focus });
  }, [onObservation, observationScope, observation.focus]);
  const connections = useMemo(
    () => (focus ? connectionIndex(focus) : null),
    [focus],
  );
  const internalSelection = useRef<string | null>(null);
  useEffect(() => {
    if (internalSelection.current !== selection.join(",")) setSignal(null);
    internalSelection.current = null;
  }, [selection.join(",")]);
  const [region, setRegion] = useState<Bounds | null>(null);
  const instance = JSON.stringify(reference?.ancestors);
  useLayoutEffect(() => {
    setRegion(null);
  }, [
    active,
    tool,
    place,
    preview,
    doc.revision,
    instance,
    reference?.opening,
  ]);
  useLayoutEffect(() => {
    if (selection.length) setRegion(null);
  }, [selection.length]);
  const selectObjects = (ids: string[]) => {
    setRegion(null);
    setSignal(null);
    setSelection(ids);
  };
  const [signalHistory, setSignalHistory] = useState<
    { view: View; selection: string[]; signal: SignalTarget | null }[]
  >([]);
  useEffect(() => setSignal(null), [place?.library, place?.name]);
  const [wire, setWire] = useState<Point[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [drag, setDrag] = useState<{
    pointerId: number;
    mode: "pan" | "move" | "box" | "screen" | "pad" | "button";
    button?: {
      part: Component;
      definition: ButtonDefinition;
      grip: ButtonGrip;
    };
    pad?: ReturnType<typeof padDrag>;
    screen?: ReturnType<typeof screenDrag>;
    axis?: "x" | "y";
    start: Point;
    client: Point;
    ids: string[];
    origin: View;
  } | null>(null);
  // A selection can reveal controls or warnings. Use the pointer's actual
  // travel and initial scale throughout the drag: a layout change can alter
  // the canvas' origin or zoom even when the pointer hasn't moved at all.
  const offset = (e: { clientX: number; clientY: number }): Point => {
    if (!drag) return still;
    const dx = e.clientX - drag.client.x,
      dy = e.clientY - drag.client.y;
    if (Math.hypot(dx, dy) <= 3) return still;
    if (drag.pad || drag.button)
      return { x: dx / drag.origin.scale, y: dy / drag.origin.scale };
    if (drag.screen)
      return {
        x: Math.round(dx / drag.origin.scale),
        y: Math.round(dy / drag.origin.scale),
      };
    return {
      x: drag.axis === "x" ? 0 : snap(dx / drag.origin.scale) || 0,
      y: drag.axis === "y" ? 0 : snap(dy / drag.origin.scale) || 0,
    };
  };
  const [delta, setDelta] = useState<Point>(still);
  // Shift while dragging moves without keeping connections, as in Logisim.
  const [detach, setDetach] = useState(false);
  const moving = drag?.mode === "move" && Boolean(delta.x || delta.y);
  const movePreview = useMovePreview(
    moving && !detach
      ? {
          id: doc.id,
          revision: doc.revision,
          circuit: circuit.name,
          ids: drag.ids,
          delta,
        }
      : null,
  );
  const dragOverlay = useMemo<Overlay | null>(
    () =>
      moving && drag
        ? {
            hide: [...drag.ids, ...(movePreview?.removed ?? [])],
            move: drag.ids,
            delta,
            lines: movePreview?.added ?? [],
            unconnected: movePreview?.unconnected ?? [],
          }
        : null,
    [moving, drag, delta, movePreview],
  );
  // A committed edit shows its result until the document has it.
  const [gesture, setGesture] = useState<
    (Overlay & { key: number; from: string }) | null
  >(null);
  const gestureKey = useRef(0);
  const overlay =
    dragOverlay ?? (gesture?.from === doc.revision ? gesture : null);
  const commit = (change: Edit, result: Overlay) => {
    const key = ++gestureKey.current;
    setGesture({ ...result, key, from: doc.revision });
    const done = () => setGesture((g) => (g?.key === key ? null : g));
    edit(change).then(done, (e) => {
      done();
      onError(e);
    });
  };
  const commitDelete = (targets: string[]) => {
    const ids = mice.expand(targets);
    commit(
      { kind: "delete", ids },
      {
        hide: ids,
        move: [],
        delta: still,
        lines: [],
        unconnected: [],
      },
    );
  };
  const held = useRef<{
    pointerId?: number;
    code?: string;
    release: () => void;
  } | null>(null);
  // A chosen part or a clipboard copy is still a preview while pressed.
  // Only an in-bounds release may enqueue the edit. A tool switch or a
  // foreign revision cancels the press, just as it does for wires.
  const dropPress = useRef<{
    pointerId: number;
    copy: PastePreview | null;
  } | null>(null);
  const awaitingDefaults = useRef<Point | null>(null);
  const wireGesture = useRef<{
    x: number;
    y: number;
    pointerId: number;
    // In Select a click still selects the object. A drag starts a wire.
    fromTerminal?: { target: string | null };
  } | null>(null);
  const [hoveredPad, setHoveredPad] = useState<string | null>(null);
  const [hoveredScreen, setHoveredScreen] = useState<string | null>(null);
  const [terminalHover, setTerminalHover] = useState<Point | null>(null);
  const releaseHeld = () => {
    const press = held.current;
    held.current = null;
    press?.release();
  };
  const stopDrag = () => {
    setDrag(null);
    setDelta(still);
    setDetach(false);
    setHoveredPad(null);
    setHoveredScreen(null);
    setTerminalHover(null);
  };
  const cancelGesture = () => {
    awaitingDefaults.current = null;
    dropPress.current = null;
    releaseHeld();
    buttons.cancel();
    wireGesture.current = null;
    setWire([]);
    stopDrag();
  };
  useEffect(() => {
    document.addEventListener("visibilitychange", cancelGesture);
    window.addEventListener("blur", cancelGesture);
    return () => {
      releaseHeld();
      document.removeEventListener("visibilitychange", cancelGesture);
      window.removeEventListener("blur", cancelGesture);
    };
  }, []);
  useEffect(() => {
    if (!container.current) return;
    const ro = new ResizeObserver(([e]) =>
      setSize({ width: e.contentRect.width, height: e.contentRect.height }),
    );
    ro.observe(container.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (doc.revision !== ownRevision.current) {
      awaitingDefaults.current = null;
      dropPress.current = null;
      setWire([]);
      wireGesture.current = null;
    }
    ownRevision.current = null;
    stopDrag();
    releaseHeld();
    setSignal(null);
    setSignalHistory([]);
    setWriting(undefined);
    setTraceRequest(null);
  }, [doc.id, doc.revision, circuit.name]);
  useEffect(() => {
    if (!active || tool !== "poke") releaseHeld();
  }, [active, tool]);
  useEffect(() => {
    if (!active) {
      spaceHeld.current = false;
      setHeldSpace(false);
      return;
    }
    const down = (e: KeyboardEvent) => {
      if (
        e.code !== "Space" ||
        e.defaultPrevented ||
        container.current?.closest('[hidden], [inert], [aria-hidden="true"]') ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        isComposing(e) ||
        !(e.target instanceof Element) ||
        e.target.closest(
          'input,textarea,select,button,summary,a,[role="tab"],[role="treeitem"],[role="button"],[contenteditable="true"],.document-reader',
        ) ||
        document.querySelector('dialog[open],[aria-modal="true"]')
      )
        return;
      e.preventDefault();
      spaceHeld.current = true;
      setHeldSpace(true);
    };
    const release = () => {
      spaceHeld.current = false;
      setHeldSpace(false);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") release();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, [active]);

  const painted = useRef<Painted | null>(null);
  const screenPointer = useRef<{ clientX: number; clientY: number } | null>(
    null,
  );
  useLayoutEffect(() => {
    screenPointer.current = null;
  }, [active, tool, instance, reference?.opening]);
  const trackScreen = (e: PointerEvent<HTMLDivElement>) => {
    if (tool === "poke" && e.isPrimary !== false)
      screenPointer.current = { clientX: e.clientX, clientY: e.clientY };
  };
  // In interaction mode a click may fire a shot. Use the screen under the
  // pointer without selecting, poking, pausing or switching tools.
  const pointedScreen = () => {
    if (!screenPointer.current) return;
    const p = point(screenPointer.current, false);
    const hits = displays.filter((part) => {
      if (!displayDefinition(part)) return false;
      const { x, y, width, height } = screenArea(part).bounds;
      return p.x >= x && p.x < x + width && p.y >= y && p.y < y + height;
    });
    if (hits.length === 1) return hits[0].id;
  };
  const capture = (bounds?: Bounds, screenId?: string, whole?: string[]) => {
    const area = bounds ?? region;
    if (!area || !reference?.current()) return;
    const picture = painted.current;
    const frame = picture?.frame;
    const surface = picture?.canvas.getContext("2d");
    const matches =
      picture &&
      surface &&
      !surface.isContextLost?.() &&
      frame?.width &&
      frame.height &&
      frame?.scene === scene &&
      picture.source?.opening === reference.opening &&
      JSON.stringify(picture.source?.ancestors) === instance &&
      !frame.hidden.size &&
      !frame.moved &&
      !frame.added.length &&
      !frame.ghosts.length;
    try {
      // A clock update need not trigger another draw. Only refresh a sample
      // if the store still identifies this exact displayed paint.
      const captured = matches
        ? {
            ...picture,
            readings: reference.read(picture.frame.live) ?? picture.readings,
          }
        : undefined;
      const data = canvasReference(
        doc,
        circuit,
        reference.ancestors,
        screenId ? [screenId] : (whole ?? selectedParts),
        area,
        captured?.readings,
        connections,
      );
      const image = captured
        ? referencePicture(
            captured,
            area,
            screenId
              ? new Map([[screenId, area]])
              : whole
                ? new Map()
                : selectionBoxes,
          )
        : Promise.resolve(null);
      return { data, image };
    } catch (error) {
      onError(error);
    }
  };
  useLayoutEffect(() => {
    if (!captureSelection) return;
    captureSelection.current = (wholeCircuit) => {
      // Capture an explicit request about the sheet without changing selection.
      const whole = wholeCircuit
        ? [...circuit.components, ...circuit.wires].map((item) => item.id)
        : undefined;
      const copy = snapshot(doc, circuit, scene, whole ?? selectedParts);
      if (copy) return capture(copy.bounds, undefined, whole);
    };
    return () => {
      captureSelection.current = null;
    };
  });
  const copyReference = (bounds?: Bounds, screenId?: string) => {
    const selection = capture(bounds, screenId);
    if (!selection) return false;
    publishReference(selection.data, selection.image, onError);
    return true;
  };
  const clipboard = useCanvasClipboard({
    container,
    doc,
    circuit,
    scene,
    preview,
    setPreview,
    selection: selectedParts,
    copyReference,
    pointedScreen:
      active &&
      tool === "poke" &&
      !place &&
      !preview &&
      !drag &&
      !heldSpace &&
      displays.length
        ? pointedScreen
        : undefined,
    cursor,
    enabled:
      active &&
      !place &&
      !wire.length &&
      !wireGesture.current &&
      tool === "select" &&
      (!drag || drag.mode === "pan"),
    duplicateRequest,
    edit,
    onError,
  });
  // Reuse recorded symbols; renamed pins get their own labels in the ghost.
  const copied = useMemo(
    () => preview && mouseIndex(doc, preview.components),
    [doc, preview],
  );
  const copyParts = useMemo(() => {
    if (!preview || !copied) return [];
    return buildScene(
      preview,
      (part) => {
        const mouse = copied.byId.get(part.id);
        if (mouse) return mouseSymbol(mouse, part);
        if (
          isDisplay(part) ||
          isPictureDevice(doc, part) ||
          buttonData(doc, part)
        )
          return null;
        return symbols.get(part);
      },
      new Set(),
    ).parts;
  }, [doc, preview, copied, symbols.version]);
  const floating =
    preview && clipboard.delta
      ? {
          delta: clipboard.delta,
          parts: copyParts,
          wires: preview.wires,
          copy: true,
        }
      : null;

  // The frame the canvas paints: the scene, what gestures show changed, ghosts.
  const ghostOf = (node: PlacementTemplate | null) => {
    if (node?.mouse) return program(mouseGhost);
    if (node?.preview) return program(node.preview.picture);
    const key = templateKey(node);
    const entry = key ? symbols.get(key) : undefined;
    return entry?.picture ? program(entry.picture) : null;
  };
  const ghostAt = place ? cursor : null;
  const ghostProgram = place ? ghostOf(template) : null;
  const ghosts = useMemo(() => {
    const list: Frame["ghosts"] = [];
    for (const preview of previews) {
      const ghost = ghostOf(preview.template);
      if (ghost)
        list.push({
          program: ghost,
          x: preview.point.x,
          y: preview.point.y,
          alpha: 0.65,
        });
    }
    if (ghostAt && ghostProgram)
      list.push({
        program: ghostProgram,
        x: ghostAt.x,
        y: ghostAt.y,
        alpha: 0.75,
      });
    return list.length ? list : none;
  }, [previews, ghostAt, ghostProgram, symbols.version]);
  const paintable = shown.current;
  useLayoutEffect(() => {
    const parent = container.current;
    if (!onRecorder || !paintable || !size.width || !size.height || !parent)
      return;
    onRecorder((picture) =>
      observationPicture(
        parent,
        { view, ...size, scene, accelerateCanvas },
        picture,
      ),
    );
    return () => onRecorder(null);
  }, [onRecorder, paintable, view, size, scene, accelerateCanvas]);

  const pictureFrame = useMemo<Frame>(() => {
    const moved = overlay?.move.length ? new Set(overlay.move) : null;
    return {
      accelerateCanvas,
      showGrid,
      view,
      width: size.width,
      height: size.height,
      scene: paintable ? scene : null,
      hidden: new Set(overlay?.hide),
      moved:
        floating ??
        (moved && overlay
          ? {
              delta: overlay.delta,
              parts: scene.parts.filter((p) => moved.has(p.id)),
              wires: scene.wires.filter((w) => moved.has(w.id)),
            }
          : null),
      added: pendingLines,
      ghosts,
      live,
    };
  }, [
    view,
    size,
    scene,
    paintable,
    overlay,
    ghosts,
    live,
    pendingLines,
    floating,
    accelerateCanvas,
    showGrid,
  ]);

  const visitSignal = (peer: ConnectionPeer, previousSignal = signal) => {
    const component = circuit.components.find(
      (c) => c.id === peer.component.componentId,
    );
    if (!component) return;
    setSignalHistory((previous) => [
      ...previous.slice(-39),
      { view, selection: [...selection], signal: previousSignal },
    ]);
    const id = mice.byId.get(component.id)?.x.id ?? component.id;
    internalSelection.current = id;
    setSelection([id]);
    const b = scene.bounds.get(id) ?? peer.component.bounds;
    const scale = Math.min(
      1.3,
      view.scale,
      size.width / (b.width + 100),
      size.height / (b.height + 100),
    );
    setView({
      x: b.x + b.width / 2 - size.width / scale / 2,
      y: b.y + b.height / 2 - size.height / scale / 2,
      scale,
    });
  };
  const signalBack = () => {
    const previous = signalHistory.at(-1);
    if (!previous) return;
    setSignalHistory((items) => items.slice(0, -1));
    setSignal(previous.signal);
    internalSelection.current = previous.selection.join(",");
    setSelection(previous.selection);
    setView(previous.view);
  };
  useEffect(() => {
    const reading = !observation.ready && !observation.error;
    const panel =
      signal && connections ? (
        <Connections
          index={connections}
          target={signal}
          onNavigate={visitSignal}
          onClose={() => setSignal(null)}
          onBack={signalHistory.length ? signalBack : undefined}
        />
      ) : (
        <SelectionConnections
          focus={reading ? null : focus}
          circuit={circuit}
          selection={selectedParts}
          error={observation.error}
          onVisit={visitSignal}
          onTrace={(target) => startSignal(target, false)}
          onBack={signalHistory.length ? signalBack : undefined}
        />
      );
    // A selection's connections take a moment to read; the panel says so
    // only when that takes long, and keeps what it showed until then.
    if (!(signal && connections) && selection.length && reading) {
      const timer = setTimeout(() => onSignalView?.(panel), 200);
      return () => clearTimeout(timer);
    }
    onSignalView?.(panel);
  }, [
    signal,
    connections,
    signalHistory,
    view,
    selection.join(","),
    onSignalView,
    focus,
    circuit,
    observation.ready,
    observation.error,
  ]);
  useEffect(() => () => onSignalView?.(null), [onSignalView]);
  useEffect(() => {
    if (!active) return;
    const listener = (e: KeyboardEvent) => {
      if (
        e.altKey &&
        e.key === "ArrowLeft" &&
        !location &&
        signalHistory.length &&
        !document.querySelector('dialog[open],[aria-modal="true"]') &&
        !(e.target as HTMLElement).closest(
          'input,textarea,select,[contenteditable="true"]',
        )
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        signalBack();
      }
    };
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, [signalHistory, active, location]);
  const startSignal = (target: SignalTarget | null, jump = true) => {
    if (!connections || !target) {
      onError("未读取到此信号的连接信息");
      return;
    }
    const previous = signal;
    setSignal(target);
    onSignalOpen?.();
    const source = signalTrace(
      connections,
      target.bits,
      target.origin,
    ).singleSource;
    if (source && jump) visitSignal(source, previous);
  };
  const traceAt = (p: Point, id: string | null, radius: number) => {
    if (!connections || !focus) {
      onError("未读取到此信号的连接信息");
      return;
    }
    const near = focus.components
      .flatMap((component) =>
        component.ends.map((end) => ({
          component,
          end,
          distance: Math.hypot(p.x - end.location.x, p.y - end.location.y),
        })),
      )
      .filter((port) => port.distance <= radius)
      .sort((a, b) => a.distance - b.distance)[0];
    if (near) {
      startSignal(portSignal(near.component, near.end));
      return;
    }
    const component = focus.components.find((c) => c.componentId === id);
    if (component?.ends.length === 1 && !mice.byId.has(component.componentId)) {
      startSignal(portSignal(component, component.ends[0]));
      return;
    }
    const wire = focus.wires.find((w) => w.wireId === id);
    if (wire) {
      startSignal(wireSignal(connections, wire));
      return;
    }
    if (component) {
      selectObjects([id!]);
      onError("请选择要追踪的端口");
    }
  };
  // A trace runs once the connections around the click are read.
  useEffect(() => {
    if (!traceRequest) return;
    if (traceRequest.scope !== observationScope || observation.error) {
      setTraceRequest(null);
      return;
    }
    if (!observation.ready) return;
    setTraceRequest(null);
    traceAt(traceRequest.point, traceRequest.id, traceRequest.radius);
  }, [traceRequest, observation.ready, observationScope, observation.error]);
  // A circuit opens fitted; until its view is moved, the fit follows the
  // canvas size as the layout around it settles.
  const fitted = useRef<{ scope: string; size: string; view: View } | null>(
    null,
  );
  // Only a manually adjusted camera survives leaving this page. An untouched
  // page should still open fitted when the next group has a different size.
  const fitRequest = useRef(fitToken);
  const localRequest = useRef(zoomRequest);
  const shownView = useRef(view);
  const initialView = useRef(view);
  useLayoutEffect(() => {
    if (viewport) viewport.visible = view;
    if (
      viewport &&
      view !== fitted.current?.view &&
      (fitted.current || viewport.current || view !== initialView.current)
    ) {
      viewport.current = view;
    }
  }, [view, viewport]);
  shownView.current = view;
  useLayoutEffect(() => {
    const fitScope = `${doc.id}:${circuit.name}`;
    // F and the context menu target the active circuit. The title menu
    // targets this canvas directly and never changes the editing scope.
    if (!active) fitRequest.current = fitToken;
    const local =
      localRequest.current !== zoomRequest ? zoomRequest : undefined;
    if (local && "factor" in local) {
      localRequest.current = local;
      setView((previous) =>
        zoomAt(previous, local.factor, size.width / 2, size.height / 2),
      );
      return;
    }
    const requested = local?.fit || fitRequest.current !== fitToken;
    const sized = `${size.width}x${size.height}`;
    const last = fitted.current;
    if (
      size.width < 2 ||
      size.height < 2 ||
      !symbols.ready ||
      (!requested &&
        (viewport?.current ||
          (last?.scope === fitScope &&
            (last.size === sized || last.view !== shownView.current))))
    )
      return;
    // The tool and status rows are outside the observed drawing area.
    const next = fitView(scene, size, { top: 0, bottom: 0 }) ?? {
      x: -40,
      y: -40,
      scale: 1,
    };
    fitRequest.current = fitToken;
    localRequest.current = zoomRequest;
    if (viewport) viewport.current = undefined;
    fitted.current = { scope: fitScope, size: sized, view: next };
    setView(next);
  }, [
    doc.id,
    circuit.name,
    fitToken,
    zoomRequest,
    size,
    symbols.ready,
    scene,
    active,
    viewport,
  ]);
  useEffect(() => {
    const bounds = focusTarget && scene.bounds.get(focusTarget.id);
    if (!bounds || !size.width || !size.height) return;
    setSignal(null);
    const point = focusTarget.point;
    setView((previous) => {
      const scale = point ? Math.max(1, previous.scale) : previous.scale;
      return {
        ...previous,
        scale,
        x: (point?.x ?? bounds.x + bounds.width / 2) - size.width / scale / 2,
        y: (point?.y ?? bounds.y + bounds.height / 2) - size.height / scale / 2,
      };
    });
  }, [focusTarget?.id, focusTarget?.token, size.width, size.height, scene]);
  // In-process links have the component key but no symbol geometry.
  // Use the very bounds that this canvas uses to select and paint it.
  const marks = useMemo(
    () =>
      location?.items.map((item) =>
        item.kind === "component" && !item.width && !item.height
          ? { ...item, ...scene.bounds.get(item.id) }
          : item,
      ),
    [location, scene],
  );
  useLayoutEffect(() => {
    if (
      !location ||
      !marks ||
      !viewport ||
      location.restoreCamera ||
      !symbols.ready ||
      size.width < 2 ||
      size.height < 2
    )
      return;
    const manual = viewport.current;
    const before = manual ?? fitted.current?.view ?? shownView.current;
    location.restoreCamera = () => {
      viewport.current = manual;
      setView(before);
    };
    setView(revealLocation(marks, before, size, location.preview && !manual));
  }, [location, marks, viewport, symbols.ready, size]);
  const lastDelete = useRef(deleteRequest?.token);
  useEffect(() => {
    if (!deleteRequest || lastDelete.current === deleteRequest.token) return;
    lastDelete.current = deleteRequest.token;
    if (active && deleteRequest.ids.length) commitDelete(deleteRequest.ids);
  }, [deleteRequest, active]);
  useEffect(cancelGesture, [tool, place?.name, place?.library, place?.pinRole]);
  // A one-shot click normally leaves the tool immediately. When the press
  // also submitted a default, keep the inspector until the native reply.
  // Escape, focus loss, tool and document changes cancel this intent above.
  useEffect(() => {
    const drop = awaitingDefaults.current;
    if (!drop || placement.loading) return;
    awaitingDefaults.current = null;
    if (placement.template) enqueue(drop);
  }, [placement.loading, placement.template]);
  const panTo = (event: PointerEvent) => {
    if (drag?.mode !== "pan") return;
    // The same circuit point stays under the pointer. Recomputing it with
    // the previous view would move the ghost twice on the last frame.
    setCursor(drag.start);
    setView({
      ...drag.origin,
      x: drag.origin.x - (event.clientX - drag.client.x) / drag.origin.scale,
      y: drag.origin.y - (event.clientY - drag.client.y) / drag.origin.scale,
    });
  };
  const point = (
    event: { clientX: number; clientY: number },
    grid = true,
  ): Point => {
    const b = container.current!.getBoundingClientRect();
    const quantize = grid ? snap : Math.round;
    return {
      x: quantize((event.clientX - b.left) / view.scale + view.x),
      y: quantize((event.clientY - b.top) / view.scale + view.y),
    };
  };
  const { notice, pending: deferDrop } = useExtensionNotice(
    place,
    onCancelPlace,
  );
  const parts = usePartDrop({
    deferDrop,
    source: partDrag,
    canvas: container,
    revision: doc.revision,
    ownRevision,
    placement,
    start: onStartPart,
    cancel: onCancelPlace,
    cursor: setCursor,
    point,
    enqueue,
  });
  const pressPreview = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    dropPress.current = { pointerId: event.pointerId, copy: preview };
  };
  const lostPointer = (event: PointerEvent<HTMLDivElement>) => {
    parts.lost(event);
    if (dropPress.current && dropPress.current.pointerId === event.pointerId) {
      if (dropPress.current.copy) clipboard.cancel();
      dropPress.current = null;
      setCursor(null);
    }
    // Normal release also drops capture. A clicked bend is still pending,
    // but its pointer gesture has already ended.
    if (
      wireGesture.current &&
      wireGesture.current.pointerId === event.pointerId
    ) {
      wireGesture.current = null;
      setWire([]);
    }
    if (drag && drag.pointerId === event.pointerId) stopDrag();
    if (held.current && held.current.pointerId === event.pointerId)
      releaseHeld();
  };
  // Freeze the snapped point at menu invocation. Choosing an entry, flipping
  // the popup at a window edge or showing an inspector must not move it.
  const anchor = useRef<{
    client: Point;
    location: Point;
    revision: string;
  } | null>(null);
  const [picker, setPicker] = useState<typeof anchor.current>(null);
  const [menu, setMenu] = useState(false);
  // Pointer release can leave a bend, a pending placement or a context
  // command open. Report the whole gesture, including keyboard entry.
  const busy = !!(
    drag ||
    wire.length ||
    preview ||
    previews.length ||
    pendingLines.length ||
    writing ||
    heldSpace ||
    menu ||
    picker?.revision === doc.revision ||
    parts.pendingDrop ||
    gesture
  );
  useLayoutEffect(() => {
    if (!busy || !onBusy) return;
    onBusy(true);
    return () => onBusy(false);
  }, [busy, onBusy]);
  // Preserve multi-object moves even when grabbed on a terminal. A group
  // of segments in one straight line still behaves as one wire.
  const atWireStart = (
    p: Point,
    event: { clientX: number; clientY: number },
  ) => {
    if (!scene.wireStarts.has(p.x + "," + p.y)) return false;
    const raw = point(event, false);
    if (Math.hypot(raw.x - p.x, raw.y - p.y) > Math.min(5, 7 / view.scale))
      return false;
    if (selection.length > 1) {
      const id = hit(p, raw);
      if (
        id &&
        selection.includes(id) &&
        selection.some((s) => !wireGroups.get(id)?.includes(s))
      )
        return false;
    }
    return true;
  };
  const finishWire = () => {
    const points =
      cursor && wire.length
        ? [...wire, ...route(wire[wire.length - 1], cursor).slice(1)]
        : wire;
    if (points.length > 1) commitWire(points);
    setWire([]);
  };
  const hit = (p: Point, precise = p) => {
    const id = hitTest(scene, circuit, p, precise, doc);
    return id ? (mice.byId.get(id)?.x.id ?? id) : null;
  };
  const padTarget = (element: Element) =>
    element.closest("[data-mouse]")?.getAttribute("data-mouse") ?? null;
  const pendingWire =
    wire.length && cursor
      ? [...wire, ...route(wire[wire.length - 1], cursor).slice(1)]
      : wire;
  const viewBox = `${view.x} ${view.y} ${size.width / view.scale} ${size.height / view.scale}`;
  const right = view.x + size.width / view.scale,
    bottom = view.y + size.height / view.scale;
  const onScreen = (p: Point) =>
    p.x >= view.x && p.x <= right && p.y >= view.y && p.y <= bottom;
  const displaced = overlay?.move.length ? new Set(overlay.move) : null;
  // Highlight the actual drop point even where low zoom hides minor dots.
  // A gate may be grabbed by its body, far away from its origin.
  let snapTarget: Point | null = null;
  if (showGrid && !heldSpace) {
    if (moving && drag) {
      const origin = pictureFrame.moved?.parts[0] ?? drag.start;
      snapTarget = { x: origin.x + delta.x, y: origin.y + delta.y };
    } else if (!drag && (place || wire.length)) {
      snapTarget = cursor;
    }
  }
  const editingPads = tool === "select" && !heldSpace && !place && !preview;
  useImageDrop(
    container,
    active && editingPads && keycaps.size > 0,
    (_, clientX, clientY) => {
      const p = point({ clientX, clientY }, false);
      const id = hit(p);
      return id ? keycaps.get(id) : undefined;
    },
    (file, part) => {
      selectObjects([part.id]);
      void onButtonIcon?.(part, file).catch((e) => onError(e, doc));
    },
    onError,
    (part) => setDropKey(part?.id),
  );
  const padPreview = drag?.pad?.at(delta) ?? overlay?.pad;
  const screenPosition = (p: Component) =>
    drag?.screen?.part === p
      ? drag.screen.at(delta)
      : overlay?.screen?.id === p.id
        ? overlay.screen.position
        : undefined;
  const shift = (id: string) => (displaced?.has(id) ? overlay!.delta : still);
  // A standalone pad still accepts input when a screen moves over it.
  // Keep it visible, yielding to the screen while editing that screen.
  const editingScreen =
    editingPads && displays.some((part) => selectionBoxes.has(part.id));
  const sockets: ReactNode[] = [],
    standalone: ReactNode[] = [],
    attached: ReactNode[] = [];
  let hintScreens = false;
  if (paintable) {
    for (const [group, original] of pads) {
      const id = group.x.id;
      if (pictureFrame.hidden.has(id) && !displaced?.has(id)) continue;
      const draft = padPreview?.group === group ? padPreview : undefined;
      let area = draft?.area ?? original;
      const screen = area.screen;
      const position = screen && screenPosition(screen);
      if (screen && position) area = screenArea(screen, area.region, position);
      const selected = selectionBoxes.has(id) && tool === "select";
      const offset = shift(id);
      const hover =
        editingPads &&
        !drag &&
        (hoveredPad === id || screen?.id === hoveredScreen);
      if (
        editingPads &&
        !original.screen &&
        !screen &&
        (hover || (drag?.pad?.group === group && !drag.pad.corner))
      )
        hintScreens = true;
      const { socket, pad } = drawMouse({
        id,
        at: {
          x: group.x.location.x + offset.x,
          y: group.x.location.y + offset.y,
        },
        area: {
          ...area,
          bounds: translated(area.bounds, shift(screen?.id ?? id)),
        },
        scale: view.scale,
        selected,
        edit: editingPads,
        resize: editingPads && selection.length === 1 && !moving,
        hover,
        visible,
        screenSelected: !!screen && selectionBoxes.has(screen.id),
        snap: draft?.snap,
      });
      sockets.push(socket);
      (screen ? attached : standalone).push(pad);
    }
  }
  const surface = (
    <div
      ref={container}
      data-background={!active || undefined}
      data-circuit={circuit.name}
      data-canvas-busy={busy || undefined}
      className={
        "canvas tool-" +
        (heldSpace
          ? "pan"
          : preview
            ? "copy"
            : terminalHover || wire.length
              ? "wire"
              : tool)
      }
      tabIndex={0}
      aria-busy={!!place && placement.loading}
      aria-label="电路画布"
      onBlur={() => {
        parts.abort();
        clipboard.cancel();
        cancelGesture();
      }}
      onCopy={(e) => {
        if (clipboard.handle("copy")) e.preventDefault();
      }}
      onPaste={(e) => {
        if (clipboard.handle("paste")) e.preventDefault();
      }}
      aria-description="选择时拖动端口或线头接线，拖动元件主体移动。按住 Shift 拖动可断开原连接。"
      onContextMenu={(e) => {
        if (
          preview ||
          !commands ||
          place ||
          wire.length ||
          wireGesture.current ||
          drag
        ) {
          e.preventDefault();
          clipboard.cancel();
          cancelGesture();
          if (place) onCancelPlace();
          return;
        }
        anchor.current = {
          client: { x: e.clientX, y: e.clientY },
          location: point(e),
          revision: doc.revision,
        };
        e.currentTarget.focus({ preventScroll: true });
        if (e.button === 2) {
          const id =
            padTarget(e.target as Element) ?? hit(point(e), point(e, false));
          if (!id || !selection.includes(id))
            selectObjects(id ? (wireGroups.get(id) ?? [id]) : []);
        }
      }}
      onWheel={(e) => {
        const factor = Math.exp(-e.deltaY * 0.002);
        const b = container.current!.getBoundingClientRect();
        const px = e.clientX - b.left,
          py = e.clientY - b.top;
        // Trackpads can deliver several anchors before React commits the view.
        setView((previous) => zoomAt(previous, factor, px, py));
      }}
      onKeyUp={(e) => {
        if (held.current?.code && held.current.code === e.code) {
          e.preventDefault();
          releaseHeld();
        }
        if (e.key === "Shift") clipboard.setLock(false);
      }}
      onKeyDown={(e) => {
        if (isComposing(e.nativeEvent)) return;
        if (
          commands &&
          (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))
        ) {
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          const item = scene.bounds.get(selection[0]);
          const x = item
            ? (item.x + item.width / 2 - view.x) * view.scale
            : box.width / 2;
          const y = item
            ? (item.y + item.height / 2 - view.y) * view.scale
            : box.height / 2;
          e.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: box.left + Math.min(box.width, Math.max(0, x)),
              clientY: box.top + Math.min(box.height, Math.max(0, y)),
            }),
          );
          return;
        }
        if (
          tool === "poke" &&
          !preview &&
          !place &&
          selection.length === 1 &&
          (e.code === "Space" || e.code === "Enter") &&
          !e.altKey &&
          !e.ctrlKey &&
          !e.metaKey
        ) {
          const button = circuit.components.find(
            (c) =>
              c.id === selection[0] &&
              c.name === "Button" &&
              !buttonData(doc, c) &&
              doc.libraries.some(
                (l) => l.id === c.library && l.descriptor === "#I/O",
              ),
          );
          if (button) {
            e.preventDefault();
            if (!e.repeat && !held.current)
              held.current = {
                code: e.code,
                release: onPress(button) || onRelease,
              };
            return;
          }
        }
        if (buttons.keyDown(e.nativeEvent)) return;
        if (preview && e.key === "Shift") clipboard.setLock(true);
        const key = eventBinding(e.nativeEvent);
        if (
          (key === "Mod+C" && clipboard.handle("copy")) ||
          (key === "Mod+V" && clipboard.handle("paste"))
        ) {
          e.preventDefault();
          return;
        }
        if (preview && ["Escape", "Delete", "Backspace"].includes(e.key)) {
          e.preventDefault();
          dropPress.current = null;
          clipboard.cancel();
          return;
        }
        if (e.key === "Escape") {
          cancelGesture();
          selectObjects([]);
        }
        if (e.key === "Enter" && wire.length && tool === "wire") {
          e.preventDefault();
          finishWire();
        }
        if ((e.key === "Delete" || e.key === "Backspace") && selection.length) {
          e.preventDefault();
          commitDelete(selection);
        }
      }}
      onPointerDownCapture={trackScreen}
      onPointerMoveCapture={trackScreen}
      onPointerDown={(e) => {
        if (e.button !== 0 && e.button !== 1) return;
        if (
          tool === "poke" &&
          keycaps.size &&
          e.button === 0 &&
          !place &&
          !preview &&
          !spaceHeld.current &&
          !e.ctrlKey &&
          !e.metaKey &&
          !padTarget(e.target as Element)
        ) {
          const id = hit(point(e, false));
          const part = id && keycaps.get(id);
          if (part) {
            e.preventDefault();
            e.currentTarget.focus();
            e.currentTarget.setPointerCapture(e.pointerId);
            if (selection.length) selectObjects([]);
            buttons.pointerDown(part, e.pointerId);
            return;
          }
        }
        if (
          e.isPrimary === false ||
          wireGesture.current ||
          dropPress.current ||
          drag ||
          held.current
        )
          return;
        // WebKit can extend an invisible text range from the SVG into a
        // splitter. It then turns the next drag into HTML drag without pointerup.
        e.preventDefault();
        e.currentTarget.focus();
        const p = point(e, tool !== "poke");
        setCursor(p);
        if (preview && e.button === 0 && !spaceHeld.current) {
          pressPreview(e);
          return;
        }
        const element = e.target as Element;
        const corner = element.getAttribute(
          "data-display-resize",
        ) as Corner | null;
        const face = element.hasAttribute("data-display-face");
        const padId = padTarget(element);
        const target = corner
          ? selection[0]
          : (padId ?? hit(p, point(e, false)));
        if (e.button === 0 && (e.ctrlKey || e.metaKey) && !spaceHeld.current) {
          if (wire.length) {
            onError("请先按 Esc 结束连线，再追踪信号");
            return;
          }
          setTraceRequest({
            point: point(e, false),
            radius: Math.max(5, 7 / view.scale),
            id: target,
            scope: observationScope,
          });
          return;
        }
        if (e.button === 1 || tool === "pan" || spaceHeld.current) {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag({
            pointerId: e.pointerId,
            mode: "pan",
            start: p,
            client: { x: e.clientX, y: e.clientY },
            ids: [],
            origin: view,
          });
          return;
        }
        setSignal(null);
        if (place) {
          pressPreview(e);
          return;
        }
        const grip = element.getAttribute(
          "data-button-grip",
        ) as ButtonGrip | null;
        const cap = grip && keycaps.get(selection[0]);
        if (grip && cap && tool === "select") {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDelta(still);
          setDrag({
            pointerId: e.pointerId,
            mode: "button",
            start: p,
            client: { x: e.clientX, y: e.clientY },
            ids: [cap.id],
            origin: view,
            button: { part: cap, definition: buttonData(doc, cap)!, grip },
          });
          return;
        }
        const fromTerminal =
          tool === "select" &&
          !corner &&
          !padId &&
          !face &&
          !e.shiftKey &&
          atWireStart(p, e);
        if (tool === "wire" || fromTerminal) {
          wireGesture.current = {
            x: e.clientX,
            y: e.clientY,
            pointerId: e.pointerId,
            fromTerminal: fromTerminal ? { target } : undefined,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          setWire((previous) =>
            previous.length
              ? [
                  ...previous,
                  ...route(previous[previous.length - 1], p).slice(1),
                ]
              : [p],
          );
          return;
        }
        if (tool === "poke" && target) {
          if (mice.byId.has(target)) {
            selectObjects([target]);
            return;
          }
          const component = circuit.components.find((c) => c.id === target);
          if (!component) return;
          if (isDisplay(component)) {
            selectObjects([component.id]);
          } else if (
            component.name === "Button" &&
            doc.libraries.some(
              (l) => l.id === component.library && l.descriptor === "#I/O",
            )
          ) {
            selectObjects([component.id]);
            e.currentTarget.setPointerCapture(e.pointerId);
            held.current = {
              pointerId: e.pointerId,
              release: onPress(component, e.pointerId) || onRelease,
            };
          } else {
            // Inputs take the point clicked; memories open their contents.
            onPoke(component, point(e, false));
          }
          return;
        }
        const targets = target ? (wireGroups.get(target) ?? [target]) : [];
        const ids =
          target && (e.shiftKey || selection.includes(target))
            ? [...new Set([...selection, ...targets])]
            : targets;
        selectObjects(ids);
        setDelta(still);
        e.currentTarget.setPointerCapture(e.pointerId);
        const display =
          tool === "select" &&
          (face || corner) &&
          target &&
          ids.length === 1 &&
          (!e.shiftKey || corner)
            ? displays.find((c) => c.id === target && isDisplay(c))
            : undefined;
        const screen = display && screenDrag(display, corner ?? undefined);
        const group =
          editingPads && padId && ids.length === 1 && !e.shiftKey
            ? mice.byId.get(padId)
            : undefined;
        const pad =
          group &&
          padDrag(
            group,
            pads.get(group)!,
            point(e, false),
            view.scale,
            targetsForPad,
            (element.getAttribute("data-mouse-resize") as Corner | null) ??
              undefined,
          );
        const selectedWire =
          ids.length && ids.every((id) => targets.includes(id))
            ? circuit.wires.find((wire) => wire.id === ids[0])
            : null;
        setDrag({
          axis: selectedWire
            ? selectedWire.from.y === selectedWire.to.y
              ? "x"
              : "y"
            : undefined,
          pointerId: e.pointerId,
          mode: pad ? "pad" : screen ? "screen" : target ? "move" : "box",
          screen,
          pad,
          start: p,
          client: { x: e.clientX, y: e.clientY },
          ids: mice.expand(ids),
          origin: view,
        });
      }}
      onPointerMove={(e) => {
        if (
          parts.move(e) ||
          e.isPrimary === false ||
          (drag && drag.pointerId !== e.pointerId)
        )
          return;
        if (dropPress.current) {
          if (dropPress.current.pointerId !== e.pointerId) return;
          if (!overCanvas(e.currentTarget, e)) return setCursor(null);
        }
        if (drag?.mode === "pan") return panTo(e);
        if (preview) clipboard.setLock(e.shiftKey);
        const p = point(e);
        setCursor(p);
        if (tool === "select" && !place && !preview) {
          const element = e.target as Element;
          const padId = !drag && mice.groups.length ? padTarget(element) : null;
          setHoveredPad(padId);
          setHoveredScreen(
            !drag &&
              mice.groups.length &&
              element.hasAttribute("data-display-face")
              ? (element
                  .closest("[data-display]")
                  ?.getAttribute("data-display") ?? null)
              : null,
          );
          setTerminalHover(
            !drag &&
              !padId &&
              !e.shiftKey &&
              !e.ctrlKey &&
              !e.metaKey &&
              !(e.target as Element).hasAttribute("data-display-face") &&
              atWireStart(p, e)
              ? p
              : null,
          );
        }
        if (drag) {
          setDelta(offset(e));
          setDetach(e.shiftKey);
        }
      }}
      onPointerLeave={() => {
        screenPointer.current = null;
        setHoveredPad(null);
        setHoveredScreen(null);
        setTerminalHover(null);
        if (!drag && (place || preview)) setCursor(null);
      }}
      onPointerUp={(e) => {
        if (parts.release(e)) return;
        const press = dropPress.current;
        if (press) {
          if (press.pointerId !== e.pointerId) return;
          dropPress.current = null;
          if (press.copy !== preview) return;
          if (!overCanvas(e.currentTarget, e)) {
            if (press.copy) clipboard.cancel();
            setCursor(null);
            return;
          }
          const p = point(e);
          setCursor(p);
          if (press.copy) clipboard.drop(p, e.shiftKey);
          else if (place && !placement.error) {
            if (!placement.repeat && placement.validatingDefaults)
              awaitingDefaults.current ??= p;
            else enqueue(p);
          }
          return;
        }
        const gesture = wireGesture.current;
        if (
          (gesture && gesture.pointerId !== e.pointerId) ||
          (drag && drag.pointerId !== e.pointerId) ||
          (held.current && held.current.pointerId !== e.pointerId)
        )
          return;
        if (drag?.mode === "pan") panTo(e);
        else if ((gesture || drag) && !overCanvas(e.currentTarget, e)) {
          cancelGesture();
          setCursor(null);
          return;
        }
        wireGesture.current = null;
        if (gesture && wire.length) {
          if (Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > 4) {
            const points = [
              ...wire,
              ...route(wire[wire.length - 1], point(e)).slice(1),
            ];
            if (points.length > 1) commitWire(points);
            setWire([]);
          } else if (gesture.fromTerminal) {
            const { target } = gesture.fromTerminal;
            selectObjects(target ? (wireGroups.get(target) ?? [target]) : []);
            setWire([]);
          }
        }
        releaseHeld();
        const pad = drag?.pad?.at(offset(e));
        const change = pad && padEdit(pad);
        if (change && pad) {
          commit(change, {
            hide: [],
            move: [],
            delta: still,
            lines: [],
            unconnected: [],
            pad: { ...pad, snap: false },
          });
        }
        if (drag?.button) {
          const { part, definition, grip } = drag.button;
          const next = resizeButton(definition, grip, offset(e));
          if (
            next.width !== definition.width ||
            next.height !== definition.height ||
            next.radius !== definition.radius
          )
            commit(buttonEdit(part, next), {
              hide: [],
              move: [],
              delta: still,
              lines: [],
              unconnected: [],
              button: { id: part.id, definition: next },
            });
        }
        if (drag?.screen) {
          const { part, definition, at } = drag.screen;
          const position = at(offset(e));
          if (position) {
            commit(editDisplay(part, { ...definition, screen: position }), {
              hide: [],
              move: [],
              delta: still,
              lines: [],
              unconnected: [],
              screen: { id: part.id, position },
            });
          }
        }
        if (drag?.mode === "move") {
          // Webviews may coalesce pointer moves. Use the release point for
          // the commit, and never display an older route at a newer offset.
          const end = offset(e);
          if (end.x || end.y)
            commit(
              {
                kind: "move",
                ids: drag.ids,
                delta: end,
                ...(e.shiftKey ? { detach: true } : {}),
              },
              dragOverlay &&
                !e.shiftKey &&
                end.x === delta.x &&
                end.y === delta.y
                ? dragOverlay
                : {
                    hide: drag.ids,
                    move: drag.ids,
                    delta: end,
                    lines: [],
                    unconnected: [],
                  },
            );
        }
        if (drag?.mode === "box") {
          const end = offset(e);
          const p = { x: drag.start.x + end.x, y: drag.start.y + end.y };
          const box = {
            x: Math.min(p.x, drag.start.x),
            y: Math.min(p.y, drag.start.y),
            right: Math.max(p.x, drag.start.x),
            bottom: Math.max(p.y, drag.start.y),
          };
          const ids = insideBox(scene, circuit, box);
          selectObjects(ids);
          if (!ids.length && end.x && end.y) {
            setRegion({
              x: box.x,
              y: box.y,
              width: box.right - box.x,
              height: box.bottom - box.y,
            });
          }
        }
        stopDrag();
      }}
      onLostPointerCapture={lostPointer}
      onPointerCancel={lostPointer}
      onDoubleClick={(e) => {
        if (
          (e.target as Element).hasAttribute("data-button-grip") ||
          (e.target as Element).hasAttribute("data-display-resize") ||
          padTarget(e.target as Element)
        )
          return;
        if (tool === "wire") {
          finishWire();
          return;
        }
        const id = hit(point(e), point(e, false));
        const c = circuit.components.find((c) => c.id === id);
        if (id && editingPads && keycaps.has(id)) {
          setWriting(id);
        } else if (c && isDisplay(c)) {
          if (!place && !preview && (tool === "select" || tool === "poke"))
            onOpenDisplay?.(c.id, tool === "select" ? "edit" : "inspect");
        } else if (
          c &&
          !c.library &&
          doc.circuits.some((x) => x.name === c.name)
        )
          onEnterCircuit(c.name, c.id);
        else if (c && ["RAM", "ROM"].includes(c.name)) onOpenMemory(c.id);
      }}
    >
      <CanvasPicture
        frame={pictureFrame}
        onDraw={(canvas, frame, dpr) => {
          painted.current = {
            canvas,
            frame,
            dpr,
            source: reference,
            readings: reference?.read(frame.live),
          };
        }}
      />
      <svg width="100%" height="100%" viewBox={viewBox}>
        {sockets}
        {editingScreen && standalone}
        {paintable &&
          displays.map((p) => {
            const moving = overlay?.move.includes(p.id);
            if (!moving && pictureFrame.hidden.has(p.id)) return null;
            const at =
              moving && overlay
                ? {
                    x: p.location.x + overlay.delta.x,
                    y: p.location.y + overlay.delta.y,
                  }
                : p.location;
            return isDisplay(p) ? (
              <Screen
                key={p.id}
                doc={doc}
                part={p}
                at={at}
                position={screenPosition(p)}
                selection={
                  selectionBoxes.has(p.id)
                    ? {
                        scale: view.scale,
                        resize:
                          selection.length === 1 && editingPads && !moving,
                      }
                    : undefined
                }
              />
            ) : (
              <CanvasDisplay key={p.id} part={p} at={at} />
            );
          })}
        {!editingScreen && standalone}
        {paintable &&
          [...keycaps.values()].map((part) => {
            const { id, location } = part;
            if (pictureFrame.hidden.has(id) && !displaced?.has(id)) return null;
            const d = buttonData(doc, part)!;
            const next =
              drag?.button?.part === part
                ? resizeButton(d, drag.button.grip, delta)
                : overlay?.button?.id === id
                  ? overlay.button.definition
                  : d;
            const selected = selectionBoxes.has(id) && editingPads;
            const offset = shift(id);
            return (
              <CanvasButton
                key={id}
                doc={doc}
                at={{ x: location.x + offset.x, y: location.y + offset.y }}
                id={id}
                definition={next}
                pressed={buttons.pressed.has(id)}
                drop={dropKey === id}
                selected={selected}
                resize={selected && selection.length === 1 && !moving}
                scale={view.scale}
                finish={
                  writing === id && selected
                    ? (label) => {
                        setWriting(undefined);
                        if (label !== undefined && label !== d.label)
                          void edit(buttonEdit(part, { ...d, label })).catch(
                            onError,
                          );
                      }
                    : undefined
                }
              />
            );
          })}
        {attached}
        {hintScreens &&
          targetsForPad.map(({ screen, bounds }) => (
            <MouseHint key={screen.id} bounds={bounds} scale={view.scale} />
          ))}
        {place?.mouse && ghostAt && (
          <g opacity={0.75}>
            <PadFace
              bounds={translated(initialPad(ghostAt, visible), ghostAt)}
            />
          </g>
        )}
        {previews.map(
          (p) =>
            p.pad && (
              <g key={p.key} opacity={0.65}>
                <PadFace bounds={translated(p.pad, p.point)} />
              </g>
            ),
        )}
        {place?.button && ghostAt && (
          <g opacity={0.7}>
            <CanvasButton doc={doc} definition={blankButton} at={ghostAt} />
          </g>
        )}
        {previews
          .filter((p) => p.template?.button)
          .map((p) => (
            <CanvasButton
              key={p.key}
              doc={doc}
              definition={blankButton}
              at={p.point}
            />
          ))}
        {place?.display && ghostAt && <Screen doc={doc} at={ghostAt} />}
        {previews
          .filter((p) => p.template?.display)
          .map((p) => (
            <Screen key={p.key} doc={doc} at={p.point} />
          ))}
        {floating && preview && (
          <g
            opacity={0.7}
            transform={`translate(${floating.delta.x},${floating.delta.y})`}
          >
            {copied?.groups.map((group) => {
              const area = mouseArea(group, preview.components);
              return (
                !area.screen && (
                  <PadFace key={group.x.id} bounds={area.bounds} />
                )
              );
            })}
            {preview.components.map((part) => {
              const d = buttonData(doc, part);
              return (
                d && (
                  <CanvasButton
                    key={part.id}
                    doc={doc}
                    at={part.location}
                    definition={d}
                  />
                )
              );
            })}
            {preview.components.filter(isDisplay).map((p) => (
              <Screen key={p.id} doc={doc} part={p} at={p.location} preview />
            ))}
            {preview.components
              .filter((p) => isPictureDevice(doc, p))
              .map((p) => (
                <CanvasDisplay key={p.id} part={p} at={p.location} />
              ))}
          </g>
        )}
        {overlay && overlay.lines.length > 0 && (
          <g
            className="move-wire-preview"
            pointerEvents="none"
            stroke="var(--accent)"
            strokeWidth={2 / view.scale}
            fill="none"
          >
            {overlay.lines.map((segment, i) => (
              <line
                key={`${i}:${segment.from.x},${segment.from.y}:${segment.to.x},${segment.to.y}`}
                x1={segment.from.x}
                y1={segment.from.y}
                x2={segment.to.x}
                y2={segment.to.y}
              />
            ))}
          </g>
        )}
        {overlay && overlay.unconnected.length > 0 && (
          <g
            className="move-unconnected"
            pointerEvents="none"
            fill="var(--danger)"
          >
            {overlay.unconnected.flatMap((at) =>
              [
                at,
                { x: at.x + overlay.delta.x, y: at.y + overlay.delta.y },
              ].map((p, i) => (
                <circle key={`${at.x},${at.y}:${i}`} cx={p.x} cy={p.y} r={3} />
              )),
            )}
          </g>
        )}
        {signal &&
          connections &&
          focus?.wires
            .filter((w) => {
              const bits = w.bundleId
                ? connections.bundles.get(w.bundleId)?.bitNets
                : [];
              return bits?.some(
                (bit) =>
                  bit.netId &&
                  signal.bits.some((selected) => selected.netId === bit.netId),
              );
            })
            .map((wire) => (
              <line
                key={`signal-${wire.wireId}`}
                x1={wire.from.x}
                y1={wire.from.y}
                x2={wire.to.x}
                y2={wire.to.y}
                stroke="var(--accent)"
                strokeWidth={4 / view.scale}
                opacity={0.5}
                pointerEvents="none"
              />
            ))}
        {previews.map((preview) => (
          <g
            key={preview.key}
            data-placement-state={preview.committed ? "committed" : "pending"}
            transform={`translate(${preview.point.x} ${preview.point.y})`}
            pointerEvents="none"
          >
            {!preview.template?.button && !ghostOf(preview.template) && (
              <circle r={5} fill="var(--accent)" opacity={0.65} />
            )}
          </g>
        ))}
        {[...new Set(pressed ? [pressed, ...pending] : pending)].map((id) => {
          const b = scene.bounds.get(id);
          if (!b || keycaps.has(id)) return null;
          return (
            <rect
              key={`operated-${id}`}
              className={pressed === id ? "input-pressed" : "input-pending"}
              x={b.x - 3}
              y={b.y - 3}
              width={b.width + 6}
              height={b.height + 6}
              rx={3 / view.scale}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={1.5 / view.scale}
              strokeDasharray={
                pressed === id
                  ? undefined
                  : `${4 / view.scale} ${3 / view.scale}`
              }
              opacity={pressed === id ? 0.9 : 0.55}
              pointerEvents="none"
            />
          );
        })}
        {[...selectionBoxes].map(([id, b]) => {
          if (
            scene.bounds.get(id)?.regions ||
            mice.byId.has(id) ||
            keycaps.has(id)
          )
            return null;
          const offset = displaced?.has(id) ? overlay!.delta : still;
          return (
            <rect
              key={id}
              className="selection-outline"
              x={b.x - 4 + offset.x}
              y={b.y - 4 + offset.y}
              width={b.width + 8}
              height={b.height + 8}
              rx={3 / view.scale}
              fill="var(--selection-fill)"
              stroke="var(--accent)"
              strokeWidth={1.4 / view.scale}
            />
          );
        })}
        {tool === "wire" &&
          scene.ports
            .filter(onScreen)
            .map((p, i) => (
              <circle
                key={i}
                cx={p.x}
                cy={p.y}
                r={3 / view.scale}
                fill="var(--surface)"
                stroke="var(--accent)"
                strokeWidth={1 / view.scale}
              />
            ))}
        {focusTarget?.point &&
          selection.includes(focusTarget.id) &&
          !preview && (
            <circle
              className="located-port"
              cx={focusTarget.point.x}
              cy={focusTarget.point.y}
              r={9 / view.scale}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2 / view.scale}
              pointerEvents="none"
            />
          )}
        {marks && paintable && (
          <LocationHalo items={marks} scale={view.scale} />
        )}
        {terminalHover &&
          !preview &&
          !heldSpace &&
          !place &&
          tool === "select" && (
            <circle
              className="port-target"
              cx={terminalHover.x}
              cy={terminalHover.y}
              r={6 / view.scale}
              stroke="var(--accent)"
              strokeWidth={1.75 / view.scale}
              fill="var(--selection-fill)"
              pointerEvents="none"
            />
          )}
        {pendingWire.length > 0 && (
          <polyline
            points={pendingWire.map((p) => `${p.x},${p.y}`).join(" ")}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={2 / view.scale}
          />
        )}
        {place && cursor && template && (
          <g transform={`translate(${cursor.x},${cursor.y})`}>
            {template.children
              .filter((n) => n.tag === "port")
              .map((p, i) => (
                <circle
                  key={i}
                  cx={Number(p.attributes.x)}
                  cy={Number(p.attributes.y)}
                  r={2 / view.scale}
                  fill="var(--accent)"
                />
              ))}
          </g>
        )}
        {preview && floating && (
          <rect
            className="copy-outline"
            x={preview.bounds.x + floating.delta.x - 4 / view.scale}
            y={preview.bounds.y + floating.delta.y - 4 / view.scale}
            width={preview.bounds.width + 8 / view.scale}
            height={preview.bounds.height + 8 / view.scale}
            rx={3 / view.scale}
            fill="var(--selection-fill)"
            stroke="var(--accent)"
            strokeWidth={1.5 / view.scale}
            strokeDasharray={`${5 / view.scale} ${3 / view.scale}`}
            pointerEvents="none"
          />
        )}
        {region && !selection.length && (
          <rect
            className="reference-region"
            {...region}
            fill="var(--selection-fill)"
            stroke="var(--accent)"
            strokeWidth={1 / view.scale}
            strokeDasharray={`${5 / view.scale} ${3 / view.scale}`}
            pointerEvents="none"
          />
        )}
        {drag?.mode === "box" && (
          <rect
            x={Math.min(drag.start.x, drag.start.x + delta.x)}
            y={Math.min(drag.start.y, drag.start.y + delta.y)}
            width={Math.abs(delta.x)}
            height={Math.abs(delta.y)}
            fill="var(--selection-fill)"
            stroke="var(--accent)"
            strokeWidth={1 / view.scale}
          />
        )}
        {snapTarget && (
          <path
            className="snap-target"
            transform={`translate(${snapTarget.x} ${snapTarget.y}) scale(${1 / view.scale})`}
            d="M-9 0H-3 M3 0H9 M0 -9V-3 M0 3V9"
            stroke="var(--accent)"
            strokeWidth={1.5}
            pointerEvents="none"
          />
        )}
      </svg>
      {active &&
        tool === "poke" &&
        !place &&
        !preview &&
        pointerSurface?.(view)}
      {clipboard.hint && (
        <div
          className="copy-hint"
          data-top={
            floating &&
            preview &&
            (preview.bounds.y +
              preview.bounds.height +
              floating.delta.y -
              view.y) *
              view.scale >
              size.height - 160
          }
          role="status"
        >
          <span>{clipboard.hint}</span>
          {preview && preview.renamed.length > 0 && (
            <strong>新引脚 {preview.renamed.join("、")}</strong>
          )}
          {preview && preview.names.length > 0 && (
            <strong>沿用信号 {preview.names.join("、")}</strong>
          )}
        </div>
      )}
    </div>
  );
  return (
    <>
      {compatibilityIssue && symbols.ready && (
        <CompatibilityNotice
          issue={compatibilityIssue}
          doc={doc}
          circuit={circuit}
          symbols={symbols}
        />
      )}
      {(!place?.quick || parts.pendingDrop) &&
        notice(parts.pendingDrop, template)}
      {active && !deferDrop && symbols.ready && (
        <OriginNotice doc={doc} circuit={circuit} symbols={symbols} />
      )}
      {commands ? (
        <>
          <ContextMenu
            onOpenChange={setMenu}
            content={commands(() => setPicker(anchor.current))}
          >
            {surface}
          </ContextMenu>
          {picker && picker.revision === doc.revision && (
            <PartPicker
              anchor={picker.client}
              close={() => setPicker(null)}
              restoreFocus={() =>
                container.current?.focus({ preventScroll: true })
              }
              onSelect={(part) => {
                setPicker(null);
                parts.insert(part, picker.location);
              }}
            />
          )}
        </>
      ) : (
        surface
      )}
    </>
  );
}
