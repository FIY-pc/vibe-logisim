import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import {
  type Bit,
  type Circuit,
  Component,
  type Port,
  type Position,
  Wire,
  point,
} from "./drawing.ts";
import type { Point, Wire as Segment } from "../index.ts";
import { key, passive, unresolved, type Observation } from "./networks.ts";
import { signature } from "./preserve.ts";
import { SDKError } from "./pipe.ts";
import type { Frame, Simulation } from "./simulation.ts";
import type { RunOptions } from "./measurements.ts";

type Preview = { focus: Observation; revision: string; wires: Segment[] };
/**
 * Map each new pin label to a selected port followed by optional bends and the final
 * pin location.
 */
type PinRoutes = Record<string, readonly [Port, Position, ...Position[]]>;
/**
 * Pin routes for a new definition and an optional placement to replace the selected
 * area.
 */
type Extraction = {
  inputs?: PinRoutes;
  outputs?: PinRoutes;
  replaceAt?: Position;
};
type Bindings = Readonly<Record<string, Port>>;
type Pin = { component: string; port: number; location: Point; width: number };
/**
 * A bit net of an isolated fragment, with corresponding contacts and drivers in the
 * original circuit.
 */
export interface Connection {
  /** Terminals retained by the fragment. */
  readonly inside: readonly Bit[];
  /** Unselected terminals on the corresponding original net. */
  readonly outside: readonly Bit[];
  /** Potential drivers that remain in this fragment. */
  readonly drivers: readonly Bit[];
  /** Potential drivers on the unselected side of the boundary. */
  readonly outsideDrivers: readonly Bit[];
  /** Places where this net meets external wiring or shared tunnels. */
  readonly landings: readonly Point[];
  /** Original net ID when the mapping can be verified, otherwise null. */
  readonly original: string | null;
  /**
   * Electrical role after cutting the selection. Shared, bidirectional or unresolved
   * nets block extraction.
   */
  readonly direction:
    | "input"
    | "output"
    | "passive"
    | "internal"
    | "inout"
    | "shared"
    | "unresolved";
}

function bitKey(id: string, index: number, bit: number) {
  return id + ":" + index + ":" + bit;
}
function address(bit: Bit) {
  return bitKey(bit.port.component.id, bit.port.index, bit.index);
}
function group<T>(map: Map<string, T[]>, name: string, item: T) {
  if (!map.has(name)) map.set(name, []);
  map.get(name)!.push(item);
}
function terminals(focus: Observation) {
  const conflicts = new Set(
    focus.widthIncompatibilities.flatMap((w) =>
      w.points.map((p) => key(p.location)),
    ),
  );
  const unknown = new Set(focus.uncertainNets);
  const bits = new Map<string, string | null>();
  const parts = new Map<string, ReturnType<typeof signature>>();
  for (const p of focus.components) {
    parts.set(p.componentId, signature(p));
    for (const e of p.ends) {
      const nets = new Map(e.netBits.map((b) => [b.bit, b.netId]));
      for (let b = 0; b < (e.width ?? 0); b++) {
        const net = nets.get(b);
        bits.set(
          bitKey(p.componentId, e.index, b),
          net && !conflicts.has(key(e.location)) && !unknown.has(net)
            ? net
            : null,
        );
      }
    }
  }
  return { bits, parts };
}
type Terminals = ReturnType<typeof terminals>;

