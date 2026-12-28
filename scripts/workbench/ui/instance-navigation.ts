import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "./themed-root";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { useEditor } from "../../../apps/workbench/src/app/hooks";
import { PaneSimulation } from "../../../apps/workbench/src/simulation/PaneSimulation";
import { resolveFallback } from "../../../apps/workbench/src/simulation/fallback";
import { SimulationAlerts } from "../../../apps/workbench/src/simulation/SimulationAlerts";
import { SimulationDock } from "../../../apps/workbench/src/simulation/SimulationDock";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import {
  activePage,
  chooseInstance,
  instancesIn,
  mergePages,
  navigatePage,
  onePage,
  otherPage,
  pairPages,
  placePage,
  restorePages,
  pageKey,
  uniqueInstance,
  simulationPath,
} from "../../../apps/workbench/src/editor/circuitPages";
import { standalone } from "../../../apps/workbench/src/editor/circuitPath";
import { mirrorFrame } from "../../../apps/workbench/src/simulation/actions";
import type { MirrorFrame, RunInfo } from "../../../sdk/typescript/index.ts";
import { currentView } from "../../../apps/workbench/src/app/view";
import type {
  Component,
  Document,
} from "../../../apps/workbench/src/shared/types";
import {
  live,
  mirrored,
  simulationStatus,
} from "../../../apps/workbench/src/simulation/store";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const block = () => {
  let done!: () => void;
  const waiting = new Promise<void>((resolve) => {
    done = resolve;
  });
  return { done, waiting };
};

