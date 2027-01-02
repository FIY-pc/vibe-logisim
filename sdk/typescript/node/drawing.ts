import type { RouteIntent } from "../generated/RouteIntent.ts";
import { Fragment } from "./fragment.ts";
import { SheetSnapshot } from "./preserve.ts";
import { setSymbol, symbol, type SymbolOptions } from "./symbols.ts";
import { SDKError } from "./pipe.ts";
import { renderDefinition, type Rendered } from "./render.ts";
import type {
  Circuit as Sheet,
  Component as Part,
  Wire as Segment,
  Point,
  Edit,
} from "../index.ts";
import type { Drawing } from "./documents.ts";
import {
  type End,
  type Link,
  links,
  contacts,
  signal,
  wires,
  nets,
  wholeSource,
} from "./networks.ts";
export {
  Drawing,
  EditableProject,
  Draft,
  Project,
  type Snapshot,
} from "./documents.ts";

type Item = {
  kind: "port" | "component" | "wire";
  id: string;
  port?: number;
  mark?: boolean;
};
export type Focus = {
  root: string;
  instance: readonly string[];
  items: Item[];
};
export type Picture = {
  complete: boolean;
  x: number;
  y: number;
  scale: number;
  revision: string;
  circuit: string;
  focus?: Omit<Focus, "items"> & {
    circuit: string;
    items: (Item & Point & { width: number; height: number })[];
  };
  width: number;
  height: number;
};
/** An object on one circuit definition or one particular instance. */
export type Target = Port | Wire | Component;
/** One or more objects on the same circuit for a picture or desktop location. */
export type Targets = Target | readonly Target[];
type Emphasis = { highlight?: Targets; mark?: Targets };

function one<T>(items: T[]): T {
  if (!items.length) throw new SDKError("NOT_FOUND", "找不到对应的电路对象");
  if (items.length !== 1)
    throw new SDKError("AMBIGUOUS", "有多个匹配对象，请指定位置或编号");
  return items[0];
}

export function targets(input?: Targets): readonly Target[] {
  if (input === undefined) return [];
  const all = Array.isArray(input) ? input : [input];
  for (const item of all)
    if (!(
      item instanceof Port ||
      item instanceof Component ||
      item instanceof Wire
    ))
      throw new TypeError("请使用电路中的元件、端口或导线");
  return all;
}

export function focusOn(
  c: Circuit,
  { highlight, mark }: Emphasis,
): Focus | undefined {
  const items = new Map<string, Item>();
  for (const [list, marked] of [
    [targets(highlight), false],
    [targets(mark), true],
  ] as const) {
    for (const t of list) {
      c.require(t);
      const item: Item =
        t instanceof Port
          ? { kind: "port", id: t.component.id, port: t.index }
          : { kind: t instanceof Wire ? "wire" : "component", id: t.id };
      const key = JSON.stringify(item);
      if (marked) item.mark = true;
      items.set(key, item);
    }
  }
  if (!items.size) return;
  if (items.size > 128 || c.instance.length > 64)
    throw new RangeError("每次最多指出 128 个对象，实例路径最多 64 层");
  return { root: c.root, instance: c.instance, items: [...items.values()] };
}
/**
 * Integer circuit coordinates `[x, y]` or `{ x, y }`. The origin for a part is its
 * placement point.
 */
export type Position = Readonly<Point> | readonly [x: number, y: number];
/**
 * Native attribute keys and values. Use `Component.properties()` for available fields
 * and choices.
 */
export type Attributes = Record<string, string | number | boolean>;
/**
 * Select a library by descriptor such as `#Gates` and set initial attributes. Omit
 * the library for a local definition.
 */
export type PlaceOptions = { library?: string; attributes?: Attributes };
/** Exact component filters on the current sheet. Every supplied filter must match. */
export type Search = {
  /** Placement point, distinct from the bounding box. */
  at?: Position;
  /** Button key from its definition. */
  key?: string;
  label?: string;
  attributes?: Attributes;
};
/**
 * Pin width (1–32, default 1), facing and label side. Directions are east, west,
 * north or south.
 */
export type PinSettings = {
  width?: number;
  facing?: string;
  labelloc?: string;
};
/**
 * Optional port-routing constraints. Choose at most one of `tap`, `tapX` and `tapY`.
 * Supply explicit bends with `via` or constrain rows and columns with `x` and `y`.
 */