// Local net numbers are unrelated to the original. Cutting away components
// may split a net. Adding temporary test pins may neither split nor join.
function verify(
  old: Terminals,
  current: Terminals,
  previous: Observation,
  renamed: Map<string, string>,
  allowCuts: boolean,
) {
  const forward = new Map<string, string>(),
    reverse = new Map<string, string>();
  for (const p of previous.components) {
    const id = renamed.get(p.componentId);
    if (!id) continue;
    if (!same(old.parts.get(p.componentId), current.parts.get(id)))
      unresolved("片段中的引脚或元件不匹配");
    for (const e of p.ends)
      for (let b = 0; b < (e.width ?? 0); b++) {
        const was = old.bits.get(bitKey(p.componentId, e.index, b));
        const next = current.bits.get(bitKey(id, e.index, b));
        if (!was && allowCuts) continue;
        if (
          !was ||
          !next ||
          (reverse.has(next) && reverse.get(next) !== was) ||
          (!allowCuts && forward.has(was) && forward.get(was) !== next)
        )
          unresolved("片段中的位网发生变化");
        forward.set(was, next);
        reverse.set(next, was);
      }
  }
}
function privateWires(focus: Observation, selection: Set<string>) {
  const allowed = new Set<string>(),
    unknown = new Set(focus.uncertainNets);
  for (const net of focus.bitNets) {
    if (
      !unknown.has(net.netId) &&
      net.contacts.every((c) => selection.has(c.componentId)) &&
      new Set(net.contacts.map((c) => c.componentId + ":" + c.endIndex)).size >
        1
    )
      allowed.add(net.netId);
  }
  const bundles = new Set(
    focus.wireBundles
      .filter(
        (b) =>
          b.valid &&
          b.bitNets.length &&
          b.bitNets.every((n) => n.netId && allowed.has(n.netId)),
      )
      .map((b) => b.bundleId),
  );
  const inside = new Set<string>(),
    outside = new Set<string>();
  for (const w of focus.wires)
    if (w.wireId)
      (w.bundleId && bundles.has(w.bundleId) ? inside : outside).add(w.wireId);
  for (const id of outside) inside.delete(id);
  return inside;
}
function geometry(a: Point, b: Point) {
  return [key(a), key(b)].sort().join("|");
}
function length(a: Point, b: Point) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}
function cuts(focus: Observation, wires: readonly Wire[], preview: Preview) {
  const ids = new Map(wires.map((w) => [geometry(w.start, w.end), w.id]));
  const mapped = new Map(
    preview.wires.map((w) => [
      w.id,
      ids.get(geometry(w.from, w.to)) ?? unresolved("无法核对片段导线"),
    ]),
  );
  const selected = new Set(mapped.values());
  if (selected.size !== wires.length || mapped.size !== wires.length)
    unresolved("无法确定导线归属");
  const bundles = new Map(
    focus.wireBundles
      .filter((b) => b.valid)
      .map((b) => [b.bundleId, b.bitNets]),
  );
  const sizes = new Map<string, number>(),
    old = new Map<string, Point[]>(),
    outside = new Map<string, Point[]>();
  for (const atom of focus.wires) {
    const id = atom.wireId;
    if (id && selected.has(id)) {
      sizes.set(id, (sizes.get(id) ?? 0) + length(atom.from, atom.to));
      for (const p of [atom.from, atom.to]) group(old, id, p);
    } else if (atom.bundleId)
      for (const b of bundles.get(atom.bundleId) ?? []) {
        if (b.netId)
          for (const p of [atom.from, atom.to]) group(outside, b.netId, p);
      }
  }
  for (const w of wires)
    if (sizes.get(w.id) !== length(w.start, w.end))
      unresolved("无法核对导线 " + w.id + " 的全部线段");
  const locations = new Map<string, Point[]>(),
    through = new Set<string>();
  const touched = new Set(
    preview.focus.bitNets.filter((n) => n.contacts.length).map((n) => n.netId),
  );
  const external = new Set(
    focus.components.flatMap((p) => p.ends.map((e) => key(e.location))),
  );
  for (const points of outside.values())
    for (const p of points) external.add(key(p));
  for (const b of preview.focus.wireBundles) {
    if (!b.valid) continue;
    const original = b.wireIds.map(
      (id) => mapped.get(id) ?? unresolved("无法核对导线"),
    );
    const points = original.flatMap((id) => old.get(id) ?? []);
    for (const bit of b.bitNets)
      if (bit.netId) for (const p of points) group(locations, bit.netId, p);
    if (
      !b.bitNets.some((n) => n.netId && touched.has(n.netId)) &&
      new Set(points.map(key).filter((p) => external.has(p))).size >= 2
    )
      for (const id of original) through.add(id);
  }
  return {
    locations,
    outside,
    through: wires.filter((w) => through.has(w.id)),
  };
}

