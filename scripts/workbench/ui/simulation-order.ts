import { verifyMouseInput } from "./mouse-input";
import assert from "node:assert/strict";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import {
  createSimulationStore,
  simulationStatus,
} from "../../../apps/workbench/src/simulation/store";
import { currentView } from "../../../apps/workbench/src/app/view";
import type {
  Component,
  Document,
} from "../../../apps/workbench/src/shared/types";
import type { RunInfo, Request } from "../../../sdk/typescript/index.ts";
import { testButtons, verifyButtonInput } from "./button-input";

const documentDefaults = {
  paletteIdentity: "pins",
  dirty: false,
  canUndo: false,
  canRedo: false,
};

function verifyEngineChoice() {
  const key = "vibe.simulation.auto";
  const saved = localStorage.getItem(key);
  try {
    localStorage.removeItem(key);
    const simulation = createSimulationStore();
    assert.equal(simulation.getState().engineChoice, "auto");
    simulation.getState().chooseEngine("compatibility");
    assert.equal(
      createSimulationStore().getState().engineChoice,
      "compatibility",
    );
    simulation.getState().chooseEngine("auto");
    assert.equal(createSimulationStore().getState().engineChoice, "auto");
  } finally {
    if (saved === null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
  }
}

export async function verifySimulationOrder() {
  await verifyMouseInput();
  verifyEngineChoice();
  const g = globalThis as any;
  const previous = g.__command;
  const workbench = createWorkbench();
  const { actions, stores } = workbench;
  const sim = actions.simulation;
  const pin: Component = {
    id: "c100_100",
    name: "Pin",
    attributes: {},
    location: { x: 100, y: 100 },
    library: "0",
  };
  const docs = ["first", "second"].map(
    (id) =>
      ({
        ...documentDefaults,
        id,
        name: id + ".circ",
        main: "main",
        path: null,
        libraries: [{ id: "6", descriptor: "#I/O" }],
        revision: "same",
        circuits: [
          {
            name: "main",
            components: [
              pin,
              ...testButtons,
              ...["left", "right"].map((id) => ({
                ...pin,
                id,
                name: "child",
                library: null,
              })),
            ],
            wires: [],
          },
          {
            name: "child",
            components: [{ ...pin, name: "Button" }],
            wires: [],
          },
          { name: "other", components: [pin], wires: [] },
        ],
      }) as Document,
  );
  const { documents, notices, simulation } = stores;
  documents.getState().setDocs(docs);
  const show = (id: string) => documents.getState().setActive(id);
  const shown = () => currentView(stores);
  show("first");
  const stop = sim.start();
  const point = { x: 100, y: 100 };
  const log: string[] = [];
  const writes: string[] = [];
  const edges: string[] = [];
  let instance: string[] = [];
  let active: RunInfo | null = null;
  let startCount = 0;
  let failStart = false;
  let sequence = 0;
  let deferFrame = false;
  let afterPrepare: (() => void) | undefined;
  const end = () => {
    if (!active) return;
    sim.onEvent({
      kind: "ended",
      ended: {
        runId: active!.runId,
        documentId: active.documentId,
        rootCircuit: active.rootCircuit,
        reasonCode: "revision-changed",
        at: active.startedAt + 1,
      },
    });
    active = null;
  };
  const frame = () =>
    sim.onEvent({
      kind: "frame",
      runId: active!.runId,
      peripheral: {
        generation: 0,
        display: "",
        commit: "",
        committed: false,
        limitReached: false,
        captured: null,
        ports: [],
        pins: { mouse: { input: true, bits: "0".repeat(32) } },
      },
      full: true,
      circuit: instance.length ? "child" : "main",
      instancePath: instance,
      commandSequence: sequence,
      clock: {
        ticks: 1,
        running: false,
        automatic: true,
        pending: false,
        frequency: 2,
        actualFrequency: 0,
        oscillating: false,
      },
      components: {},
      paint: { wires: {}, dots: {}, components: {}, ops: [], lists: [] },
      timing: { captureMs: 1, encodeMs: 1 },
    });
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const hints: boolean[] = [];
  const prepared: string[] = [];
  const dismissed = Promise.withResolvers<void>();
  g.__command = async (request: Request) => {
    if (request.op === "symbols") {
      const bounds = { x: -20, y: -10, width: 20, height: 20 };
      return {
        symbols: request.symbols.map(() => ({
          bounds,
          ink: bounds,
          ports: [],
          ops: [],
        })),
        widthErrors: [],
      };
    }
    if (request.op === "connections") return {};
    if (request.op === "simulationPrepare") {
      assert.equal(request.documentId, "first");
      assert.equal(request.revision, "same");
      prepared.push(request.circuit);
      assert.equal(request.engine, "auto");
      hints.push(request.active);
      if (!request.active) dismissed.resolve();
      // A real start must proceed even if this hint is still in flight.
      if (hints.length === 3) await resume.promise;
      return null;
    }
    if (request.op === "simulationStart") {
      log.push("start " + request.documentId);
      if (startCount === 0) {
        assert.equal(request.engine, "auto");
        started.resolve();
        await resume.promise;
      }
      if (failStart) throw new Error("start refused");
      end();
      sequence = 0;
      instance = [];
      active = {
        runId: "run-" + startCount,
        documentId: request.documentId,
        documentName: request.documentId + ".circ",
        documentPath: null,
        revision: request.revision,
        rootCircuit: request.circuit,
        runtime: "current",
        engine: "rust",
        startedAt: ++startCount,
      };
      sim.onEvent({ kind: "run", run: active });
      frame();
      return active;
    }
    if (request.op === "observationPrepare") {
      log.push("prepare");
      assert(active);
      assert.equal(request.run.runId, active.runId);
      assert.equal(request.circuit, active.rootCircuit);
      assert.deepEqual(request.instancePath, []);
      afterPrepare?.();
      return {
        token: "snapshot",
        paint: {
          wires: {},
          dots: { green: [1, 2] },
          components: {},
          ops: [],
          lists: [],
        },
      };
    }
    if (request.op === "observationCapture") {
      log.push("capture");
      assert.equal(request.token, "snapshot");
      assert.equal(request.imageData, "green");
      return { id: "retained" };
    }
    if (request.op === "simulationNavigate") {
      instance = request.instancePath;
      sequence++;
      frame();
      return { commandSequence: sequence };
    }
    assert.equal(request.op, "simulationCommand");
    assert(active);
    assert.equal(request.runId, active.runId);
    if (request.command.kind === "drive")
      writes.push(request.command.values.mouse);
    if (request.command.kind === "button")
      edges.push(
        [
          instance[0] || "main",
          request.command.componentId,
          request.command.value,
        ].join(" "),
      );
    log.push(
      (request.command.kind === "button"
        ? "button " + request.command.value
        : request.command.kind) +
        " " +
        active.documentId,
    );
    sequence++;
    if (!deferFrame) frame();
    return { commandSequence: sequence };
  };
  try {
    // A → B → A before the first start completes. Both files share a
    // revision and pin id. Reject B explicitly, keep both A clicks in order.
    // A stored preference from a full installation must not disable a standalone one.
    simulation.setState({ engineChoice: "compatibility" });
    documents.setState({ compatibilityIssue: "missing" });
    // Opening the menu on an independent page still prepares the file's
    // main circuit. Only the subsequent navigation is page-specific.
    stores.editor.getState().showPath({ circuitName: "other", ancestors: [] });
    assert.equal(shown().root, "other");
    const cancel = sim.prepareStart();
    assert(cancel);
    cancel();
    await dismissed.promise;
    assert.deepEqual(hints, [true, false]);
    assert.deepEqual(prepared, ["main", "main"]);
    stores.editor.getState().showPath({ circuitName: "main", ancestors: [] });
    assert.deepEqual(log, []);
    const close = sim.prepareStart();
    assert(close);
    const firstClick = sim.poke(shown(), pin, point);
    await started.promise;
    close();
    assert.equal(sim.prepareStart(), undefined);
    show("second");
    await sim.poke(shown(), pin, point);
    assert.match(notices.getState().notice, /正在启动/);
    show("first");
    const secondClick = sim.poke(shown(), pin, point);
    // Let go before the host has even acknowledged the initial start.
    const release = sim.press(shown(), testButtons[0]);
    release();
    resume.resolve();
    await Promise.all([firstClick, secondClick, sim.run(shown(), "tick")]);
    assert.equal(simulation.getState().engineChoice, "compatibility");
    simulation.setState({ engineChoice: "auto" });
    documents.setState({ compatibilityIssue: undefined });
    assert.equal(sim.prepareStart(), undefined);
    assert.deepEqual(hints, [true, false, true]);
    assert.deepEqual(log, [
      "start first",
      "poke first",
      "poke first",
      "button 1 first",
      "button 0 first",
      "tick first",
    ]);
    log.length = 0;
    await Promise.all([
      sim.poke(shown(), pin, point),
      sim.poke(shown(), pin, point),
      sim.run(shown(), "tick"),
    ]);
    assert.deepEqual(log, ["poke first", "poke first", "tick first"]);

    // Switching files can happen before React detaches the old screen.
    // Accept only that screen's cancellation, never a new value or stale target.
    log.length = 0;
    const pointerOwner = simulation.getState().run!;
    const pointer = (word: number, generation = 0) =>
      sim.panelCommand(pointerOwner, {
        kind: "pointer",
        id: "mouse",
        generation,
        word,
      });
    const held = "00000000000000111000000010000000";
    const zero = "0".repeat(32);
    await pointer(0x38080);
    // Switching propagators updates the engine but retains the panel,
    // its frame and the pending release, even after changing documents.
    const beforeSwitch = simulation.getState();
    const status = () => simulationStatus(simulation.getState(), shown());
    assert.equal(status().engine, "rust");
    sim.onEvent({
      kind: "run",
      run: { ...pointerOwner, engine: "compatibility" },
    });
    assert.equal(status().engine, "compatibility");
    assert.equal(status().fallbackReason, undefined);
    const fallbackReason = "当前操作需要原版。";
    sim.onEvent({
      kind: "run",
      run: { ...pointerOwner, engine: "compatibility", fallbackReason },
    });
    assert.equal(status().fallbackReason, fallbackReason);
    assert.equal(simulation.getState().frame, beforeSwitch.frame);
    assert.equal(simulation.getState().peripheral, beforeSwitch.peripheral);
    show("second");
    assert.equal(status().engine, undefined);
    assert.equal(status().fallbackReason, undefined);
    assert.equal(await pointer(0x20001), null);
    assert.equal(await pointer(0, 1), null);
    assert.deepEqual(writes, [held]);
    await pointer(0);
    await pointer(0);
    assert.deepEqual(writes, [held, zero]);
    show("first");
    assert.equal(status().fallbackReason, fallbackReason);
    sim.onEvent({
      kind: "run",
      run: { ...pointerOwner, engine: undefined },
    });
    assert.equal(status().engine, "compatibility");
    assert.equal(status().fallbackReason, undefined);
    await Promise.all([
      pointer(0x38080),
      sim.run(shown(), "toggle-propagation"),
      pointer(0),
    ]);
    assert.deepEqual(writes, [held, zero, held, zero]);
    assert.deepEqual(log, [
      "drive first",
      "drive first",
      "drive first",
      "drive first",
      "toggle-propagation first",
    ]);

    // A live run belongs to the user. An attempted switch must not
    // discard inputs or replay a stale click after confirmation.
    log.length = 0;
    show("second");
    await sim.poke(shown(), pin, point);
    assert.match(notices.getState().decision?.message ?? "", /first.*RAM/);
    const pending = notices.getState().decision!;
    show("first");
    show("second");
    await assert.rejects(async () => pending.actions[0].run(), /运行已变化/);
    notices.getState().setDecision(null);
    assert.deepEqual(log, []);
    await sim.poke(shown(), pin, point);
    await notices.getState().decision!.actions[0].run();
    notices.getState().setDecision(null);
    assert.deepEqual(log, ["start second"]);

    const button = { ...pin, name: "Button" };
    sim.press(shown(), button);
    await sim.run(shown(), "tick");
    const before = simulation.getState();
    const saved = {
      ...before.run!,
      documentName: "copy.circ",
      documentPath: "/copy.circ",
      revision: "saved",
    };
    active = saved;
    sim.onEvent({ kind: "run", run: saved });
    documents.getState().mergeDocument({
      ...docs[1],
      name: saved.documentName,
      path: saved.documentPath,
      revision: saved.revision,
    });
    assert.equal(simulation.getState().frame, before.frame);
    assert.equal(simulation.getState().run?.revision, "saved");
    sim.release();
    await sim.run(shown(), "tick");
    assert.deepEqual(log, [
      "start second",
      "button 1 second",
      "tick second",
      "button 0 second",
      "tick second",
    ]);

    log.length = 0;
    sim.press(shown(), button);
    sim.release();
    await sim.run(shown(), "tick");
    assert.deepEqual(log, [
      "button 1 second",
      "button 0 second",
      "tick second",
    ]);

    // Overlapping physical sources share an edge. A stale pointer-up must
    // not release a later press, and blur must let go of every button.
    edges.length = 0;
    const [a, b] = testButtons;
    const keyUp = sim.press(shown(), a);
    const pointerUp = sim.press(shown(), a, 17);
    sim.press(shown(), b, 23);
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 17 }));
    await sim.run(shown(), "tick");
    assert.deepEqual(edges, ["main a 1", "main b 1"]);
    keyUp();
    sim.press(shown(), a, 17);
    pointerUp();
    keyUp();
    await sim.run(shown(), "tick");
    assert.deepEqual(edges, ["main a 1", "main b 1", "main a 0", "main a 1"]);
    window.dispatchEvent(new Event("blur"));
    await sim.run(shown(), "tick");
    assert.deepEqual(edges.slice(4).sort(), ["main a 0", "main b 0"]);

    // The old and new instances reuse the same component id. A press
    // arriving before navigation's frame belongs to the new instance.
    edges.length = 0;
    const enter = (id: string) =>
      stores.editor.getState().showPath({
        circuitName: "child",
        ancestors: [{ circuit: "main", id }],
      });
    enter("left");
    const leaveLeft = sim.press(shown(), button);
    await sim.run(shown(), "tick");
    assert.deepEqual(edges, ["left c100_100 1"]);
    enter("right");
    const leaveRight = sim.press(shown(), button);
    leaveLeft();
    await sim.run(shown(), "tick");
    assert.deepEqual(
      edges.filter((edge) => edge.startsWith("right ")),
      ["right c100_100 1"],
    );
    leaveRight();
    await sim.run(shown(), "tick");
    assert.equal(edges.at(-1), "right c100_100 0");
    stores.editor.getState().showPath({ circuitName: "main", ancestors: [] });
    await sim.run(shown(), "tick");
    edges.length = 0;
    await verifyButtonInput(workbench, edges, () => {
      // An appearance edit retargets the live run instead of ending it.
      active = { ...saved, revision: "edited" };
      sim.onEvent({ kind: "run", run: active });
      documents
        .getState()
        .mergeDocument({ ...shown().doc!, revision: active.revision });
    });

    // F6 immediately after a tick waits for its frame, then draws the
    // prepared picture, even though the visible frame has no green dot.
    log.length = 0;
    sim.setRecorder((paint) => paint.dots.get("1,2")?.[2] ?? "missing");
    deferFrame = true;
    const tick = sim.run(shown(), "tick");
    const capture = sim.capture(shown());
    assert(await tick);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(log, ["tick second"]);
    deferFrame = false;
    frame();
    assert.equal((await capture)?.id, "retained");
    assert.deepEqual(log, ["tick second", "prepare", "capture"]);

    // A stale token must never be applied after a different visit.
    log.length = 0;
    afterPrepare = () => {
      show("first");
      show("second");
    };
    assert.equal(await sim.capture(shown()), null);
    assert.deepEqual(log, ["prepare"]);
    assert.match(notices.getState().error, /已切换/);
    afterPrepare = undefined;
    sim.setRecorder(null);

    // A restart within the same millisecond has a distinct owner.
    active = { ...active!, runId: "replacement" };
    sim.onEvent({ kind: "run", run: active });
    assert.equal(simulation.getState().frame, null);
    end();
    show("first");
    log.length = 0;
    failStart = true;
    assert.equal(await sim.setInput(shown(), pin, "1"), false);
    assert.equal(stores.simulation.getState().error, "start refused");
    assert.deepEqual(log, ["start first"]);
    failStart = false;
    assert.equal(await sim.setInput(shown(), pin, "0"), true);
    assert.deepEqual(log, ["start first", "start first", "input first"]);
    assert.equal(stores.simulation.getState().error, "");
    // A free-running clock can fail without a pending command to report it.
    const running = simulation.getState().run!;
    const failure = {
      runId: running.runId,
      documentId: running.documentId,
      rootCircuit: running.rootCircuit,
      reasonCode: "failed" as const,
      message: "Restart with the original runtime",
      at: running.startedAt + 1,
    };
    sim.onEvent({ kind: "ended", ended: { ...failure, runId: "stale" } });
    assert.notEqual(notices.getState().notice, failure.message);
    sim.onEvent({ kind: "ended", ended: failure });
    assert.equal(simulation.getState().run, null);
    assert.equal(notices.getState().notice, failure.message);
    console.log(
      "PASS: delayed starts, rapid clicks, held buttons and retries keep their own simulation target",
    );
  } finally {
    resume.resolve();
    stop();
    g.__command = previous;
  }
  await verifyAutomaticRefresh();
}

