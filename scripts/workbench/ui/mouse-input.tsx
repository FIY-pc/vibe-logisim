import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { currentView } from "../../../apps/workbench/src/app/view";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { mouseReading } from "../../../apps/workbench/src/simulation/store";
import { MouseSurface } from "../../../apps/workbench/src/display/canvas/MouseControl";
import {
  blankDisplay,
  placeDisplay,
} from "../../../apps/workbench/src/display/device";
import {
  mouseGroups,
  mousePlacement,
} from "../../../apps/workbench/src/peripherals/mouse";
import { mousePortsFor } from "../../../apps/workbench/src/peripherals/pointer";
import type {
  Command,
  Request,
  RunInfo,
} from "../../../sdk/typescript/index.ts";
import type { Document } from "../../../apps/workbench/src/shared/types";

// All three sheets deliberately reuse the same terminal ids. The artwork
// remains on the root while the camera alternates between two child instances.
export async function verifyMouseInput() {
  const wb = createWorkbench();
  const {
    stores,
    actions: { simulation: sim },
  } = wb;
  const { documents, editor, simulation, notices } = stores;
  const view = () => currentView(stores);
  const placement = mousePlacement("0", { x: 200, y: 100 });
  assert(placement.kind === "batch");
  const parts = placement.edits.map((p, i) => {
    assert(p.kind === "place");
    return { ...p, id: ["x", "y", "buttons", "valid"][i] };
  });
  const screen = placeDisplay(
    { x: 500, y: 100 },
    { ...blankDisplay(), screenId: "screen" },
  );
  assert(screen.kind === "place");
  const linked = structuredClone(parts);
  linked[0].attributes.vibeMouse = JSON.stringify({
    version: 2,
    role: "x",
    attachment: { screenId: "screen", x: 0, y: 0, width: 320, height: 180 },
  });
  const instances = ["left", "right"].map((id, i) => ({
    name: "child",
    library: null,
    id,
    attributes: {},
    location: { x: 100, y: 200 + i * 100 },
  }));
  const doc = {
    id: "mouse",
    name: "mouse.circ",
    main: "main",
    revision: "one",
    path: null,
    dirty: false,
    paletteIdentity: "one",
    libraries: [{ id: "0", descriptor: "#Wiring" }],
    circuits: [
      { name: "main", wires: [], components: [...parts, ...instances] },
      {
        name: "child",
        wires: [],
        components: [...linked, { ...screen, id: "display" }],
      },
      { name: "other", wires: [], components: parts },
    ],
  } as Document;
  const group = mouseGroups(doc, parts)[0];
  const ports = mousePortsFor(group);
  const open = (circuitName: string, id?: string) =>
    editor.getState().showPath({
      circuitName,
      ancestors: id ? [{ circuit: "main", id }] : [],
    });
  const write = () => sim.canvasPointer(view(), "x", ports);
  const press = { x: 17, y: 33, buttons: 5 },
    release = { ...press, buttons: 0 };
  const commands: Command[] = [];
  let run: RunInfo,
    sequence = 0,
    root = "main",
    path: string[] = [],
    automatic = true;
  let starts = 0;
  const first = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const g = globalThis as any,
    previous = g.__command;
  documents.getState().setDocs([doc]);
  documents.getState().setActive(doc.id);
  const stop = sim.start();
  const host = document.createElement("div");
  document.body.append(host);
  const ui = createRoot(host);
  const frame = () =>
    sim.onEvent({
      kind: "frame",
      runId: run.runId,
      rootCircuit: root,
      instancePath: path,
      circuit: path.length ? "child" : root,
      peripheral: {
        display: "",
        commit: "",
        committed: false,
        limitReached: false,
        captured: null,
        ports: [],
        generation: 1,
        pins: Object.fromEntries(
          parts.map((p) => [
            p.id,
            { input: true, bits: "1".repeat(Number(p.attributes.width)) },
          ]),
        ),
      },
      full: true,
      commandSequence: sequence,
      clock: {
        ticks: 0,
        running: false,
        automatic,
        pending: false,
        frequency: 2,
        actualFrequency: 0,
        oscillating: false,
      },
      components: { valid: { ports: ["0"] } },
      paint: { wires: {}, dots: {}, components: {}, ops: [], lists: [] },
      timing: { captureMs: 1, encodeMs: 1 },
    });
  g.__command = async (request: Request) => {
    if (request.op === "simulationStart") {
      run = {
        runId: "run" + ++starts,
        documentId: doc.id,
        documentName: doc.name,
        documentPath: null,
        revision: doc.revision,
        rootCircuit: request.circuit,
        runtime: "current",
        engine: "rust",
        startedAt: 1,
      };
      sim.onEvent({ kind: "run", run });
      first.resolve();
      await ready.promise;
      root = run.rootCircuit;
      path = [];
      frame();
      return run;
    }
    if (request.op === "simulationStop") {
      sim.onEvent({
        kind: "ended",
        ended: {
          runId: run.runId,
          documentId: doc.id,
          rootCircuit: run.rootCircuit,
          at: 2,
          reasonCode: "stopped",
        },
      });
      return { stopped: true };
    }
    if (request.op === "simulationNavigate") {
      root = request.rootCircuit ?? run.rootCircuit;
      path = request.instancePath;
    } else {
      assert.equal(request.op, "simulationCommand");
      commands.push(request.command);
      if (request.command.kind === "toggle-propagation") automatic = !automatic;
    }
    sequence++;
    frame();
    return { commandSequence: sequence };
  };
  const sample = (
    instancePath: string[],
    buttons: string,
    rootCircuit = "main",
  ) => ({
    kind: "mouse",
    rootCircuit,
    instancePath,
    componentId: "x",
    x: "00010001",
    y: "00100001",
    buttons,
    valid: "1",
  });
  const zero = (instancePath: string[], rootCircuit = "main") => ({
    ...sample(instancePath, "00000", rootCircuit),
    x: "00000000",
    y: "00000000",
    valid: "0",
  });
  try {
    open("child");
    assert.equal(await write()(press, true), null);
    assert.match(notices.getState().notice, /选择一个实例/);
    assert.equal(starts, 0);
    open("child", "left");
    const left = write();
    assert.equal(await left(release), null);
    assert.equal(starts, 0);
    const down = left(press, true);
    await first.promise;
    const up = left(release);
    ready.resolve();
    await Promise.all([down, up]);
    assert.deepEqual(commands.splice(0), [
      sample(["left"], "00101"),
      sample(["left"], "00000"),
    ]);
    assert.equal(mouseReading(simulation.getState(), view(), group.valid), "0");
    assert.equal(
      mouseReading(simulation.getState(), view(), group.x),
      undefined,
    );
    assert.equal(
      await sim.canvasPointer(view(), "x", { ...ports, version: 1 })(
        press,
        true,
      ),
      null,
    );
    open("child", "right");
    const right = write();
    await right(press, true);
    assert.equal(await left(press, true), null);
    await left(0);
    assert.deepEqual(commands.splice(0), [sample(["right"], "00101")]);

    // A panel cancellation with the same id addresses the launch root only.
    const panel = (word: typeof press | number) =>
      sim.panelCommand(simulation.getState().run!, {
        kind: "pointer",
        generation: 1,
        id: "x",
        ports,
        word,
      });
    await panel(press);
    await right(0);
    await panel(0);
    assert.deepEqual(commands.splice(0), [
      {
        kind: "drive",
        generation: 1,
        values: { x: "00010001", y: "00100001", buttons: "00101", valid: "1" },
      },
      zero(["right"]),
      {
        kind: "drive",
        generation: 1,
        values: { x: "00000000", y: "00000000", buttons: "00000", valid: "0" },
      },
    ]);
    // The enlarged display owns the same instance, including on focus loss.
    await act(async () =>
      ui.render(
        <WorkbenchProvider value={wb}>
          <div className="display-page" tabIndex={0}>
            <MouseSurface display="display" size={[320, 180]} />
          </div>
        </WorkbenchProvider>,
      ),
    );
    const pad = host.querySelector<HTMLElement>(".canvas-pointer")!;
    assert(pad);
    pad.getBoundingClientRect = () => new DOMRect(0, 0, 256, 256);
    const surface = host.querySelector<HTMLElement>(".display-page")!;
    const downOnScreen = () =>
      pad.dispatchEvent(
        new PointerEvent("pointerdown", {
          pointerType: "mouse",
          pointerId: 41,
          buttons: 3,
          clientX: 17,
          clientY: 33,
        }),
      );
    surface.focus();
    await act(async () => {
      downOnScreen();
      await sim.run(view(), "tick");
      window.dispatchEvent(new Event("blur"));
      await sim.run(view(), "tick");
    });
    assert.deepEqual(commands.splice(0), [
      sample(["right"], "00101"),
      { kind: "tick" },
      zero(["right"]),
      { kind: "tick" },
    ]);
    await act(async () => {
      downOnScreen();
      await sim.run(view(), "tick");
      surface.blur();
      await sim.run(view(), "tick");
    });
    assert.deepEqual(commands.splice(0), [
      sample(["right"], "00101"),
      { kind: "tick" },
      zero(["right"]),
      { kind: "tick" },
    ]);
    await act(async () => ui.unmount());
    open("other");
    const other = write();
    await other(press, true);
    await sim.run(view(), "toggle-propagation");
    assert.deepEqual(commands.splice(0), [
      sample([], "00101", "other"),
      zero([], "other"),
      { kind: "toggle-propagation" },
    ]);
    assert.equal(await other(press, true), null);
    assert.match(notices.getState().notice, /开启自动传播/);
    await sim.run(view(), "toggle-propagation");
    await other(press, true);
    await sim.run(view(), "stop");
    assert.equal(simulation.getState().run, null);
    await other(0);
    assert.deepEqual(commands.splice(0), [
      { kind: "toggle-propagation" },
      sample([], "00101", "other"),
    ]);

    open("main");
    const canvas = write();
    // Losing capture before the queued call reaches the transport must
    // leave no delayed press for the next gesture.
    await Promise.all([canvas(press, true), canvas(0)]);
    assert.deepEqual(commands, []);
    await canvas(press, true);
    const successor = write();
    await successor(release);
    await canvas(0);
    await successor(0);
    assert.deepEqual(commands.splice(0), [
      sample([], "00101"),
      sample([], "00000"),
      zero([]),
    ]);
    const legacy = sim.canvasPointer(view(), "x", { ...ports, version: 1 });
    await legacy(press, true);
    await legacy(0);
    assert.deepEqual(
      commands.map((c) => c.kind),
      ["drive", "drive"],
    );
    console.log(
      "PASS: instance-scoped mouse startup, release, navigation, artwork, display blur, independent roots and legacy pins",
    );
  } finally {
    ready.resolve();
    stop();
    host.remove();
    g.__command = previous;
  }
}
