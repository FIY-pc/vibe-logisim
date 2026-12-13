import assert from "node:assert/strict";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { viewOf } from "../../../apps/workbench/src/app/view";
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
        revision: "same",
        circuits: [{ name: "main", components: [pin], wires: [] }],
      }) as Document,
  );
  const [first, second] = docs.map((doc) => {
    stores.documents.getState().update(doc);
    return viewOf(docs, doc.id, doc.main, []);
  });
  const point = { x: 100, y: 100 };
  const log: string[] = [];
  let active: RunInfo | null = null;
  let startCount = 0;
  let failStart = false;
  let onStarted: (() => void) | undefined;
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
      if (active)
        sim.onEvent({
          kind: "ended",
          ended: { documentId: active.documentId } as any,
        });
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
      onStarted?.();
      return active;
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
    return { commandSequence: 1 };
  };
  try {
    // Both documents have the same revision and a pin at the same point.
    const firstClick = sim.poke(first, pin, point);
    await started.promise;
    const secondClick = sim.poke(second, pin, point);
    resume.resolve();
    await Promise.all([firstClick, secondClick]);
    assert.deepEqual(log, [
      "start first",
      "poke first",
      "start second",
      "poke second",
    ]);
    log.length = 0;
    const clicks = [
      sim.poke(first, pin, point),
      sim.poke(first, pin, point),
      sim.run(first, "tick"),
    ];
    await Promise.all(clicks);
    assert.deepEqual(log, [
      "start first",
      "poke first",
      "poke first",
      "tick first",
    ]);

    log.length = 0;
    const firstSeen = Promise.withResolvers<void>();
    onStarted = firstSeen.resolve;
    const switches = [
      sim.poke(second, pin, point),
      sim.poke(first, pin, point),
      sim.poke(second, pin, point),
    ];
    await firstSeen.promise;
    onStarted = undefined;
    switches.push(sim.poke(second, pin, point));
    await Promise.all(switches);
    assert.deepEqual(log, [
      "start second",
      "poke second",
      "start first",
      "poke first",
      "start second",
      "poke second",
      "poke second",
    ]);
    await sim.run(first, "start");
    log.length = 0;
    const button = { ...pin, name: "Button" };
    sim.press(second, button);
    await sim.run(second, "tick");
    sim.release();
    await sim.run(second, "tick");
    assert.deepEqual(log, [
      "start second",
      "button 1 second",
      "tick second",
      "button 0 second",
      "tick second",
    ]);

    log.length = 0;
    failStart = true;
    assert.equal(await sim.setInput(first, pin, "1"), false);
    assert.equal(stores.simulation.getState().error, "start refused");
    assert.deepEqual(log, ["start first"]);
    failStart = false;
    assert.equal(await sim.setInput(first, pin, "0"), true);
    assert.deepEqual(log, ["start first", "start first", "input first"]);
    assert.equal(stores.simulation.getState().error, "");
    console.log(
      "PASS: delayed starts, rapid clicks, held buttons and retries keep their own simulation target",
    );
  } finally {
    resume.resolve();
    g.__command = previous;
  }
}
