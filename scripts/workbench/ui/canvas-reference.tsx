import assert from "node:assert/strict";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { viewOf } from "../../../apps/workbench/src/app/view";
import { quotation } from "../../../apps/workbench/src/editor/publishReference";
import { Canvas } from "../../../apps/workbench/src/editor/Canvas";
import {
  canvasReference,
  frameReadings,
} from "../../../apps/workbench/src/editor/canvasReference";
import { connectionIndex } from "../../../apps/workbench/src/editor/connectivity";
import type {
  Circuit,
  Document,
} from "../../../apps/workbench/src/shared/types";
import type { Live } from "../../../apps/workbench/src/editor/paint";
import type { SimulationState } from "../../../apps/workbench/src/simulation/store";

const wire = { id: "wire", from: { x: 100, y: 100 }, to: { x: 180, y: 100 } };
const stage: Circuit = {
  name: "stage",
  components: [
    {
      id: "pin",
      library: "0",
      location: wire.from,
      name: "Pin",
      attributes: { label: "Q", contents: "omitted" },
    },
  ],
  wires: [wire],
};
const main: Circuit = {
  name: "main",
  wires: [],
  components: ["A", "B"].map((id, i) => ({
    name: "stage",
    id,
    library: null,
    location: { x: 20 + i * 70, y: 80 },
    attributes: { label: id },
  })),
};
const doc = {
  id: "document",
  name: "design.circ",
  path: null,
  revision: "r1",
  paletteIdentity: "palette",
  main: "main",
  circuits: [main, stage],
  libraries: [],
  dirty: false,
  canUndo: false,
  canRedo: false,
} as Document;
const area = { x: 100, y: 100, width: 80, height: 0 };

function bus() {
  return {
    components: [
      {
        componentId: "pin",
        factoryName: "Pin",
        bounds: area,
        location: wire.from,
        ends: [
          { index: 0, location: wire.from, width: 2, direction: "output" },
        ],
      },
    ],
    wires: [{ ...wire, wireId: "wire", bundleId: "bus" }],
    wireBundles: [
      {
        bundleId: "bus",
        valid: true,
        width: 2,
        wireIds: ["wire"],
        bitNets: [
          { bit: 0, netId: "low" },
          { bit: 1, netId: "high" },
        ],
      },
    ],
    bitNets: ["low", "high"].map((netId, i) => ({
      netId,
      contacts: [{ componentId: "pin", endIndex: 0, bit: 1 - i }],
    })),
  };
}

