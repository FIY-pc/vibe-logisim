import { SDKError } from "./pipe.ts";
import type { Point } from "../index.ts";
import type { Bit, Circuit, Port } from "./drawing.ts";
export type End = {
  index: number;
  direction: string;
  width: number | null;
  location: Point;
  wholeSource?: { component: string; port: number } | null;
  semanticRole?: string;
  runtimeTooltip?: string;
  netBits: { bit: number; netId: string | null }[];
};
type Contact = {
  location: Point;
  componentId: string;
  endIndex: number;
  bit: number;
};
export type Observation = {
  circuit: string;
  components: {
    componentId: string;
    factoryClass: string;
    factoryName: string;
    location: Point;
    bounds?: Point & { width: number; height: number };
    ends: End[];
  }[];
  widthIncompatibilities: { points: { location: Point; width: number }[] }[];
  bitNets: { netId: string; contacts: Contact[] }[];
  uncertainNets: string[];
  wires: {
    wireId: string | null;
    from: Point;
    to: Point;
    bundleId: string | null;
  }[];
  wireBundles: {
    bundleId: string;
    wireIds: string[];
    valid: boolean;
    bitNets: { netId: string | null }[];
  }[];
  tunnels: { componentId: string; sameLabelPeers: string[] }[];
};
/**
 * A connected port and its `[localBit, remoteBit]` pairs. Inspect these mappings for
 * reordered or split buses.
 */
export type Link = {
  port: Port;
  bits: readonly (readonly [localBit: number, remoteBit: number])[];
};
export function passive(factory: string) {
  return (
    factory === "com.cburch.logisim.circuit.SplitterFactory" ||
    factory === "com.cburch.logisim.std.wiring.Tunnel"
  );
}
export function unresolved(detail: string): never {
  throw new SDKError("UNRESOLVED", detail);
}
export function key(p: Point) {
  return p.x + "," + p.y;
}
function observe(c: Circuit) {
  return c.owner.observe(c.name);
}
const cache = new WeakMap<Observation, ReturnType<typeof index>>();
function index(data: Observation) {
  return {
    components: new Map(data.components.map((p) => [p.componentId, p])),
    nets: new Map(data.bitNets.map((n) => [n.netId, n.contacts])),
    faults: new Set(
      data.widthIncompatibilities.flatMap((f) =>
        f.points.map((p) => key(p.location)),
      ),
    ),
    uncertain: new Set(data.uncertainNets),
  };
}
function lookup(data: Observation) {
  if (!cache.has(data)) cache.set(data, index(data));
  return cache.get(data)!;
}
export async function nets(
  port: Port,
  bit?: number,
): Promise<readonly string[]> {
  port.check();
  const ix = lookup(await observe(port.circuit));
  port.check();
  const end = ix.components
    .get(port.component.id)
    ?.ends.find((e) => e.index === port.index);
  if (
    !end?.width ||
    end.width !== port.width ||
    ix.faults.has(key(port.location))
  )
    unresolved("所在接点有位宽冲突或位宽不确定");
  const ids = new Map(end.netBits.map((p) => [p.bit, p.netId]));
  const bits =
    bit === undefined ? Array.from({ length: end.width }, (_, i) => i) : [bit];
  return bits.map((i) => {
    const id = ids.get(i);
    return id && !ix.uncertain.has(id)
      ? id
      : unresolved("无法确定端口第 " + i + " 位的连接");
  });
}
function selected(c: Circuit, id: string, ix: ReturnType<typeof index>) {
  return (ix.nets.get(id) ?? unresolved("缺少端口位网信息")).map((t) => {
    const part = ix.components.get(t.componentId);
    const end = part?.ends.find((e) => e.index === t.endIndex);
    if (!end || !part) unresolved("缺少端口信息");
    const port = c.component(t.componentId).resolve(end);
    return { port, bit: t.bit, passive: passive(part.factoryClass) };
  });
}
export async function contacts(bit: Bit): Promise<readonly Bit[]> {
  const c = bit.port.circuit;
  const id = await bit.netId;
  const ix = lookup(await observe(c));
  bit.port.check();
  return selected(c, id, ix).map((t) => t.port.bit(t.bit));
}
async function active(port: Port, bit?: number) {
  const c = port.circuit;
  const ids = await nets(port, bit);
  const ix = lookup(await observe(c));
  port.check();
  const taps = new Set<Port>();
  const groups = ids.map((id) =>
    selected(c, id, ix).filter((t) => {
      if (t.passive) {
        taps.add(t.port);
        return false;
      }
      if (!["input", "output"].includes(t.port.direction))
        unresolved("接点可能双向驱动，请逐位检查");
      return true;
    }),
  );
  return { ids, groups, taps };
}
export async function links(port: Port, direction: string): Promise<Link[]> {
  const { groups } = await active(port);
  const result = new Map<Port, [number, number][]>();
  groups.forEach((group, i) => {
    for (const t of group)
      if (t.port.direction === direction) {
        if (!result.has(t.port)) result.set(t.port, []);
        result.get(t.port)!.push([i, t.bit]);
      }
  });
  return Array.from(result, ([port, bits]) => ({ port, bits }));
}
export async function signal(pin: Port, bit?: number): Promise<Port> {
  if (bit !== undefined) pin.bit(bit);
  const { ids, groups, taps } = await active(pin, bit);
  const sources = groups.map((g) => {
    const drivers = g.filter((t) => t.port.direction === "output");
    return drivers.length === 1
      ? drivers[0]
      : unresolved("信号没有唯一驱动，请检查 drivers");
  });
  const source = sources[0].port;
  if (
    source.width === ids.length &&
    sources.every((t, i) => t.port === source && t.bit === i)
  )
    return source;
  const candidates: Port[] = [];
  for (const p of taps)
    if (
      p.width === ids.length &&
      (await p.netIds).every((id, i) => id === ids[i])
    )
      candidates.push(p);
  if (candidates.length === 1) return candidates[0];
  if (!candidates.length)
    unresolved("没有对应宽度和位序的端口，请先放置分线器");
  const { seen } = await physical(pin);
  const local = candidates.filter((p) => seen.has(key(p.location)));
  if (!local.length)
    throw new SDKError("AMBIGUOUS", "存在多个可接位置，请指定端口");
  const distance = (p: Port) =>
    Math.abs(p.location.x - pin.location.x) +
    Math.abs(p.location.y - pin.location.y);
  return local.sort(
    (a, b) =>
      distance(a) - distance(b) ||
      a.location.x - b.location.x ||
      a.location.y - b.location.y ||
      a.component.id.localeCompare(b.component.id) ||
      a.index - b.index,
  )[0];
}

