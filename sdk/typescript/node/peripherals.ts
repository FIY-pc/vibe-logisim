/** Circuit devices use native components and participate in ordinary drafts. */
import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { existsSync } from "node:fs";

import {
  Circuit,
  Component,
  point,
  type Port,
  type Position,
} from "./drawing.ts";
import { SDKError } from "./pipe.ts";
import type { Edit, ScreenPlacement } from "../index.ts";
export type { ScreenPlacement };
import {
  MAX_DISPLAY_DEFINITION_BYTES,
  MAX_DISPLAY_IMAGE_BYTES,
  DISPLAY_DEFINITION_ATTRIBUTE as displayKey,
  LEGACY_DISPLAY_DEFINITION_ATTRIBUTE as oldKey,
} from "../generated/display.ts";

type Json = Record<string, unknown>;
type Layer = Json & { id: string; kind: string; children?: Layer[] };
/** Screen format in addressable cells. Each word is one pixel or character. */
export type Vram = { width: number; height: number } & (
  { kind: "pixel"; bits: 1 | 4 | 8 | 16 } | { kind: "text"; bits: 8 | 16 }
);
/** Cell dimensions, word width and optional placement in circuit units. */
type ScreenOptions<Bits extends number> = {
  width?: number;
  height?: number;
  bits?: Bits;
  screen?: ScreenPlacement;
};
/**
 * Stored display configuration. `size` is the pixel canvas, while `screen` describes
 * placement in circuit units.
 */
export type DisplayDefinition = Json & {
  /**
   * Display input names and widths in native port order. Preserve these when editing
   * an existing screen.
   */
  inputs: { name: string; width: number }[];
  size: [number, number];
  layers: Layer[];
  /** Switch to "live" for immediate refresh or accept a frame on any change of a named input. */
  update: "live" | { onChange: string };
  /** Stable identifier used to attach mouse regions to this display. */
  screenId?: string;
  screen?: ScreenPlacement;
  /** Present only for pixel or character memory screens. */
  vram?: Vram;
};
/**
 * Display creation settings. The default display is 320 by 180 pixels with a four-bit
 * `Q` input and live refresh.
 */
export type DisplayOptions = {
  /**
   * Input name to bit width. The resulting ports are available through
   * `Display.signals`.
   */
  inputs?: Record<string, number>;
  /** Logical canvas dimensions `[width, height]` in pixels. */
  size?: [number, number];
  /** Layer definitions with unique IDs for later `Display.updateLayer()` calls. */
  layers?: Layer[];
  /** Image assets keyed by the names used in layer definitions. */
  assets?: Record<string, string>;
  /**
   * Refresh policy. Defaults to `live`. With triggered refresh, check
   * `Simulation.received()` to see which data was accepted.
   */
  update?: DisplayDefinition["update"];
  /** Optional circuit placement, independent of pixel size. */
  screen?: ScreenPlacement;
};
/**
 * Button label, control key, icon and visual style. Use null to remove a key or icon
 * when updating.
 */
