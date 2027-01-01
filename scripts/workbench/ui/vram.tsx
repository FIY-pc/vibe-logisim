import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { pickOption } from "./workbench";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { currentView, viewOf } from "../../../apps/workbench/src/app/view";
import {
  blankDisplay,
  displayDefinition,
  displayLabel,
  displaySymbol,
  isVramDisplay,
  placeDisplay,
  type DisplayDefinition,
} from "../../../apps/workbench/src/display/device";
import {
  pixelColor,
  textCell,
  vramCells,
  vramDefinition,
  vramSize,
  type Vram,
} from "../../../apps/workbench/src/display/vram";
import { configureVram } from "../../../apps/workbench/src/display/canvas/editScreen";
import {
  DisplayInspector,
  Screen,
} from "../../../apps/workbench/src/display/canvas/Screen";
import { DisplayPage } from "../../../apps/workbench/src/display/canvas/DisplayPage";
import { parseDisplay } from "../../../apps/workbench/src/display/studio/definition";
import { buildScene } from "../../../apps/workbench/src/editor/paint";
import { canvasReference } from "../../../apps/workbench/src/editor/canvasReference";
import { instrumentGroups } from "../../../apps/workbench/src/editor/palette";
import {
  preparePaste,
  snapshot,
} from "../../../apps/workbench/src/editor/useCanvasClipboard";
import {
  mouseGroups,
  mousePlacement,
} from "../../../apps/workbench/src/peripherals/mouse";
import type {
  Component,
  Document,
  Edit,
  Wire,
} from "../../../apps/workbench/src/shared/types";

function part(definition: DisplayDefinition): Component {
  const placed = placeDisplay({ x: 300, y: 120 }, definition);
  assert(placed.kind === "place");
  return { ...placed, id: "screen" };
}
function file(components: Component[], wires: Wire[] = []): Document {
  return {
    id: "vram",
    name: "display.circ",
    path: null,
    revision: "one",
    paletteIdentity: "one",
    dirty: false,
    canUndo: false,
    canRedo: false,
    main: "main",
    libraries: [{ id: "0", descriptor: "#Wiring" }],
    circuits: [{ name: "main", components, wires }],
  } as Document;
}

function verifyFormats() {
  assert.deepEqual(blankDisplay("pixel").vram, {
    kind: "pixel",
    width: 64,
    height: 64,
    bits: 8,
  });
  assert.deepEqual(blankDisplay("text").vram, {
    kind: "text",
    width: 40,
    height: 25,
    bits: 8,
  });
  assert(!isVramDisplay(part(blankDisplay())));
  for (const [kind, w, h, address, pixels] of [
    ["pixel", 32, 32, 10, [160, 160]],
    ["pixel", 64, 64, 12, [192, 192]],
    ["pixel", 128, 64, 13, [256, 128]],
    ["pixel", 128, 96, 14, [256, 192]],
    ["text", 32, 16, 9, [256, 256]],
    ["text", 40, 25, 10, [320, 400]],
    ["text", 80, 25, 11, [640, 400]],
  ] as const) {
    for (const bits of kind === "pixel" ? [1, 4, 8, 16] : [8, 16]) {
      const spec: Vram = { kind, width: w, height: h, bits };
      const drawing = vramDefinition(spec);
      assert.deepEqual(vramSize(spec), pixels);
      assert.deepEqual(
        displayDefinition(structuredClone(part(drawing))),
        drawing,
      );
      assert.throws(() => parseDisplay(JSON.stringify(drawing)), /显存屏/);
      assert.deepEqual(
        drawing.inputs.map((p) => p.name),
        ["Addr", "Data", "WE", "Clk", "Clr"],
      );
      assert.deepEqual(
        displaySymbol(drawing).ports.map(({ x, y, width, direction }) => [
          x,
          y,
          width,
          direction,
        ]),
        [address, bits, 1, 1, 1].map((n, i) => [0, i * 20, n, "input"]),
      );
      const first = bits === 1 ? "1" : "f".repeat(bits / 4);
      const raw = first.padEnd(first.length * w * h, "0");
      const cells = vramCells(spec, raw)!;
      assert.equal(cells[0], 2 ** bits - 1);
      assert.equal(cells.at(-1), 0);
      assert(!vramCells(spec, raw.slice(1)));
      assert(!vramCells(spec, (bits === 1 ? "2" : "x") + raw.slice(1)));
    }
  }
  const base = blankDisplay("pixel");
  for (const invalid of [
    { ...base, vram: { ...base.vram!, bits: 3 } },
    { ...base, size: [64, 64] as [number, number] },
    { ...base, inputs: base.inputs.slice().reverse() },
    { ...base, layers: [{}] },
    { ...base, update: { onChange: "Clk" } },
  ]) {
    const broken = part(invalid);
    assert.equal(displayDefinition(broken), null);
    assert(isVramDisplay(broken));
  }
  for (const [bits, value, rgb] of [
    [1, 1, 0xffffff],
    [4, 6, 0xaa5500],
    [8, 0xe0, 0xff0000],
    [8, 0x1c, 0x00ff00],
    [8, 3, 0x0000ff],
    [8, 0x25, 0x242455],
    [16, 0xf800, 0xff0000],
    [16, 0x07e0, 0x00ff00],
    [16, 0x1f, 0xff],
  ])
    assert.equal(pixelColor(value, bits), rgb);
  assert.deepEqual(textCell(0x41, 8), {
    char: "A",
    foreground: 7,
    background: 0,
  });
  assert.deepEqual(textCell(0x1f7e, 16), {
    char: "~",
    foreground: 15,
    background: 1,
  });
  assert.deepEqual(textCell(0x4b7f, 16), {
    char: " ",
    foreground: 11,
    background: 4,
  });
}