export async function verifyInstanceNavigation(doc: Document) {
  const instance = (
    id: string,
    name: string,
    library: string | null = null,
  ): Component => ({
    id,
    name,
    library,
    attributes: {},
    location: { x: 10, y: 10 },
  });
  const pin = instance("c10_10", "Pin", "0");
  const sheet = (name: string, ...components: Component[]) => ({
    name,
    components,
    wires: [],
    attributes: {},
  });
  const file = (id: string) => ({
    ...doc,
    id,
    revision: "one",
    name: id + ".circ",
    main: "root",
    libraries: [{ descriptor: "#Wiring", id: "0" }],
    circuits: [
      sheet("root", pin, instance("left", "cell"), instance("right", "cell")),
      sheet("cell", pin, instance("inner", "leaf")),
      sheet("leaf", pin),
      sheet("aux", pin),
    ],
  });
  const a = file("Alpha"),
    b = file("Beta");
  // Drill into the only leaf, return, then place it beside the parent.
  // A parent change must also recover the valid view without reviving
  // a camera discarded by Fit or borrowing one from a different path.
  const connected = {
    ...a,
    circuits: [
      sheet("root", instance("processor", "part")),
      sheet("part", pin),
      sheet("spare", instance("other", "part"), instance("unit", "standalone")),
      sheet("standalone", pin),
    ],
  };
  const part = onePage("part");
  const linked = restorePages(connected, part);
  assert.deepEqual(activePage(linked).ancestors, [
    { circuit: "root", id: "processor" },
  ]);
  assert.equal(activePage(linked).viewport, activePage(part).viewport);
  assert.deepEqual(
    simulationPath(connected, "root", standalone("standalone"))?.ancestors,
    [{ circuit: "spare", id: "unit" }],
  );
  assert.equal(simulationPath(a, "root", standalone("leaf")), undefined);
  const parent = onePage("cell");
  const parentCamera = activePage(parent).viewport;
  parentCamera.current = { x: 20, y: 30, scale: 1.3 };
  const inner = uniqueInstance(a, "cell", "leaf")!;
  const drilled = navigatePage(parent, inner);
  const leafCamera = activePage(drilled).viewport;
  leafCamera.current = { x: 1, y: 2, scale: 2 };
  const removed = restorePages(
    {
      ...a,
      circuits: [sheet("cell"), sheet("leaf", pin)],
    },
    drilled,
  );
  assert.equal(activePage(removed).viewport, parentCamera);
  const back = navigatePage(drilled, standalone("cell"));
  const side = placePage(back, standalone("leaf"), { split: "right" });
  const paired = pairPages(a, side);
  assert.equal(activePage(paired).viewport, leafCamera);
  assert.equal(
    activePage(chooseInstance(side, activePage(side), inner)).viewport,
    leafCamera,
  );
  const merged = mergePages(paired);
  leafCamera.current = undefined;
  const other = navigatePage(merged, standalone("root"));
  assert.equal(
    activePage(navigatePage(other, inner)).viewport.current,
    undefined,
  );

  const workbench = createWorkbench();
  const { stores, actions } = workbench;
  const { navigation: nav, simulation: sim } = actions;
  const { documents, editor, simulation, notices } = stores;
  const shown = () => currentView(stores);
  const active = (id: string) => documents.getState().setActive(id);
  const owner = (d: Document, startedAt = 1): RunInfo => ({
    runId: `${d.id}:${startedAt}`,
    documentId: d.id,
    documentName: d.name,
    documentPath: d.path,
    rootCircuit: d.main,
    revision: d.revision,
    startedAt,
    runtime: "current",
  });
  const frame = (
    circuit: string,
    path: string[],
    seq: number,
    running = false,
    ticks = 1,
    rootCircuit?: string,
    mirror?: MirrorFrame,
  ) =>
    sim.onEvent({
      kind: "frame",
      runId: simulation.getState().run!.runId,
      peripheral: {
        generation: 0,
        display: "",
        commit: "",
        committed: false,
        limitReached: false,
        captured: null,
        ports: [],
        pins: {},
      },
      full: true,
      circuit,
      rootCircuit,
      mirror,
      instancePath: path,
      commandSequence: seq,
      clock: {
        ticks,
        running,
        automatic: true,
        pending: false,
        frequency: 2,
        actualFrequency: 0,
        oscillating: false,
      },
      components: {
        [pin.id]: {
          control: path.length ? "parent-input" : "input",
          input: path.length ? "0" : "1",
          ports: [],
        },
      },
      paint: { wires: {}, dots: {}, components: {}, ops: [], lists: [] },
      timing: { captureMs: 1, encodeMs: 1 },
    });
  const original = (globalThis as any).__command;
  const starts: string[] = [];
  const requests: string[][] = [];
  const inputs: string[] = [];
  let sequence = 0;
  const gate = block();
  let refreshed:
    { previousRunId: string; pins: Record<string, string> } | undefined;
  let fail = false;
  let early = false;
  documents.getState().setDocs([a, b]);
  active(a.id);
  const end = sim.start();
  try {
    (globalThis as any).__command = async (request: any) => {
      switch (request.op) {
        case "simulationRefresh":
        case "simulationStart": {
          starts.push(request.documentId + ":" + request.circuit);
          if (starts.length === 1) await gate.waiting;
          if (request.op === "simulationRefresh") refreshed = request;
          const target = documents
            .getState()
            .docs.find((d) => d.id === request.documentId)!;
          const run = owner(target, starts.length);
          sim.onEvent({ kind: "run", run });
          frame("root", [], 0, true);
          return run;
        }
        case "simulationNavigate":
          assert.equal(request.runId, simulation.getState().run?.runId);
          requests.push(request.instancePath);
          if (fail) throw new Error("navigate unavailable");
          if (early) frame("root", [], sequence + 1);
          return { commandSequence: ++sequence };
        case "simulationCommand":
          assert.equal(request.runId, simulation.getState().run?.runId);
          inputs.push(request.command.kind);
          return { commandSequence: ++sequence };
        default:
          return null;
      }
    };
    const rootView = activePage(editor.getState().pages).viewport;
    rootView.current = { x: 36, y: 4, scale: 2 };
    nav.enterCircuit(shown(), "cell", "left");
    nav.enterCircuit(shown(), "leaf", "inner");
    assert.equal(editor.getState().pages.left.tabs.length, 1);
    assert.equal(
      activePage(editor.getState().pages).viewport.current,
      undefined,
    );
    assert.deepEqual(shown().instance, ["left", "inner"]);
    assert.equal(shown().root, "root");
    nav.focusObject(shown(), "leaf", pin.id);
    assert.deepEqual(shown().instance, ["left", "inner"]);
    active(b.id);
    assert.equal(shown().circuit?.name, "root");
    assert.equal(editor.getState().focusTarget, null);
    active(a.id);
    assert.deepEqual(shown().instance, ["left", "inner"]);
    nav.leaveInstance(shown(), 0);
    assert.equal(shown().circuit?.name, "root");
    assert.equal(editor.getState().pages.left.tabs.length, 1);
    assert.equal(activePage(editor.getState().pages).viewport, rootView);

    // A queued start and a second document use identical component ids.
    const pending = sim.poke(shown(), pin, { x: 10, y: 10 });
    await flush();
    active(b.id);
    await sim.poke(shown(), pin, { x: 10, y: 10 });
    assert.match(notices.getState().notice, /正在启动/);
    gate.done();
    await pending;
    await flush();
    assert.deepEqual(starts, ["Alpha:root"]);
    assert.deepEqual(inputs, []);
    const foreign = simulationStatus(simulation.getState(), shown());
    assert(
      foreign.exists && !foreign.live && !foreign.current && !foreign.running,
    );
    await sim.run(shown(), "toggle-clock");
    assert.match(notices.getState().decision?.message ?? "", /Alpha.*RAM/);
    assert.equal(starts.length, 1);
    notices.getState().setDecision(null);
    nav.returnToSimulation(shown());
    await flush();
    assert(live(simulation.getState(), shown()));
    // Go back before the child's frame. A stale root picture is not live.
    nav.enterCircuit(shown(), "cell", "left");
    await flush();
    nav.leaveInstance(shown());
    await flush();
    assert.deepEqual(requests, [["left"]]);
    assert.equal(live(simulation.getState(), shown()), null);
    const click = sim.poke(shown(), pin, { x: 10, y: 10 });
    await flush();
    assert.deepEqual(inputs, []);
    frame("cell", ["left"], 1);
    await flush();
    assert.deepEqual(requests, [["left"], []]);
    assert.deepEqual(inputs, []);
    frame("root", [], 2);
    await click;
    await flush();
    assert.deepEqual(inputs, ["poke"]);
    frame("root", [], 3);
    await flush();
    nav.enterCircuit(shown(), "cell", "right");
    nav.enterCircuit(shown(), "leaf", "inner");
    await flush();
    assert.deepEqual(requests.at(-1), ["right", "inner"]);
    frame("leaf", ["right", "inner"], 4);
    await flush();
    assert(live(simulation.getState(), shown()));

    sim.onEvent({
      kind: "ended",
      ended: {
        runId: simulation.getState().run!.runId,
        documentId: a.id,
        rootCircuit: "root",
        reasonCode: "revision-changed",
        at: 10,
      },
    });
    const next = { ...a, revision: "two" };
    documents.getState().mergeDocument(next);
    assert.deepEqual(shown().instance, ["right", "inner"]);
    assert(simulationStatus(simulation.getState(), shown()).stale);
    sequence = 0;
    assert(simulationStatus(simulation.getState(), shown()).refreshing);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(refreshed?.previousRunId, "Alpha:1");
    assert.deepEqual(refreshed?.pins, { [pin.id]: "1" });
    assert.equal(starts.at(-1), "Alpha:root");
    assert.deepEqual(requests.at(-1), ["right", "inner"]);
    frame("leaf", ["right", "inner"], 1);
    await flush();
    assert(live(simulation.getState(), shown()));
    fail = true;
    nav.leaveInstance(shown(), 0);
    const refusedTick = sim.run(shown(), "tick");
    await flush();
    assert.equal(live(simulation.getState(), shown()), null);
    assert.equal(simulation.getState().navigating, false);
    assert.match(simulation.getState().error, /unavailable/);
    assert.equal(await refusedTick, false);
    assert.match(notices.getState().notice, /unavailable/);
    fail = false;
    early = true;
    sim.retryNavigation();
    await flush();
    assert(live(simulation.getState(), shown()));
    assert.equal(simulation.getState().error, "");
    early = false;
    nav.enterCircuit(shown(), "cell", "right");
    nav.enterCircuit(shown(), "leaf", "inner");
    await flush();
    frame("leaf", ["right", "inner"], 3);
    await flush();
    assert(live(simulation.getState(), shown()));
    active(b.id);
    await sim.run(shown(), "start");
    assert(notices.getState().decision);
    await notices.getState().decision!.actions[0].run();
    notices.getState().setDecision(null);
    assert.equal(starts.at(-1), "Beta:root");
    assert(live(simulation.getState(), shown()));
    // Retargeting an existing id, including while in another file,
    // must not silently enter the replacement.
    documents.getState().mergeDocument({
      ...a,
      revision: "three",
      circuits: [
        a.circuits[0],
        sheet("cell", instance("inner", "other")),
        sheet("other"),
        sheet("leaf"),
      ],
    });
    active(a.id);
    assert.equal(shown().circuit?.name, "cell");
    assert.deepEqual(shown().instance, ["right"]);
    assert.match(notices.getState().notice, /路径/);
    documents.getState().setDocs([b]);
    active(b.id);
    documents.getState().update(a);
    assert.equal(shown().circuit?.name, "root");
    assert.deepEqual(shown().instance, []);
    // A reusable file id cannot revive a previous run, an outstanding
    // assignment or an older document read after a close/reopen.
    const ended = {
      kind: "ended" as const,
      ended: {
        runId: simulation.getState().run!.runId,
        documentId: b.id,
        rootCircuit: "root",
        reasonCode: "revision-changed" as const,
        at: 11,
      },
    };
    active(b.id);
    sim.onEvent(ended);
    assert(simulationStatus(simulation.getState(), shown()).stale);
    active(a.id);
    active(b.id);
    assert(simulationStatus(simulation.getState(), shown()).stale);
    assert(!simulationStatus(simulation.getState(), shown()).refreshing);
    const readGate = block();
    const sent: string[] = [];
    (globalThis as any).__command = async (request: any) => {
      sent.push(request.op);
      if (request.op === "read") {
        await readGate.waiting;
        return { ...b, revision: "old" };
      }
      return null;
    };
    documents.getState().reread(b.id);
    const assignment = sim.setInputs(shown(), { [pin.id]: true });
    const opening = documents.getState().opening(b.id);
    documents.getState().setDocs([a]);
    documents.getState().update(b);
    assert.notEqual(documents.getState().opening(b.id), opening);
    await assert.rejects(assignment, /文件或电路已变化/);
    readGate.done();
    await flush();
    assert.deepEqual(sent, ["read"]);
    assert.equal(shown().doc?.revision, b.revision);
    assert.equal(simulation.getState().ended, null);
    sim.onEvent(ended);
    assert.equal(simulation.getState().ended, null);
    sim.onEvent({ kind: "run", run: owner(b, 15) });
    sim.onEvent(ended);
    assert.equal(simulation.getState().run?.startedAt, 15);
    frame("root", [], 0);
    const switched = sim.setInputs(shown(), { [pin.id]: false });
    active(a.id);
    active(b.id);
    await assert.rejects(switched, /文件或电路已变化/);
    assert.deepEqual(sent, ["read"]);
    documents.getState().setDocs([a]);
    documents.getState().update(b);
    sim.onEvent({ ...ended, ended: { ...ended.ended, at: 20 } });
    assert.equal(simulation.getState().run, null);
    assert.equal(simulation.getState().ended, null);

    // Opening a second pane observes the original run, never a parallel one.
    const mirrors: (string[] | null)[] = [];
    const keepTrace: boolean[] = [];
    (globalThis as any).__command = async (request: any) => {
      if (request.op === "simulationMirror") mirrors.push(request.instancePath);
      if (request.op === "simulationNavigate")
        keepTrace.push(!!request.keepTrace);
      return { commandSequence: ++sequence };
    };
    const pages = () => editor.getState().pages;
    const child = () => pages().right!.shown;
    sim.onEvent({ kind: "run", run: owner(b, 19) });
    frame("root", [], 0);
    await flush();
    // Without a compatibility runtime, opening an independent second
    // circuit may fail. Don't let a queued tick silently run after closing it.
    const dispatch = (globalThis as any).__command;
    const delayed = block();
    (globalThis as any).__command = async (request: any) => {
      if (request.op === "simulationMirror" && request.rootCircuit === "aux") {
        await delayed.waiting;
        throw new Error("independent view unavailable");
      }
      if (request.op === "simulationCommand") inputs.push(request.command.kind);
      return dispatch(request);
    };
    const shownBefore = pages();
    const originalCount = inputs.length;
    nav.showPages(shown(), {
      ...placePage(shownBefore, standalone("aux"), { split: "right" }),
      focus: "left",
    });
    const blockedTick = sim.run(shown(), "tick");
    await flush();
    delayed.done();
    assert.equal(await blockedTick, false);
    assert.match(notices.getState().notice, /independent view unavailable/);
    assert.equal(await sim.run(shown(), "toggle-clock"), false);
    // A failed mirror must not trap a clock that is already running.
    // Even two clicks before the next frame must never restart it.
    frame("root", [], ++sequence, true);
    const switchedPause = sim.run(shown(), "toggle-clock");
    active(a.id);
    active(b.id);
    assert.equal(await switchedPause, false);
    const stalePause = sim.run(shown(), "toggle-clock");
    sim.onEvent({ kind: "run", run: owner(b, 20) });
    frame("root", [], 0, true);
    assert.equal(await stalePause, false);
    await flush();
    const pauses = [
      sim.run(shown(), "toggle-clock"),
      sim.run(shown(), "toggle-clock"),
    ];
    assert.deepEqual(await Promise.all(pauses), [true, true]);
    assert.deepEqual(inputs.slice(originalCount), ["pause", "pause"]);
    frame("root", [], sequence);
    assert.equal(await sim.run(shown(), "toggle-clock"), false);
    nav.showPages(shown(), shownBefore);
    await flush();
    assert(await sim.run(shown(), "tick"));
    assert.deepEqual(inputs.slice(originalCount), ["pause", "pause", "tick"]);
    assert.deepEqual(mirrors.splice(0), [null]);

    // A definitive refusal is scoped to this independent circuit and run.
    // The original picture and clock survive, even with both panes open.
    const reason =
      "「aux」暂时无法一起运行。电路「panel」中的元件「screen」尚未支持。";
    const refused: string[] = [];
    const commands: string[] = [];
    const mirrorGate = block();
    (globalThis as any).__command = async (request: any) => {
      if (request.rootCircuit === "aux") {
        refused.push(request.op);
        if (request.op === "simulationMirror") await mirrorGate.waiting;
        throw { code: "INPUT_NOT_OPERABLE", message: reason, retryable: false };
      }
      if (request.op === "simulationCommand")
        commands.push(request.command.kind);
      return { commandSequence: ++sequence };
    };
    const running = { ...owner(b, 21), engine: "rust" as const };
    sim.onEvent({ kind: "run", run: running });
    frame("root", [], 0, true, 42);
    notices.getState().setNotice("");
    await flush();
    nav.browseCircuit(shown(), "aux", true);
    await flush();
    assert.equal(shown().root, "aux");
    assert.equal(live(simulation.getState(), shown()), null);
    assert.equal(mirrored(simulation.getState(), shown()), null);
    assert.equal(simulation.getState().frame?.clock.ticks, 42);
    assert.equal(notices.getState().notice, "");
    assert(await sim.run(shown(), "toggle-clock"));
    frame("root", [], sequence, false, 46);
    await flush();
    assert.equal(await sim.run(shown(), "tick"), false);
    assert(simulationStatus(simulation.getState(), shown()).unavailable);
    const banner = document.createElement("div");
    const alerts = createRoot(banner);
    function Drawing() {
      const { left, right } = useEditor((s) => s.pages);
      return createElement(
        "div",
        null,
        createElement(SimulationAlerts),
        createElement(
          "div",
          { className: "left" },
          createElement(PaneSimulation, { page: left.shown, side: "left" }),
        ),
        right &&
          createElement(
            "div",
            { className: "right" },
            createElement(PaneSimulation, { page: right.shown, side: "right" }),
          ),
      );
    }
    const restriction = (side: string) => {
      assert.equal(banner.querySelectorAll(".pane-sim-off").length, 1);
      assert.equal(banner.querySelector('[role="alert"]'), null);
      assert.equal(banner.querySelector(".back-to-live"), null);
      const button = banner.querySelector<HTMLButtonElement>(
        "." + side + " .pane-sim-off",
      );
      assert(button);
      return button;
    };
    try {
      await act(async () => {
        alerts.render(
          createElement(WorkbenchProvider, {
            value: workbench,
            children: createElement(Drawing),
          }),
        );
      });
      const trigger = restriction("right");
      await act(async () => trigger.click());
      assert.equal(
        document.querySelector(".engine-reason p")?.textContent,
        reason,
      );
      assert.equal(document.querySelector(".engine-location"), null);
      await act(async () => trigger.click());
      await act(async () => {
        await sim.poke(shown(), pin, { x: 10, y: 10 });
        await flush();
      });
      assert.equal(
        document.querySelector(".engine-reason p")?.textContent,
        reason,
      );
      assert.deepEqual(commands, ["pause"]);
      await act(async () => {
        trigger.click();
        nav.returnToSimulation(shown());
        await flush();
      });
      assert.equal(live(simulation.getState(), shown())?.run, running);
      assert.equal(child().circuitName, "aux");
      restriction("right");
      await act(async () => {
        assert(await sim.run(shown(), "toggle-clock"));
        frame("root", [], sequence, true, 47);
        await flush();
      });
      assert.deepEqual(commands, ["pause", "toggle-clock"]);
      assert.deepEqual(refused, ["simulationNavigate"]);
      assert.equal(simulation.getState().frame?.clock.ticks, 47);
      restriction("right");
      await act(async () => {
        const { left, right } = pages();
        nav.showPages(shown(), { left: right!, right: left, focus: "right" });
        await flush();
      });
      restriction("left");
      assert.deepEqual(refused, ["simulationNavigate"]);
      await act(async () => {
        nav.showPages(shown(), shownBefore);
        await flush();
      });
      assert.equal(banner.textContent, "");
    } finally {
      await act(async () => alerts.unmount());
    }

    // On a new run the host decides again. When the second pane opens in
    // the background, cancel every tick requested before its refusal.
    const restart = { ...owner(b, 22), engine: "rust" as const };
    sim.onEvent({ kind: "run", run: restart });
    frame("root", [], 0);
    await flush();
    nav.showPages(shown(), {
      ...placePage(shownBefore, standalone("aux"), { split: "right" }),
      focus: "left",
    });
    const waiting = [sim.run(shown(), "tick"), sim.run(shown(), "tick")];
    await flush();
    mirrorGate.done();
    assert.deepEqual(await Promise.all(waiting), [false, false]);
    assert.equal(
      simulation.getState().unavailableRoots.get("aux")?.reason,
      reason,
    );
    assert(await sim.run(shown(), "tick"));
    assert.deepEqual(commands, ["pause", "toggle-clock", "tick"]);
    const target = {
      documentId: b.id,
      revision: b.revision,
      rootCircuit: "root",
      circuit: "cell",
      componentId: pin.id,
      reason,
    };
    const ambiguous = resolveFallback(b, target);
    assert(ambiguous && !ambiguous.path);
    assert.equal(
      resolveFallback(b, { ...target, revision: "retired" }),
      undefined,
    );
    assert.equal(
      resolveFallback(b, { ...target, componentId: "absent" }),
      undefined,
    );
    assert.deepEqual(
      resolveFallback(b, { ...target, rootCircuit: "cell", circuit: "leaf" })
        ?.path?.ancestors,
      [{ circuit: "cell", id: "inner" }],
    );
    sim.askRestart(child());
    const approved = notices.getState().decision!;
    assert.match(approved.message, /仅本次/);
    assert.match(approved.message, /T0/);
    notices.getState().setDecision(null);
    const requested = pages();
    nav.showPages(shown(), shownBefore);
    await assert.rejects(approved.actions[0].run(), /已变化/);
    nav.showPages(shown(), requested);
    assert.equal(simulation.getState().run, restart);
    assert.equal(simulation.getState().engineChoice, "auto");
    assert.deepEqual(refused, ["simulationNavigate", "simulationMirror"]);
    (globalThis as any).__command = dispatch;
    sim.onEvent({ kind: "run", run: { ...restart, engine: "compatibility" } });
    await flush();
    assert.equal(simulation.getState().unavailableRoots.size, 0);
    assert.deepEqual(mirrors.splice(0), [[]]);
    nav.showPages(shown(), shownBefore);
    await flush();
    assert.deepEqual(mirrors.splice(0), [null]);
    nav.browseCircuit(shown(), "cell", true);
    await flush();
    assert.equal(shown().root, "root");
    assert.equal(child().circuitName, "cell");
    assert.deepEqual(child().ancestors, []);
    assert.deepEqual(
      mirrors,
      [],
      "a definition alone does not guess its live instance",
    );
    nav.browseCircuit(shown(), "cell");
    await flush();
    assert(!live(simulation.getState(), shown()));
    assert(simulationStatus(simulation.getState(), shown()).current);
    assert(
      await sim.run(shown(), "tick"),
      "the clock still works while choosing an instance",
    );
    await sim.poke(shown(), pin, { x: 10, y: 10 });
    assert.match(notices.getState().notice, /多个实例/);
    assert(!notices.getState().decision);
    const choices = instancesIn(b, "root", "cell", 3);
    assert.equal(choices.length, 2);
    assert.equal(
      uniqueInstance(b, "root", "leaf"),
      undefined,
      "an ambiguous parent makes the child ambiguous too",
    );
    nav.showPages(shown(), chooseInstance(pages(), child(), choices[1]));
    await flush();
    assert.deepEqual(shown().instance, ["right"]);
    assert.deepEqual(mirrors, [[]]);
    frame("cell", ["right"], ++sequence);
    await flush();
    const watch = () =>
      simulation.setState({
        trace: {
          id: "watch",
          full: true,
          recording: true,
          total: 2,
          dropped: 0,
          signals: [
            { id: pin.id + ":0", componentId: pin.id, port: 0, width: 1 },
          ],
          samples: [0, 1].map((sample) => ({
            sample,
            tick: sample,
            cause: "tick",
            values: [String(sample)],
          })),
        },
      });
    watch();
    keepTrace.length = 0;
    nav.showPages(shown(), navigatePage(pages(), pages().left.shown));
    await flush();
    assert.deepEqual(
      keepTrace,
      [true],
      "focus leaves the watched instance open",
    );
    assert.deepEqual(mirrors, [[], ["right"]]);
    const camera = child().viewport;
    camera.current = { x: 1, y: 2, scale: 1.75 };
    assert.equal(activePage(pages()).viewport.current, undefined);
    frame("root", [], ++sequence);
    watch();
    nav.enterCircuit(shown(), "cell", "left");
    await flush();
    assert.deepEqual(
      keepTrace,
      [true, false],
      "drilling into a child still changes the target",
    );
    assert.notEqual(pageKey(activePage(pages())), pageKey(otherPage(pages())!));
    assert.deepEqual(
      activePage(pages()).ancestors.map((a) => a.id),
      ["left"],
    );
    assert.deepEqual(
      child().ancestors.map((a) => a.id),
      ["right"],
    );
    frame("cell", ["left"], ++sequence);
    await flush();

    // An edit and the retargeted run are separate messages. Either can
    // arrive first. Their gap must not tear down the other visible instance
    // or reset the selected sample, and must never accept stale input.
    const host = document.createElement("div");
    const dock = createRoot(host);
    const before = simulation.getState();
    watch();
    try {
      await act(async () =>
        dock.render(
          createElement(WorkbenchProvider, {
            value: workbench,
            children: createElement(SimulationDock),
          }),
        ),
      );
      const svg = host.querySelector(".waveform svg")!;
      const sample = () =>
        host.querySelector<HTMLInputElement>(".waveform input")?.value;
      assert.equal(sample(), "1");
      await act(async () => {
        svg.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      assert.equal(sample(), "0");
      const revision = { ...b, revision: "visual" };
      for (const next of [revision, b]) {
        const documentChange = () => documents.getState().mergeDocument(next);
        const runChange = () =>
          sim.onEvent({
            kind: "run",
            run: { ...before.run!, revision: next.revision },
          });
        const [first, last] =
          next === b
            ? [runChange, documentChange]
            : [documentChange, runChange];
        await act(async () => {
          first();
          await flush();
        });
        assert(!live(simulation.getState(), shown()));
        assert.deepEqual(mirrors, [[], ["right"]]);
        assert.equal(
          host.querySelector<HTMLElement>(".simulation-dock[inert]")?.style
            .visibility,
          "hidden",
        );
        await act(async () => {
          last();
          await flush();
        });
        assert(live(simulation.getState(), shown()));
        assert.equal(simulation.getState().frame, before.frame);
        assert(host.querySelector(".waveform svg") === svg);
        assert(host.querySelector(".simulation-dock:not([inert])"));
        assert.equal(sample(), "0");
        assert.deepEqual(mirrors, [[], ["right"]]);
      }
      // Closing the other pane and leaving the observed instance must
      // still take effect immediately, even between revision messages.
      await act(async () => {
        documents.getState().mergeDocument(revision);
        await flush();
        nav.showPages(shown(), mergePages(pages()));
        await flush();
      });
      assert.deepEqual(mirrors, [[], ["right"], null]);
      assert.equal(pages().left.tabs.length, 2);
      await act(async () => {
        assert(nav.closeCurrentPage(shown()));
        await flush();
      });
      assert.deepEqual(shown().instance, ["right"]);
      assert(!host.querySelector(".waveform"));
      await act(async () => {
        documents.getState().mergeDocument(b);
        await flush();
      });
      assert(!live(simulation.getState(), shown()));
      assert(!host.querySelector(".waveform"));
    } finally {
      await act(async () => dock.unmount());
    }
    assert.equal(activePage(pages()).viewport, camera);
    assert(
      !nav.closeCurrentPage(shown()),
      "the last sheet cannot close its file",
    );
    assert.equal(shown().doc?.revision, b.revision);

    // The host can retarget the same run before a refusal reaches the
    // window. Retry the visible sheet once against the new capabilities.
    let started = 22;
    for (const focus of ["right", "left"] as const) {
      for (const change of ["revision", "engine"]) {
        const delayed = block();
        const attempts: string[] = [];
        (globalThis as any).__command = async (request: any) => {
          if (request.rootCircuit === "aux") {
            attempts.push(request.op);
            if (attempts.length === 1) {
              await delayed.waiting;
              throw {
                code: "INPUT_NOT_OPERABLE",
                message: reason,
                retryable: false,
              };
            }
          }
          return { commandSequence: ++sequence };
        };
        nav.showPages(shown(), shownBefore);
        documents.getState().mergeDocument(b);
        const run = { ...owner(b, ++started), engine: "rust" as const };
        sim.onEvent({ kind: "run", run });
        frame("root", [], 0);
        await flush();
        nav.showPages(shown(), {
          ...placePage(shownBefore, standalone("aux"), { split: "right" }),
          focus,
        });
        await flush();
        const op =
          focus === "right" ? "simulationNavigate" : "simulationMirror";
        assert.deepEqual(attempts, [op]);
        if (change === "revision") {
          const next = { ...b, revision: "fixed" };
          documents.getState().mergeDocument(next);
          sim.onEvent({
            kind: "run",
            run: { ...run, revision: next.revision },
          });
        } else {
          sim.onEvent({
            kind: "run",
            run: { ...run, engine: "compatibility" },
          });
        }
        await flush();
        delayed.done();
        await flush();
        assert.equal(simulation.getState().unavailableRoots.size, 0);
        assert.deepEqual(attempts, [op, op]);
        if (focus === "right") frame("aux", [], sequence, false, 1, "aux");
        await flush();
        assert(live(simulation.getState(), shown()));
        assert.deepEqual(attempts, [op, op]);
      }
    }

    const initial: MirrorFrame = {
      full: true,
      circuit: "cell",
      instancePath: ["left"],
      components: { a: { ports: ["1"] }, b: { ports: ["0"] } },
      paint: {
        wires: { red: [10, 20, 30, 40] },
        components: {},
        dots: {},
        ops: [],
        lists: [],
      },
    };
    const picture = mirrorFrame(null, initial);
    const delta = {
      ...initial,
      full: false,
      components: { b: { ports: ["1"] } },
      paint: { ...initial.paint, wires: { green: [10, 20, 30, 40] } },
    };
    const updated = mirrorFrame(picture, delta);
    assert.deepEqual(updated?.components, {
      a: { ports: ["1"] },
      b: { ports: ["1"] },
    });
    assert.equal(updated?.paint.wires.get("10,20,30,40")?.[4], "green");
    assert.equal(mirrorFrame(updated, undefined), null);
    assert.equal(mirrorFrame(null, delta), null);
    assert.equal(
      mirrorFrame(updated, { ...delta, rootCircuit: "different" }),
      null,
    );
    assert.equal(
      mirrorFrame(updated, { ...delta, instancePath: ["right"] }),
      null,
    );
    assert.equal(
      mirrorFrame(updated, { ...delta, full: true })?.components.a,
      undefined,
    );

    // An explicit restart applies only to the visible pages. Wait for both
    // exact T0 pictures, including a delayed mirror, before resuming play.
    for (const scenario of [
      "running",
      "paused",
      "reader",
      "stale",
      "missing",
      "failed",
      "late",
    ]) {
      nav.showPages(shown(), shownBefore);
      const playing = scenario !== "paused";
      const originalRun = { ...owner(b, ++started), engine: "rust" as const };
      const replacement = {
        ...owner(b, ++started),
        engine: "compatibility" as const,
        rootCircuit: scenario === "reader" ? "aux" : "root",
      };
      const commands: string[] = [];
      const launches: string[] = [];
      (globalThis as any).__command = async (request: any) => {
        if (request.op === "simulationStart") {
          launches.push(request.circuit);
          assert.equal(request.replaceRunId, originalRun.runId);
          assert.equal(request.engine, "compatibility");
          assert.equal(request.frequency, 2);
          if (scenario === "failed") throw new Error("startup failed");
          sim.onEvent({ kind: "run", run: replacement });
          frame(request.circuit, [], 0, false, 0);
          return replacement;
        }
        if (request.op === "simulationCommand") {
          commands.push(request.command.kind);
          assert.equal(request.runId, replacement.runId);
        }
        if (
          request.op === "simulationMirror" &&
          request.rootCircuit === "aux"
        ) {
          if (request.runId === originalRun.runId)
            throw {
              code: "INPUT_NOT_OPERABLE",
              message: reason,
              retryable: false,
            };
          if (scenario === "missing") throw new Error("no mirror");
        }
        return { commandSequence: ++sequence };
      };
      sim.onEvent({ kind: "run", run: originalRun });
      frame("root", [], 0, playing, 42);
      nav.showPages(shown(), requested);
      await flush();
      assert(simulation.getState().unavailableRoots.has("aux"));
      if (scenario === "reader") {
        nav.showPages(shown(), { ...requested, focus: "right" });
        stores.files.setState({ readerMode: "pane" });
        await flush();
      }
      sim.askRestart(child());
      const decision = notices.getState().decision!;
      notices.getState().setDecision(null);
      const completion = decision.actions[0].run();
      if (scenario === "failed") {
        await assert.rejects(completion, /startup failed/);
        assert.equal(simulation.getState().run, originalRun);
        assert.equal(simulation.getState().frame?.clock.ticks, 42);
      } else if (scenario === "missing") {
        await assert.rejects(completion, /未收到全部电路/);
      } else if (scenario === "reader") {
        assert.doesNotMatch(decision.message, /两张图/);
        await completion;
        assert(!simulation.getState().mirror);
        stores.files.setState({ readerMode: "single" });
      } else {
        await flush();
        assert.deepEqual(commands, []);
        assert.equal(simulation.getState().frame?.clock.ticks, 0);
        if (scenario === "stale") {
          nav.showPages(shown(), shownBefore);
          await assert.rejects(completion, /已变化/);
        } else {
          frame(
            "root",
            [],
            ++sequence,
            false,
            scenario === "late" ? 1 : 0,
            undefined,
            {
              ...initial,
              rootCircuit: "aux",
              circuit: "aux",
              instancePath: [],
            },
          );
          if (scenario === "late")
            await assert.rejects(completion, /未收到全部电路/);
          else await completion;
        }
      }
      assert.deepEqual(launches, [replacement.rootCircuit]);
      assert.deepEqual(
        commands,
        ["running", "reader"].includes(scenario) ? ["play"] : [],
      );
      assert.equal(simulation.getState().engineChoice, "auto");
    }
  } finally {
    gate.done();
    end();
    (globalThis as any).__command = original;
  }
  console.log(
    "PASS: circuit paths outlast edits and file switches, delayed frames and starts cannot send input to another instance or document",
  );
}
