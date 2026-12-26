import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { handleShortcuts } from "../../../apps/workbench/src/app/keyboard";
import { currentView } from "../../../apps/workbench/src/app/view";
import { useView } from "../../../apps/workbench/src/app/hooks";
import { CircuitWorkspace } from "../../../apps/workbench/src/editor/CircuitWorkspace";
import { usePlacement } from "../../../apps/workbench/src/editor/usePlacement";
import { revealLocation } from "../../../apps/workbench/src/editor/LocationHalo";
import { listenForLocations } from "../../../apps/workbench/src/editor/location";
import {
  activePage,
  placePage,
} from "../../../apps/workbench/src/editor/circuitPages";
import { resolvePath } from "../../../apps/workbench/src/editor/circuitPath";
import type { Document } from "../../../apps/workbench/src/shared/types";

function Drawing() {
  const { doc, circuit } = useView();
  const placement = usePlacement(doc, circuit, null);
  return <CircuitWorkspace placement={placement} />;
}

export async function verifyLocations() {
  const size = { width: 800, height: 500 };
  const port = {
    kind: "port" as const,
    id: "chip",
    port: 0,
    x: 180,
    y: 200,
    width: 0,
    height: 0,
  };
  const overview = { x: 0, y: 0, scale: 0.1 };
  assert.ok(revealLocation([port], overview, size, false).scale >= 0.5);
  const far = revealLocation(
    [port, { ...port, x: 6000 }],
    overview,
    size,
    false,
  );
  assert.ok(
    (6000 - far.x) * far.scale < size.width && (180 - far.x) * far.scale > 0,
  );
  const host = globalThis as any;
  const { __command, __nativeListen, __nativeInvoke, __desktop } = host;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const workbench = createWorkbench();
  const { actions, stores } = workbench;
  const { documents, editor, simulation } = stores;
  const wire = { id: "line", from: { x: 100, y: 100 }, to: { x: 180, y: 100 } };
  const doc = {
    id: "place-test",
    name: "circuit.circ",
    revision: "one",
    main: "main",
    path: null,
    dirty: false,
    canUndo: true,
    canRedo: false,
    libraries: [{ id: "0", descriptor: "#Wiring" }],
    circuits: [
      {
        name: "main",
        wires: [wire],
        components: ["left", "right"].map((id, i) => ({
          id,
          name: "cell",
          attributes: { label: id },
          library: null,
          location: { x: i ? -910 : 50, y: 60 },
        })),
      },
      {
        name: "cell",
        wires: [wire],
        components: [
          {
            id: "out",
            name: "Pin",
            library: "0",
            attributes: {},
            location: { x: 200, y: 100 },
          },
        ],
      },
    ],
  } as Document;
  documents.getState().update(doc);
  const page = activePage(editor.getState().pages);
  const camera = { x: 0, y: 0, scale: 1.5 };
  page.viewport.current = camera;
  actions.editor.select(currentView(stores), ["left"]);
  const selected = editor.getState().selected;
  const answers: { ticket: string; ok: boolean }[] = [];
  const requests: any[] = [];
  let receive!: (event: { payload: object }) => void;
  let disposed = false;
  host.__desktop = true;
  host.__nativeListen = (name: string, handler: typeof receive) => {
    if (name === "circuit-location") receive = handler;
    return () => {
      disposed = true;
    };
  };
  host.__nativeInvoke = async (name: string, args: any) => {
    if (name === "location_result") answers.push(args);
  };
  host.__command = async (request: any) => {
    if (["symbols", "connections"].includes(request.op)) return {};
    requests.push(request);
    if (request.op === "undo" || request.op === "redo") {
      const undo = request.op === "undo";
      const revision = undo ? "zero" : "one";
      return {
        revision,
        change: {
          ...doc,
          revision,
          base: request.revision,
          canUndo: !undo,
          canRedo: undo,
          order: ["main", "cell"],
          circuits: [],
        },
      };
    }
    return { commandSequence: requests.length };
  };
  const clock = {
    ticks: 31,
    running: true,
    automatic: true,
    pending: false,
    frequency: 2,
    actualFrequency: 2,
    oscillating: false,
  };
  simulation.setState({
    run: {
      runId: "current",
      documentId: doc.id,
      documentName: doc.name,
      documentPath: null,
      rootCircuit: "main",
      revision: doc.revision,
      startedAt: 1,
      runtime: "current",
    },
    frame: { circuit: "main", instancePath: [], commandSequence: 0, clock },
  });
  const stop = listenForLocations(stores);
  const stopSim = actions.simulation.start();
  const stopKeys = handleShortcuts(stores, actions);
  const canvas = () =>
    container.querySelector<HTMLElement>(".canvas:not([data-background])")!;
  const key = async (key: string, altKey = false) => {
    await act(async () => {
      canvas().dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          altKey,
          ctrlKey: key.length === 1,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  };
  const line = {
    kind: "wire",
    id: "line",
    x: 100,
    y: 100,
    width: 80,
    height: 0,
  };
  const visit = {
    id: doc.id,
    revision: doc.revision,
    root: "main",
    instance: [],
    circuit: "main",
    items: [line],
  };
  const branch = {
    ...visit,
    instance: ["right"],
    circuit: "cell",
    items: [
      line,
      {
        kind: "port",
        id: "out",
        port: 0,
        x: 200,
        y: 100,
        width: 0,
        height: 0,
        mark: true,
      },
    ],
  };
  const show = async (payload: object, ok = true) => {
    const ticket = String(answers.length + 1);
    await act(async () => receive({ payload: { ...payload, ticket } }));
    assert.deepEqual(answers.at(-1), { ticket, ok });
  };
  const halo = () => container.querySelector(".circuit-location");
  try {
    await act(async () =>
      root.render(
        <WorkbenchProvider value={workbench}>
          <Drawing />
        </WorkbenchProvider>,
      ),
    );
    await show(visit);
    assert.equal(halo()?.getAttribute("pointer-events"), "none");
    assert.equal(halo()?.querySelector("line")?.getAttribute("x2"), "180");
    assert.deepEqual(page.viewport.visible, camera);
    assert.equal(editor.getState().selected, selected);
    await key("Escape");
    assert(!halo());
    assert.equal(editor.getState().selected, selected);

    await show({
      ...visit,
      items: [
        {
          kind: "component",
          id: "right",
          x: -930,
          y: 50,
          width: 20,
          height: 20,
        },
      ],
    });
    assert(halo()?.querySelector("rect"));
    assert(page.viewport.visible!.x < -930);
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".location-back")!.click(),
    );
    assert.deepEqual(page.viewport.visible, camera);
    assert.deepEqual(requests, []);

    // A broken path must not silently resolve to the parent, even if an
    // object at that page has exactly the same id and coordinates.
    for (const bad of [
      { ...visit, id: "other" },
      { ...visit, revision: "old" },
      { ...visit, root: "missing" },
      { ...visit, instance: ["missing"] },
      { ...branch, instance: [] },
      { ...visit, items: [{ ...line, x: 90 }] },
      { ...visit, items: [{ ...line, id: "absent" }] },
    ])
      await show(bad, false);
    assert(!halo());
    assert.deepEqual(page.viewport.visible, camera);
    const pointer = (type: string) =>
      act(async () => {
        canvas().dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: 4,
            isPrimary: true,
            button: 1,
          }),
        );
      });
    await pointer("pointerdown");
    await show(branch, false);
    await pointer("pointerup");
    assert.equal(editor.getState().selected, selected);
    await act(async () => simulation.setState({ pressed: "left" }));
    await show(branch, false);
    await act(async () => simulation.setState({ pressed: null }));
    assert.deepEqual(requests, []);

    await show(branch);
    assert.deepEqual(currentView(stores).instance, ["right"]);
    assert.equal(halo()?.querySelector("circle")?.getAttribute("cx"), "200");
    assert.equal(halo()?.querySelectorAll("line").length, 1);
    assert.equal(editor.getState().selected, selected);
    await show({ ...branch, instance: ["left"] });
    assert.deepEqual(currentView(stores).instance, ["left"]);
    await key("ArrowLeft", true);
    assert.equal(activePage(editor.getState().pages), page);
    assert.deepEqual(page.viewport.visible, camera);
    assert.equal(editor.getState().selected, selected);
    assert.equal(simulation.getState().frame?.clock, clock);
    assert.deepEqual(
      requests.map((r) => [r.op, r.instancePath]),
      [
        ["simulationMirror", ["right"]],
        ["simulationMirror", ["left"]],
        ["simulationMirror", null],
      ],
    );

    const split = placePage(
      editor.getState().pages,
      resolvePath(doc, "main", ["right"]),
      { split: "right" },
    );
    await act(async () =>
      editor.getState().setPages({ ...split, focus: "left" }),
    );
    await show(branch);
    assert.equal(
      halo()?.closest(".circuit-pane")?.getAttribute("data-side"),
      "right",
    );
    assert.equal(editor.getState().pages.focus, "left");
    assert.equal(editor.getState().selected, selected);
    await show({ ...branch, instance: ["left"] });
    assert.equal(editor.getState().pages.focus, "left");
    assert.equal(editor.getState().pages.right?.shown.ancestors[0].id, "left");
    await key("Escape");
    assert.equal(editor.getState().pages.right?.shown.ancestors[0].id, "right");
    assert(!halo());
    await show(visit);
    await key("z");
    assert.equal(currentView(stores).doc?.revision, "zero");
    assert(!halo());
    await key("y");
    assert.equal(currentView(stores).doc?.revision, doc.revision);
    assert(
      !halo(),
      "returning to the same revision must not revive the location",
    );

    await show(branch);
    await act(async () =>
      actions.navigation.enterCircuit(currentView(stores), "cell", "left"),
    );
    assert(!halo());
    assert.deepEqual(currentView(stores).instance, ["left"]);
    assert.deepEqual(
      requests
        .filter((r) => r.op === "simulationNavigate")
        .map((r) => r.instancePath),
      [["left"]],
    );
    assert(
      requests.every((r) =>
        ["simulationMirror", "simulationNavigate", "undo", "redo"].includes(
          r.op,
        ),
      ),
    );
  } finally {
    stop();
    stopSim();
    stopKeys();
    await act(async () => root.unmount());
    container.remove();
    Object.assign(host, {
      __command,
      __desktop,
      __nativeListen,
      __nativeInvoke,
    });
  }
  assert(disposed);
}