export type ButtonOptions = {
  label?: string;
  key?: string | null;
  icon?: string | null;
  width?: number;
  height?: number;
  color?: string;
  radius?: number;
};
/** Axis calibration `[minimum, maximum, bitWidth]`. */
type Axis = readonly [minimum: number, maximum: number, bitWidth: number];
/** Mouse axis calibration, optional pad configuration and label. */
type MouseOptions = {
  x?: Axis;
  y?: Axis;
  pad?: Json | null;
  label?: string | null;
};
const roles = ["x", "y", "buttons", "valid"] as const;
function one<T>(items: T[]) {
  if (items.length !== 1)
    throw new SDKError(
      items.length ? "AMBIGUOUS" : "NOT_FOUND",
      "请指定唯一的外设或图层",
    );
  return items[0];
}
function patch(input: Json, changes: Json) {
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) delete input[k];
    else if (v !== undefined)
      Object.defineProperty(input, k, {
        configurable: true,
        writable: true,
        enumerable: true,
        value: v,
      });
  }
  return input;
}
function encode(obj: Json, compact = false) {
  const text = JSON.stringify(
    obj,
    (_, v) => {
      if (typeof v === "number" && !Number.isFinite(v))
        throw new SDKError("INVALID_REQUEST", "数值必须有限");
      return v;
    },
    compact ? undefined : 2,
  );
  return compact ? text : "\n" + text + "\n";
}
function decode<T extends Json>(text: string): T {
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {
    /* report a document error below */
  }
  throw new SDKError("INVALID_DOCUMENT", "无法读取外设属性");
}
function requireDraft(c: Circuit) {
  c.check();
  if (!c.owner.draft || c.instance.length)
    throw new SDKError("READ_ONLY", "请在草稿定义中修改外设");
}
function vramDrawing(vram: Vram, code = "DISPLAY"): DisplayDefinition {
  if (!vram || Object.keys(vram).length !== 4)
    throw new SDKError(code, "显存屏需要类型、列数、行数和数据位宽");
  const { kind, width, height, bits } = vram;
  let size: [number, number];
  if (kind === "pixel") {
    if (
      !(
        (width === 32 && height === 32) ||
        (width === 64 && height === 64) ||
        (width === 128 && (height === 64 || height === 96))
      ) ||
      ![1, 4, 8, 16].includes(bits)
    )
      throw new SDKError(
        code,
        "像素屏支持 32×32、64×64、128×64 或 128×96，数据位宽为 1、4、8 或 16",
      );
    const scale = width === 32 ? 5 : width === 64 ? 3 : 2;
    size = [width * scale, height * scale];
  } else if (kind === "text") {
    if (
      !(
        (width === 32 && height === 16) ||
        ((width === 40 || width === 80) && height === 25)
      ) ||
      ![8, 16].includes(bits)
    )
      throw new SDKError(
        code,
        "字符屏支持 32×16、40×25 或 80×25，数据位宽为 8 或 16",
      );
    size = [width * 8, height * 16];
  } else throw new SDKError(code, "显存屏类型必须是 pixel 或 text");
  return {
    version: 1,
    vram,
    size,
    update: "live",
    layers: [],
    inputs: [
      { name: "Addr", width: Math.ceil(Math.log2(width * height)) },
      { name: "Data", width: bits },
      { name: "WE", width: 1 },
      { name: "Clk", width: 1 },
      { name: "Clr", width: 1 },
    ],
  };
}
function videoFormat(def: DisplayDefinition, code: string) {
  if (!Object.hasOwn(def, "vram")) return;
  const expected = vramDrawing(def.vram!, code);
  if (
    def.version !== 1 ||
    def.update !== "live" ||
    !Array.isArray(def.layers) ||
    def.layers.length ||
    !Array.isArray(def.size) ||
    def.size.length !== 2 ||
    !expected.size.every((n, i) => n === def.size[i]) ||
    !Array.isArray(def.inputs) ||
    def.inputs.length !== expected.inputs.length ||
    !expected.inputs.every(
      ({ name, width }, i) =>
        name === def.inputs[i]?.name && width === def.inputs[i]?.width,
    )
  )
    throw new SDKError(
      code,
      "显存屏的输入、画面尺寸、图层或更新方式与格式不匹配",
    );
  return def.vram;
}
function carrier(def: DisplayDefinition) {
  return "VibeDisplay_" + (def.inputs.map((p) => p.width).join("_") || "0");
}
async function checked(def: DisplayDefinition) {
  let text = encode(def);
  if (Buffer.byteLength(text) > MAX_DISPLAY_DEFINITION_BYTES)
    text = encode(def, true);
  // Reuse the workbench parser for shapes, text templates and expressions.
  const path = new URL(
    import.meta.url.endsWith(".ts")
      ? "../../../apps/workbench/src/display/studio/definition.ts"
      : "./display-parser.js",
    import.meta.url,
  );
  if (!existsSync(path))
    throw new SDKError("BACKEND", "找不到配套的显示器画面校验器");
  const mod = await import(path.href);
  // The layer editor accepts ordinary panels only. Check the fixed video
  // layout here and keep the editor's placement and screen ID checks.
  const video = videoFormat(def, "DISPLAY");
  try {
    mod.parseDisplay(video ? encode({ ...def, vram: undefined }) : text);
  } catch (e) {
    throw new SDKError("DISPLAY", e instanceof Error ? e.message : String(e));
  }
  return text;
}
/**
 * A display on one circuit or instance. Obtain it through `Circuit.peripherals`. Use
 * `signals` for port bindings, `Simulation.vram()` for stored words and
 * `Simulation.received()` for accepted panel inputs.
 */