export type RouteOptions = {
  /** Exact branch point on an existing wire. */
  tap?: Position;
  /** Ordered intermediate bend points, excluding the two endpoints. */
  via?: readonly Position[];
  /** Column to route through. */
  x?: number;
  /** Row to route through. */
  y?: number;
  /** Branch from an existing horizontal wire at this column. */
  tapX?: number;
  /** Branch from an existing vertical wire at this row. */
  tapY?: number;
  /** Initial segment direction when specifying both `x` and `y`. */
  first?: "horizontal" | "vertical";
};
/** @internal */
export function point(at: Position): Point {
  const x = "x" in at ? at.x : at[0],
    y = "y" in at ? at.y : at[1];
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y))
    throw new TypeError("坐标需要两个整数");
  return { x, y };
}
function values(attributes: Attributes) {
  return Object.fromEntries(
    Object.entries(attributes).map(([k, v]) => [k, String(v)]),
  );
}
function anchor(p: Part) {
  return p.location.x + "," + p.location.y;
}
function stacked(parts: Part[]) {
  const seen = new Set<string>(),
    stack = new Set<string>();
  for (const p of parts) {
    const key = anchor(p);
    if (seen.has(key)) stack.add(key);
    seen.add(key);
  }
  return stack;
}
function stale(): never {
  throw new SDKError("STALE_REVISION", "对象已失效，请重新选取");
}

/**
 * A local circuit definition or the instance reached through `Component.inside`. Make
 * structural edits on a draft definition. For instance-specific measurements, start
 * the simulation at `root` and select devices down the placement path.
 */
