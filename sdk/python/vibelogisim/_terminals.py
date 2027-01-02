"""Map a bus to actual terminal bits, without presuming complete word connections."""
from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass

from ._fragment_nets import PASSIVE
from .circuit import Port
from .errors import SDKError


@dataclass(frozen=True, slots=True)
class Link:
    """Pairs (queried bit, other bit), in increasing queried-bit order."""
    port: Port
    bits: tuple[tuple[int, int], ...]


def _contacts(port, ids, passive=None):
    """Enumerate active terminal bits, optionally collecting passive take-off points."""
    circuit = port.circuit
    focus = circuit._info
    classes = {part["componentId"]: part.get("factoryClass") for part in focus["components"]}
    nets = {n["netId"]: n["contacts"] for n in focus["bitNets"]}
    ports = {}
    for bit, net in enumerate(ids):
        if net not in nets:
            raise SDKError(f"Missing connection for bit {bit} of {port}.", code="UNRESOLVED")
        for contact in nets[net]:
            part, index = key = contact["componentId"], contact["endIndex"]
            if classes.get(part) in PASSIVE:
                if passive is not None:
                    passive.add(key)
                continue
            if key not in ports:
                ports[key] = circuit.component(part)[index]
            remote = ports[key]
            if remote.direction not in ("input", "output"):
                raise SDKError(f"{remote} may drive in both directions. Check each bit of the connection.",
                               code="UNRESOLVED")
            yield bit, remote, contact["bit"]


def links(port, direction):
    pairs = defaultdict(list)
    for bit, remote, index in _contacts(port, port.net_ids):
        if remote.direction == direction:
            pairs[remote].append((bit, index))
    return tuple(Link(remote, tuple(indices)) for remote, indices in pairs.items())


def signal(pin, bit):
    """Resolve an electrical value to a real take-off point in this drawing."""
    if not pin.width:
        raise SDKError(f"The width of {pin} is unresolved.", code="UNRESOLVED")
    if bit is not None and (type(bit) is not int or not 0 <= bit < pin.width):
        raise IndexError(bit)
    wanted = pin.net_ids if bit is None else (pin[bit].net_id,)
    drivers = [[] for _ in wanted]
    candidates = set()
    for index, remote, other in _contacts(pin, wanted, candidates):
        if remote.direction == "output":
            drivers[index].append((remote, other))
    if any(len(sources) != 1 for sources in drivers):
        raise SDKError(f"{pin} has no unique driver. Inspect drivers.", code="UNRESOLVED")
    ports = [sources[0] for sources in drivers]
    source, _ = ports[0]
    if source.width == len(wanted) and all(pair == (source, i) for i, pair in enumerate(ports)):
        return source
    # A word assembled by a splitter has no single active driver port.
    # Only an existing passive terminal exposing exactly the requested bits qualifies.
    matches = []
    for owner, index in sorted(candidates):
        port = pin.circuit.component(owner)[index]
        if port.width == len(wanted) and port.net_ids == wanted:
            matches.append(port)
    if len(matches) == 1:
        return matches[0]
    if matches:
        # Several splitters can expose the same word. The named lead selects
        # the physical run; a remote tunnel is not a usable tap on this run.
        _, physical = _trace(pin)
        local = [p for p in matches if p.location in physical]
        if local:
            x, y = pin.location
            return min(local, key=lambda p: (abs(p.location[0]-x) + abs(p.location[1]-y),
                                             p.location, p.component.id, p.index))
        raise SDKError(f"Several ports match {pin}. Select a port explicitly from {matches}.", code="AMBIGUOUS")
    raise SDKError(f"No port matches the width and bit order of {pin}. Add a splitter first.", code="UNRESOLVED")


def _trace(port):
    """Walk shared endpoints of native segments, never an inferred X intersection."""
    port._check()
    adjacent = _adjacency(port.circuit._info)
    stack, seen, ids = [port.location], set(), set()
    while stack:
        p = stack.pop()
        if p in seen:
            continue
        seen.add(p)
        for other, key in adjacent[p]:
            ids.add(key)
            stack.append(other)
    return ids, seen


def wires(port):
    ids, _ = _trace(port)
    result = tuple(w for w in port.circuit.wires if w.id in ids)
    if None in ids or len(ids) != len(result):
        raise SDKError("Could not match the wire segments to the wires in the project.", code="UNRESOLVED")
    return result


def _adjacency(focus):
    """Index physical pieces once, including cuts at contacts along a segment."""
    from ._fragment_nets import point
    segments = [(point(row["from"]), point(row["to"]), row.get("wireId"))
                for row in focus["wires"]]
    # Engines may report an original segment or two halves at a T. Split
    # only at actual endpoints. Never infer a node at an ordinary crossing.
    junctions = {p for a, b, _ in segments for p in (a, b)}
    junctions.update(point(end["location"]) for part in focus["components"]
                     for end in part["ends"])
    lines = defaultdict(list)
    for x, y in junctions:
        lines[0, y].append(x)
        lines[1, x].append(y)
    for values in lines.values():
        values.sort()
    adjacent = defaultdict(list)
    for start, end, key in segments:
        a, b = sorted((start, end))
        axis = int(a[0] == b[0])
        line = lines[axis, a[1 - axis]]
        previous = a
        for value in line[bisect_right(line, a[axis]):bisect_right(line, b[axis])]:
            current = (a[0], value) if axis else (value, a[1])
            adjacent[previous].append((current, key))
            adjacent[current].append((previous, key))
            previous = current
    return adjacent
