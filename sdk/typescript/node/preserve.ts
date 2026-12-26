import { isDeepStrictEqual as same } from "node:util";
import { SDKError } from "./pipe.ts";
import { type Circuit, type Port } from "./drawing.ts";
import {
  adjacency,
  key,
  passive,
  unresolved,
  type Observation,
} from "./networks.ts";
import type { Point } from "../index.ts";

type Segment = readonly [Point, Point];
type Span = [number, number];
type Coverage = Map<string, Span[]>;
type Address = readonly [component: string, port: number];
type Terminal = readonly [component: string, port: number, bit: number];
type Part = {
  id: string;
  location: Point;
  library: string | null;
  kind: string;
  attributes: Readonly<Record<string, string>>;
};
type Selection = Port | readonly Port[];
/**
 * Select original ports captured before the edit. `reroute` allows changes to a
 * private branch path. `rewire` also permits a new, unique driver for a receiving
 * port.
 */
export type Preservation = { rewire?: Selection; reroute?: Selection };
type DriverChange = {
  receiver: Address;
  before: Terminal[][];
  after: Terminal[][];
};
type Ends = Map<string, { direction: string; width: number; passive: boolean }>;

function append<K, V>(map: Map<K, V[]>, key: K, v: V) {
  if (!map.has(key)) map.set(key, []);
  map.get(key)!.push(v);
}

// Store intervals instead of enumerating grid cells. Subdivision, reversed
// drawing order and position relative to the origin do not alter coverage.
function coverage(segments: Iterable<Segment>): Coverage {
  const raw: Coverage = new Map();
  for (const [p, q] of segments) {
    const vertical = p.x === q.x;
    if (vertical === (p.y === q.y)) unresolved("不能核对零长度导线或斜线");
    const a = vertical ? p.y : p.x,
      b = vertical ? q.y : q.x;
    append(raw, vertical ? "x" + p.x : "y" + p.y, [
      Math.min(a, b),
      Math.max(a, b),
    ]);
  }
  for (const [axis, spans] of raw) {
    const merged: Span[] = [];
    for (const [a, b] of spans.sort(([a], [b]) => a - b)) {
      const last = merged.at(-1);
      if (last && last[1] >= a) last[1] = Math.max(last[1], b);
      else merged.push([a, b]);
    }
    raw.set(axis, merged);
  }
  return raw;
}
function difference(before: Coverage, after: Coverage) {
  const result: Segment[] = [];
  for (const [axis, spans] of before) {
    const keep = after.get(axis) ?? [],
      fixed = Number(axis.slice(1));
    const at = (n: number) =>
      axis[0] === "x" ? { x: fixed, y: n } : { x: n, y: fixed };
    let i = 0;
    for (const [start, b] of spans) {
      let a = start;
      while (i < keep.length && keep[i][1] <= a) i++;
      while (i < keep.length && keep[i][0] < b) {
        const [left, right] = keep[i];
        if (left > a) result.push([at(a), at(left)]);
        a = Math.max(a, right);
        if (a >= b) break;
        i++;
      }
      if (a < b) result.push([at(a), at(b)]);
    }
  }
  return result;
}

function failure(message: string): never {
  throw new SDKError("NOT_PRESERVED", message);
}
function list(value: Selection = []): readonly Port[] {
  return Array.isArray(value) ? value : [value as Port];
}

/** @internal */
export function signature(part: Observation["components"][number]) {
  return [
    part.factoryClass,
    part.factoryName,
    key(part.location),
    part.ends.map((e) => [e.index, key(e.location), e.width, e.direction]),
  ];
}
function address(id: string, i: number) {
  return id + ":" + i;
}
function terminal([id, i, b]: Terminal) {
  return address(id, i) + ":" + b;
}
function partRecord(p: Part): Part {
  return {
    id: p.id,
    location: p.location,
    kind: p.kind,
    attributes: p.attributes,
    library: p.library,
  };
}

/** A frozen reading of the electrical terminals and physical branches,
 * comparable after closing the source file or reopening another copy. */