function verifyCopy() {
  const panel = part({
    ...blankDisplay("pixel"),
    screenId: "first",
    screen: { x: 90, y: 10, extent: 200 },
  });
  const mouse = mousePlacement("0", { x: 90, y: 100 });
  assert(mouse.kind === "batch");
  const sources = mouse.edits.map((entry, i) => {
    assert(entry.kind === "place");
    return { ...entry, id: "m" + i };
  });
  sources[0].attributes.vibeMouse = JSON.stringify({
    version: 2,
    role: "x",
    attachment: { screenId: "first", x: 0, y: 0, width: 192, height: 192 },
  });
  const doc = file([panel, ...sources]);
  const circuit = doc.circuits[0];
  const view = viewOf([doc], doc.id, "main", []);
  const picture = displaySymbol(displayDefinition(panel)!);
  const scene = buildScene(
    circuit,
    () => ({ picture, definition: null, error: "" }),
    new Set(),
  );
  const copied = preparePaste(
    doc,
    circuit,
    snapshot(
      doc,
      circuit,
      scene,
      circuit.components.map((p) => p.id),
    )!,
  ).components;
  const clone = displayDefinition(copied[0])!;
  assert.notEqual(clone.screenId, "first");
  assert.deepEqual(clone.vram, blankDisplay("pixel").vram);
  assert.equal(
    mouseGroups(doc, copied)[0].data.attachment?.screenId,
    clone.screenId,
  );
  assert.deepEqual(clone.screen, { x: 90, y: 10, extent: 200 });
  const change = configureVram(view, panel, {
    kind: "pixel",
    width: 32,
    height: 32,
    bits: 8,
  });
  assert(change.kind === "batch");
  const [screen, attachment] = change.edits;
  assert(screen.kind === "attributes" && attachment.kind === "attributes");
  assert.equal(JSON.parse(screen.values.displayDefinition).screenId, "first");
  assert.deepEqual(JSON.parse(attachment.values.vibeMouse).attachment, {
    screenId: "first",
    x: 0,
    y: 0,
    width: 160,
    height: 160,
  });
  const live = {
    ports: ["0".repeat(12), "0".repeat(8), "0", "0", "0"],
    vram: "e0".repeat(4096),
  };
  const sample = canvasReference(
    doc,
    circuit,
    [],
    [panel.id],
    picture.bounds,
    {
      runId: "run",
      ticks: 17,
      commandSequence: 1,
      components: { [panel.id]: live },
    },
    null,
  );
  assert(sample.label.endsWith("显存像素屏 · T17"));
  assert(!JSON.stringify(sample).includes(live.vram));
}