function connections(
  c: Circuit,
  focus: Observation,
  selected: Set<string>,
  old: Terminals,
  local: Terminals,
  cut: ReturnType<typeof cuts>,
): Connection[] {
  const inside = new Map<string, Bit[]>(),
    outside = new Map<string, Bit[]>();
  const inert = new Set(
    focus.components
      .filter((p) => passive(p.factoryClass))
      .map((p) => p.componentId),
  );
  const tunnels = new Set(
    focus.tunnels
      .filter((t) => t.sameLabelPeers.some((id) => !selected.has(id)))
      .map((t) => t.componentId),
  );
  for (const p of focus.components) {
    const placed = c.component(p.componentId);
    for (const e of p.ends) {
      const port = placed.resolve(e);
      for (let b = 0; b < (e.width ?? 0); b++) {
        const bit = port.bit(b),
          k = address(bit),
          net = old.bits.get(k);
        if (selected.has(p.componentId))
          group(inside, local.bits.get(k) ?? "missing:" + k, bit);
        else if (net) group(outside, net, bit);
      }
    }
  }
  const active = (bit: Bit) => !inert.has(bit.port.component.id);
  const sources = (bits: Bit[]) =>
    bits.filter(
      (b) => active(b) && ["output", "inout"].includes(b.port.direction),
    );
  return Array.from(inside, ([net, bits]) => {
    const all = new Set(bits.map((b) => old.bits.get(address(b))));
    const original = all.size === 1 ? ([...all][0] ?? null) : null;
    const peers = original ? (outside.get(original) ?? []) : [];
    const drivers = sources(bits),
      outsideDrivers = sources(peers);
    const external = new Set(
      [
        ...peers.map((b) => b.port.location),
        ...(original ? (cut.outside.get(original) ?? []) : []),
      ].map(key),
    );
    const points = [
      ...bits.map((b) => b.port.location),
      ...(cut.locations.get(net) ?? []),
    ];
    const sites = new Map(
      points.filter((p) => external.has(key(p))).map((p) => [key(p), p]),
    );
    for (const b of bits)
      if (tunnels.has(b.port.component.id))
        sites.set(key(b.port.location), b.port.location);
    const landings = [...sites.values()]
      .map((p) => ({ ...p }))
      .sort((a, b) => a.x - b.x || a.y - b.y);
    const readers = bits.some((b) => active(b) && b.port.direction === "input");
    let direction: Connection["direction"];
    if (!original || !local.bits.get(address(bits[0])))
      direction = "unresolved";
    else if (
      bits.some(
        (b) => active(b) && !["input", "output"].includes(b.port.direction),
      )
    )
      direction = "inout";
    else if (drivers.length && outsideDrivers.length) direction = "shared";
    else if (drivers.length)
      direction =
        readers && !peers.length && !landings.length ? "internal" : "output";
    else direction = readers ? "input" : "passive";
    return Object.freeze({
      inside: Object.freeze(bits),
      outside: Object.freeze(peers),
      drivers: Object.freeze(drivers),
      outsideDrivers: Object.freeze(outsideDrivers),
      landings: Object.freeze(landings),
      original,
      direction,
    });
  });
}

/**
 * A selection from `Circuit.fragment()` with its own connectivity. Recreate it after
 * editing the sheet.
 */