export class SheetSnapshot {
  readonly name: string;
  readonly document: string;
  readonly revision: string;
  readonly dependencies: string;
  /** @internal */ readonly siblings?: Map<string, string>;
  /** @internal */ readonly parts = new Map<string, Part>();
  /** @internal */ readonly ports = new Map<
    string,
    ReturnType<typeof signature>
  >();
  /** @internal */ readonly ends: Ends = new Map();
  /** @internal */ readonly nets = new Map<string, string>();
  /** @internal */ readonly bits: Terminal[] = [];
  /** @internal */ readonly drivers = new Map<string, Terminal[]>();
  /** @internal */ readonly lines: Coverage;
  #adjacent: ReturnType<typeof adjacency>;
  #terminals = new Map<string, number>();
  #selected = new Map<Port, Address>();
  private constructor(
    c: Circuit,
    data: Observation,
    others?: Record<string, string>,
  ) {
    this.name = c.name;
    this.document = c.owner.document;
    this.revision = c.owner.revision;
    this.dependencies = c.owner.dependencies;
    if (others)
      this.siblings = new Map(
        Object.entries(others).filter(([name]) => name !== c.name),
      );
    this.lines = coverage(c.wires.map((w) => [w.start, w.end]));
    this.#adjacent = adjacency(data);
    const uncertain = new Set(data.uncertainNets);
    if (
      data.widthIncompatibilities.length ||
      data.components.length !== c.components.length
    )
      unresolved("存在未确定的端口或位宽，无法核对整张图");
    for (const row of data.components) {
      const id = row.componentId,
        component = c.component(id);
      this.parts.set(id, partRecord(component));
      this.ports.set(id, signature(row));
      const inert = passive(row.factoryClass);
      for (const end of row.ends) {
        if (!end.width || end.netBits.length !== end.width)
          unresolved("端口位宽未确定");
        const at = key(end.location);
        this.#terminals.set(at, (this.#terminals.get(at) ?? 0) + 1);
        this.#selected.set(component.resolve(end), [id, end.index]);
        this.ends.set(address(id, end.index), {
          width: end.width,
          direction: end.direction,
          passive: inert,
        });
        for (const [i, b] of end.netBits.entries()) {
          if (i !== b.bit || !b.netId || uncertain.has(b.netId))
            unresolved("位网无法核对");
          const entry: Terminal = [id, end.index, b.bit];
          this.bits.push(entry);
          this.nets.set(terminal(entry), b.netId);
          if (!inert && end.direction !== "input")
            append(this.drivers, b.netId, entry);
        }
      }
    }
    for (const group of this.drivers.values()) group.sort();
  }
  /** @internal */
  static async capture(c: Circuit, { otherDefinitions = false } = {}) {
    c.check();
    const version = c.version;
    const data = await c.owner.observe(c.name);
    const others = otherDefinitions
      ? await c.owner.request<Record<string, string>>("definitionHashes")
      : undefined;
    if (c.version !== version)
      throw new SDKError("STALE_REVISION", "核对期间图纸已变化");
    return new SheetSnapshot(c, data, others);
  }
  /** @internal */
  selected(port: Port) {
    const result = this.#selected.get(port);
    if (!result) throw new SDKError("REFERENCE", "端口不属于改动前的图纸");
    return result;
  }
  /**
   * Trace the original private wire path from a captured terminal up to a branch or
   * another terminal. Ambiguous starts throw.
   */
  branch(port: Port): readonly Segment[] {
    this.selected(port);
    const result: Segment[] = [];
    let current = port.location,
      previous: string | undefined;
    const seen = new Set<string>();
    while (true) {
      const id = key(current),
        edges = this.#adjacent.get(id) ?? [];
      if (seen.has(id)) unresolved("支线形成回路");
      seen.add(id);
      if (previous === undefined) {
        if (this.#terminals.get(id) !== 1 || edges.length > 1)
          throw new SDKError("AMBIGUOUS", "端口处存在分叉或其他端口");
        if (!edges.length) break;
      } else if (this.#terminals.has(id) || edges.length !== 2) break;
      const options = edges.filter((e) => key(e.at) !== previous);
      if (options.length !== 1) unresolved("无法确定原支线");
      previous = id;
      const next = options[0].at;
      result.push([{ ...current }, { ...next }]);
      current = next;
    }
    return result;
  }
  /** @internal */
  sources([id, i]: Address): Terminal[][] {
    const end = this.ends.get(address(id, i))!;
    return Array.from(
      { length: end.width },
      (_, b) => this.drivers.get(this.nets.get(terminal([id, i, b]))!) ?? [],
    );
  }
  /**
   * Compare a same-named circuit or equally scoped snapshot against this baseline and
   * return a `SheetDiff`.
   */
  async diff(target: Circuit | SheetSnapshot) {
    if (target.name !== this.name)
      throw new SDKError("REFERENCE", "请选择同一电路定义");
    const other =
      target instanceof SheetSnapshot
        ? target
        : await SheetSnapshot.capture(target, {
            otherDefinitions: !!this.siblings,
          });
    if (!!this.siblings !== !!other.siblings)
      throw new SDKError("REFERENCE", "其他定义的检查范围不一致");
    return new SheetDiff(this, other);
  }
  /**
   * Compare the target against this baseline and throw on unexpected structural or
   * electrical changes. Use independent simulations to check behavior.
   */
  async assertPreserved(
    target: Circuit | SheetSnapshot,
    options?: Preservation,
  ) {
    (await this.diff(target)).assertPreserved(options);
  }
}

function partition(a: SheetSnapshot, b: SheetSnapshot, stable: Terminal[]) {
  const groups = new Map<string, Map<string, Terminal[]>>();
  for (const entry of stable) {
    const id = terminal(entry),
      left = a.nets.get(id)!,
      right = b.nets.get(id)!;
    if (!groups.has(left)) groups.set(left, new Map());
    append(groups.get(left)!, right, entry);
  }
  return [...groups.values()]
    .filter((v) => v.size > 1)
    .map((v) => [...v.values()]);
}
/**
 * Changes between two sheet snapshots. Wire coverage ignores subdivisions. Terminals
 * are `[componentId, portIndex, bitIndex]`.
 */
export class SheetDiff {
  readonly before: SheetSnapshot;
  readonly after: SheetSnapshot;
  readonly added: Part[] = [];
  readonly removed: Part[] = [];
  /** Pairs of original and updated records for a component ID. */
  readonly modified: [Part, Part][] = [];
  /** Component IDs whose terminal signatures changed. */
  readonly interfaces: string[] = [];
  readonly addedWires: Segment[];
  readonly removedWires: Segment[];
  readonly dependenciesChanged: boolean;
  /** Changed sibling definitions when the snapshot included them. */
  readonly otherDefinitions?: string[];
  /** Groups of previously connected bits separated by the edit. */
  readonly splits: Terminal[][][];
  /** Groups of previously separate bits joined by the edit. */
  readonly joins: Terminal[][][];
  /** Original and new drivers for each affected receiving terminal, grouped by bit. */
  readonly driverChanges: DriverChange[] = [];
  /** @internal */
  constructor(a: SheetSnapshot, b: SheetSnapshot) {
    this.before = a;
    this.after = b;
    this.dependenciesChanged = a.dependencies !== b.dependencies;
    this.addedWires = difference(b.lines, a.lines);
    this.removedWires = difference(a.lines, b.lines);
    if (a.siblings && b.siblings)
      this.otherDefinitions = Array.from(
        new Set([...a.siblings.keys(), ...b.siblings.keys()]),
      )
        .filter((n) => a.siblings!.get(n) !== b.siblings!.get(n))
        .sort();
    const stable = new Set<string>();
    for (const [id, part] of a.parts) {
      const next = b.parts.get(id);
      if (!next) {
        this.removed.push(part);
        continue;
      }
      if (!same(part, next)) this.modified.push([part, next]);
      if (!same(a.ports.get(id), b.ports.get(id))) this.interfaces.push(id);
      else stable.add(id);
    }
    for (const [id, part] of b.parts)
      if (!a.parts.has(id)) this.added.push(part);
    const bits = a.bits.filter(([id]) => stable.has(id));
    this.splits = partition(a, b, bits);
    this.joins = partition(b, a, bits);
    for (const [id, i, bit] of bits) {
      if (bit || a.ends.get(address(id, i))!.direction !== "input") continue;
      const receiver: Address = [id, i];
      const before = a.sources(receiver),
        after = b.sources(receiver);
      if (!same(before, after))
        this.driverChanges.push({ receiver, before, after });
    }
  }
  /**
   * Throw `NOT_PRESERVED` when existing parts, protected branches, connectivity,
   * drivers or dependencies change. Extra loads are allowed. Pass original ports in
   * `reroute` or `rewire` for intentional changes.
   */
  assertPreserved({ rewire, reroute }: Preservation = {}) {
    const a = this.before,
      b = this.after;
    if (this.dependenciesChanged) failure("工程依赖已改变");
    if (this.otherDefinitions?.length)
      failure("其他电路定义已改变 " + this.otherDefinitions.join(", "));
    if (this.removed.length || this.modified.length || this.interfaces.length)
      failure("原有元件或接口已改变");
    const excluded = new Set<string>();
    for (const port of list(rewire)) {
      const pair = a.selected(port),
        addr = address(...pair),
        end = a.ends.get(addr)!;
      if (end.direction !== "input" || end.passive)
        throw new SDKError("REFERENCE", "只能改接接收端");
      if (
        b
          .sources(pair)
          .some(
            (group) =>
              group.length !== 1 ||
              b.ends.get(address(group[0][0], group[0][1]))!.direction !==
                "output",
          )
      )
        failure("改接后缺少唯一驱动");
      excluded.add(addr);
    }
    const allowed = coverage(
      [...list(rewire), ...list(reroute)].flatMap((p) => a.branch(p)),
    );
    if (difference(coverage(this.removedWires), allowed).length)
      failure("原有导线缺失");
    const forward = new Map<string, string>(),
      reverse = new Map<string, string>();
    for (const bit of a.bits) {
      if (excluded.has(address(bit[0], bit[1]))) continue;
      const id = terminal(bit),
        left = a.nets.get(id)!,
        right = b.nets.get(id)!;
      if (
        (forward.has(left) && forward.get(left) !== right) ||
        (reverse.has(right) && reverse.get(right) !== left)
      )
        failure("原有端口之间的连接已改变");
      forward.set(left, right);
      reverse.set(right, left);
    }
    for (const [current, old] of reverse)
      if (!same(a.drivers.get(old) ?? [], b.drivers.get(current) ?? []))
        failure("原信号的驱动已改变");
  }
}
