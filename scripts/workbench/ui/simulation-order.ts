import assert from "node:assert/strict";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { currentView } from "../../../apps/workbench/src/app/view";
import type {
  Component,
  Document,
} from "../../../apps/workbench/src/shared/types";
import type { RunInfo } from "../../../apps/workbench/src/generated/RunInfo";
import type { Request } from "../../../apps/workbench/src/generated/Request";

export async function verifySimulationOrder() {
  const g = globalThis as any;
  const previous = g.__command;
  const { actions, stores } = createWorkbench();
  const sim = actions.simulation;
  const pin = { id: "c100_100", name: "Pin", attributes: {} } as Component;
  const docs = ["first", "second"].map(
    (id) =>
      ({
        id,
        name: id + ".circ",
        main: "main",
        path: null,
        libraries: [],
        revision: "same",
        circuits: [{ name: "main", components: [pin], wires: [] }],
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
      full: true,
      circuit: "main",
      instancePath: [],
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
  g.__command = async (request: Request) => {
    if (request.op === "simulationStart") {
      log.push("start " + request.documentId);
      if (startCount === 0) {
        started.resolve();
        await resume.promise;
      }
      if (failStart) throw new Error("start refused");
      end();
      sequence = 0;
      active = {
        runId: "run-" + startCount,
        documentId: request.documentId,
        documentName: request.documentId + ".circ",
        documentPath: null,
        revision: request.revision,
        rootCircuit: request.circuit,
        runtime: "current",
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
    assert.equal(request.op, "simulationCommand");
    assert(active);
    assert.equal(request.runId, active.runId);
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
    const firstClick = sim.poke(shown(), pin, point);
    await started.promise;
    show("second");
    await sim.poke(shown(), pin, point);
    assert.match(notices.getState().notice, /正在启动/);
    show("first");
    const secondClick = sim.poke(shown(), pin, point);
    resume.resolve();
    await Promise.all([firstClick, secondClick]);
    assert.deepEqual(log, ["start first", "poke first", "poke first"]);
    log.length = 0;
    await Promise.all([
      sim.poke(shown(), pin, point),
      sim.poke(shown(), pin, point),
      sim.run(shown(), "tick"),
    ]);
    assert.deepEqual(log, ["poke first", "poke first", "tick first"]);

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
    active = { ...saved, runId: "replacement" };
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
    console.log(
      "PASS: delayed starts, rapid clicks, held buttons and retries keep their own simulation target",
    );
  } finally {
    resume.resolve();
    stop();
    g.__command = previous;
  }
}
