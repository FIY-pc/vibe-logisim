import { defaultSpeed, requestedFrequency } from "./clockSpeed";
import {
  HostError,
  MIN_CLOCK_FREQUENCY,
  mergeReadings,
  type LiveFrame,
} from "../../../../sdk/typescript/index.ts";
import type {
  MirrorFrame,
  Command,
  MemoryPage,
  ObservationRecord,
  PaintEvent,
  SimulationRequest,
  Reply,
  RunInfo,
  SimulationEvent,
} from "../../../../sdk/typescript/index.ts";
import {
  activePage,
  otherPage,
  rootOf,
  simulationPath,
  type CircuitPage,
} from "../editor/circuitPages";
import {
  pointerValues,
  type MousePorts,
  type PointerValue,
  type WritePointer,
} from "../peripherals/pointer";
import { originalRequired, unavailableRoot } from "./fallback";
import { restartPlan, type RestartPlan } from "./restart";
import { observeAssignment } from "./assignment";
import { visibleStimuli } from "./refresh";
import { workbench } from "../shared/transport";
import type { Component, Point } from "../shared/types";
import { libraryDescriptor } from "../editor/componentLabels";
import { sourceStatusOf } from "../workspace/documents";
import {
  live,
  ofView,
  resolvedView,
  panelRoot,
  initialRun,
  samePath,
  type LivePaint,
  type MirrorView,
  type MemoryTarget,
  type PendingInput,
  type SimulationState,
} from "./store";
import type { Stores } from "../app/createWorkbench";
import { reaction } from "../app/reaction";
import { resolvePath } from "../editor/circuitPath";
import { currentView, type View } from "../app/view";

const runKey = (documentId: string, revision: string, circuit: string) =>
  JSON.stringify([documentId, revision, circuit]);
const keyOf = (run: RunInfo) =>
  runKey(run.documentId, run.revision, run.rootCircuit);
const sameRun = (one: RunInfo | null, two: RunInfo) =>
  !!one && one.runId === two.runId;
// Edits and engine changes can keep the run while changing which other
// circuits it can accept. A refusal belongs to the design that was tried.
const sameCapabilities = (current: RunInfo | null, owner: RunInfo) =>
  sameRun(current, owner) &&
  current?.revision === owner.revision &&
  current.engine === owner.engine;
const sameView = (one: View, two: View) =>
  one.scope === two.scope &&
  one.doc?.path === two.doc?.path &&
  one.root === two.root &&
  samePath(one.instance, two.instance);

/** The controls the window offers; `start` makes a run and the others drive
 * the run of the shown circuit, making one first when there is none. */
export type RunAction =
  | "start"
  | "stop"
  | "toggle-clock"
  | "tick"
  | "step"
  | "reset"
  | "toggle-propagation";

/** How many ports the waveform records at once. */
const WATCH_LIMIT = 12;
/** How long a RAM page may take to appear in a frame. */
const PAGE_TIMEOUT = 10_000;

/** A page of a memory component of the shown circuit. */
export interface MemoryRequest {
  /** The component as the document places it. */
  component: Component;
  offset: number;
  count: number;
}

export interface MemoryWriteRequest extends MemoryRequest {
  address: number;
  /** The word as the page showed it, so a changed word is not overwritten. */
  expected: string;
  value: string;
}

/** Whether the poke tool operates a component: input pins, clocks and
 * buttons; the run says why when it cannot (driven by the parent). */
const operable = ({ name, attributes }: Component) =>
  name === "Button" ||
  name === "Clock" ||
  (name === "Pin" && attributes.output !== "true");

/** Lays a frame's paint over the picture, or starts one from a whole frame.
 * The maps and tables change in place; a paint with nothing in it keeps the
 * picture. */
function painted(previous: LivePaint | null, event: PaintEvent): LivePaint {
  if (
    previous &&
    !Object.keys(event.wires).length &&
    !Object.keys(event.dots).length &&
    !Object.keys(event.components).length
  )
    return previous;
  const paint: LivePaint = previous ?? {
    wires: new Map(),
    dots: new Map(),
    components: new Map(),
    ops: [],
    lists: [],
    version: 0,
  };
  for (const color in event.wires) {
    const xs = event.wires[color];
    for (let i = 0; i + 3 < xs.length; i += 4)
      paint.wires.set(`${xs[i]},${xs[i + 1]},${xs[i + 2]},${xs[i + 3]}`, [
        xs[i],
        xs[i + 1],
        xs[i + 2],
        xs[i + 3],
        color,
      ]);
  }
  for (const color in event.dots) {
    const xs = event.dots[color];
    for (let i = 0; i + 1 < xs.length; i += 2)
      paint.dots.set(`${xs[i]},${xs[i + 1]}`, [xs[i], xs[i + 1], color]);
  }
  // The event's ops and lists continue the numbers of the picture's.
  for (const op of event.ops) paint.ops.push(op);
  for (const list of event.lists)
    paint.lists.push(list.map((number) => paint.ops[number]));
  for (const id in event.components)
    paint.components.set(id, paint.lists[event.components[id]]);
  return { ...paint, version: paint.version + 1 };
}

/** The two encoders have independent paint dictionaries. A delta cannot
 * be applied across paths or after a missing frame. */
export function mirrorFrame(
  previous: MirrorView | null,
  next?: MirrorFrame,
): MirrorView | null {
  if (!next) return null;
  const { circuit, rootCircuit, instancePath, components, full, paint } = next;
  const address = rootCircuit
    ? { rootCircuit, circuit, instancePath }
    : { circuit, instancePath };
  if (full) return { ...address, components, paint: painted(null, paint) };
  if (
    !previous ||
    previous.rootCircuit !== rootCircuit ||
    previous.circuit !== circuit ||
    !samePath(previous.instancePath, instancePath)
  )
    return null;
  const picture = painted(previous.paint, paint);
  const changed = Object.keys(components).length;
  if (!changed && picture === previous.paint) return previous;
  return {
    ...address,
    paint: picture,
    components: changed
      ? { ...previous.components, ...components }
      : previous.components,
  };
}

const EDIT_PAUSE_MS = 250;
const QUICK_EDIT_PAUSE_MS = 100;

/** Drives the run through the host and follows it by its events: `onEvent`
 * is the only writer of run state, requests only report failures. There is
 * one run; requests go out one at a time in the order they were made, so a
 * command waits for the start before it and a release follows its press. */