export class Circuit {
  readonly owner: Drawing;
  readonly name: string;
  /** Name of the definition where the instance path starts. */
  readonly root: string;
  /** Ordered placement IDs from `root`. Empty for a circuit definition. */
  readonly instance: readonly string[];
  #via?: Component;
  #sheet: Sheet;
  #parts = new Map<string, Component>();
  #wires = new Map<string, Wire>();
  /** @internal */
  get version() {
    return this.#version;
  }
  #version = Symbol();
  /** @internal */
  constructor(
    owner: Drawing,
    sheet: Sheet,
    root: string,
    instance: readonly string[],
    via?: Component,
  ) {
    this.owner = owner;
    this.name = sheet.name;
    this.root = root;
    this.instance = Object.freeze([...instance]);
    this.#via = via;
    this.#sheet = sheet;
    this.refresh(sheet, false);
    Object.freeze(this);
  }
  /** @internal */
  check() {
    this.owner.check();
    this.#via?.check();
    if (!this.#via && !this.owner.containsDefinition(this)) stale();
  }
  /** @internal */
  refresh(sheet: Sheet, continuing: boolean) {
    if (continuing && sheet === this.#sheet) {
      this.#version = Symbol();
      this.#wires.clear();
      return;
    }
    const before = stacked(this.#sheet.components),
      after = stacked(sheet.components);
    const parts = new Map<string, Component>();
    for (const row of sheet.components) {
      const prior = continuing ? this.#parts.get(row.id) : undefined;
      const composable =
        prior &&
        prior.kind === row.name &&
        prior.library === row.library &&
        prior.location.x === row.location.x &&
        prior.location.y === row.location.y &&
        !before.has(anchor(row)) &&
        !after.has(anchor(row));
      if (composable) {
        prior.refresh(row);
        parts.set(row.id, prior);
      } else parts.set(row.id, new Component(this, row));
    }
    this.#parts = parts;
    this.#wires.clear();
    this.#version = Symbol();
    this.#sheet = sheet;
  }
  /** @internal */
  refreshInstances(altered: Set<string>) {
    for (const part of this.#parts.values()) {
      if (part.library === null && altered.has(part.kind))
        part.invalidatePorts();
      const child = part.child;
      if (child) {
        child.refresh(this.owner.circuit(child.name).#sheet, true);
        child.refreshInstances(altered);
      }
    }
  }
  /** @internal */
  enter(part: Component) {
    return new Circuit(
      this.owner,
      this.owner.circuit(part.kind).#sheet,
      this.root,
      [...this.instance, part.id],
      part,
    );
  }
  /** @internal */
  assertDefinition() {
    this.check();
    if (this.instance.length)
      throw new SDKError("REFERENCE", "请在定义中编辑，实例路径只用于观察");
  }
  /** @internal */
  require(t: Target) {
    this.check();
    t.check();
    if (t.circuit !== this)
      throw new SDKError("REFERENCE", "请选择同一工程、同一实例的对象");
  }
  /** Components directly on this sheet, excluding children of nested placements. */
  get components(): readonly Component[] {
    this.check();
    return [...this.#parts.values()];
  }
  /** Wire segments in the current revision. Acquire fresh handles after every edit. */
  get wires(): readonly Wire[] {
    this.check();
    if (!this.#wires.size)
      for (const row of this.#sheet.wires)
        this.#wires.set(row.id, new Wire(this, row));
    return [...this.#wires.values()];
  }
  /** Get the component at a current sheet ID. IDs can be reused after an edit. */
  component(id: string): Component {
    this.check();
    const result = this.#parts.get(id);
    if (!result) throw new SDKError("NOT_FOUND", "找不到元件 " + id);
    return result;
  }
  /** @internal */
  contains(part: Component) {
    this.check();
    return this.#parts.get(part.id) === part;
  }
  /**
   * Return all local matches by kind and exact criteria, or pass just a `Search`
   * object. Use `one()` to require a unique result.
   */
  find(kind?: string | Search, where: Search = {}) {
    const {
      at,
      label,
      key,
      attributes = {},
    } = typeof kind === "object" ? kind : where;
    if (typeof kind === "object") kind = undefined;
    const xy = at && point(at),
      criteria = Object.entries(attributes);
    return this.components.filter(
      (c) =>
        (kind === undefined || c.kind === kind) &&
        (!xy || (xy.x === c.location.x && xy.y === c.location.y)) &&
        (label === undefined || label === c.label) &&
        (key === undefined || key === c.key) &&
        criteria.every(([k, v]) => c.attributes[k] === String(v)),
    );
  }
  /** Require exactly one match, throwing `NOT_FOUND` or `AMBIGUOUS` otherwise. */
  one(kind?: string | Search, where?: Search) {
    return one(this.find(kind, where));
  }
  /**
   * Select the unique built-in Pin with this label. Use `signal()` to find an
   * existing connection point for it.
   */
  pin(label: string) {
    return one(
      this.find("Pin", { label }).filter((c) => c.origin === "builtIn"),
    );
  }
  /** Look up a wire segment by ID in the current revision. */
  wire(id: string): Wire;
  /**
   * Draw a wire through these explicit points in the draft. Use `connect(source,
   * target)` to route between ports.
   */
  wire(start: Position, end: Position, ...rest: Position[]): Promise<void>;
  wire(start: string | Position, end?: Position, ...rest: Position[]) {
    if (typeof start === "string")
      return one(this.wires.filter((w) => w.id === start));
    return this.edit({
      kind: "wire",
      points: [start, end!, ...rest].map(point),
    });
  }
  /**
   * Draw this definition as a new PNG or SVG. For a specific running
   * instance, use `run.render(path, { circuit: chip.inside })`.
   */
  async render(
    path: string,
    { scale }: { scale?: number } = {},
  ): Promise<Rendered> {
    this.check();
    return renderDefinition(this.owner, path, { circuit: this.name, scale });
  }
  /**
   * Write a new PNG of this circuit, optionally highlighting or marking objects from
   * this instance. Check `complete` and `focus` in the returned geometry.
   */
  async picture(path: string, options: Emphasis = {}) {
    this.check();
    return this.owner.pictureOf(path, this.name, focusOn(this, options));
  }
  /**
   * Get groups of incompatible widths and their locations from the native
   * connectivity analysis.
   */
  get widthErrors() {
    this.check();
    return this.owner
      .observe(this.name)
      .then((o) => structuredClone(o.widthIncompatibilities));
  }
  /**
   * Find a connection point for a labeled pin or a single bit. Can return a splitter
   * tap. To identify a unique whole-port driver use `Port.source`.
   */
  async signal(label: string, { bit }: { bit?: number } = {}) {
    return signal(await this.pin(label).port(0), bit);
  }
  /**
   * Select a revision-bound fragment for inspection, isolated simulation or
   * extraction. Defaults to wires proven internal to the selection.
   */
  fragment(
    components: Component | readonly Component[],
    options?: { wires?: readonly Wire[] },
  ) {
    return Fragment.select(this, components, options);
  }
  /**
   * Capture structural and electrical facts before editing. Include
   * `otherDefinitions` to detect edits outside this sheet. Use the snapshot's
   * `diff()` or `assertPreserved()` afterwards.
   */
  snapshot(options?: { otherDefinitions?: boolean }) {
    return SheetSnapshot.capture(this, options);
  }
  /**
   * Read the subcircuit symbol, including the placement anchor, shapes and actual
   * pin-to-position pairs.
   */
  get symbol() {
    return symbol(this);
  }
  /**
   * Set the shared symbol in a draft. The runtime checks connections and overlap in
   * parent circuits. Reacquire instance ports after a successful change.
   */
  setSymbol(options: SymbolOptions) {
    return setSymbol(this, options);
  }
  /**
   * Find other parts sharing this port's complete ordered bit nets. Optionally filter
   * by part kind and terminal index or semantic role.
   */
  async adjacent(
    port: Port,
    { kind, end }: { kind?: string; end?: string | number } = {},
  ) {
    this.require(port);
    const version = this.version;
    const result: Component[] = [];
    const expected = await port.netIds;
    for (const part of this.find(kind)) {
      if (part === port.component) continue;
      for (const other of await part.ports) {
        if (
          other.width !== port.width ||
          (end !== undefined && end !== other.index && end !== other.role)
        )
          continue;
        try {
          if ((await other.netIds).every((id, i) => id === expected[i])) {
            result.push(part);
            break;
          }
        } catch (e) {
          if (!(e instanceof SDKError && e.code === "UNRESOLVED")) throw e;
        }
      }
    }
    if (version !== this.version) stale();
    return result;
  }
  /**
   * Check equal width and matching net IDs bit for bit within this instance.
   * Unresolved connections throw.
   */
  async sameNet(a: Port, b: Port) {
    this.require(a);
    this.require(b);
    const version = this.version;
    const [left, right] = await Promise.all([a.netIds, b.netIds]);
    if (this.version !== version) stale();
    return (
      left.length === right.length && left.every((net, i) => net === right[i])
    );
  }
  /** @internal */
  async edit(edit: Edit) {
    this.assertDefinition();
    await this.owner.change("edit", { circuit: this.name, edit });
  }
  /**
   * Translate a selection by an offset in one edit, preserving connections by
   * default. Set `detach` to leave connections behind. Reacquire moved objects
   * afterwards.
   */
  async move(
    objects: Component | Wire | readonly (Wire | Component)[],
    delta: Position,
    { detach = false } = {},
  ) {
    const items =
      objects instanceof Component || objects instanceof Wire
        ? [objects]
        : objects;
    for (const obj of items) this.require(obj);
    await this.edit({
      kind: "move",
      ids: items.map((obj) => obj.id),
      delta: point(delta),
      detach,
    });
  }
  /** Delete the selected wires and components from this draft definition in one edit. */
  async remove(...objects: (Wire | Component)[]) {
    for (const obj of objects) this.require(obj);
    await this.edit({ kind: "delete", ids: objects.map((obj) => obj.id) });
  }
  /** @internal */
  placement(
    kind: string | Circuit,
    at: Position,
    { library, attributes = {} }: PlaceOptions = {},
  ) {
    this.assertDefinition();
    if (kind instanceof Circuit) {
      if (
        library !== undefined ||
        kind.owner !== this.owner ||
        kind.instance.length
      )
        throw new SDKError("REFERENCE", "请选择同一草稿的定义");
      kind.check();
      kind = kind.name;
    }
    const matches = Object.entries(this.owner.libraries).filter(
      ([, desc]) => desc === library,
    );
    const missing = library?.startsWith("#") && !matches.length;
    return {
      kind: "place" as const,
      library:
        library === undefined ? null : missing ? library : one(matches)[0],
      ...(missing ? { builtin: library } : {}),
      name: kind,
      location: point(at),
      attributes: values(attributes),
    };
  }
  /**
   * Place one part at its anchor and return the new component. Pass a library
   * descriptor for a built-in or external part, or a definition from the same draft
   * for a subcircuit.
   */
  async place(kind: string | Circuit, at: Position, options?: PlaceOptions) {
    const edit = this.placement(kind, at, options);
    if (this.find(edit.name, { at }).length)
      throw new SDKError("AMBIGUOUS", "此处已有同类元件");
    await this.edit(edit);
    return this.one(edit.name, { at: edit.location });
  }
  private pinOptions(
    name: string,
    output: boolean,
    {
      width = 1,
      facing = output ? "west" : "east",
      labelloc,
    }: PinSettings = {},
  ) {
    if (
      !name.trim() ||
      this.find("Pin", { label: name }).some((p) => p.origin === "builtIn")
    )
      throw new SDKError("INVALID_REQUEST", "引脚名称不能为空或重复");
    if (!Number.isInteger(width) || width < 1 || width > 32)
      throw new SDKError("INVALID_REQUEST", "位宽需要 1–32 之间的整数");
    for (const d of [facing, labelloc])
      if (d !== undefined && !["east", "west", "north", "south"].includes(d))
        throw new SDKError("INVALID_REQUEST", "引脚方向无效");
    const attributes: Attributes = {
      label: name,
      width,
      facing,
      tristate: false,
      output,
    };
    if (labelloc) attributes.labelloc = labelloc;
    return { library: "#Wiring", attributes };
  }
  private async putPin(
    name: string,
    at: Position,
    output: boolean,
    options?: PinSettings,
  ) {
    return (
      await this.place("Pin", at, this.pinOptions(name, output, options))
    ).port(0);
  }
  /**
   * Collect parts and explicit wire paths as one draft edit. Commands in the callback
   * are synchronous. Parts are placed before wires. Use `route()` afterwards for
   * port-based routing.
   */
  async draw(plan: (drawing: BatchDrawing) => void | Promise<void>) {
    this.assertDefinition();
    if (!this.owner.draft)
      throw new SDKError("READ_ONLY", "请在草稿的电路定义中批量绘制");
    const version = this.version;
    let open = true;
    const parts: Edit[] = [],
      wires: Edit[] = [];
    const labels = new Set<string>();
    const check = () => {
      if (!open) throw new SDKError("CLOSED", "这次批量绘制已结束");
      if (this.version !== version) stale();
    };
    const place = (
      kind: string | Circuit,
      at: Position,
      options?: PlaceOptions,
    ) => {
      check();
      const item = this.placement(kind, at, options);
      parts.push(item);
      if (item.name === "Pin" && item.library !== null)
        labels.add(item.attributes.label);
    };
    const pin = (
      name: string,
      at: Position,
      output: boolean,
      options?: PinSettings,
    ) => {
      if (labels.has(name))
        throw new SDKError("INVALID_REQUEST", "引脚名称重复");
      place("Pin", at, this.pinOptions(name, output, options));
    };
    try {
      await plan({
        place,
        input: (n, p, o) => pin(n, p, false, o),
        output: (n, p, o) => pin(n, p, true, o),
        connect: (a, b, ...rest) => {
          check();
          wires.push({ kind: "wire", points: [a, b, ...rest].map(point) });
        },
      });
      check();
    } finally {
      open = false;
    }
    if (parts.length || wires.length)
      await this.owner.change("draw", {
        circuit: this.name,
        edits: [...parts, ...wires],
      });
  }
  /**
   * Insert an already placed component between a source and its existing branches
   * using its entry and output ports.
   */
  async insertAfter(
    source: Port,
    { entry, output }: { entry: Port; output: Port },
  ) {
    this.assertDefinition();
    for (const p of [source, entry, output]) this.require(p);
    await this.owner.change("insertAfter", {
      circuit: this.name,
      source: source.address(),
      input: entry.address(),
      output: output.address(),
    });
  }
  /**
   * Place a new component on one target's input path, returning the new part. Specify
   * distinct terminal indices for `entry` and `output`. Use `insertAfter()` to affect
   * every branch.
   */
  async insertBefore(
    target: Port,
    kind: string | Circuit,
    at: Position,
    {
      entry,
      output,
      ...settings
    }: PlaceOptions & { entry: number; output: number },
  ) {
    this.require(target);
    if (
      [entry, output].some((n) => !Number.isSafeInteger(n) || n < 0) ||
      entry === output
    )
      throw new TypeError("请指定不同的输入和输出端口序号");
    const edit = this.placement(kind, at, settings);
    if (this.find(edit.name, { at }).length)
      throw new SDKError("AMBIGUOUS", "此处已有同类元件");
    await this.owner.change("insertBefore", {
      circuit: this.name,
      target: target.address(),
      entry,
      output,
      edit,
    });
    return this.one(edit.name, { at: edit.location });
  }
  /**
   * Place a uniquely labeled input pin and return its driving port. Defaults to one
   * bit facing east.
   */
  input(name: string, at: Position, options?: PinSettings) {
    return this.putPin(name, at, false, options);
  }
  /**
   * Place a uniquely labeled output pin and return its receiving port. Defaults to
   * one bit facing west.
   */
  output(name: string, at: Position, options?: PinSettings) {
    return this.putPin(name, at, true, options);
  }
  /**
   * Route from source port to target port, automatically unless constrained. Use
   * `replaceInput(target, source)` to change a driven input.
   */
  connect(source: Port, target: Port, options?: RouteOptions): Promise<void>;
  /**
   * Draw an explicit wire path through the given points. For automatic routing pass
   * two ports.
   */
  connect(start: Position, end: Position, ...points: Position[]): Promise<void>;
  async connect(
    source: Port | Position,
    target: Port | Position,
    ...args: Position[] | [RouteOptions?]
  ) {
    if (source instanceof Port && target instanceof Port) {
      if (args.length > 1 || Array.isArray(args[0]))
        throw new TypeError("请用 via 指定接线折点");
      return this.route((r) =>
        r.connect(source, target, args[0] as RouteOptions | undefined),
      );
    }
    if (source instanceof Port || target instanceof Port)
      throw new TypeError("请指定两个端口或全部坐标");
    await this.wire(source, target, ...(args as Position[]));
  }
  /**
   * Replace only the target input's private branch with a route from the new source.
   * The target comes first.
   */
  async replaceInput(target: Port, source: Port, options: RouteOptions = {}) {
    return this.route((r) => r.replaceInput(target, source, options));
  }
  /**
   * Queue port connections and replacements in one callback. All routes apply
   * together or none do. For explicit coordinate paths use `draw()`.
   */
  async route(plan: (batch: Routes) => void | Promise<void>) {
    this.assertDefinition();
    if (!this.owner.draft)
      throw new SDKError("READ_ONLY", "请在草稿的电路定义中批量接线");
    const connections: RouteIntent[] = [];
    const version = this.version;
    let open = true;
    const add = (
      action: RouteIntent["action"],
      source: Port,
      target: Port,
      options: RouteOptions = {},
    ) => {
      const { tap, via = [], x, y, tapX, tapY, first, ...unknown } = options;
      if (Object.keys(unknown).length)
        throw new TypeError("未知接线选项 " + Object.keys(unknown).join(", "));
      if (!open) throw new SDKError("CLOSED", "这批接线已结束");
      this.require(source);
      this.require(target);
      connections.push({
        action,
        source: source.address(),
        target: target.address(),
        tap: tap && point(tap),
        via: via.map(point),
        x,
        y,
        tapX,
        tapY,
        first,
      });
    };
    try {
      await plan({
        connect: (a, b, o) => add("connect", a, b, o),
        replaceInput: (b, a, o) => add("replaceInput", a, b, o),
      });
      if (this.version !== version) stale();
    } finally {
      open = false;
    }
    if (connections.length)
      await this.owner.change("route", { circuit: this.name, connections });
  }
}
/**
 * Commands available only inside `Circuit.draw()`. Look up placed objects after the
 * enclosing edit completes.
 */
export interface BatchDrawing {
  /** Queue a labeled input pin at the given point. */
  input(name: string, at: Position, options?: PinSettings): void;
  /** Queue a labeled output pin at the given point. */
  output(name: string, at: Position, options?: PinSettings): void;
  /** Queue a built-in, library part or local subcircuit at its placement anchor. */
  place(kind: string | Circuit, at: Position, options?: PlaceOptions): void;
  /** Queue a wire through all supplied points in order. */
  connect(start: Position, end: Position, ...rest: Position[]): void;
}
/** Synchronous commands for the duration of `Circuit.route()`. */
export interface Routes {
  /** Queue a new route from source to target. */
  connect(source: Port, target: Port, options?: RouteOptions): void;
  /** Queue replacement of a target's existing input branch. The target comes first. */
  replaceInput(target: Port, source: Port, options?: RouteOptions): void;
}

/**
 * One placed component in a particular circuit context. Use `ports` for connectivity
 * and `properties()` for available settings.
 */
export class Component {
  readonly circuit: Circuit;
  #row: Part;
  #ports = new Map<number, Port>();
  /** @internal */
  get child() {
    return this.#child;
  }
  #child?: Circuit;
  /** @internal */
  constructor(circuit: Circuit, row: Part) {
    this.circuit = circuit;
    this.#row = row;
    Object.freeze(this);
  }
  /** @internal */
  refresh(row: Part) {
    if (row !== this.#row && JSON.stringify(this.#row) !== JSON.stringify(row))
      this.#ports.clear();
    this.#row = row;
  }
  /** @internal */
  check() {
    if (!this.circuit.contains(this)) stale();
  }
  /** Identifier within this sheet revision. Reselect after moves or document changes. */
  get id() {
    return this.#row.id;
  }
  /** Factory name or subcircuit definition name used by `Circuit.find()`. */
  get kind() {
    return this.#row.name;
  }
  /** Library ID for lookup in `Drawing.libraries`, or null for a local definition. */
  get library() {
    return this.#row.library;
  }
  /** Placement anchor in circuit units. Await `bounds` for the full outline. */
  get location() {
    return { ...this.#row.location };
  }
  /**
   * Query effective fields including defaults, editability and enumerated choices.
   * Empty choices still require validation on `update()`.
   */
  async properties() {
    this.check();
    const version = this.circuit.version;
    const result = await this.circuit.owner.request<
      Record<string, { value: string; editable: boolean; choices: string[] }>
    >("properties", { circuit: this.circuit.name, component: this.id });
    this.check();
    if (version !== this.circuit.version) stale();
    return result;
  }
  /**
   * Stored attributes, including unrecognized fields. Use `properties()` to query
   * resolved defaults.
   */
  get attributes(): Readonly<Record<string, string>> {
    this.check();
    return { ...this.#row.attributes };
  }
  /**
   * Source category used to distinguish local definitions, built-ins and library
   * parts.
   */
  get origin() {
    return this.circuit.owner.originOf(this.#row);
  }
  get #button() {
    const a = this.attributes;
    return this.kind === "Button" &&
      this.origin === "builtIn" &&
      a.buttonDefinition
      ? JSON.parse(a.buttonDefinition)
      : {};
  }
  /** Visible label, or the empty string if absent. */
  get label(): string {
    return this.#button.label ?? this.#row.attributes.label ?? "";
  }
  /** Configured button key when available. */
  get key(): string | undefined {
    return this.#button.key;
  }
  /**
   * Shared local definition. Editing it in a draft affects every placement. Call
   * `specialize()` first to isolate one placement.
   */
  get definition(): Circuit {
    this.check();
    if (this.library !== null)
      throw new SDKError("REFERENCE", "该元件不是本文件内的子电路");
    return this.circuit.owner.circuit(this.kind);
  }
  /**
   * Enter this specific local placement for probes, device queries and pictures.
   * Repeated instances of one `definition` can hold different state.
   */
  get inside(): Circuit {
    this.check();
    if (!this.child) {
      void this.definition;
      this.#child = this.circuit.enter(this);
    }
    return this.#child!;
  }
  /**
   * Isolate this draft placement along its instance path. Returns the replacement
   * component. Edit its `definition` to change just this instance.
   */
  async specialize(name: string) {
    this.check();
    if (this.library !== null)
      throw new SDKError("REFERENCE", "请选择本文件内的子电路实例");
    const { instance: path, owner, root } = this.circuit;
    await owner.change(path.length ? "specializePath" : "specialize", {
      circuit: root,
      path,
      component: this.id,
      name,
    });
    let parent = owner.circuit(root);
    for (const id of path) parent = parent.component(id).inside;
    return parent.component(this.id);
  }
  /** @internal */
  invalidatePorts() {
    this.#ports.clear();
  }
  /**
   * Move by an offset and return the component at the new location. Existing
   * connections are retained unless `detach` is true.
   */
  async move(delta: Position, { detach = false } = {}) {
    const { x, y } = this.location;
    const offset = point(delta);
    await this.circuit.move(this, offset, { detach });
    return this.circuit.one(this.kind, { at: [x + offset.x, y + offset.y] });
  }
  /**
   * Apply checked attribute changes in a draft. Reacquire ports after changing the
   * configuration.
   */
  async update(attributes: Attributes) {
    this.check();
    await this.circuit.edit({
      kind: "attributes",
      id: this.id,
      values: values(attributes),
    });
  }
  /** @internal */
  owns(port: Port) {
    return this.#ports.get(port.index) === port;
  }
  /** @internal */
  resolve(end: End): Port {
    const prior = this.#ports.get(end.index);
    if (prior && prior.valid(end)) return prior;
    const port = new Port(this, end);
    this.#ports.set(end.index, port);
    return port;
  }
  /** Resolve all terminals for this part's current configuration. */
  get ports(): Promise<Port[]> {
    return this.readEnds();
  }
  private async readEnds() {
    this.check();
    const placed = this.circuit.owner.placed(this);
    if (placed) return placed.map((e) => this.resolve(e));
    const data = await this.circuit.owner.observe(this.circuit.name);
    this.check();
    return one(
      data.components.filter((part) => part.componentId === this.id),
    ).ends.map((e) => this.resolve(e));
  }
  /** Measure the native bounding rectangle in circuit units for layout planning. */
  get bounds() {
    return this.circuit.owner.observe(this.circuit.name, true).then((data) => {
      this.check();
      const bounds = one(
        data.components.filter((c) => c.componentId === this.id),
      ).bounds;
      if (!bounds) throw new SDKError("UNAVAILABLE", "此视图没有元件外形尺寸");
      return { ...bounds };
    });
  }
  /** Resolve the input terminals from this component's perspective. */
  get inputs() {
    return this.ports.then((all) => all.filter((p) => p.direction === "input"));
  }
  /**
   * Resolve the single output terminal. For multiple outputs select one with
   * `port()`.
   */
  get out() {
    return this.ports.then((all) =>
      one(all.filter((p) => p.direction === "output")),
    );
  }
  /**
   * Resolve one terminal by numeric index, semantic role or runtime tooltip. For
   * example, `await ram.port("clock")` selects a synchronous RAM's clock.
   */
  async port(key: number | string) {
    return one(
      (await this.ports).filter(
        (p) => key === p.index || key === p.role || key === p.tooltip,
      ),
    );
  }
  /** Resolve a zero-based splitter branch. Use `port("trunk")` for the combined bus. */
  async branch(index: number) {
    if (
      this.kind !== "Splitter" ||
      this.origin !== "builtIn" ||
      !Number.isSafeInteger(index) ||
      index < 0
    )
      throw new SDKError("REFERENCE", "请选择分线器支路");
    return this.port(index + 1);
  }
}
/**
 * A component terminal in one definition or instance. Reacquire it after
 * configuration or symbol changes. Use `SimulationOptions.observe` to measure its
 * signal.
 */
export class Port {
  readonly component: Component;
  #end: End;
  /** @internal */
  constructor(component: Component, end: End) {
    this.component = component;
    this.#end = end;
    Object.freeze(this);
  }
  /** @internal */
  valid(end: End) {
    return (
      this.width === end.width &&
      this.direction === end.direction &&
      this.location.x === end.location.x &&
      this.location.y === end.location.y
    );
  }
  /** @internal */
  check() {
    this.component.check();
    if (!this.component.owns(this)) stale();
  }
  /** Definition or instance containing this terminal. */
  get circuit() {
    return this.component.circuit;
  }
  /** Zero-based native terminal index. */
  get index() {
    return this.#end.index;
  }
  /**
   * Direction relative to the part. An input Pin drives the circuit from an output
   * terminal.
   */
  get direction() {
    return this.#end.direction;
  }
  /** Resolved bit width, or null when unknown. */
  get width() {
    return this.#end.width;
  }
  /** Terminal coordinates in circuit units. */
  get location() {
    return { ...this.#end.location };
  }
  /** Runtime-provided tooltip, when available. */
  get tooltip() {
    return this.#end.runtimeTooltip;
  }
  /**
   * Semantic role such as `clock`, `dataIn`, `trunk` or `branch`, when recognized for
   * this configuration.
   */
  get role() {
    return this.component.kind === "Splitter" &&
      this.component.origin === "builtIn"
      ? this.index === 0
        ? "trunk"
        : "branch"
      : this.#end.semanticRole;
  }
  /** Component ID and port index for this sheet. Keep the instance path separately. */
  address() {
    this.check();
    return { component: this.component.id, port: this.index };
  }
  /**
   * Net IDs in bit order for this revision. Throws `UNRESOLVED` for uncertain
   * membership.
   */
  get netIds() {
    return nets(this);
  }
  /**
   * Active driving ports with bit mappings. Check `source` for a single full-width
   * driver.
   */
  get drivers(): Promise<readonly Link[]> {
    return links(this, "output");
  }
  /**
   * Receiving ports with bit mappings. This describes connectivity. Use
   * `Simulation.received()` for actual display acceptance.
   */
  get loads(): Promise<readonly Link[]> {
    return links(this, "input");
  }
  /**
   * Physical wires reachable along conductors, stopping at tunnels and splitters. Use
   * `netIds` for electrical connectivity.
   */
  get wires() {
    return wires(this);
  }
  /**
   * Resolve the unique equal-width driver with the same bit order. For partial or
   * split buses inspect `drivers`.
   */
  get source(): Promise<Port> {
    return wholeSource(this);
  }
  #bits = new Map<number, Bit>();
  /** Select a zero-based bit of a resolved-width terminal. */
  bit(index: number) {
    this.check();
    if (!Number.isInteger(index) || index < 0 || index >= (this.width ?? 0))
      throw new RangeError("位序号超出范围");
    if (!this.#bits.has(index)) this.#bits.set(index, new Bit(this, index));
    return this.#bits.get(index)!;
  }
}
/** One bit of a terminal. Use `contacts` to trace paths through passive connections. */
export class Bit {
  readonly port: Port;
  readonly index: number;
  /** @internal */
  constructor(port: Port, index: number) {
    this.port = port;
    this.index = index;
    Object.freeze(this);
  }
  /** Electrical net identity valid within the current sheet revision. */
  get netId() {
    return nets(this.port, this.index).then((ids) => ids[0]);
  }
  /** Every contact on this bit net, including this bit and passive taps. */
  get contacts() {
    return contacts(this);
  }
}
/**
 * A single drawn segment in a specific revision. Reacquire from `Circuit.wires` after
 * editing.
 */
export class Wire {
  readonly circuit: Circuit;
  readonly id: string;
  readonly start: Readonly<Point>;
  readonly end: Readonly<Point>;
  #version: symbol;
  /** @internal */
  constructor(circuit: Circuit, row: Segment) {
    this.circuit = circuit;
    this.#version = circuit.version;
    this.id = row.id;
    this.start = Object.freeze({ ...row.from });
    this.end = Object.freeze({ ...row.to });
    Object.freeze(this);
  }
  /** @internal */
  check() {
    this.circuit.check();
    if (this.#version !== this.circuit.version) stale();
  }
}