export class Display {
  readonly component: Component;
  /** Wrap the display component selected on the intended instance. */
  constructor(component: Component) {
    this.component = component;
  }
  /** Decode the stored configuration. To persist changes in a draft, use `edit()`. */
  get drawing() {
    const a = this.component.attributes;
    return decode<DisplayDefinition>(a[displayKey] ?? a[oldKey]);
  }
  /**
   * Pixel or character format, or undefined for a layer panel. Width and height
   * count addressable cells. `drawing.size` is the canvas in pixels.
   */
  get vram(): Vram | undefined {
    const drawing = this.drawing;
    const spec = videoFormat(drawing, "INVALID_DOCUMENT");
    if (
      spec &&
      (this.component.kind !== carrier(drawing) ||
        this.component.library !== null ||
        (this.component.attributes.facing ?? "east") !== "east")
    )
      throw new SDKError(
        "INVALID_DOCUMENT",
        "显存屏的原生端口或方向与定义不匹配",
      );
    return spec;
  }
  /**
   * Resolve named input ports for wiring or `simulate({ observe: await
   * display.signals })`. These ports report current wires. Compare with `await
   * sim.vram(display)` for stored words or `await sim.received(display)` for the
   * latest inputs accepted by a layer panel.
   */
  get signals(): Promise<Record<string, Port>> {
    const pins = this.drawing.inputs;
    return this.component.inputs.then((ports) => {
      const ordered = pins.map((pin, i) =>
        ports.find((p) => p.tooltip === "D" + i && p.width === pin.width),
      );
      if (ports.length !== pins.length || ordered.some((p) => !p))
        throw new SDKError("REFERENCE", "显示器的输入与原生端口不匹配");
      return Object.fromEntries(pins.map(({ name }, i) => [name, ordered[i]!]));
    });
  }
  /**
   * Mutate a copy of the display definition and validate it before updating the
   * draft. Preserve the input names, order and widths. Use `d.screen` to move
   * or scale a memory screen. For live refresh on a layer panel use
   * `await display.edit(d => { d.update = "live"; })`. With
   * `d.update = { onChange: "Mark" }`, both edges of Mark trigger refresh.
   * Check `await sim.received(display)` with Mark held to distinguish them.
   */
  async edit(change: (drawing: DisplayDefinition) => void | Promise<void>) {
    requireDraft(this.component.circuit);
    const original = this.drawing;
    const data = structuredClone(original);
    await change(data);
    if (JSON.stringify(data.inputs) !== JSON.stringify(original.inputs))
      throw new SDKError("REFERENCE", "请保留输入顺序、名称和位宽");
    if (JSON.stringify(original) === JSON.stringify(data)) return;
    const text = await checked(data);
    if (JSON.stringify(original) !== JSON.stringify(this.drawing))
      throw new SDKError("STALE_REVISION", "画面已改变");
    await this.component.update({ [displayKey]: text });
  }
  /**
   * Patch one uniquely identified layer in a draft. Null removes a field. The updated
   * display must pass validation.
   */
  async updateLayer(id: string, changes: Json) {
    await this.edit((drawing) => {
      const layers = drawing.layers.flatMap((l) =>
        l.kind === "group" ? [l, ...(l.children ?? [])] : [l],
      );
      patch(one(layers.filter((l) => l.id === id)), changes);
    });
  }
}
function axis(a: Axis) {
  if (a.length !== 3 || !a.every(Number.isSafeInteger))
    throw new SDKError("INVALID_REQUEST", "每条轴需要整数起点、终点和位宽");
  return a;
}
/**
 * A grouped mouse controller with four driving ports. Select it through
 * `Circuit.peripherals.mice`.
 */
