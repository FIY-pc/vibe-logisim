"""Keep the native net identities of two separate observations apart."""
from collections import defaultdict

from .errors import SDKError


PASSIVE = {"com.cburch.logisim.circuit.SplitterFactory", "com.cburch.logisim.std.wiring.Tunnel"}


def point(data):
    return data["x"], data["y"]


def terminals(focus):
    """Identify real terminals by owner, index and bit, including missing bits."""
    faults = {point(p["location"]) for group in focus["widthIncompatibilities"]
              for p in group["points"]}
    uncertain = set(focus["uncertainNets"])
    nets, signature = {}, {}
    for part in focus["components"]:
        component = part["componentId"]
        ports = {}
        for end in part["ends"]:
            pos = point(end["location"])
            index = end["index"]
            ports[index] = (pos, end["width"], end["direction"])
            bits = {b["bit"]: b.get("netId") for b in end["netBits"]}
            for bit in range(end["width"] or 0):
                net = bits.get(bit)
                nets[component, index, bit] = None if pos in faults or net in uncertain else net
        signature[component] = (part["factoryClass"], part["factoryName"], point(part["location"]), ports)
    return nets, signature


def verify(before, after, selected, *, allow_cuts):
    """A cut may split a net. Adding a temporary driver may do neither."""
    old, original = before
    new, local = after
    forward, reverse = {}, {}
    for part in selected:
        if part not in original or original[part] != local.get(part):
            raise SDKError(f"Could not verify the component and pins for {part} in the fragment.", code="UNRESOLVED")
    for key, net in new.items():
        if key[0] not in selected:
            continue
        previous = old[key]
        if previous is None and allow_cuts:
            continue
        if (not net or reverse.setdefault(net, previous) != previous
                or not allow_cuts and forward.setdefault(previous, net) != net):
            raise SDKError(f"The fragment changed the wiring of {key}.", code="UNRESOLVED")


def bundles(focus):
    return {b["bundleId"]: [bit.get("netId") for bit in b["bitNets"]]
            for b in focus["wireBundles"] if b["valid"]}


def private_wires(focus, parts):
    """Only carry entire native connections proven private to the selection."""
    allowed = set()
    for net in focus["bitNets"]:
        ends = {(b["componentId"], b["endIndex"]) for b in net["contacts"]}
        if (len(ends) > 1 and all(owner in parts for owner, _ in ends)
                and net["netId"] not in focus["uncertainNets"]):
            allowed.add(net["netId"])
    native = bundles(focus)
    inside, outside = set(), set()
    for atom in focus["wires"]:
        bits = native.get(atom["bundleId"])
        target = inside if bits and all(n in allowed for n in bits) else outside
        target.add(atom["wireId"])
    return inside - outside


def _extent(a, b):
    return abs(a[0] - b[0]) + abs(a[1] - b[1])


def cuts(sheet, selected, local, local_wires):
    """Keep original T junctions even when the cut removes the branch.

    The native observer assigns each physical piece to only one document
    wire. Reject partial/ambiguous ownership of a retained segment.
    """
    geometry = {frozenset((w.start, w.end)): w.id for w in selected}
    mapping = {w["id"]: geometry.get(frozenset((point(w["from"]), point(w["to"]))))
               for w in local_wires}
    kept = {w.id for w in selected}
    if None in mapping.values() or set(mapping.values()) != kept or len(mapping) != len(kept):
        raise SDKError("Could not verify the wires in the fragment.", code="UNRESOLVED")
    original = bundles(sheet)
    sizes, old_points = defaultdict(int), defaultdict(set)
    outside = defaultdict(set)
    for atom in sheet["wires"]:
        key = atom["wireId"]
        ends = point(atom["from"]), point(atom["to"])
        if key in kept:
            sizes[key] += _extent(*ends)
            old_points[key].update(ends)
        else:
            for net in original.get(atom["bundleId"], ()):
                outside[net].update(ends)
    for wire in selected:
        if not sizes[wire.id] or sizes[wire.id] != _extent(wire.start, wire.end):
            raise SDKError(f"Could not verify all segments of wire {wire.id}.", code="UNRESOLVED")

    locations, through = defaultdict(set), set()
    touched = {n["netId"] for n in local["bitNets"] if n["contacts"]}
    # A detached path through the selection must reach the environment
    # at two distinct positions. One dangling stub is not a through path.
    external = {point(b["location"]) for n in sheet["bitNets"] for b in n["contacts"]}
    external.update(p for points in outside.values() for p in points)
    for bundle in local["wireBundles"]:
        if not bundle["valid"]:
            continue
        wires = {mapping[k] for k in bundle["wireIds"]}
        points = {p for key in wires for p in old_points[key]}
        bits = {bit.get("netId") for bit in bundle["bitNets"]}
        for bit in bits:
            locations[bit].update(points)
        if not bits & touched and len(points & external) >= 2:
            through.update(wires)
    return outside, locations, tuple(w for w in selected if w.id in through)