// Cut only at actual wire ends and terminals. A plain X does not join the nets.
export function adjacency(data: Observation) {
  const graph = new Map<string, { at: Point; id: string | null }[]>();
  const points = new Map<string, Point>();
  for (const w of data.wires) {
    points.set(key(w.from), w.from);
    points.set(key(w.to), w.to);
  }
  for (const c of data.components)
    for (const e of c.ends) points.set(key(e.location), e.location);
  const lines = new Map<string, Point[]>();
  function line(axis: "x" | "y", p: Point) {
    const name = axis + p[axis];
    if (!lines.has(name)) lines.set(name, []);
    return lines.get(name)!;
  }
  for (const p of points.values()) {
    line("x", p).push(p);
    line("y", p).push(p);
    graph.set(key(p), []);
  }
  for (const ps of lines.values()) ps.sort((a, b) => a.x - b.x || a.y - b.y);
  for (const w of data.wires) {
    const axis = w.from.x === w.to.x ? "x" : "y",
      other = axis === "x" ? "y" : "x";
    const ps = line(axis, w.from);
    let from = w.from,
      to = w.to;
    if (from[other] > to[other]) [from, to] = [to, from];
    let lo = 0,
      hi = ps.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ps[mid][other] <= from[other]) lo = mid + 1;
      else hi = mid;
    }
    let prev = from;
    for (let i = lo; i < ps.length && ps[i][other] <= to[other]; i++) {
      const p = ps[i];
      graph.get(key(prev))!.push({ at: p, id: w.wireId });
      graph.get(key(p))!.push({ at: prev, id: w.wireId });
      prev = p;
    }
  }
  return graph;
}
async function physical(port: Port) {
  port.check();
  const graph = adjacency(await observe(port.circuit));
  port.check();
  const seen = new Set<string>(),
    ids = new Set<string | null>(),
    stack = [key(port.location)];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const edge of graph.get(id) ?? []) {
      ids.add(edge.id);
      stack.push(key(edge.at));
    }
  }
  return { seen, ids };
}
export async function wires(port: Port) {
  const { ids } = await physical(port);
  const found = port.circuit.wires.filter((w) => ids.has(w.id));
  if (found.length !== ids.size) unresolved("原生线段与文档导线无法对应");
  return found;
}
export async function wholeSource(port: Port): Promise<Port> {
  await nets(port);
  const ix = lookup(await observe(port.circuit));
  port.check();
  const source = ix.components
    .get(port.component.id)
    ?.ends.find((e) => e.index === port.index)?.wholeSource;
  if (source === undefined)
    throw new SDKError("PROTOCOL", "当前服务未提供整组驱动信息");
  if (!source) unresolved("无法确认信号的唯一整端驱动，请检查 drivers");
  return port.circuit.component(source.component).port(source.port);
}