export class Mouse {
  readonly #pins: Component[];
  /** @internal */
  constructor(pins: Component[]) {
    this.#pins = pins;
  }
  /** Read the stored mouse configuration, including any attachment to a display. */
  get mapping() {
    return decode(this.#pins[0].attributes.vibeMouse);
  }
  /** X and Y axis triples in `[minimum, maximum, bitWidth]` order. */
  get axes(): Axis[] {
    const m = this.mapping;
    return ["X", "Y"].map((k, i) => [
      Number(m["min" + k] ?? 0),
      Number(m["max" + k] ?? 255),
      Number(this.#pins[i].attributes.width ?? 1),
    ]);
  }
  /** Placement point of the X pin at the top of the group. */
  get location() {
    this.#pins[0].check();
    return this.#pins[0].location;
  }
  /** Driving port for the horizontal coordinate. */
  get x() {
    return this.#pins[0].out;
  }
  /** Driving port for the vertical coordinate. */
  get y() {
    return this.#pins[1].out;
  }
  /** Driving port for the five-bit button state. */
  get buttons() {
    return this.#pins[2].out;
  }
  /** Driving port for the one-bit validity flag. */
  get valid() {
    return this.#pins[3].out;
  }
  /**
   * Update calibration and optional pad or label fields in a draft. Reacquire
   * affected ports after width changes.
   */
  async update({ x, y, pad, label }: MouseOptions) {
    const [a, b] = this.#pins;
    const mapping = patch(this.mapping, { pad, label });
    const edits: Edit[] = [];
    for (const [i, coords] of [x, y].entries()) {
      const pin = this.#pins[i],
        name = i ? "Y" : "X";
      const values: Record<string, string> = {};
      if (coords) {
        const [low, high, width] = axis(coords);
        mapping["min" + name] = low;
        mapping["max" + name] = high;
        if (Number(pin.attributes.width ?? 1) !== width)
          values.width = String(width);
      }
      if (!i || values.width)
        edits.push({ kind: "attributes", id: pin.id, values });
    }
    const first = edits[0];
    if (first.kind !== "attributes") throw new TypeError();
    first.values.vibeMouse = encode(mapping, true);
    const second = edits[1];
    if (second?.kind === "attributes") {
      second.values.vibeMouse = b.attributes.vibeMouse;
      await a.circuit.edit({ kind: "batch", edits });
    } else await a.update(first.values);
  }
  /**
   * Attach the mouse to a display in the same draft definition. `region` is `[x, y,
   * width, height]` in screen pixels and defaults to the full display. Pass null to
   * detach.
   */
  async attach(
    display: Display | null,
    {
      region,
    }: {
      region?: readonly [x: number, y: number, width: number, height: number];
    } = {},
  ) {
    const pin = this.#pins[0],
      c = pin.circuit,
      m = this.mapping;
    requireDraft(c);
    if (!display) {
      delete m.attachment;
      await pin.update({ vibeMouse: encode(m, true) });
      return;
    }
    c.require(display.component);
    const d = display.drawing,
      id = d.screenId;
    if (id)
      one(
        c.peripherals.displays.filter((item) => item.drawing.screenId === id),
      );
    else d.screenId = randomUUID();
    const [w, h] = d.size;
    const [x, y, width, height] = region ?? [0, 0, w, h];
    if (
      ![x, y, width, height].every(Number.isSafeInteger) ||
      x < 0 ||
      y < 0 ||
      width <= 0 ||
      height <= 0 ||
      x + width > w ||
      y + height > h
    )
      throw new SDKError("INVALID_REQUEST", "操作区域必须在屏幕内");
    m.attachment = { screenId: d.screenId, x, y, width, height };
    const values = { vibeMouse: encode(m, true) };
    if (id) return pin.update(values);
    const rev = c.version,
      text = await checked(d);
    if (c.version !== rev) throw new SDKError("STALE_REVISION", "画面已改变");
    await c.edit({
      kind: "batch",
      edits: [
        { kind: "attributes", id: pin.id, values },
        {
          kind: "attributes",
          id: display.component.id,
          values: { [displayKey]: text },
        },
      ],
    });
  }
}

/**
 * Discover peripherals on one sheet or instance. Creation methods require a draft
 * definition.
 */
export class Peripherals {
  readonly circuit: Circuit;
  /** Access through `circuit.peripherals` on the sheet of interest. */
  constructor(circuit: Circuit) {
    this.circuit = circuit;
  }
  /**
   * Read a local image in a draft and return the imported asset reference for a
   * display.
   */
  async importImage(path: string) {
    requireDraft(this.circuit);
    const file = await open(path, "r").catch(() => {
      throw new SDKError("IMAGE", "无法打开图片文件");
    });
    try {
      const metadata = await file.stat();
      if (!metadata.isFile() || metadata.size > MAX_DISPLAY_IMAGE_BYTES)
        throw new SDKError("IMAGE", "请选择符合大小限制的图片");
      const data = Buffer.alloc(metadata.size + 1);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await file.read(
          data,
          offset,
          data.length - offset,
        );
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== metadata.size)
        throw new SDKError("IMAGE", "读取期间图片已改变");
      return await this.circuit.owner.request<string>("importImage", {
        data: data.toString("base64", 0, offset),
      });
    } finally {
      await file.close();
    }
  }
  /** Built-in button components with peripheral definitions on this sheet. */
  get buttons() {
    return this.circuit.components.filter(
      (p) =>
        p.kind === "Button" &&
        p.origin === "builtIn" &&
        p.attributes.buttonDefinition,
    );
  }
  /**
   * Displays on this sheet or instance. Inspect `display.vram` to distinguish
   * video memory from a layer panel.
   */
  get displays() {
    return this.circuit.components
      .filter(
        (p) =>
          p.library === null &&
          p.kind.startsWith("VibeDisplay_") &&
          (p.attributes[displayKey] || p.attributes[oldKey]),
      )
      .map((p) => new Display(p));
  }
  /** Complete local and legacy mouse inputs on this sheet or instance. */
  get mice() {
    const pins = new Map<string, Component[]>();
    for (const p of this.circuit.components)
      if (p.kind === "Pin" || p.kind === "Constant") {
        const k = p.location.x + "," + p.location.y;
        const items = pins.get(k) ?? [];
        items.push(p);
        pins.set(k, items);
      }
    const devices: Mouse[] = [];
    for (const [p] of pins.values()) {
      const { x, y } = p.location;
      const group = roles.map((role, i) => {
        const row = pins.get(x + "," + (y + 30 * i));
        if (row?.length !== 1) return;
        const part = row[0];
        const raw = part.attributes.vibeMouse;
        if (
          part.origin !== "builtIn" ||
          part.kind !== p.kind ||
          part.library !== p.library ||
          !raw
        )
          return;
        try {
          const marker = decode(raw);
          if (
            marker.version === (p.kind === "Pin" ? 1 : 2) &&
            marker.role === role
          )
            return part;
        } catch (e) {
          if (!(e instanceof SDKError)) throw e;
        }
      });
      if (group.every((v): v is Component => !!v))
        devices.push(new Mouse(group));
    }
    return devices;
  }
  /**
   * Place a button in the draft and return its component for wiring or simulation
   * drives.
   */
  async button(
    at: Position,
    {
      label = "",
      key,
      icon,
      width = 100,
      height = 60,
      radius = 0.32,
      color = "#e7edf6",
    }: ButtonOptions = {},
  ) {
    const data = patch(
      { version: 1, width, height, radius, color, label },
      { key, icon },
    );
    return this.circuit.place("Button", at, {
      library: "#I/O",
      attributes: { buttonDefinition: encode(data) },
    });
  }
  /**
   * Validate and place a display in a draft. Use the result's `signals` for wiring
   * and `Simulation.received()` to test refresh.
   */
  async display(
    at: Position,
    {
      inputs = { Q: 4 },
      size = [320, 180],
      update = "live",
      layers = [],
      assets,
      screen,
    }: DisplayOptions = {},
  ) {
    requireDraft(this.circuit);
    const ports = Object.entries(inputs).map(([name, width]) => ({
      name,
      width,
    }));
    return this.#placeDisplay(at, {
      version: 1,
      size,
      update,
      layers,
      inputs: ports,
      assets,
      screen,
    });
  }
  async #placeDisplay(at: Position, definition: DisplayDefinition) {
    const raw = await checked(definition);
    return new Display(
      await this.circuit.place(carrier(definition), at, {
        attributes: { [displayKey]: raw },
      }),
    );
  }
  /**
   * Place Addr at the given position. Choose 32×32, 64×64, 128×64 or 128×96
   * cells and 1-bit black/white, 4-bit VGA, 8-bit RGB332 or 16-bit RGB565.
   * Defaults to 64×64 RGB332. Set `screen` to move or scale the canvas.
   *
   * Wire `await display.signals` in order Addr, Data, WE, Clk, Clr. A rising Clk
   * with WE high writes Data at Addr. Clr high clears immediately. Read a stored
   * pixel at (x, y) with `(await sim.vram(display))[y * width + x]`.
   */
  async pixelScreen(
    at: Position,
    {
      width = 64,
      height = 64,
      bits = 8,
      screen,
    }: ScreenOptions<1 | 4 | 8 | 16> = {},
  ) {
    requireDraft(this.circuit);
    return this.#placeDisplay(at, {
      ...vramDrawing({ kind: "pixel", width, height, bits }),
      screen,
    });
  }
  /**
   * Place a 32×16, 40×25 or 80×25 character screen with Addr at the given
   * position. Each cell covers 8×16 pixels. The default is 40×25 ASCII.
   * For 16-bit words use ASCII in bits 0–7, VGA foreground in bits 8–11
   * and background in bits 12–15. Nonprinting codes leave the cell blank.
   *
   * With WE high, a rising Clk stores Data at Addr. Clr high clears immediately.
   * Address zero is the top left. `await sim.vram(display)` returns words in row order.
   */
  async textScreen(
    at: Position,
    { width = 40, height = 25, bits = 8, screen }: ScreenOptions<8 | 16> = {},
  ) {
    requireDraft(this.circuit);
    return this.#placeDisplay(at, {
      ...vramDrawing({ kind: "text", width, height, bits }),
      screen,
    });
  }
  /**
   * Create a local mouse input in a draft, starting at the X output. Each axis
   * defaults to `[0, 255, 8]`.
   */
  async mouse(
    at: Position,
    { x = [0, 255, 8], y = [0, 255, 8], pad, label }: MouseOptions = {},
  ) {
    const [minX, maxX, xb] = axis(x),
      [minY, maxY, yb] = axis(y);
    const pos = point(at);
    const edits = roles.map((role, i) => {
      const location = { x: pos.x, y: pos.y + 30 * i };
      if (
        ["Pin", "Constant"].some(
          (kind) => this.circuit.find(kind, { at: location }).length,
        )
      )
        throw new SDKError("AMBIGUOUS", "此处已有信号源");
      const data = i
        ? { version: 2, role }
        : patch({ version: 2, role, minX, minY, maxX, maxY }, { pad, label });
      return this.circuit.placement("Constant", location, {
        library: "#Wiring",
        attributes: {
          value: "0x0",
          facing: "east",
          width: [xb, yb, 5, 1][i],
          vibeMouse: encode(data, true),
        },
      });
    });
    await this.circuit.edit({ kind: "batch", edits });
    return one(
      this.mice.filter((d) => d.location.x === pos.x && d.location.y === pos.y),
    );
  }
}
declare module "./drawing.ts" {
  interface Circuit {
    /** Find controls and displays in this instance or add them to a draft definition. */
    readonly peripherals: Peripherals;
  }
  interface Component {
    /** Resolve the address port of a built-in RAM or ROM. */
    readonly address: Promise<Port>;
    /**
     * Read the configured ROM contents in address order. Use `Simulation.memory()`
     * for current device state during an experiment.
     */
    words(): Promise<readonly number[]>;
    /**
     * Replace ROM contents in a draft. Supply `at` to patch words from a zero-based
     * word address while retaining the rest.
     */
    load(words: Iterable<number>, options?: { at?: number }): Promise<void>;
    /** Decode the button's stored appearance and key binding. */
    readonly appearance: Json;
    /** Update a draft button's appearance or key. Null clears the key or icon. */
    updateButton(changes: ButtonOptions): Promise<void>;
  }
}
function rom(part: Component) {
  part.check();
  if (part.kind !== "ROM" || part.origin !== "builtIn")
    throw new SDKError("REFERENCE", "请选择 ROM");
}
Object.defineProperty(Circuit.prototype, "peripherals", {
  get(this: Circuit) {
    this.check();
    return new Peripherals(this);
  },
});
Object.defineProperty(Component.prototype, "address", {
  get(this: Component) {
    if (this.origin !== "builtIn" || !["RAM", "ROM"].includes(this.kind))
      throw new SDKError("REFERENCE", "请选择 RAM 或 ROM 的地址端");
    return this.port("address");
  },
});
Object.defineProperty(Component.prototype, "appearance", {
  get(this: Component) {
    if (this.kind !== "Button" || this.origin !== "builtIn")
      throw new SDKError("REFERENCE", "请选择外设按钮");
    return decode(this.attributes.buttonDefinition);
  },
});
Component.prototype.updateButton = async function (changes) {
  await this.update({
    buttonDefinition: encode(patch(this.appearance, changes)),
  });
};
Component.prototype.words = async function () {
  rom(this);
  return Object.freeze(
    await this.circuit.owner.request<number[]>("romWords", {
      circuit: this.circuit.name,
      component: this.id,
    }),
  );
};
Component.prototype.load = async function (words, { at } = {}) {
  rom(this);
  this.circuit.assertDefinition();
  if (at !== undefined && (!Number.isSafeInteger(at) || at < 0 || at >= 65536))
    throw new RangeError("ROM 起始字地址越界");
  if (words instanceof Uint8Array || words instanceof Set)
    throw new TypeError("请按地址提供整数");
  const data = [];
  for (const v of words) {
    if (
      !Number.isSafeInteger(v) ||
      v < 0 ||
      v > 0xffffffff ||
      data.length >= 65536
    )
      throw new RangeError("ROM 容量或字值越界");
    data.push(v);
  }
  await this.circuit.owner.change("loadRom", {
    circuit: this.circuit.name,
    component: this.id,
    words: data,
    at: at ?? null,
  });
};