export class Fragment {
  readonly circuit: Circuit;
  readonly revision: string;
  readonly components: readonly Component[];
  readonly wires: readonly Wire[];
  /** Every fragment bit net, including internal and ambiguous connections. */
  readonly connections: readonly Connection[];
  /** Selected wires passing through the fragment without serving selected contacts. */
  readonly through: readonly Wire[];
  /** Connections with internal receivers and no internal driver. */
  readonly inputs: readonly Connection[];
  /** Connections driven inside and classified as outputs. */
  readonly outputs: readonly Connection[];
  #preview: Preview;
  #local: Terminals;
  #selected: Set<string>;
  #keep: string[];
  #version: symbol;
  #internal: Set<string>;
  #byBit = new Map<Bit, Connection>();
  private constructor(
    c: Circuit,
    items: Component[],
    wires: Wire[],
    focus: Observation,
    preview: Preview,
    internal: Set<string>,
  ) {
    this.circuit = c;
    this.revision = c.owner.revision;
    this.#version = c.version;
    this.components = Object.freeze(items);
    this.wires = Object.freeze(wires);
    this.#selected = new Set(items.map((p) => p.id));
    this.#internal = internal;
    this.#keep = [...this.#selected, ...wires.map((w) => w.id)].sort();
    this.#preview = preview;
    this.#local = terminals(preview.focus);
    const original = terminals(focus);
    verify(
      original,
      this.#local,
      focus,
      new Map(items.map((p) => [p.id, p.id])),
      true,
    );
    const cut = cuts(focus, wires, preview);
    this.through = Object.freeze(cut.through);
    this.connections = Object.freeze(
      connections(c, focus, this.#selected, original, this.#local, cut),
    );
    this.inputs = Object.freeze(
      this.connections.filter((t) => t.direction === "input"),
    );
    this.outputs = Object.freeze(
      this.connections.filter((t) => t.direction === "output"),
    );
    for (const n of this.connections)
      for (const b of n.inside) this.#byBit.set(b, n);
  }
  /** @internal */
  static async select(
    c: Circuit,
    components: Component | readonly Component[],
    { wires }: { wires?: readonly Wire[] } = {},
  ) {
    const items = [
      ...new Set(components instanceof Component ? [components] : components),
    ];
    if (!items.length || !items.every((p) => p instanceof Component))
      throw new TypeError("请选择片段元件");
    for (const item of items) c.require(item);
    const version = c.version;
    const focus = await c.owner.observe(c.name);
    if (!focus.wireBundles || !focus.uncertainNets)
      throw new SDKError("UNSUPPORTED", "片段需要完整的接线观测");
    const internal = privateWires(focus, new Set(items.map((p) => p.id)));
    const selected = wires
      ? [...new Set(wires)]
      : c.wires.filter((w) => internal.has(w.id));
    for (const item of selected) {
      if (!(item instanceof Wire)) throw new TypeError("请选择导线");
      c.require(item);
    }
    const keep = [...items, ...selected].map((o) => o.id).sort();
    const preview = await c.owner.request<Preview>("fragment", {
      circuit: c.name,
      keep,
    });
    if (c.version !== version)
      throw new SDKError("STALE_REVISION", "选择期间电路已改变");
    return new Fragment(c, items, selected, focus, preview, internal);
  }
  #check() {
    this.circuit.check();
    if (this.circuit.version !== this.#version)
      throw new SDKError("STALE_REVISION", "图纸已变化，请重新选取片段");
  }
  /** Look up the fragment connection containing a selected terminal bit. */
  net(bit: Bit) {
    this.#check();
    this.circuit.require(bit.port);
    const result = this.#byBit.get(bit);
    if (!result) throw new SDKError("REFERENCE", "这个端口不在片段内");
    return result;
  }
  #port(port: Port) {
    this.circuit.require(port);
    if (!this.#selected.has(port.component.id))
      throw new SDKError("REFERENCE", "这个端口不在片段内");
    return port;
  }
  /**
   * Copy the selection into a new draft definition. Each pin route starts with a
   * selected port and ends at the desired pin position. `replaceAt` also replaces the
   * original part of the circuit, requiring all internal wires and explicit pins for
   * each boundary connection.
   */
  async extract(
    name: string,
    { inputs = {}, outputs = {}, replaceAt }: Extraction = {},
  ) {
    this.#check();
    const c = this.circuit;
    if (!c.owner.draft || c.instance.length)
      throw new SDKError("READ_ONLY", "请在草稿的电路定义中选取片段");
    if (!name.trim() || name.trim() !== name || /\p{C}/u.test(name))
      throw new SDKError("INVALID_REQUEST", "请输入有效电路名称");
    if (
      this.connections.some((n) =>
        ["unresolved", "inout", "shared"].includes(n.direction),
      )
    )
      unresolved("无法确认片段中的位网或驱动方向");
    const pins = [];
    const labels = new Set(
      this.components.filter((p) => p.kind === "Pin").map((p) => p.label),
    );
    const driven = new Set<Connection>(),
      exposed = new Set<Connection>();
    for (const [output, routes] of [
      [false, inputs],
      [true, outputs],
    ] as const)
      for (const [label, [part, ...route]] of Object.entries(routes)) {
        if (!label.trim() || labels.has(label))
          throw new SDKError("INVALID_REQUEST", "引脚名称不能为空或重复");
        labels.add(label);
        const port = this.#port(part);
        if (!route.length) throw new TypeError("请给边界端口指定引脚坐标");
        for (let i = 0; i < (port.width ?? 0); i++) {
          const net = this.net(port.bit(i));
          exposed.add(net);
          if (!output) {
            if (net.drivers.length || driven.has(net))
              throw new SDKError("DRIVER", "端口已有驱动");
            driven.add(net);
          }
        }
        pins.push({
          label,
          output,
          route: route.map(point),
          ...port.address(),
        });
      }
    if (replaceAt) {
      if (
        this.through.length ||
        this.wires.length !== this.#internal.size ||
        this.wires.some((w) => !this.#internal.has(w.id))
      )
        throw new SDKError("INTERFACE", "原位替换需要完整的内部导线");
      if (
        this.connections.some(
          (n) => (n.outside.length || n.landings.length) && !exposed.has(n),
        )
      )
        throw new SDKError("INTERFACE", "请为每处跨界连接指定引脚");
    }
    await c.owner.change("extract", {
      name,
      circuit: c.name,
      keep: this.#keep,
      replaceAt: replaceAt ? point(replaceAt) : null,
      preview: this.#preview.revision,
      pins,
    });
    return c.owner.circuit(name);
  }
  /**
   * Run just this fragment with alias-to-port maps for drives and probes. Undriven
   * terminals can receive temporary input pins. The original sheet stays unchanged.
   * Close the returned run after use.
   */
  async simulate({
    drives,
    observe,
    engine = "auto",
  }: RunOptions & {
    drives: Bindings;
    observe: Bindings;
  }): Promise<Simulation> {
    this.#check();
    const { Simulation, Source } = await import("./simulation.ts");
    const c = this.circuit,
      owner = c.owner;
    const pins = new Map<string, Port>(),
      existing = new Map<string, string>(),
      used = new Set<Connection>();
    for (const [name, p] of Object.entries(drives)) {
      const port = this.#port(p),
        part = port.component;
      if (!port.width) unresolved("无法确定端口位宽");
      const input =
        part.origin === "builtIn" &&
        ["Pin", "Button"].includes(part.kind) &&
        !port.index &&
        port.direction === "output";
      for (let i = 0; i < port.width; i++) {
        const bit = port.bit(i),
          net = this.net(bit);
        if (net.direction === "unresolved") unresolved("无法核对接线");
        if (
          used.has(net) ||
          (input
            ? net.drivers.length !== 1 || net.drivers[0] !== bit
            : !["input", "passive"].includes(net.direction))
        )
          throw new SDKError("DRIVER", "片段内已有驱动");
        used.add(net);
      }
      if (input) existing.set(name, part.id);
      else pins.set(name, port);
    }
    const places: Pin[] = [...pins.values()].map((port) => ({
      ...port.address(),
      location: port.location,
      width: port.width!,
    }));
    const request = { circuit: c.name, keep: this.#keep, pins: places };
    this.#check();
    const preview = places.length
      ? await owner.request<Preview>("fragment", request)
      : this.#preview;
    const names = new Map([...this.#selected].map((id) => [id, id]));
    if (places.length) {
      const now = terminals(preview.focus);
      for (const [id, sig] of this.#local.parts) {
        const candidates = [...now.parts].filter(([, s]) => same(s, sig));
        if (candidates.length !== 1)
          unresolved("添加测试输入后无法唯一对应原有元件");
        names.set(id, candidates[0][0]);
      }
      const originals = new Set(names.values());
      if (originals.size !== names.size) unresolved("添加测试输入后元件重合");
      verify(this.#local, now, this.#preview.focus, names, false);
      for (const [name, id] of existing) existing.set(name, names.get(id)!);
      for (const [name, p] of pins) {
        const additions = preview.focus.components.filter(
          (item) =>
            item.factoryName === "Pin" &&
            !originals.has(item.componentId) &&
            key(item.location) === key(p.location),
        );
        if (additions.length !== 1) unresolved("无法定位测试输入");
        const test = additions[0].componentId;
        for (let i = 0; i < p.width!; i++) {
          const net = now.bits.get(bitKey(test, 0, i));
          if (
            !net ||
            net !== now.bits.get(bitKey(names.get(p.component.id)!, p.index, i))
          )
            unresolved("测试输入未按位连接");
        }
        existing.set(name, test);
      }
    }
    const bound = Object.freeze(Object.fromEntries(existing));
    const probes = Object.freeze(
      Object.fromEntries(
        Object.entries(observe).map(([name, p]) => [
          name,
          Object.freeze({
            component: names.get(this.#port(p).component.id)!,
            port: p.index,
            path: Object.freeze([]),
          }),
        ]),
      ),
    );
    this.#check();
    const frame = await owner.request<Frame>("fragment", {
      ...request,
      preview: preview.revision,
      start: {
        op: "start",
        circuit: c.name,
        engine,
        drives: bound,
        observe: probes,
      },
    });
    try {
      if (frame.revision !== preview.revision)
        throw new SDKError("STALE_REVISION", "实验结果与片段修订不符");
      return new Simulation(
        owner,
        frame,
        new Source({
          document: "fragment:" + owner.document,
          revision: frame.revision,
          dependencies: owner.dependencies,
          circuit: c.name,
          engine: frame.engine,
          run: randomUUID(),
          drives: bound,
          observe: probes,
          initial: {},
          responders: [],
          epoch: 0,
        }),
      );
    } catch (e) {
      await owner.raw("stop", { run: frame.run }).catch(() => {});
      throw e;
    }
  }
}