export async function verifyVram() {
  verifyFormats();
  verifyCopy();
  const workbench = createWorkbench();
  const { stores, actions } = workbench;
  const frame = document.createElement("div");
  document.body.append(frame);
  const ui = createRoot(frame);
  const edits: Edit[] = [];
  actions.editor.edit = async (_view, change) => {
    edits.push(change);
  };
  const tools = instrumentGroups(file([]), [])
    .flatMap((g) => g.tools)
    .filter((t) => t.vram);
  assert.deepEqual(
    tools.map((t) => [t.label, t.name]),
    [
      ["显存像素屏", "Pixel VRAM Display"],
      ["字符显存屏", "Text VRAM Display"],
    ],
  );
  try {
    for (const { vram: kind, label } of tools) {
      const pixel = kind === "pixel";
      const screen = part(blankDisplay(kind));
      const wire = {
        id: "w",
        from: { x: 250, y: 120 },
        to: { x: 300, y: 120 },
      };
      const doc = file([screen], [wire]);
      await act(async () => {
        stores.documents.getState().setDocs([doc]);
        stores.documents.getState().setActive(doc.id);
        stores.editor
          .getState()
          .showPath({ circuitName: "main", ancestors: [] });
        ui.render(
          <WorkbenchProvider value={workbench}>
            <svg>
              <Screen doc={doc} part={screen} at={screen.location} />
            </svg>
            <div className="inspector">
              <DisplayInspector key={kind} part={screen} />
            </div>
          </WorkbenchProvider>,
        );
      });
      assert.equal(displayLabel(screen), label);
      assert(frame.querySelector('[data-vram="' + kind + '"]'));
      assert(
        !/自定义面板|编辑画面|空白面板|画面定义无效/.test(frame.textContent!),
      );
      const view = currentView(stores);
      await pickOption(
        pixel ? "像素分辨率" : "字符网格",
        pixel ? "32 × 32" : "32 × 16",
      );
      assert.match(
        frame.querySelector("[role=alert]")!.textContent!,
        /Addr 已接线/,
      );
      assert.equal(edits.length, 0);
      await pickOption(
        pixel ? "像素格式" : "字符格式",
        pixel ? "16 位 · RGB565" : "16 位 · 彩色 ASCII",
      );
      const change = edits.pop()!;
      assert(change.kind === "attributes");
      const configured = JSON.parse(change.values.displayDefinition);
      assert.equal(configured.inputs[1].width, 16);
      assert.equal(configured.vram.bits, 16);
      assert.throws(
        () =>
          configureVram(
            {
              ...view,
              circuit: {
                ...view.circuit!,
                wires: [
                  { ...wire, from: { x: 300, y: 140 }, to: { x: 500, y: 140 } },
                ],
              },
            },
            screen,
            configured.vram,
          ),
        /Data 已接线/,
      );
      await act(async () =>
        actions.editor.openDisplay(view, screen.id, "edit"),
      );
      const target = stores.editor.getState().display!;
      assert.equal(target.mode, "inspect");
      await act(async () =>
        ui.render(
          <WorkbenchProvider value={workbench}>
            <DisplayPage
              active
              doc={doc}
              view={view}
              part={screen}
              target={target}
            />
          </WorkbenchProvider>,
        ),
      );
      assert(frame.querySelector(".display-fit [data-vram]"));
      assert(!frame.querySelector('[aria-label="编辑画面"]'));
    }
  } finally {
    await act(async () => ui.unmount());
    frame.remove();
  }
  console.log(
    "PASS: VRAM presets, row-major frames, color channels, ASCII attributes, pin protection, linked copies, captions and zoom",
  );
}