async function verifyAutomaticRefresh() {
  const { actions, stores } = createWorkbench();
  const { documents, simulation, notices } = stores;
  const sim = actions.simulation;
  const shown = () => currentView(stores);
  const pin = (id: string, width = "1"): Component => ({
    id,
    name: "Pin",
    library: "0",
    attributes: { width },
    location: { x: (id.charCodeAt(0) - 96) * 10, y: 10 },
  });
  const pins = [pin("a", "4"), pin("b"), pin("c"), pin("d"), pin("e")];
  const doc = (revision: string, components = pins) =>
    ({
      ...documentDefaults,
      id: "root",
      revision,
      main: "main",
      name: "demo.circ",
      path: null,
      libraries: [{ id: "0", descriptor: "#Wiring" }],
      circuits: [{ name: "main", components, wires: [] }],
    }) as Document;
  const edit = (revision: string, components = pins) =>
    documents.getState().mergeDocument(doc(revision, components));
  documents.getState().setDocs([doc("one")]);
  documents.getState().setActive("root");
  const cleanup = sim.start();
  let accelerated = false;
  const frame = (runId = String(serial), root?: string) =>
    sim.onEvent({
      kind: "frame",
      runId,
      peripheral: {
        generation: 0,
        display: "",
        commit: "",
        committed: false,
        limitReached: false,
        captured: null,
        ports: [],
        pins: root === undefined ? {} : { b: { input: true, bits: root } },
      },
      full: true,
      circuit: root === undefined ? "main" : "child",
      instancePath: root === undefined ? [] : ["sub"],
      commandSequence: root === undefined ? 1 : 2,
      clock: {
        ticks: 9,
        running: false,
        automatic: accelerated,
        pending: false,
        frequency: 8,
        actualFrequency: 0,
        oscillating: false,
      },
      components:
        root === undefined
          ? {
              a: { control: "input", input: "10x1", ports: [] },
              b: { control: "input", input: "1", ports: [] },
              c: { control: "input", input: "0", ports: [] },
              d: { control: "input", input: "1", ports: [] },
              e: { control: "input", input: "1", ports: [] },
            }
          : {
              b: {
                control: "input",
                input: root === "0" ? "1" : "0",
                ports: [],
              },
            },
      paint: { wires: {}, dots: {}, components: {}, ops: [], lists: [] },
      timing: { captureMs: 1, encodeMs: 1 },
    });
  let serial = 0;
  let deferRun = false;
  let delayedRun: (() => void) | undefined;
  const launch = () => {
    const run: RunInfo = {
      documentId: "root",
      documentName: "demo.circ",
      documentPath: null,
      revision: shown().doc!.revision,
      rootCircuit: "main",
      runId: String(++serial),
      startedAt: serial,
      runtime: "current",
      ...(accelerated ? { engine: "rust" as const } : {}),
    };
    const announce = () => {
      sim.onEvent({ kind: "run", run });
      frame(run.runId);
    };
    if (deferRun) delayedRun = announce;
    else announce();
    return run;
  };
  const end = (
    reasonCode: "revision-changed" | "stopped" = "revision-changed",
  ) =>
    sim.onEvent({
      kind: "ended",
      ended: {
        runId: String(serial),
        documentId: "root",
        rootCircuit: "main",
        at: serial,
        reasonCode,
      },
    });
  const g = globalThis as any;
  const previous = g.__command;
  const calls: Request[] = [];
  const debounce = () =>
    new Promise<void>((resolve) => setTimeout(resolve, 300));
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  let gate: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let refuse = false;
  g.__command = async (request: Request) => {
    calls.push(request);
    if (request.op === "simulationStop") {
      delayedRun?.();
      delayedRun = undefined;
      end("stopped");
      return { stopped: true };
    }
    if (request.op === "simulationCommand") {
      assert.equal(request.runId, simulation.getState().run?.runId);
      return { commandSequence: 2 };
    }
    if (gate) await gate.promise;
    if (refuse) throw new Error("refresh failed");
    return launch();
  };
  try {
    launch();
    end();
    frame(); // A late event while idle cannot color the new revision.
    assert.equal(simulation.getState().frame, null);
    edit(
      "two",
      pins.filter((p) => p.id !== "b"),
    );
    await flush();
    edit("three", [
      pins[0],
      pins[1],
      pin("c", "2"),
      { ...pins[3], attributes: { output: "true" } },
      { ...pins[4], attributes: { label: "changed" } },
    ]);
    await flush();
    edit("four");
    await debounce();
    assert.deepEqual(calls, [
      {
        op: "simulationRefresh",
        engine: "auto",
        documentId: "root",
        revision: "four",
        circuit: "main",
        previousRunId: "1",
        automatic: false,
        frequency: 8,
        pins: { a: "10x1" },
      },
    ]);
    assert.match(notices.getState().notice, /重置/);
    assert.equal(simulation.getState().run?.revision, "four");

    // While the old edit is loading, a later one supersedes it. The
    // rejected attempt must not retry the old revision or show its error.
    calls.length = 0;
    gate = Promise.withResolvers<void>();
    edit("five");
    end();
    await debounce();
    assert.equal(calls.length, 1);
    edit("six");
    gate.reject(new Error("obsolete"));
    gate = undefined;
    await flush();
    assert.equal(simulation.getState().error, "");
    await debounce();
    assert.equal(calls.length, 2);
    assert.equal(simulation.getState().run?.revision, "six");

    calls.length = 0;
    end();
    edit("seven");
    await flush();
    assert(await sim.run(shown(), "stop"));
    await debounce();
    assert.equal(calls.length, 0);
    launch();
    end();
    edit("eight");
    gate = Promise.withResolvers<void>();
    await debounce();
    assert(await sim.run(shown(), "stop"));
    gate.resolve();
    gate = undefined;
    await flush();
    assert.deepEqual(calls.at(-1), {
      op: "simulationStop",
      runId: String(serial),
    });
    assert.equal(simulation.getState().run, null);

    // Stop while the host is starting, then immediately start the same
    // root. Both orders of reply and first event must retire the old run.
    launch();
    for (const order of ["event-first", "reply-first", "refused"]) {
      calls.length = 0;
      end();
      edit(order);
      const oldId = String(serial + 1);
      deferRun = order === "reply-first";
      if (!deferRun) gate = Promise.withResolvers<void>();
      const original = sim.run(shown(), "start");
      await flush();
      deferRun = false;
      assert(await sim.run(shown(), "stop"));
      const restart = sim.run(shown(), "start");
      if (order === "refused") gate!.reject(new Error("cancelled"));
      else gate?.resolve();
      gate = undefined;
      assert(!(await original));
      assert(await restart);
      assert.deepEqual(
        calls.map((r) => r.op),
        [
          "simulationRefresh",
          ...(order === "refused" ? [] : ["simulationStop"]),
          "simulationStart",
        ],
      );
      if (order !== "refused")
        assert.deepEqual(calls[1], { op: "simulationStop", runId: oldId });
      assert.equal(simulation.getState().run?.runId, String(serial));
      assert.equal(simulation.getState().error, "");
    }

    // Propagation was paused. The next key and a frequency change belong
    // to the refreshed run, even if its first frame has not arrived yet.
    calls.length = 0;
    end();
    edit("controls");
    assert(await sim.changeFrequency(shown(), 32));
    gate = Promise.withResolvers<void>();
    const toggle = sim.run(shown(), "toggle-propagation");
    await flush();
    const configure = sim.changeFrequency(shown(), 16);
    gate.resolve();
    gate = undefined;
    assert(await toggle);
    assert(await configure);
    assert(calls[0].op === "simulationRefresh");
    assert.equal(calls[0].frequency, 32);
    assert.deepEqual(calls.slice(1), [
      {
        op: "simulationCommand",
        runId: String(serial),
        command: { kind: "toggle-propagation" },
      },
      {
        op: "simulationCommand",
        runId: String(serial),
        command: { kind: "configure", frequency: 16 },
      },
    ]);
    assert.deepEqual(sim.speedFor("root"), { limit: 16, full: false });

    // Undo restores the content hash but not the host's source snapshot.
    calls.length = 0;
    end();
    edit("undo");
    gate = Promise.withResolvers<void>();
    const obsolete = sim.run(shown(), "start");
    await flush();
    edit("temporary");
    edit("undo");
    gate.reject(new Error("stale snapshot"));
    gate = undefined;
    assert(!(await obsolete));
    assert.equal(simulation.getState().error, "");
    await debounce();
    assert.deepEqual(
      calls.map((r) => r.op),
      ["simulationRefresh", "simulationRefresh"],
    );
    assert.equal(simulation.getState().run?.revision, "undo");

    // While viewing a child, the panel can still change a root pin.
    // A child with the same pin id and a stale run must not overwrite it.
    for (const bit of ["0", "1"]) {
      calls.length = 0;
      frame(String(serial), bit);
      frame(String(serial - 1), bit === "0" ? "1" : "0");
      end();
      edit("child-" + bit);
      await debounce();
      assert.equal(calls.length, 1);
      assert(calls[0].op === "simulationRefresh");
      assert.deepEqual(calls[0].pins, {
        a: "10x1",
        b: bit,
        c: "0",
        d: "1",
        e: "1",
      });
    }

    calls.length = 0;
    end();
    edit("nine");
    refuse = true;
    await debounce();
    assert.equal(simulation.getState().error, "refresh failed");
    assert(!simulation.getState().ended?.refreshing);
    edit("ten");
    await debounce();
    assert.equal(calls.length, 1);
    launch();
    end();
    documents.getState().setDocs([]);
    documents.getState().setDocs([doc("ten")]);
    await debounce();
    assert.equal(
      calls.length,
      1,
      "reopening the same id cannot revive the old run",
    );
    // A quick local run can refresh earlier. If a second edit overtakes
    // that attempt, the remaining segments get the full coalescing delay.
    calls.length = 0;
    refuse = false;
    accelerated = true;
    simulation.setState({ engineChoice: "auto" });
    assert(await sim.run(shown(), "start"));
    await debounce();
    const beforeFullDelay = () =>
      new Promise<void>((resolve) => setTimeout(resolve, 175));
    gate = Promise.withResolvers<void>();
    end();
    edit("branch");
    await flush();
    await beforeFullDelay();
    assert.deepEqual(
      calls.map((r) => r.op),
      ["simulationStart", "simulationRefresh"],
    );
    edit("segment");
    gate.reject(new Error("newer revision"));
    gate = undefined;
    await flush();
    await beforeFullDelay();
    assert.equal(calls.length, 2);
    edit("junction");
    await debounce();
    assert.equal(calls.length, 3);
    assert.equal(simulation.getState().run?.revision, "junction");
    assert.equal(simulation.getState().error, "");
    // The refresh completed on the host, but its event stream was
    // delivered after the next edit reply. One switch changed width.
    calls.length = 0;
    deferRun = true;
    end();
    edit("opening");
    await debounce();
    assert.equal(calls.length, 1);
    edit("resized", [pin("a", "2"), ...pins.slice(1)]);
    deferRun = false;
    assert(delayedRun);
    delayedRun();
    delayedRun = undefined;
    end();
    await debounce();
    assert.equal(calls.length, 2);
    assert(calls[1].op === "simulationRefresh");
    assert.equal(calls[1].revision, "resized");
    assert.deepEqual(calls[1].pins, { b: "1", c: "0", d: "1", e: "1" });

    console.log(
      "PASS: edits coalesce, stable inputs survive, stale starts yield, stop and failure stay idle",
    );
  } finally {
    gate?.resolve();
    cleanup();
    g.__command = previous;
  }
}