export function createSimulationActions(stores: Stores) {
  const { documents, editor, notices, shell, simulation } = stores;
  const state = () => simulation.getState();
  const speedFor = (id: string) => {
    const opening = documents.getState().opening(id);
    return opening ? state().speeds.get(opening) : undefined;
  };
  const engine = () =>
    documents.getState().compatibilityIssue
      ? ("auto" as const)
      : state().engineChoice;
  const patch = (change: Partial<SimulationState>) =>
    simulation.setState(change);
  const onError = (error: unknown) => notices.getState().onError(error);
  const toast = (message: string) => notices.getState().setNotice(message);
  const message = (error: unknown) =>
    error instanceof Error ? error.message : String(error);
  let inputKey = 0;

  // Reserve input order at click time, even when a press is awaiting its
  // first frame. Navigation must still be free to request that frame.
  let controls: Promise<unknown> = Promise.resolve();
  const ordered = <T>(action: () => Promise<T>) => {
    const next = controls.then(action);
    controls = next.catch(() => undefined);
    return next;
  };

  let queue: Promise<unknown> = Promise.resolve();
  let acknowledged = 0;
  /** Sends a request after the ones before it. A failure is shown and reads
   * as `null`. */
  const request = <R extends SimulationRequest>(
    body: R | (() => Promise<R | null>),
    silent: boolean | (() => boolean) = false,
    valid?: () => boolean,
  ): Promise<Reply<R> | null> => {
    const owner = state().run;
    const next = queue.then(async () => {
      if (valid && !valid()) return null;
      const payload = typeof body === "function" ? await body() : body;
      if (!payload) return null;
      const run = state().run;
      const reply = await workbench.request(payload);
      if (
        run &&
        sameRun(state().run, run) &&
        reply &&
        typeof reply === "object" &&
        "commandSequence" in reply &&
        typeof reply.commandSequence === "number"
      )
        acknowledged = Math.max(acknowledged, reply.commandSequence);
      return reply;
    });
    queue = next.catch(() => undefined);
    return next.then(
      (result) => {
        if (state().error) patch({ error: "" });
        return result;
      },
      (error: unknown) => {
        // The host kept the previous frame. Remember a definitive refusal
        // only for this independent circuit, regardless of which pane asked.
        if (
          typeof body !== "function" &&
          (body.op === "simulationNavigate" ||
            body.op === "simulationMirror") &&
          body.rootCircuit &&
          error instanceof HostError &&
          error.code === "INPUT_NOT_OPERABLE" &&
          !error.retryable
        ) {
          const { run, unavailableRoots } = state();
          if (
            run &&
            owner &&
            sameCapabilities(run, owner) &&
            run.runId === body.runId &&
            run.rootCircuit !== body.rootCircuit
          )
            patch({
              unavailableRoots: new Map(unavailableRoots).set(
                body.rootCircuit,
                unavailableRoot(error),
              ),
            });
          return null;
        }
        if (typeof silent === "function" ? silent() : silent) return null;
        patch({ error: message(error) });
        toast(message(error));
        return null;
      },
    );
  };
  /** Sends a command to the run; its number, or `null` when it failed. */
  const send = async (
    change: Command,
    owner: RunInfo,
    silent = false,
    valid?: () => boolean,
  ) =>
    (
      await request(
        { op: "simulationCommand", runId: owner.runId, command: change },
        silent,
        valid,
      )
    )?.commandSequence ?? null;

  /** The circuit can take commands: it is open, nothing else is loading, and
   * its source file can still be read. A file changed on disk is fine: the
   * run uses the document, not the file. */
  const canRun = (view: View) => {
    const { doc, circuit } = view;
    if (!doc || !circuit || shell.getState().pending) return false;
    const source = sourceStatusOf(documents.getState(), doc);
    return (
      !source || (source.state !== "unreadable" && source.state !== "missing")
    );
  };

  // Commands like "poke" use a component id in the *currently shown*
  // instance on the host. Check the exact run and instance at dispatch.
  const stillHere = (view: View) => sameView(view, currentView(stores));
  const sendHere = (view: View, change: Command, owner: RunInfo) => {
    const valid = () =>
      stillHere(view) && sameRun(live(state(), view)?.run ?? null, owner);
    return send(change, owner, false, valid);
  };
  let starting: {
    inputs: ReturnType<typeof visibleStimuli>;
    requestedAt: number;
    documentId: string;
    scope: string;
    done: Promise<RunInfo | null>;
  } | null = null;

  let stimuli: ReturnType<typeof visibleStimuli> | null = null;
  let quickRefreshAfter = Infinity;
  let refresh: {
    previous: RunInfo;
    delay: number;
    generation: number;
    automatic: boolean;
    frequency: number;
    reset: boolean;
  } | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let stopping: string | undefined;
  const sameRoot = (view: View, owner: RunInfo) =>
    view.doc?.id === owner.documentId &&
    view.doc.circuits.some((c) => c.name === owner.rootCircuit);
  // Until the reply supplies a run ID, only the cancelled request can
  // announce a run for this scope. Its stop precedes any subsequent start.
  let cancelled: { scope: string; runId?: string } | null = null;
  const discarded = (run: RunInfo) =>
    cancelled?.runId
      ? cancelled.runId === run.runId
      : cancelled?.scope === keyOf(run);
  const cancelRefresh = () => {
    if (!refresh) return;
    refresh = null;
    clearTimeout(refreshTimer);
    stimuli = null;
    if (starting) {
      const { scope, done } = starting;
      starting = null;
      cancelled = { scope };
      // Reserve the stop now. Waiting for the reply before queuing it
      // would let an immediate restart reuse the run being stopped.
      void request(async () => {
        const owner = await done;
        cancelled = owner ? { scope, runId: owner.runId } : null;
        return owner ? { op: "simulationStop", runId: owner.runId } : null;
      }, true);
    }
    const { ended } = state();
    if (ended?.refreshing) patch({ ended: { ...ended, refreshing: false } });
  };
  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    const job = refresh;
    if (!job) return;
    const view = currentView(stores);
    if (!sameRoot(view, job.previous)) return cancelRefresh();
    if (starting || shell.getState().pending) return;
    if (!canRun(view)) return cancelRefresh();
    // Wait for a break between wire segments. Only one start can be in
    // flight; a superseded start reschedules against the newest revision.
    refreshTimer = setTimeout(() => {
      const target = currentView(stores);
      if (refresh !== job) return;
      if (!sameView(view, target) || !canRun(target)) return scheduleRefresh();
      // A second edit may invalidate this attempt before a run arrives.
      // In that case coalesce the remaining changes at the usual pace.
      job.delay = EDIT_PAUSE_MS;
      void run(target, "start").catch(onError);
    }, job.delay);
  };

  // A start can answer before its run event or its first picture. Never
  // address a child until the host has actually reached its instance.
  const atOrigin = (
    frame: NonNullable<SimulationState["frame"]>,
    owner: RunInfo,
  ) =>
    (frame.rootCircuit ?? owner.rootCircuit) === owner.rootCircuit &&
    !frame.instancePath.length;
  const mirrorTarget = () => {
    const { run } = state();
    const { pages, location } = editor.getState();
    // A link must not navigate the running instance (which clears its
    // waveform). Borrow an unused mirror only within the same machine.
    const page =
      otherPage(pages) ??
      (location?.preview && rootOf(location.page) === run?.rootCircuit
        ? location.page
        : undefined);
    if (!page || stores.files.getState().readerMode === "pane") return null;
    const view = currentView(stores);
    const { doc } = view;
    if (!run || run.documentId !== doc?.id) return null;
    // A retargeted run and its document arrive separately. Wait for both
    // before deciding whether this page still needs a different mirror.
    if (run.revision !== doc.revision) return undefined;
    const path = simulationPath(doc, run.rootCircuit, page);
    if (!path) return null;
    const root = rootOf(path);
    if (state().unavailableRoots.has(root)) return null;
    if (
      root === run.rootCircuit &&
      !path.ancestors.length &&
      !resolvedView(view, run)
    )
      return null;
    return {
      ...(root !== run.rootCircuit ? { rootCircuit: root } : {}),
      instancePath: path.ancestors.map((step) => step.id),
    };
  };
  // Opening an independent sheet and immediately ticking must include that
  // sheet, even if the host has not yet acknowledged the new second pane.
  const clockReady = (view: View, owner: RunInfo) => {
    const { run, frame, mirror, navigating } = state();
    if (!sameRun(run, owner) || !frame || navigating || !stillHere(view))
      return false;
    if (
      resolvedView(view, owner) ? !live(state(), view) : !atOrigin(frame, owner)
    )
      return false;
    const target = mirrorTarget();
    return (
      !target?.rootCircuit ||
      (mirror?.rootCircuit === target.rootCircuit &&
        samePath(mirror.instancePath, target.instancePath))
    );
  };
  // A refused view will never send its frame. Release the controls queue
  // immediately while keeping the original run and the host's explanation.
  let rejectedView: (() => boolean) | undefined;
  let rejectedMirror: (() => boolean) | undefined;
  // A clock action already queued for both panes must not silently advance
  // only one if the host refuses the other. A fresh action can proceed.
  const clockTarget = (restart?: RestartPlan) => {
    const page = otherPage(editor.getState().pages);
    const peer =
      page && stores.files.getState().readerMode !== "pane"
        ? rootOf(page)
        : undefined;
    return {
      peer:
        peer && (restart || !state().unavailableRoots.has(peer))
          ? peer
          : undefined,
      restart,
    };
  };
  const ready = (
    view: View,
    owner: RunInfo,
    clock?: ReturnType<typeof clockTarget>,
  ): Promise<boolean> => {
    const check = () =>
      clock
        ? clockReady(view, owner) && (!clock.restart || clock.restart.joined())
        : sameRun(live(state(), view)?.run ?? null, owner);
    const unavailable = () => {
      if (!sameRun(state().run, owner)) return false;
      const roots = state().unavailableRoots;
      return (
        (view.root && roots.has(view.root)) ||
        (clock?.peer && roots.has(clock.peer))
      );
    };
    const changed = () =>
      !stillHere(view) || (clock?.restart && !clock.restart.current());
    if (changed() || unavailable()) return Promise.resolve(false);
    if (check()) return Promise.resolve(true);
    return new Promise((resolve) => {
      let seen = sameRun(state().run, owner);
      const finish = (result: boolean) => {
        clearTimeout(timeout);
        for (const stop of stops) stop();
        resolve(result);
      };
      const inspect = () => {
        if (
          discarded(owner) ||
          unavailable() ||
          changed() ||
          (seen && !sameRun(state().run, owner))
        )
          return finish(false);
        if (check()) return finish(true);
        if (sameRun(state().run, owner)) {
          seen = true;
          if (rejectedView?.() || (clock && rejectedMirror?.()))
            return finish(false);
        }
      };
      const stops = [simulation, documents, editor, stores.files].map((store) =>
        store.subscribe(inspect),
      );
      const timeout = setTimeout(() => {
        if (starting?.scope === keyOf(owner)) {
          cancelRefresh();
          starting = null;
        }
        toast("未收到这个实例的仿真画面，请重试。");
        finish(false);
      }, PAGE_TIMEOUT);
      inspect();
    });
  };
  // The menu can give the original runtime a head start. This is only a
  // hint. A real start never waits for its reply or depends on its success.
  const prepareStart = () => {
    const view = currentView(stores);
    const { doc } = view;
    if (
      !doc ||
      !view.root ||
      starting ||
      refresh ||
      state().run ||
      !canRun(view)
    )
      return;
    const hint = {
      op: "simulationPrepare" as const,
      documentId: doc.id,
      revision: doc.revision,
      circuit: doc.main,
      engine: engine(),
    };
    const sent = workbench.request({ ...hint, active: true }).catch(() => {});
    return () => {
      // Selecting a command also dismisses the menu. In that case the
      // start itself takes or discards the pending process.
      if (starting || state().run) return;
      void sent
        .then(() => workbench.request({ ...hint, active: false }))
        .catch(() => {});
    };
  };
  const ensureRun = (
    view: View,
    replace?: RunInfo,
  ): Promise<RunInfo | null> | null => {
    const { doc } = view;
    if (!doc || !view.root || !stillHere(view)) return null;
    // A deliberate interaction makes this the input page again.
    if (editor.getState().location?.preview)
      editor.setState({ location: null });
    if (refresh && !sameRoot(view, refresh.previous)) cancelRefresh();
    const root = refresh?.previous.rootCircuit ?? doc.main;
    const scope = runKey(doc.id, doc.revision, root);
    if (starting) {
      if (starting.scope === scope) return starting.done;
      toast("另一电路正在启动，请稍后再试。");
      return null;
    }
    if (ofView(state(), view)) return Promise.resolve(state().run);
    if (!canRun(view) || (state().run && state().run !== replace)) return null;
    const opened = documents.getState().opening(doc.id);
    const job = refresh;
    const generation = job?.generation;
    const pages = editor.getState().pages;
    const restored = job
      ? stimuli?.restore(
          doc,
          activePage(pages),
          stores.files.getState().readerMode === "pane"
            ? undefined
            : otherPage(pages),
        )
      : undefined;
    const target = {
      documentId: doc.id,
      revision: doc.revision,
      circuit: root,
      engine: engine(),
    };
    const current = () =>
      opened === documents.getState().opening(doc.id) &&
      generation === job?.generation &&
      stillHere(view);
    const done = request(
      job
        ? {
            op: "simulationRefresh",
            ...target,
            previousRunId: job.previous.runId,
            frequency: job.frequency,
            automatic: job.automatic,
            ...(restored ?? { pins: {} }),
          }
        : {
            op: "simulationStart",
            ...target,
            frequency: requestedFrequency(speedFor(doc.id)),
          },
      () => !!job && (job !== refresh || !current()),
      () =>
        current() &&
        (!job || (job === refresh && canRun(view))) &&
        (!state().run || state().run === replace),
    ).then((owner) => {
      if (!owner && starting?.done === done) {
        starting = null;
        if (job && job === refresh) {
          if (!current() || shell.getState().pending) scheduleRefresh();
          else cancelRefresh();
        }
      }
      return owner;
    });
    starting = {
      // Track the exact definitions used for this request. Another edit
      // can reach the document before the run's first event arrives.
      inputs: visibleStimuli(doc, { rootCircuit: root }, restored),
      requestedAt: performance.now(),
      documentId: doc.id,
      scope,
      done,
    };
    return done;
  };
  const askRestart = (page: CircuitPage) => {
    const plan = restartPlan(stores, page);
    if (!plan) {
      toast("请先确认两栏的电路和实例，再重新运行。");
      return;
    }
    const { doc, view, run: previous, circuit, peer, current, names } = plan;
    const valid = () =>
      current() &&
      canRun(view) &&
      state().run === previous &&
      !documents.getState().compatibilityIssue;
    const restart = async () => {
      const issue = documents.getState().compatibilityIssue;
      if (issue) throw new Error(originalRequired(issue));
      const clock = state().frame?.clock;
      if (!clock || starting || !valid())
        throw new Error("当前电路或运行已变化，请取消后重新确认。");
      // This start deliberately bypasses reuse and the saved preference.
      // Keep a local start marker so the first frame cannot steal focus.
      const done = request(
        {
          op: "simulationStart",
          documentId: doc.id,
          revision: doc.revision,
          replaceRunId: previous.runId,
          circuit,
          engine: "compatibility",
          frequency: clock.frequency,
        },
        false,
        valid,
      );
      starting = {
        documentId: doc.id,
        scope: runKey(doc.id, doc.revision, circuit),
        inputs: visibleStimuli(doc, { rootCircuit: circuit }),
        requestedAt: performance.now(),
        done,
      };
      const owner = await done;
      if (!owner) {
        if (starting?.done === done) starting = null;
        throw new Error(
          state().error || "未能重新启动仿真，请核对当前电路和运行。",
        );
      }
      // The location preview keeps the previous run on its original sheet.
      // Only a successful restart turns the selected drawing into a live view.
      if (current() && editor.getState().location)
        editor.setState({ location: null });
      const readyToPlay = () => {
        const frame = state().frame;
        return (
          current() &&
          !!frame &&
          frame.clock.ticks === 0 &&
          !frame.clock.running &&
          !!live(state(), view) &&
          sameRun(state().run, owner) &&
          plan.joined()
        );
      };
      const joined =
        owner.engine === "compatibility" &&
        (await ready(view, owner, clockTarget(plan)));
      if (!joined || !readyToPlay()) {
        if (!sameRun(state().run, owner) || !current())
          throw new Error(
            "电路或运行已变化，未恢复时钟。请取消后核对当前状态。",
          );
        throw new Error(
          "上一次仿真已结束。未收到全部电路的起始画面，未恢复时钟。请检查电路后重试。",
        );
      }
      if (
        clock.running &&
        (await send({ kind: "play" }, owner, false, readyToPlay)) === null
      )
        throw new Error(
          state().error || "已重新启动仿真，未能恢复时钟。请检查当前状态。",
        );
    };
    notices.getState().setDecision({
      title: peer ? "从头运行这两张图？" : `改为运行${names}？`,
      message: `「${previous.rootCircuit}」的当前仿真会结束。输入、内存和未留存的波形会重置。${peer ? names : "这张图"}将从 T0 开始，仅本次使用原版引擎。`,
      actions: [
        {
          label: peer ? "重新运行" : "运行这张图",
          primary: true,
          run: () => ordered(restart),
        },
      ],
    });
  };

  /** Ends only the run the action was made against. */
  const stop = async (): Promise<boolean> => {
    if (refresh) {
      cancelRefresh();
      return true;
    }
    const owner = state().run;
    if (!owner) return false;
    stopping = owner.runId;
    try {
      return !!(
        await request({ op: "simulationStop", runId: owner.runId }, false, () =>
          sameRun(state().run, owner),
        )
      )?.stopped;
    } finally {
      if (stopping === owner.runId) stopping = undefined;
    }
  };
  const askToReplace = (view: View, action: RunAction, input = false) => {
    const owner = state().run;
    if (!owner || !view.doc || !view.root) return;
    const id = view.doc.id;
    const opening = documents.getState().opening(id);
    const navigation = editor.getState().navigation.current;
    const target = view.doc.name;
    notices.getState().setDecision({
      title: `切换仿真到「${target}」？`,
      message: `将结束「${owner.documentName}」的仿真。当前输入、波形和 RAM 内容会清空，已留存的观察不受影响。${input ? "启动后请重新操作输入。" : ""}`,
      actions: [
        {
          label: action === "toggle-clock" ? "切换并运行时钟" : "结束并切换",
          primary: true,
          run: async () => {
            if (
              !opening ||
              documents.getState().opening(id) !== opening ||
              editor.getState().navigation.current !== navigation ||
              !stillHere(view) ||
              owner !== state().run
            )
              throw new Error("当前电路或运行已变化，请取消后重试。");
            if (!(await run(view, action, owner)))
              throw new Error(state().error || "未能切换仿真，请重试。");
          },
        },
      ],
    });
  };

  const run = async (
    view: View,
    action: RunAction,
    replace?: RunInfo,
  ): Promise<boolean> => {
    if (action === "stop")
      return (
        (ofView(state(), view) ||
          (!!refresh && sameRoot(view, refresh.previous))) &&
        stop()
      );
    const had = ofView(state(), view);
    const resuming = refresh && sameRoot(view, refresh.previous);
    if (!had && !canRun(view)) {
      toast("当前电路尚未就绪，请等待载入或处理文件变化后重试");
      return false;
    }
    if (!had && !replace && state().run) {
      askToReplace(view, action);
      return false;
    }
    // A missing view can block advancing the clock, but must not trap a
    // running one. Pause the same run explicitly so a delayed click cannot
    // restart it. Keep normal toggles ordered by the host on ready views.
    const owner = state().run;
    if (
      action === "toggle-clock" &&
      had &&
      owner &&
      state().frame?.clock.running &&
      !clockReady(view, owner)
    ) {
      const navigation = editor.getState().navigation.current;
      const valid = () =>
        navigation === editor.getState().navigation.current &&
        stillHere(view) &&
        ofView(state(), view) &&
        sameRun(state().run, owner);
      return ordered(
        async () =>
          (await send({ kind: "pause" }, owner, false, valid)) !== null,
      );
    }
    const target = ensureRun(view, replace);
    if (!target) return false;
    const clock = clockTarget();
    return ordered(async () => {
      const owner = await target;
      if (!owner || !(await ready(view, owner, clock))) return false;
      if (action === "start") return true;
      // A fresh start already enables propagation. A refresh preserves
      // its previous setting, so the user's toggle must still be sent.
      if (action === "toggle-propagation" && !had && !resuming) return true;
      // The host refuses panel writes once automatic propagation stops.
      if (action === "step" || action === "toggle-propagation") {
        await cancelMice(owner);
        await cancelPointer(owner);
      }
      const accepted =
        (await send({ kind: action }, owner, false, () =>
          clockReady(view, owner),
        )) !== null;
      if (accepted && action === "reset" && sameRun(state().run, owner))
        stimuli?.clear();
      return accepted;
    });
  };

  type PointerChange = {
    kind: "pointer";
    generation: number;
    id: string;
    word: PointerValue;
    ports?: MousePorts;
  };
  type Binding = Extract<Command, { kind: "peripheral" }>;

  // Multiple pads can retain a valid last position. Only their cancellations
  // may follow the old run after a page change. Two views of the same pad
  // must not cancel one another after the second one has taken over.
  const pointers = new Map<
    string,
    {
      owner: RunInfo;
      generation: number;
      opening: symbol;
      ports?: MousePorts;
      surface?: symbol;
    }
  >();
  // Unlike a drive on the artwork, an internal source belongs to the exact
  // active instance. Leaving it also clears the input on the host. Remember
  // which surface wrote last so delayed cleanup cannot release its successor.
  type MouseInput = {
    owner: RunInfo;
    opening: symbol;
    view: View;
    surface: symbol;
    ports: MousePorts;
  };
  const mice = new Map<string, MouseInput>();
  const atPanelRoot = ({ owner, view }: MouseInput) =>
    view.root === owner.rootCircuit && !view.instance.length;
  const sendMouse = (
    id: string,
    word: PointerValue,
    { owner, view, ports }: MouseInput,
    valid: () => boolean,
  ) => {
    const values = pointerValues(id, word, ports);
    return send(
      {
        kind: "mouse",
        rootCircuit: view.root!,
        instancePath: view.instance,
        componentId: id,
        x: values[id],
        y: values[ports.y],
        buttons: values[ports.buttons],
        valid: values[ports.valid],
      },
      owner,
      false,
      valid,
    );
  };
  const cancelMice = async (owner: RunInfo, surface?: symbol) => {
    let result: number | null = null;
    for (const [id, last] of mice) {
      if (
        !sameRun(last.owner, owner) ||
        (surface !== undefined && last.surface !== surface)
      )
        continue;
      const valid = () =>
        mice.get(id) === last &&
        documents.getState().opening(owner.documentId) === last.opening &&
        sameRun(live(state(), last.view)?.run ?? null, owner) &&
        !!state().frame?.clock.automatic;
      if (valid()) result = await sendMouse(id, 0, last, valid);
      if (mice.get(id) === last) mice.delete(id);
    }
    return result;
  };
  const cancelPointer = async (
    owner: RunInfo,
    id?: string,
    surface?: symbol,
  ) => {
    const opening = documents.getState().opening(owner.documentId);
    const generation = state().peripheral?.generation;
    if (!opening || generation === undefined) return null;
    const values: Record<string, string> = {};
    const ids: string[] = [];
    for (const [key, last] of pointers) {
      if (
        (id !== undefined && (key !== id || last.surface !== surface)) ||
        !sameRun(last.owner, owner) ||
        last.opening !== opening ||
        last.generation !== generation
      )
        continue;
      ids.push(key);
      Object.assign(values, pointerValues(key, 0, last.ports));
    }
    if (!ids.length) return null;
    const result = await send(
      { kind: "drive", generation, values },
      owner,
      false,
      () =>
        sameRun(state().run, owner) &&
        documents.getState().opening(owner.documentId) === opening &&
        state().peripheral?.generation === generation &&
        Object.keys(values).every(
          (key) => state().peripheral?.pins[key]?.input,
        ),
    );
    if (result !== null) for (const key of ids) pointers.delete(key);
    return result;
  };

  const sendPointer = async (
    owner: RunInfo,
    { generation, id, word, ports }: PointerChange,
    opening: symbol,
    valid: () => boolean,
    surface?: symbol,
  ) => {
    if (!valid() || !state().frame?.clock.automatic) return null;
    const values = pointerValues(id, word, ports);
    const keys = Object.keys(values);
    if (
      keys.length !== (ports ? 4 : 1) ||
      keys.some((key) => !state().peripheral?.pins[key]?.input)
    )
      return null;
    for (const key of keys) stimuli?.transient(key);
    const sequence = await send(
      { kind: "drive", generation, values },
      owner,
      false,
      valid,
    );
    if (sequence !== null && sameRun(state().run, owner)) {
      const mouse = mice.get(id);
      if (mouse && atPanelRoot(mouse)) mice.delete(id);
      pointers.set(id, { owner, generation, opening, ports, surface });
    }
    return sequence;
  };

  // A command acknowledgement can arrive before or after its frame.
  // Do not drive newly bound pins until the host reports the new generation.
  const bind = async (
    owner: RunInfo,
    change: Binding,
    opening: symbol,
    valid: () => boolean,
  ) => {
    const sequence = await send(change, owner, false, valid);
    if (sequence === null) return null;
    return new Promise<number | null>((resolve) => {
      const finish = (result: number | null) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(result);
      };
      const inspect = () => {
        const { frame, run, peripheral } = state();
        if (
          !sameRun(run, owner) ||
          documents.getState().opening(owner.documentId) !== opening
        )
          return finish(null);
        if (!frame || frame.commandSequence < sequence) return;
        finish(
          peripheral?.generation === change.generation + 1 ? sequence : null,
        );
      };
      const unsubscribe = simulation.subscribe(inspect);
      const timer = setTimeout(() => finish(null), PAGE_TIMEOUT);
      inspect();
    });
  };

  // Panel actions belong to a root, never to the child the camera happens to show.
  const panelCommand = (
    owner: RunInfo,
    change:
      | Extract<
          Command,
          { kind: "drive" | "pin-pulse" | "next-frame" | "peripheral" }
        >
      | PointerChange,
  ) => {
    const opening = documents.getState().opening(owner.documentId);
    const valid = () => {
      const view = currentView(stores);
      return (
        !!opening &&
        documents.getState().opening(owner.documentId) === opening &&
        canRun(view) &&
        ofView(state(), view) &&
        sameRun(state().run, owner) &&
        state().peripheral?.generation === change.generation
      );
    };
    return ordered(async () => {
      if (change.kind === "pointer" && !change.word) {
        if (pointers.get(change.id)?.generation !== change.generation)
          return null;
        return cancelPointer(owner, change.id);
      }
      if (!opening || !valid()) return null;
      if (change.kind === "pointer")
        return sendPointer(owner, change, opening, valid);
      if (change.kind === "peripheral") {
        await cancelPointer(owner);
        return bind(owner, change, opening, valid);
      }
      return send(change, owner, false, valid);
    });
  };

  // A hover can aim in an existing run. Only an actual press may start one.
  // Reserve its place in the same queue as the release, clock and panel
  // commands, including the time needed to bind legacy root pins.
  const canvasPointer = (
    view: View,
    id: string,
    ports: MousePorts,
  ): WritePointer => {
    const opening = view.doc && documents.getState().opening(view.doc.id);
    const surface = Symbol();
    const direct = ports.version === 2;
    const ids = [id, ports.y, ports.buttons, ports.valid];
    let gesture: Promise<RunInfo | null> | null = null;
    let epoch = 0;
    const here = () =>
      !!view.doc &&
      !!view.root &&
      (direct ||
        (!view.instance.length && view.root === panelRoot(state(), view))) &&
      documents.getState().opening(view.doc.id) === opening &&
      stillHere(view) &&
      canRun(view);
    const cancel = async () => {
      if (direct) {
        const last = mice.get(id);
        return last?.surface === surface
          ? cancelMice(last.owner, surface)
          : null;
      }
      const last = pointers.get(id);
      return last?.surface === surface
        ? cancelPointer(last.owner, id, surface)
        : null;
    };
    return async (word, press) => {
      if (!word) {
        epoch++;
        gesture = null;
        return ordered(cancel);
      }
      const ticket = epoch;
      const navigation = editor.getState().navigation.current;
      const active = () =>
        ticket === epoch &&
        navigation === editor.getState().navigation.current &&
        here();
      const releasing = !!gesture && typeof word !== "number" && !word.buttons;
      const available = opening && here();
      const other = state().run && !ofView(state(), view);
      if (!available || other) {
        if (press && available && other) askToReplace(view, "start", true);
        if (press || releasing) gesture = null;
        return releasing ? ordered(cancel) : null;
      }
      // The run announcement can precede its first frame. A quick release
      // in that interval still belongs to the very first press.
      if (press) {
        if (!resolvedView(view, state().run)) {
          toast("此电路有多个实例，请先在图名旁选择一个实例。");
          return null;
        }
        if (explainUnavailable(view)) return null;
        gesture = ensureRun(view);
      }
      const target = gesture ?? live(state(), view)?.run;
      if (releasing) gesture = null;
      if (!target) return null;
      const submit = async () => {
        const owner = await target;
        if (
          !owner ||
          (!direct && owner.rootCircuit !== view.root) ||
          !active() ||
          !(await ready(view, owner))
        ) {
          if (press && active()) explainUnavailable(view);
          return null;
        }
        const current = () =>
          active() &&
          sameRun(live(state(), view)?.run ?? null, owner) &&
          !!state().frame?.clock.automatic;
        if (!current()) {
          if (press && active()) toast("请先开启自动传播，再操作鼠标。");
          return null;
        }
        if (direct) {
          const mouse = { owner, opening, view, surface, ports };
          const sequence = await sendMouse(id, word, mouse, current);
          if (sequence !== null && sameRun(state().run, owner)) {
            if (atPanelRoot(mouse)) pointers.delete(id);
            mice.set(id, mouse);
          }
          return sequence;
        }
        const panel = state().peripheral;
        if (!panel) return null;
        if (!ids.every((key) => panel.pins[key]?.input)) {
          const pins = [...new Set([...Object.keys(panel.pins), ...ids])];
          if (pins.length > 32) {
            if (press) toast("已接入的外设过多，请先释放其他输入。");
            return null;
          }
          const { generation, display, commit } = panel;
          const accepted = await bind(
            owner,
            { kind: "peripheral", generation, display, commit, pins },
            opening,
            current,
          );
          if (accepted === null) return null;
          // Extending the pin set kept all existing permissions and values.
          for (const last of pointers.values())
            if (last.generation === generation && sameRun(last.owner, owner))
              last.generation++;
        }
        const generation = state().peripheral?.generation;
        if (generation === undefined) return null;
        return sendPointer(
          owner,
          { kind: "pointer", generation, id, word, ports },
          opening,
          () => current() && state().peripheral?.generation === generation,
          surface,
        );
      };
      return ordered(async () => {
        const result = await submit();
        // Saving can briefly block new inputs. A previously accepted press
        // must still be cleared, even if the final point was rejected.
        if (result === null && releasing) return cancel();
        return result;
      });
    };
  };

  /** Marks an input as not yet shown by a frame. */
  const beginInput = (componentId: string): PendingInput => {
    const marker = { key: ++inputKey, componentId };
    patch({ pending: [...state().pending, marker] });
    return marker;
  };
  /** Gives a marker its command's number, or drops it when the command
   * failed or a frame already took it. */
  const settle = (marker: PendingInput, sequence: number | null) => {
    const { pending, frame } = state();
    if (!pending.includes(marker)) return;
    patch({
      pending:
        sequence === null || (frame?.commandSequence ?? 0) >= sequence
          ? pending.filter((item) => item !== marker)
          : pending.map((item) =>
              item === marker ? { ...marker, sequence } : item,
            ),
    });
  };
  const explainUnavailable = (view: View) => {
    if (
      view.root &&
      stillHere(view) &&
      ofView(state(), view) &&
      state().unavailableRoots.has(view.root)
    ) {
      patch({ explainPage: activePage(editor.getState().pages) });
      return true;
    }
    return false;
  };
  /** Sends an input command for a component of the shown circuit, making the
   * run first when there is none. */
  const operate = async (
    view: View,
    component: Component,
    change: Command,
  ): Promise<RunInfo | null> => {
    if (!ofView(state(), view) && !canRun(view)) {
      toast("当前电路尚未就绪，请等待载入或处理文件变化后重试");
      return null;
    }
    if (state().run && !ofView(state(), view)) {
      askToReplace(view, "start", true);
      return null;
    }
    if (!resolvedView(view, state().run)) {
      toast("此电路有多个实例，请先在图名旁选择一个实例。");
      return null;
    }
    if (explainUnavailable(view)) return null;
    const target = ensureRun(view);
    if (!target) return null;
    const marker = beginInput(component.id);
    return ordered(async () => {
      try {
        const owner = await target;
        if (!owner || !(await ready(view, owner))) {
          if (owner && sameRun(state().run, owner)) explainUnavailable(view);
          return null;
        }
        const sequence = await sendHere(view, change, owner);
        settle(marker, sequence);
        return sequence !== null ? owner : null;
      } finally {
        settle(marker, null);
      }
    });
  };

  /** Clicks a component with the poke tool: memories open their contents,
   * buttons pulse, and an input or clock takes the click at its point. */
  const poke = async (view: View, component: Component, point: Point) => {
    if (component.name === "RAM" || component.name === "ROM") {
      openMemory(view, component.id);
      return;
    }
    if (!operable(component)) return;
    await operate(
      view,
      component,
      component.name === "Button"
        ? { kind: "pulse", componentId: component.id }
        : { kind: "poke", componentId: component.id, ...point },
    );
  };

  // A pointer and a key can hold the same button. Each gets its own
  // release handle; only the first press and the final release drive it.
  type Source = { pointerId?: number };
  type HeldButton = {
    view: View;
    componentId: string;
    pressed: Promise<RunInfo | null>;
    sources: Set<Source>;
  };
  const holding = new Map<string, HeldButton>();

  /** Even a quick tap waits for its own press, including a cold start.
   * The host also clears held buttons on navigation and reset. */
  const releaseButton = (record: HeldButton, source?: Source) => {
    if (holding.get(record.componentId) !== record) return;
    if (source && (!record.sources.delete(source) || record.sources.size))
      return;
    holding.delete(record.componentId);
    if (state().pressed === record.componentId)
      patch({ pressed: [...holding.keys()].at(-1) ?? null });
    void ordered(async () => {
      const pressed = await record.pressed;
      if (!pressed) return;
      const marker = beginInput(record.componentId);
      settle(
        marker,
        await send(
          { kind: "button", componentId: record.componentId, value: "0" },
          pressed,
          true,
          () => {
            const { run, frame } = state();
            return (
              sameRun(run, pressed) &&
              !!frame &&
              (frame.rootCircuit ?? run?.rootCircuit) === record.view.root &&
              frame.circuit === record.view.circuit?.name &&
              samePath(frame.instancePath, record.view.instance)
            );
          },
        ),
      );
    });
  };

  const release = () => {
    for (const record of holding.values()) releaseButton(record);
  };
  const releaseOutside = (view: View) => {
    for (const record of holding.values())
      if (!sameView(record.view, view)) releaseButton(record);
  };
  const press = (view: View, component: Component, pointerId?: number) => {
    if (!stillHere(view)) return () => {};
    releaseOutside(view);
    const source = { pointerId };
    const record = holding.get(component.id) ?? {
      view,
      componentId: component.id,
      pressed: operate(view, component, {
        kind: "button",
        componentId: component.id,
        value: "1",
      }),
      sources: new Set<Source>(),
    };
    record.sources.add(source);
    holding.set(component.id, record);
    patch({ pressed: component.id });
    return () => releaseButton(record, source);
  };

  /** Sets an input of the run to `bits` (`0`, `1` and `x` only, as wide as
   * the input), making the run first when needed. Returns whether the run
   * took it. */
  const setInput = async (
    view: View,
    component: Component,
    bits: string,
  ): Promise<boolean> =>
    Boolean(bits) &&
    /^[01x]+$/.test(bits) &&
    !!(await operate(view, component, {
      kind: "input",
      componentId: component.id,
      bits,
    }));

  /** Apply a complete assignment in one settled step. Unlike a poke, it
   * must never replace another running document or reach a child instance. */
  const setInputs = async (view: View, pins: Record<string, boolean>) => {
    const { doc, circuit, instance } = view;
    if (!doc || !circuit || instance.length || !canRun(view))
      throw new Error("暂时无法仿真，请检查电路状态。");
    const opening = documents.getState().opening(doc.id);
    const navigation = editor.getState().navigation.current;
    const current = () =>
      opening &&
      opening === documents.getState().opening(doc.id) &&
      navigation === editor.getState().navigation.current &&
      stillHere(view);
    const assertCurrent = () => {
      if (!current()) throw new Error("当前文件或电路已变化，请重新核对。");
    };
    if (!resolvedView(view, state().run))
      throw new Error("此电路有多个实例，无法直接设置输入。");
    if (!state().run && circuit.name !== doc.main) {
      if (!(await run(view, "start")))
        throw new Error("无法启动当前文件的仿真。");
      assertCurrent();
      if (!live(state(), view)) throw new Error("当前仿真已变化，请重新核对。");
    }
    const owner = state().run;
    const result = await request(
      {
        op: "simulationInputs",
        engine: engine(),
        documentId: doc.id,
        revision: doc.revision,
        circuit: circuit.name,
        pins,
        frequency: requestedFrequency(speedFor(doc.id)),
      },
      false,
      () =>
        !!current() &&
        canRun(view) &&
        state().run === owner &&
        (!owner || (owner.documentPath === doc.path && !!live(state(), view))),
    );
    assertCurrent();
    if (!result)
      throw new Error(state().error || "当前仿真已变化，请重新核对。");
    const components = await observeAssignment(simulation, view, pins, result);
    assertCurrent();
    return components;
  };

  /** The watched ports of the shown run, as `componentId:port`. */
  const watched = () => state().trace?.signals.map((signal) => signal.id) ?? [];
  /** Records the ports given, from now; none stops and clears the waveform. */
  const sendTrace = (view: View, keys: string[]) => {
    const owner = live(state(), view)?.run;
    if (!owner) return;
    return sendHere(
      view,
      {
        kind: "trace",
        signals: keys.map((key) => {
          const split = key.lastIndexOf(":");
          return {
            componentId: key.slice(0, split),
            port: Number(key.slice(split + 1)) || 0,
          };
        }),
      },
      owner,
    );
  };

  /** Watches or stops watching a port of the shown run; the waveform follows
   * the watch list. */
  const toggleWatch = (view: View, key: string) => {
    if (!live(state(), view)) return;
    const list = watched();
    if (list.includes(key))
      void sendTrace(
        view,
        list.filter((item) => item !== key),
      );
    else if (list.length >= WATCH_LIMIT)
      toast(`最多同时观察 ${WATCH_LIMIT} 个端口`);
    else void sendTrace(view, [...list, key]);
  };

  /** Stops watching every port, which closes the waveform. */
  const clearWatches = (view: View) => {
    if (live(state(), view)) void sendTrace(view, []);
  };

  /** Stops recording, keeping the samples on screen. */
  const stopTrace = async (view: View) => {
    const owner = live(state(), view)?.run;
    if (owner) await sendHere(view, { kind: "trace-stop" }, owner);
  };

  /** Records the watched ports again, after a stop: a new waveform. */
  const startTrace = async (view: View) => {
    await sendTrace(view, watched());
  };

  /** Reads a page of a memory: a RAM's from the run, a ROM's from the
   * document. */
  const readMemory = async (
    view: View,
    { component, offset, count }: MemoryRequest,
  ): Promise<MemoryPage | null> => {
    if (component.name === "ROM") {
      if (!view.doc || !view.circuit) return null;
      return workbench.request({
        op: "memory",
        id: view.doc.id,
        revision: view.doc.revision,
        circuit: view.circuit.name,
        component: component.id,
        offset,
        count,
      });
    }
    return ramPage(view, {
      kind: "memory",
      componentId: component.id,
      offset,
      count,
    });
  };

  /** The same component id may occur in another bank or file. Check at
   * dispatch and when the page arrives, not only when the user clicks. */
  const ramPage = async (
    view: View,
    change: Extract<Command, { kind: "memory" | "memory-write" }>,
  ): Promise<MemoryPage | null> => {
    const run = live(state(), view)?.run;
    if (!run) return null;
    const valid = () =>
      live(state(), view)?.run === run && !!live(state(), currentView(stores));
    const sequence = await send(change, run, false, valid);
    if (sequence === null || !valid()) return null;
    return new Promise((resolve) => {
      const finish = (page: MemoryPage | null) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(page);
      };
      const inspect = () => {
        if (!valid()) return finish(null);
        const { frame, page } = state();
        if (!frame || frame.commandSequence < sequence) return;
        finish(
          page?.componentId === change.componentId &&
            page.offset === change.offset &&
            page.storage === "runtime"
            ? page
            : null,
        );
      };
      const unsubscribe = simulation.subscribe(inspect);
      const timer = setTimeout(() => finish(null), PAGE_TIMEOUT);
      inspect();
    });
  };

  /** Writes one word: a RAM's through the run, a ROM's as a document edit. */
  const writeMemory = async (
    view: View,
    { component, offset, count, address, expected, value }: MemoryWriteRequest,
  ): Promise<boolean> => {
    const doc = view.doc;
    if (!doc || !view.circuit || currentView(stores).scope !== view.scope)
      return false;
    if (component.name === "ROM") {
      const document = await shell.getState().busy(() =>
        workbench.request({
          op: "memoryWrite",
          id: doc.id,
          revision: doc.revision,
          circuit: view.circuit!.name,
          component: component.id,
          address,
          expected,
          value,
        }),
      );
      documents.getState().mergeDocument(document, doc.revision);
      // The panel reads its current offset when it sees the new revision.
      // A read with the pre-write revision would fail even on success.
      return true;
    }
    return !!(await ramPage(view, {
      kind: "memory-write",
      componentId: component.id,
      offset,
      count,
      address,
      expected: Number.parseInt(expected, 16),
      value: Number.parseInt(value, 16),
    }));
  };

  /** Opens the memory panel of a component, or closes it when it is the same
   * component again. */
  const openMemory = (view: View, id: string) => {
    const { doc, circuit } = view;
    const component = circuit?.components.find((item) => item.id === id);
    if (
      !doc ||
      !circuit ||
      !component ||
      libraryDescriptor(doc, component.library) !== "#Memory" ||
      !["RAM", "ROM"].includes(component.name)
    )
      return;
    const open = state().memory;
    const target: MemoryTarget = {
      documentId: doc.id,
      circuit: circuit.name,
      root: view.root ?? circuit.name,
      instance: view.instance,
      name: component.name,
      id: component.id,
    };
    if (
      open &&
      open.documentId === target.documentId &&
      open.circuit === target.circuit &&
      open.root === target.root &&
      samePath(open.instance, target.instance) &&
      open.name === target.name &&
      open.id === target.id
    ) {
      patch({ memory: null });
      return;
    }
    patch({ memory: target });
    editor.getState().setFocusTarget({
      documentId: doc.id,
      revision: doc.revision,
      circuit: circuit.name,
      id: component.id,
      token: Date.now(),
    });
  };

  const closeMemory = () => patch({ memory: null });

  type Recorder = (picture: LivePaint) => string;
  let recorder: Recorder | null = null;
  const setRecorder = (draw: Recorder | null) => {
    recorder = draw;
  };

  /** F6 may follow an input or a tick before its first frame has arrived. */
  const awaitInput = async (valid: () => boolean) => {
    await controls;
    await queue;
    const through = acknowledged;
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: string) => {
        for (const stop of stops) stop();
        clearTimeout(timer);
        if (error) reject(new Error(error));
        else resolve();
      };
      const check = () => {
        if (!valid()) finish("仿真实例已切换，请重新留存。");
        else if ((state().frame?.commandSequence ?? -1) >= through) finish();
      };
      const stops = [simulation, documents, editor].map((store) =>
        store.subscribe(check),
      );
      const timer = setTimeout(
        () => finish("还没收到仿真画面，请重新留存。"),
        PAGE_TIMEOUT,
      );
      check();
    });
  };

  /** Freeze values, waveform and the drawing together without pausing the
   * clock. Never attach a picture read from another frame or instance. */
  const capture = async (view: View): Promise<ObservationRecord | null> => {
    const current = live(state(), view);
    if (!current || !view.doc || shell.getState().pending) return null;
    const draw = recorder;
    const { run, frame } = current;
    const opening = documents.getState().opening(view.doc.id);
    const navigation = editor.getState().navigation.current;
    const valid = () =>
      !!opening &&
      opening === documents.getState().opening(run.documentId) &&
      navigation === editor.getState().navigation.current &&
      stillHere(view) &&
      live(state(), view)?.run === run;
    try {
      const record = await shell.getState().busy(async () => {
        await awaitInput(valid);
        if (!valid()) throw new Error("仿真实例已切换，请重新留存。");
        const snapshot = await workbench.request({
          op: "observationPrepare",
          run,
          ...(frame.rootCircuit ? { rootCircuit: frame.rootCircuit } : {}),
          circuit: frame.circuit,
          instancePath: frame.instancePath,
        });
        if (!valid()) throw new Error("仿真实例已切换，请重新留存。");
        return workbench.request({
          op: "observationCapture",
          token: snapshot.token,
          title: "",
          imageData: draw?.(painted(null, snapshot.paint)),
        });
      });
      if (valid()) patch({ lastCapture: record });
      return record;
    } catch (error) {
      onError(error);
      return null;
    }
  };

  /** A verified legacy artwork may initialize an untouched clock once. Play,
   * pause and keyboard shortcuts never choose a speed. */
  const changeFrequency = async (
    view: View,
    limit: number,
    mode: "limit" | "full" | "preset" = "limit",
  ): Promise<boolean> => {
    const doc = view.doc;
    if (
      !doc ||
      !Number.isFinite(limit) ||
      limit < MIN_CLOCK_FREQUENCY ||
      !canRun(view)
    )
      return false;
    const opening = documents.getState().opening(doc.id);
    if (!opening) return false;
    const speed = { limit, full: mode === "full" };
    const value = requestedFrequency(speed);
    const valid = () => {
      if (documents.getState().opening(doc.id) !== opening) return false;
      if (mode !== "preset") return true;
      const { run, frame } = state();
      const artwork = shell.getState().panelClock;
      return (
        ofView(state(), view) &&
        !speedFor(doc.id) &&
        !!frame &&
        frame.commandSequence >= acknowledged &&
        artwork?.runId === run?.runId &&
        artwork?.frequency === limit &&
        !frame.clock.running &&
        !frame.clock.ticks &&
        frame.clock.frequency === defaultSpeed.limit
      );
    };
    if (!valid()) return false;
    const remember = () => {
      const current = documents.getState();
      if (current.opening(doc.id) !== opening) return false;
      const active = new Set(current.docs.map((d) => current.opening(d.id)));
      const speeds = new Map(
        [...state().speeds].filter(([id]) => active.has(id)),
      );
      speeds.set(opening, speed);
      patch({ speeds });
      return true;
    };
    if (refresh && sameRoot(view, refresh.previous)) refresh.frequency = value;
    // Once the request has left, changing the refresh parameters is no
    // longer sufficient. Configure the exact run after its first frame.
    if (
      ofView(state(), view) ||
      (starting &&
        view.root &&
        starting.scope ===
          runKey(
            doc.id,
            doc.revision,
            refresh?.previous.rootCircuit ?? doc.main,
          ))
    ) {
      const target = ensureRun(view);
      const clock = clockTarget();
      return ordered(async () => {
        const owner = await target;
        if (!owner || !(await ready(view, owner, clock))) return false;
        const here = () => valid() && clockReady(view, owner);
        const result = await send(
          { kind: "configure", frequency: value },
          owner,
          false,
          here,
        );
        return result !== null && remember();
      });
    }
    return remember();
  };

  /** A run this page did not start (it was reloaded during the run): its
   * first frame takes the page to the circuit and instance the run shows. */
  let adopting: RunInfo | null = null;

  /** Folds one run event into the store. Each subscription starts with the
   * run and a whole frame, so a reloaded page gets the whole picture. */
  const onEvent = (event: SimulationEvent, readings?: LiveFrame | null) => {
    const current = state();
    if (event.kind === "run") {
      if (discarded(event.run)) return;
      const { run } = current;
      if (run && sameRun(run, event.run)) {
        // Save As and display drawing edits can change the revision,
        // but preserves the instance, live inputs, trace and pending work.
        if (
          run.documentName !== event.run.documentName ||
          run.documentPath !== event.run.documentPath ||
          run.revision !== event.run.revision ||
          run.engine !== event.run.engine ||
          run.fallbackReason !== event.run.fallbackReason
        ) {
          if (adopting === run) adopting = event.run;
          patch({
            run: event.run,
            unavailableRoots: sameCapabilities(run, event.run)
              ? current.unavailableRoots
              : new Map(),
          });
        }
        return;
      }
      const mine = starting?.scope === keyOf(event.run);
      // Only shorten the next wait for a fast, locally observed start.
      // Editing again just after a refresh gets the full pause, so a burst
      // of wire segments doesn't start a new simulation for each segment.
      const now = performance.now();
      quickRefreshAfter =
        mine && starting && now - starting.requestedAt < EDIT_PAUSE_MS
          ? now + EDIT_PAUSE_MS
          : Infinity;
      const pendingInputs = mine ? starting?.inputs : undefined;
      if (mine) starting = null;
      acknowledged = 0;
      adopting = mine ? null : event.run;
      const reset = mine && refresh?.reset;
      refresh = null;
      clearTimeout(refreshTimer);
      const source = documents
        .getState()
        .docs.find(
          (doc) =>
            doc.id === event.run.documentId &&
            doc.revision === event.run.revision,
        );
      pointers.clear();
      mice.clear();
      stimuli =
        pendingInputs ?? (source ? visibleStimuli(source, event.run) : null);
      patch({ ...initialRun(), run: event.run });
      if (reset) toast("电路已更新，时序状态和波形已重置。");
      return;
    }
    if (event.kind === "ended") {
      // A new subscription also receives the last ending when the host is
      // idle. It can refer to a file closed and reopened with the same id.
      const { run } = current;
      const { ended } = event;
      if (
        !run ||
        run.runId !== ended.runId ||
        run.documentId !== ended.documentId ||
        run.rootCircuit !== ended.rootCircuit ||
        ended.at < run.startedAt
      )
        return;
      // A held button can already be waiting for a replacement run.
      // Its release stays paired to the ID of the actual press.
      mice.clear();
      adopting = null;
      const view = currentView(stores);
      const clock = current.frame?.clock;
      if (
        ended.reasonCode === "revision-changed" &&
        run.runId !== stopping &&
        !starting &&
        sameRoot(view, run) &&
        clock
      ) {
        refresh = {
          previous: run,
          delay:
            run.engine === "rust" &&
            engine() === "auto" &&
            clock.automatic &&
            performance.now() >= quickRefreshAfter
              ? QUICK_EDIT_PAUSE_MS
              : EDIT_PAUSE_MS,
          generation: 0,
          automatic: clock.automatic,
          frequency: clock.frequency,
          reset: !!(
            clock.running ||
            clock.ticks ||
            current.trace?.signals.length ||
            (current.frame?.commandSequence &&
              view.doc?.circuits.some((circuit) =>
                circuit.components.some(
                  (part) =>
                    part.name !== "ROM" &&
                    libraryDescriptor(view.doc!, part.library) === "#Memory",
                ),
              ))
          ),
        };
      } else stimuli = null;
      patch({
        ...initialRun(),
        ended: refresh ? { ...ended, refreshing: true } : ended,
      });
      if (ended.reasonCode === "failed" && ended.message) toast(ended.message);
      return;
    }
    if (
      !current.run ||
      current.run.runId !== event.runId ||
      (current.frame &&
        (event.commandSequence < current.frame.commandSequence ||
          (event.commandSequence === current.frame.commandSequence &&
            event.clock.ticks < current.frame.clock.ticks)))
    )
      return;
    const { full } = event;
    if (stimuli) {
      if (
        event.instancePath.length ||
        event.circuit !== current.run.rootCircuit
      )
        stimuli.recordRootPins(event.peripheral.pins);
      stimuli.record(event);
      if (event.mirror) stimuli.record(event.mirror);
    }
    const values = readings ?? mergeReadings(current, event);
    patch({
      peripheral: event.peripheral,
      frame: {
        circuit: event.circuit,
        rootCircuit: event.rootCircuit,
        instancePath: event.instancePath,
        commandSequence: event.commandSequence,
        clock: event.clock,
      },
      components: values.components,
      trace: values.trace,
      page: values.page,
      paint: painted(full ? null : current.paint, event.paint),
      mirror: mirrorFrame(current.mirror, event.mirror),
      pending: current.pending.length
        ? current.pending.filter(
            (item) =>
              item.sequence === undefined ||
              item.sequence > event.commandSequence,
          )
        : current.pending,
    });
  };

  // At most one navigation is in flight. If a user goes back before
  // that frame arrives, follow the newest view after the receipt, even
  // though the old frame may still look like the desired destination.
  type Moving = { run: RunInfo; view: View; sequence?: number };
  let moving: Moving | null = null;
  /** Keeps the run on the instance the page shows: entering an instance,
   * going up, or showing the root circuit again moves the view, and the run
   * follows. A run the page did not start moves the page instead, once. */
  const follow = () => {
    if (editor.getState().location?.preview) return;
    const view = currentView(stores);
    // A press in the new instance may already be waiting for its first frame.
    releaseOutside(view);
    const current = state();
    const { run, frame } = current;
    if (rejectedView && !rejectedView()) rejectedView = undefined;
    if (moving && !sameRun(run, moving.run)) moving = null;
    if (moving) {
      if (
        moving.sequence === undefined ||
        !frame ||
        frame.commandSequence < moving.sequence
      )
        return;
      const target = moving.view;
      moving = null;
      patch({ navigating: false });
      if (
        sameView(view, target) &&
        !live(state(), view) &&
        resolvedView(view, run)
      ) {
        toast("实例未能切换，请返回上层后重试。");
        return;
      }
    }
    if (!run || !frame || !view.doc || !view.circuit) return;
    const adopt = adopting === run;
    adopting = null;
    if (run.documentId !== view.doc.id || run.revision !== view.doc.revision)
      return;
    if (
      adopt &&
      (view.circuit.name !== frame.circuit ||
        view.root !== (frame.rootCircuit ?? run.rootCircuit) ||
        !samePath(view.instance, frame.instancePath))
    ) {
      const path = resolvePath(
        view.doc,
        frame.rootCircuit ?? run.rootCircuit,
        frame.instancePath,
      );
      if (
        path.circuitName === frame.circuit &&
        path.ancestors.length === frame.instancePath.length
      )
        editor.getState().showPath(path);
      return;
    }
    if (live(state(), view) || !ofView(state(), view)) return;
    if (view.root && current.unavailableRoots.has(view.root)) return;
    // While a repeated definition awaits selection, move the input camera
    // off the previously shown graph. Only the machine and visible peer tick.
    const resolved = resolvedView(view, run);
    if (!resolved && atOrigin(frame, run)) return;
    // A reader can cover the other pane without closing its circuit.
    // Follow focus without replacing a watch still open in that pane.
    const peer = otherPage(editor.getState().pages);
    const path = peer && simulationPath(view.doc, run.rootCircuit, peer);
    const keepTrace =
      path &&
      (!current.trace?.signals.length ||
        (rootOf(path) === (frame.rootCircuit ?? run.rootCircuit) &&
          samePath(
            path.ancestors.map((step) => step.id),
            frame.instancePath,
          )));
    const target: Moving = { run, view };
    const valid = () =>
      sameCapabilities(state().run, run) &&
      stillHere(view) &&
      !(view.root && state().unavailableRoots.has(view.root));
    rejectedView = undefined;
    moving = target;
    patch({ navigating: true });
    void request(
      {
        op: "simulationNavigate",
        runId: run.runId,
        ...(keepTrace ? { keepTrace: true } : {}),
        ...(resolved && view.root !== run.rootCircuit
          ? { rootCircuit: view.root }
          : {}),
        instancePath: resolved ? view.instance : [],
      },
      false,
      valid,
    ).then((result) => {
      if (moving !== target) return;
      if (!result) {
        if (valid()) rejectedView = valid;
        moving = null;
        patch({ navigating: false });
        if (!stillHere(view) || !sameCapabilities(state().run, run)) follow();
        return;
      }
      target.sequence = result.commandSequence;
      follow();
    });
  };

  /** Starts the window's part of the run: the run follows the shown
   * instance, and a button held while the window loses focus is released.
   * Returns the stop. */
  const start = (): (() => void) => {
    // Observe removal synchronously. A close followed immediately by a
    // reopen can disappear entirely from a batched reaction.
    const forgetClosed = documents.subscribe(({ docs, active }, previous) => {
      if (refresh && active !== refresh.previous.documentId) cancelRefresh();
      if (active !== previous.active && state().observations)
        patch({ observations: null });
      if (docs === previous.docs) return;
      const closed = (id: string) =>
        previous.docs.some((d) => d.id === id) &&
        !docs.some((d) => d.id === id);
      const { run, ended, lastCapture, observations, memory } = state();
      if (stimuli || refresh) {
        const id = (run ?? refresh?.previous)?.documentId;
        const source = docs.find((doc) => doc.id === id);
        const before = previous.docs.find((doc) => doc.id === id);
        // An edit followed by undo can restore the same content hash,
        // but the host rejects launches against the earlier snapshot.
        if (refresh && source?.revision !== before?.revision)
          refresh.generation++;
        if (!source) stimuli = null;
        else if (source !== before) stimuli?.retain(source);
      }
      if (refresh && closed(refresh.previous.documentId)) cancelRefresh();
      if (starting) {
        const id = starting.documentId;
        const source = docs.find((doc) => doc.id === id);
        if (!source) starting = null;
        else if (!previous.docs.includes(source))
          starting.inputs.retain(source);
      }
      if (
        (run && closed(run.documentId)) ||
        (ended && closed(ended.documentId))
      ) {
        adopting = null;
        holding.clear();
        patch(initialRun());
      }
      if (lastCapture && closed(lastCapture.documentId))
        patch({ lastCapture: null });
      if (observations && closed(observations.documentId))
        patch({ observations: null });
      if (memory && closed(memory.documentId)) closeMemory();
    });
    const refreshing = reaction(
      [simulation, documents, editor, shell],
      () => {
        const view = currentView(stores);
        return [
          state().ended,
          view.doc?.id,
          view.doc?.revision,
          view.doc?.path,
          view.root,
          view.scope,
          view.instance.join("/"),
          shell.getState().pending,
        ] as const;
      },
      scheduleRefresh,
    );
    const following = reaction(
      [simulation, documents, editor],
      () => {
        const view = currentView(stores);
        const { run, frame } = state();
        return [
          view.doc?.id,
          view.doc?.revision,
          view.circuit?.name,
          view.instance.join("/"),
          view.root,
          run,
          frame?.circuit,
          frame?.rootCircuit,
          frame?.instancePath.join("/"),
          frame?.commandSequence,
          editor.getState().location?.preview,
        ] as const;
      },
      follow,
    );
    // Subscribe only the other visible page, never hidden tabs. Follow
    // the active path with normal navigation, preserving its input checks.
    let subscribed: { runId: string; key: string } | undefined;
    const mirrorKey = () => {
      const target = mirrorTarget();
      return target && JSON.stringify(target);
    };
    const watchMirror = reaction(
      [simulation, documents, editor, stores.files],
      () => [state().run, mirrorKey()] as const,
      function syncMirror([run, key]) {
        if (subscribed?.runId !== run?.runId) subscribed = undefined;
        if (!run || key === undefined || key === (subscribed?.key ?? null))
          return;
        const { runId } = run;
        const valid = () =>
          sameCapabilities(state().run, run) && mirrorKey() === key;
        const target = key ? { runId, key } : undefined;
        void request(
          {
            op: "simulationMirror",
            runId,
            ...(key ? JSON.parse(key) : { instancePath: null }),
          },
          () => !valid(),
          () => {
            // A queued request may be skipped during the gap. Only remember
            // targets actually sent to the host.
            if (!valid() || key === (subscribed?.key ?? null)) return false;
            subscribed = target;
            rejectedMirror = undefined;
            return true;
          },
        ).then((result) => {
          if (result !== null || subscribed !== target) return;
          // The run may have changed while this key looked subscribed.
          // Only a failed request needs another attempt for the new design.
          if (target && !sameCapabilities(state().run, run)) {
            subscribed = undefined;
            syncMirror([state().run, mirrorKey()]);
            return;
          }
          if (mirrorKey() === undefined) subscribed = undefined;
          if (valid() && mirrorTarget()) {
            rejectedMirror = valid;
            patch({ mirror: null });
          }
        });
      },
    );
    // A hidden bank must never reopen in a different instance that shares
    // its ids. A ROM write keeps its component and the page stays open.
    const watchMemory = reaction(
      [simulation, documents, editor],
      () => {
        const view = currentView(stores);
        return [
          state().memory,
          view.scope,
          view.root,
          view.instance.join("/"),
        ] as const;
      },
      ([memory]) => {
        if (!memory) return;
        const { doc, circuit, instance, root } = currentView(stores);
        if (
          !doc ||
          !circuit ||
          memory.documentId !== doc.id ||
          memory.circuit !== circuit.name ||
          memory.root !== root ||
          !samePath(memory.instance, instance) ||
          !circuit.components.some(
            (c) =>
              c.id === memory.id &&
              c.name === memory.name &&
              libraryDescriptor(doc, c.library) === "#Memory",
          )
        )
          closeMemory();
      },
    );
    const letGo = () => release();
    window.addEventListener("blur", letGo);
    const up = (e: PointerEvent) => {
      for (const record of holding.values())
        for (const source of record.sources)
          if (source.pointerId === e.pointerId) releaseButton(record, source);
    };
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    document.addEventListener("visibilitychange", letGo);
    return () => {
      refreshing();
      cancelRefresh();
      forgetClosed();
      following();
      watchMirror();
      subscribed = undefined;
      moving = null;
      watchMemory();
      window.removeEventListener("blur", letGo);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.removeEventListener("visibilitychange", letGo);
      release();
    };
  };

  return {
    run,
    askRestart,
    prepareStart,
    retryNavigation: follow,
    stop,
    poke,
    press,
    release,
    setInput,
    setInputs,
    panelCommand,
    canvasPointer,
    openPanel(view: View, display?: string, add?: string[]) {
      if (!view.doc || !view.root || !stillHere(view)) return;
      const root = panelRoot(state(), view);
      if (
        !root ||
        ((display || add) && (view.root !== root || view.instance.length))
      )
        return;
      shell.setState({
        right: "peripherals",
        panelRequest: {
          documentId: view.doc.id,
          revision: view.doc.revision,
          root,
          display,
          add,
        },
      });
      shell.getState().setSide("review", true);
    },
    watched,
    watchPanel: (view: View, keys: string[]) => {
      if (
        watched().length ||
        view.instance.length ||
        view.root !== panelRoot(state(), view) ||
        !stillHere(view)
      )
        return;
      return sendTrace(view, [...new Set(keys)].slice(0, WATCH_LIMIT));
    },
    toggleWatch,
    clearWatches,
    stopTrace,
    startTrace,
    readMemory,
    writeMemory,
    capture,
    setRecorder,
    changeFrequency,
    speedFor,
    openMemory,
    closeMemory,
    onEvent,
    start,
  };
}
export type SimulationActions = ReturnType<typeof createSimulationActions>;
