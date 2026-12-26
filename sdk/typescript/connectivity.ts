import type { Point } from "./index.ts";

/** A bit index and its electrical net ID, or null when unresolved. */
export interface SignalBit {
  bit: number;
  netId: string | null;
}
/**
 * One native component terminal. On partial components inspect the net contacts to
 * recover bit mappings.
 */
export interface ConnectionEnd {
  index: number;
  location: Point;
  width: number | null;
  direction: string;
  semanticRole?: string | null;
  runtimeTooltip?: string | null;
  /** Absent on a partial component's ends: the nets' contacts hold them. */
  netBits?: SignalBit[];
}
/**
 * One whole component or the subset of its terminals reached through a connection
 * query.
 */
export interface ConnectionComponent {
  componentId: string;
  /** Presentation only: native pins displayed as a single component. */
  groupId?: string;
  factoryName: string;
  displayName?: string;
  selector?: { label?: string | null };
  location: Point;
  bounds: Point & { width: number; height: number };
  /** Read as the peer of another object: only its ends on the nets read. */
  partial?: boolean;
  ends: ConnectionEnd[];
}
/** A drawn wire segment and its bundle ID when known. */
export interface ConnectionWire {
  wireId: string;
  from: Point;
  to: Point;
  bundleId: string | null;
}
/**
 * A group of wire segments carrying the same ordered bit nets. Check `valid` before
 * using the mapping.
 */
export interface ConnectionBundle {
  bundleId: string;
  valid: boolean;
  width: number | null;
  wireIds: string[];
  bitNets: SignalBit[];
}
/** Contacts on one electrical bit net, including paths across tunnels and splitters. */
export interface ConnectionNet {
  netId: string;
  contacts: { componentId: string; endIndex: number; bit: number }[];
}
/** The bit nets read so far, with every component end on them (the
 * components read whole with all their ends) and the wire bundles and wires
 * they pass through. */
export interface ConnectionFocus {
  components: ConnectionComponent[];
  wires: ConnectionWire[];
  wireBundles: ConnectionBundle[];
  bitNets: ConnectionNet[];
}
/** Two reads of one revision together: a component read whole replaces its
 * partial copies, and partial copies add up their ends. */
export function mergeFocus(
  into: ConnectionFocus | null,
  add: Partial<ConnectionFocus> | undefined,
): ConnectionFocus {
  const components = new Map(
    (into?.components ?? []).map((c) => [c.componentId, c]),
  );
  for (const component of add?.components ?? []) {
    const known = components.get(component.componentId);
    if (!known || (known.partial && !component.partial))
      components.set(component.componentId, component);
    else if (known.partial && component.partial) {
      const ends = new Map(known.ends.map((end) => [end.index, end]));
      for (const end of component.ends) ends.set(end.index, end);
      components.set(component.componentId, {
        ...known,
        ends: [...ends.values()].sort((a, b) => a.index - b.index),
      });
    }
  }
  const union = <T>(
    old: T[] = [],
    added: T[] = [],
    key: (item: T) => string,
  ) => [
    ...new Map([...old, ...added].map((item) => [key(item), item])).values(),
  ];
  return {
    components: [...components.values()],
    wires: union(into?.wires, add?.wires, (w) => w.wireId),
    wireBundles: union(into?.wireBundles, add?.wireBundles, (b) => b.bundleId),
    bitNets: union(into?.bitNets, add?.bitNets, (n) => n.netId),
  };
}
/** Component and terminal from which a signal query starts. */
export interface SignalOrigin {
  componentId: string;
  endIndex: number;
}
/** A labeled selection of bits with an optional originating terminal. */
export interface SignalTarget {
  bits: SignalBit[];
  origin: SignalOrigin | null;
  label: string;
}
/** One connected terminal with bit mappings from the selected signal to this peer. */
export interface ConnectionPeer {
  component: ConnectionComponent;
  end: ConnectionEnd;
  pairs: { from: number; to: number }[];
}
/** ID lookups built by `connectionIndex()` for one connectivity result. */
export type ConnectionIndex = ReturnType<typeof connectionIndex>;

/** Native bit nets account for tunnels and splitter mappings; intersections do not. */
export function connectionIndex(focus: ConnectionFocus) {
  return {
    components: new Map(focus.components.map((c) => [c.componentId, c])),
    wires: new Map(focus.wires.map((w) => [w.wireId, w])),
    nets: new Map(focus.bitNets.map((n) => [n.netId, n])),
    bundles: new Map(focus.wireBundles.map((b) => [b.bundleId, b])),
  };
}
/**
 * List the known terminals connected to these bits, excluding the optional origin.
 * Each pair gives a selected bit and the corresponding peer bit.
 */
export function connectedPorts(
  index: ConnectionIndex,
  bits: SignalBit[],
  origin: SignalOrigin | null = null,
): ConnectionPeer[] {
  const peers = new Map<string, ConnectionPeer>();
  for (const bit of bits)
    for (const contact of (bit.netId
      ? index.nets.get(bit.netId)?.contacts
      : []) || []) {
      if (
        contact.componentId === origin?.componentId &&
        contact.endIndex === origin?.endIndex
      )
        continue;
      const component = index.components.get(contact.componentId),
        end = component?.ends.find((e) => e.index === contact.endIndex);
      if (!component || !end) continue;
      const key = `${contact.componentId}:${contact.endIndex}`;
      let peer = peers.get(key);
      if (!peer) {
        peer = { component, end, pairs: [] };
        peers.set(key, peer);
      }
      if (!peer.pairs.some((p) => p.from === bit.bit && p.to === contact.bit))
        peer.pairs.push({ from: bit.bit, to: contact.bit });
    }
  return [...peers.values()];
}
/**
 * Group connected terminals by driver, load, tunnel, splitter and unknown direction.
 * `singleSource` requires one source covering every selected bit. Inspect its `pairs`
 * to verify bit order.
 */
export function signalTrace(
  index: ConnectionIndex,
  bits: SignalBit[],
  origin: SignalOrigin | null = null,
) {
  const peers = connectedPorts(index, bits, origin);
  const self = origin ? index.components.get(origin.componentId) : undefined;
  const end = self?.ends.find((e) => e.index === origin?.endIndex);
  const passive = (peer: ConnectionPeer) =>
    ["Tunnel", "Splitter"].includes(peer.component.factoryName);
  if (
    self &&
    end?.direction === "output" &&
    !["Tunnel", "Splitter"].includes(self.factoryName)
  ) {
    const pairs = bits.flatMap((b) =>
      (end.netBits || [])
        .filter((e) => b.netId && e.netId === b.netId)
        .map((e) => ({ from: b.bit, to: e.bit })),
    );
    if (pairs.length) peers.unshift({ component: self, end, pairs });
  }
  const sources = peers.filter(
    (p) => !passive(p) && p.end.direction === "output",
  );
  const uses = peers.filter((p) => !passive(p) && p.end.direction === "input");
  const unknown = peers.filter(
    (p) => !passive(p) && !["input", "output"].includes(p.end.direction),
  );
  const aliases = peers.filter((p) => p.component.factoryName === "Tunnel");
  const taps = peers.filter((p) => p.component.factoryName === "Splitter");
  const selected = new Set(bits.map((b) => b.bit));
  const singleSource =
    selected.size > 0 &&
    sources.length === 1 &&
    new Set(sources[0].pairs.map((p) => p.from)).size === selected.size
      ? sources[0]
      : null;
  return { peers, sources, uses, unknown, aliases, taps, singleSource };
}