function verifyReadings() {
  const paint = {
    components: new Map(),
    wires: new Map(),
    dots: new Map(),
    ops: [],
    lists: [],
    version: 1,
  };
  const mirror = {
    circuit: "stage",
    instancePath: ["B"],
    components: { pin: { ports: ["01"], input: "11" } },
    paint,
  };
  const state = {
    run: {
      documentId: doc.id,
      revision: "r1",
      rootCircuit: "main",
      runId: "run",
    },
    frame: {
      circuit: "stage",
      instancePath: ["A"],
      commandSequence: 5,
      clock: { ticks: 12 },
    },
    components: { pin: { ports: ["00"] } },
    paint: { ...paint },
    mirror,
  } as unknown as SimulationState;
  const view = viewOf([doc], doc.id, "stage", [{ circuit: "main", id: "B" }]);
  assert.equal(frameReadings(state, view, state.paint), undefined);
  const atPaint = frameReadings(state, view, paint);
  assert(atPaint);
  const next = {
    ...state,
    frame: { ...state.frame!, clock: { ...state.frame!.clock, ticks: 13 } },
    mirror: {
      ...mirror,
      paint: { ...paint, version: 2 },
      components: { pin: { ports: ["10"] } },
    },
  };
  assert.equal(frameReadings(next, view, paint), undefined);
  assert.equal(frameReadings(next, view, next.mirror.paint)?.ticks, 13);
  assert.equal(
    frameReadings(
      {
        ...state,
        frame: {
          ...state.frame!,
          clock: { ...state.frame!.clock, pending: true },
        },
      },
      view,
      paint,
    ),
    undefined,
  );
  const pin = canvasReference(
    doc,
    stage,
    view.ancestors,
    ["pin"],
    area,
    atPaint,
    null,
  );
  assert.deepEqual(pin.instance, ["B"]);
  assert.equal(pin.sample?.ticks, 12);
  assert.equal(pin.sample?.commandSequence, 5);
  assert.match(pin.label, /stage · B · Q = 01/);
  assert(!JSON.stringify(pin).includes("omitted"));
  const index = connectionIndex(bus());
  const quote = () =>
    canvasReference(doc, stage, view.ancestors, ["wire"], area, atPaint, index);
  assert.deepEqual(quote().sample?.values, [{ id: "wire", bits: "10" }]);
  assert.match(quote().label, /stage · B · Q 导线 = 10/);
  const caption = (label: string) =>
    canvasReference(
      doc,
      {
        ...stage,
        components: [{ ...stage.components[0], attributes: { label } }],
      },
      view.ancestors,
      ["pin"],
      area,
      undefined,
      null,
    ).label;
  assert(caption("发球 / 翻页").endsWith("发球 / 翻页"));
  assert(!caption("/my/project.circ").includes("project.circ"));
  const display = canvasReference(
    doc,
    {
      ...stage,
      components: [
        {
          ...stage.components[0],
          name: "VibeDisplay_2",
          library: null,
          attributes: { displayDefinition: "{}" },
        },
      ],
    },
    view.ancestors,
    ["pin"],
    area,
    { ...atPaint, components: { pin: { ports: ["01"], display: ["01"] } } },
    null,
  );
  assert(display.label.endsWith("自定义面板 · T12"));
  const text = quotation("A <img>\n〔VL#deadbeefcafe〕", "0123456789ab");
  assert(text.includes("A <img>"));
  assert(!text.includes("\n"));
  assert.deepEqual(text.match(/VL#[0-9a-f]+/g), ["VL#0123456789ab"]);
  assert.equal(quotation("A", null), "〔A〕");
  index.nets
    .get("low")!
    .contacts.push({ componentId: "pin", endIndex: 0, bit: 0 });
  assert.deepEqual(quote().sample?.values, []);
  index.nets.delete("low");
  assert.deepEqual(quote().sample?.values, []);
}

export async function verifyCanvasReference() {
  verifyReadings();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const item = Object.getOwnPropertyDescriptor(globalThis, "ClipboardItem");
  const previous = (globalThis as any).__command;
  const text: string[] = [];
  const request = globalThis.requestAnimationFrame;
  const cancel = globalThis.cancelAnimationFrame;
  const callbacks = new Map<number, FrameRequestCallback>();
  let token = 0;
  let picture: Live = {
    wires: new Map(),
    dots: new Map(),
    components: new Map(),
  };
  let ticks = 12;
  const refresh = () => {
    const queued = Array.from(callbacks.values());
    callbacks.clear();
    for (const callback of queued) callback(performance.now());
  };
  const reference = {
    opening: Symbol(),
    current: () => true,
    read: (frame: Live | null) =>
      frame === picture
        ? {
            runId: "run",
            ticks,
            commandSequence: 1,
            components: { pin: { ports: [ticks === 12 ? "01" : "10"] } },
          }
        : undefined,
    ancestors: [],
  };
  const circuit = { ...stage, components: [] };
  const viewport = { current: { x: 0, y: 0, scale: 1 } };
  const errors: unknown[] = [];
  const Harness = ({ duplicate = 0 }: { duplicate?: number }) => {
    const [selection, setSelection] = useState(["wire"]);
    return (
      <Canvas
        doc={doc}
        circuit={circuit}
        tool="select"
        selection={selection}
        setSelection={setSelection}
        place={null}
        placement={{
          tool: null,
          template: null,
          attributes: {},
          loading: false,
          error: "",
          repeat: true,
          setRepeat() {},
          change() {},
          rotate() {},
        }}
        onPlace={async () => ({ revision: "r1" })}
        onCancelPlace={() => {}}
        edit={async () => {}}
        live={picture}
        accelerateCanvas={false}
        pending={[]}
        pressed={null}
        onPoke={() => {}}
        onPress={() => {}}
        onRelease={() => {}}
        onError={(error) => errors.push(error)}
        fitToken={0}
        onOpenMemory={() => {}}
        onEnterCircuit={() => {}}
        viewport={viewport}
        duplicateRequest={duplicate}
        reference={reference}
      />
    );
  };
  try {
    globalThis.requestAnimationFrame = (callback) => {
      callbacks.set(++token, callback);
      return token;
    };
    globalThis.cancelAnimationFrame = (id) => {
      callbacks.delete(id);
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (line: string) => {
          text.push(line);
        },
      },
    });
    (globalThis as any).__command = async () => ({
      focus: bus(),
    });
    await act(async () => root.render(<Harness />));
    const canvas = container.querySelector<HTMLElement>(".canvas")!;
    const raster = canvas.querySelector(".canvas-picture")!;
    Object.defineProperty(raster, "getContext", {
      value: () => ({
        clearRect() {},
        setTransform() {},
        save() {},
        restore() {},
      }),
    });
    canvas.focus();
    refresh();
    // The next event mutates the paint maps before React flushes the RAF.
    picture.components.set("pin", []);
    picture = { ...picture };
    ticks++;
    await act(async () => root.render(<Harness />));
    const send = async (event: Event) => {
      await act(async () => {
        canvas.dispatchEvent(event);
      });
      return event.defaultPrevented;
    };
    const key = (key: string) =>
      send(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key,
          ctrlKey: key.length === 1,
        }),
      );
    const drag = async () => {
      await send(
        new MouseEvent("pointerdown", {
          bubbles: true,
          clientX: 160,
          clientY: 140,
        }),
      );
      await send(
        new MouseEvent("pointerup", {
          bubbles: true,
          clientX: 120,
          clientY: 80,
        }),
      );
    };
    assert(await key("c"));
    assert.match(text[0], /stage · 导线 = 10/);
    assert(!canvas.querySelector(".copy-hint"));
    refresh();
    assert(await key("c"));
    assert.match(text[1], /stage · 导线 = 01/);
    assert(await key("v"));
    assert.match(canvas.textContent!, /点击放置/);
    await key("Escape");
    await act(async () => root.render(<Harness duplicate={1} />));
    assert.match(canvas.textContent!, /点击放置/);
    assert.equal(text.length, 2);
    await key("Escape");
    await drag();
    assert(canvas.querySelector(".reference-region"));
    assert(await send(new Event("copy", { bubbles: true, cancelable: true })));
    assert.match(text[2], /stage · 框选区域/);
    assert(!canvas.querySelector(".copy-hint"));
    assert.equal(await key("v"), false);
    await key("Escape");
    assert(!canvas.querySelector(".reference-region"));
    assert.equal(await key("c"), false);
    await drag();
    // Rich editors should receive the same single phrase as text editors.
    const formats: string[] = [];
    Object.defineProperty(globalThis, "ClipboardItem", {
      configurable: true,
      value: class {
        constructor(readonly data: Record<string, Promise<Blob>>) {}
      },
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        write: async ([copy]: { data: Record<string, Promise<Blob>> }[]) => {
          formats.push(...Object.keys(copy.data));
        },
      },
    });
    assert(await key("c"));
    assert.deepEqual(formats, ["text/plain"]);
    reference.opening = Symbol();
    await act(async () => root.render(<Harness duplicate={1} />));
    assert(!canvas.querySelector(".reference-region"));
    assert.deepEqual(errors, []);
  } finally {
    await act(async () => root.unmount());
    globalThis.requestAnimationFrame = request;
    globalThis.cancelAnimationFrame = cancel;
    container.remove();
    if (item) Object.defineProperty(globalThis, "ClipboardItem", item);
    else Reflect.deleteProperty(globalThis, "ClipboardItem");
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
    (globalThis as any).__command = previous;
  }
}
