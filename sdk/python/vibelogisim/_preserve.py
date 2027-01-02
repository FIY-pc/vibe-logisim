"""Compare two observations by their old terminals, never by transient net IDs."""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

from ._coverage import Branches, coverage, difference
from ._fragment_nets import PASSIVE, terminals
from .circuit import Circuit, Port
from .errors import SDKError


@dataclass(frozen=True)
class Part:
    """A captured placement in a SheetDiff. Its ID identifies a site within the observed
    definition.
    """
    id: str
    kind: str
    library: str | None
    location: tuple[int, int]
    attributes: tuple[tuple[str, str], ...]


@dataclass(frozen=True)
class DriverChange:
    """Each tuple entry lists the active driving contacts of one receiver bit, low first."""
    receiver: tuple[str, int]
    before: tuple
    after: tuple


def _siblings(circuit):
    if not hasattr(circuit._owner, "source"):
        raise SDKError("This view does not include the full circuit definition.", code="UNRESOLVED")
    signatures = circuit._owner._request("definitionHashes")
    return {name: signature for name, signature in signatures.items() if name != circuit.name}


def _changed(detail):
    raise SDKError(detail, code="NOT_PRESERVED")


def _selection(value):
    return (value,) if isinstance(value, Port) else tuple(value)


def _snapshot_info(circuit):
    from .project import Draft, Project

    owner = circuit._owner
    project = owner._parent if isinstance(owner, Draft) else owner
    if not isinstance(project, Project) or circuit.name in owner._observations:
        return circuit._info
    info = owner._request("observe", circuit=circuit.name, mode="snapshot")
    # A file-only snapshot may lack editing geometry and native wire IDs.
    if info.get("snapshotOnly"):
        if info.get("circuit") != circuit.name or info.get("revision") != owner.revision:
            raise SDKError("Could not verify the circuit and revision in the snapshot. Check your SDK version.",
                           code="PROTOCOL")
    else:
        owner._cache(info)
    return info


class SheetSnapshot:
    """A frozen observation of one definition, usable after the original file closes."""

    name: str
    document: str
    revision: str
    dependencies: str

    def __init__(self, circuit, *, other_definitions=False):
        circuit._check()
        self.name = circuit.name
        owner = circuit._owner
        self.document, self.revision = owner.document, owner.revision
        self.dependencies = owner.dependencies
        self._scope = circuit._identity
        self._siblings = _siblings(circuit) if other_definitions else None
        parts = circuit.components
        self._parts = {p.id: Part(p.id, p.kind, p.library, p.location,
                                  tuple(sorted(p.attributes.items()))) for p in parts}
        self._bindings = {p.id: (p._key, p._configuration()) for p in parts}
        self._coverage = coverage((w.start, w.end) for w in circuit.wires)
        info = _snapshot_info(circuit)
        self._nets, self._ports = terminals(info)
        if (info["widthIncompatibilities"] or self._ports.keys() != self._parts.keys()
                or any(not net for net in self._nets.values())
                or any(not width for _, _, _, ends in self._ports.values()
                       for _, width, _ in ends.values())):
            raise SDKError("Unresolved ports or bit widths prevent verification of the full circuit.",
                           code="UNRESOLVED")
        self._branches = Branches(info, self._ports)
        drivers = defaultdict(list)
        for key, net in self._nets.items():
            part, index, _ = key
            factory, _, _, ports = self._ports[part]
            if factory not in PASSIVE and ports[index][2] != "input":
                drivers[net].append(key)
        self._drivers = {net: tuple(sorted(bits)) for net, bits in drivers.items()}

    def _address(self, port):
        if not isinstance(port, Port):
            raise TypeError("Select a port from before the edit.")
        part = port.component
        if (port.circuit._identity != self._scope or
                self._bindings.get(part.id) != (part._key, port._config)):
            raise SDKError("The selected port does not belong to the original circuit.", code="REFERENCE")
        return part.id, port.index

    def branch(self, port: Port) -> tuple[tuple[tuple[int, int], tuple[int, int]], ...]:
        """Pairs of points, from a captured port to the first fork or other terminal."""
        owner, end = self._address(port)
        return self._branches.path(self._ports[owner][3][end][0])

    def _sources(self, owner, index):
        width = self._ports[owner][3][index][1]
        return tuple(self._drivers.get(self._nets[owner, index, bit], ()) for bit in range(width))

    def diff(self, circuit: Circuit | SheetSnapshot) -> SheetDiff:
        """Compare to a circuit or another captured version. No editing or validation policy."""
        if self.name != circuit.name:
            raise SDKError("Select the same circuit definition for both snapshots.", code="REFERENCE")
        if isinstance(circuit, SheetSnapshot):
            if (self._siblings is None) != (circuit._siblings is None):
                raise SDKError("The snapshots cover different sets of other circuit definitions.", code="REFERENCE")
            after = circuit
        else:
            after = SheetSnapshot(circuit, other_definitions=self._siblings is not None)
        return SheetDiff(self, after)

    def assert_preserved(
        self, circuit: Circuit | SheetSnapshot, *, rewire: Port | Iterable[Port] = (),
        reroute: Port | Iterable[Port] = (),
    ) -> None:
        """Check that old components, interfaces, wiring and bit drivers survive. Give old
        input ports in rewire to allow driver changes or use reroute to allow only
        private wire geometry changes. Violations raise NOT_PRESERVED.
        """
        self.diff(circuit).assert_preserved(rewire=rewire, reroute=reroute)


def _partition(before, after, keys):
    """Report splits of existing terminal groups, also used in reverse to find joins."""
    groups = defaultdict(lambda: defaultdict(list))
    for key in keys:
        groups[before._nets[key]][after._nets[key]].append(key)
    return tuple(tuple(tuple(side) for side in pieces.values())
                 for pieces in groups.values() if len(pieces) > 1)


class SheetDiff:
    """Compare placements, wire coverage and electrical changes by site. driver_changes
    records the source contacts of each affected input bit. splits and joins compare
    connectivity among terminals with unchanged interfaces.
    """

    before: SheetSnapshot
    after: SheetSnapshot
    added: tuple[Part, ...]
    removed: tuple[Part, ...]
    modified: tuple[tuple[Part, Part], ...]
    interfaces: tuple[str, ...]
    driver_changes: tuple[DriverChange, ...]
    dependencies_changed: bool
    other_definitions: tuple[str, ...] | None

    def __init__(self, before, after):
        self.before, self.after = before, after
        old, new = before._parts, after._parts
        self.added = tuple(new[k] for k in sorted(new.keys() - old.keys()))
        self.removed = tuple(old[k] for k in sorted(old.keys() - new.keys()))
        common = sorted(old.keys() & new.keys())
        self.modified = tuple((old[k], new[k]) for k in common if old[k] != new[k])
        self.interfaces = tuple(k for k in common if before._ports[k] != after._ports[k])
        self.added_wires = tuple(difference(after._coverage, before._coverage))
        self.removed_wires = tuple(difference(before._coverage, after._coverage))
        self.dependencies_changed = before.dependencies != after.dependencies
        self.other_definitions = None
        if before._siblings is not None:
            a, b = before._siblings, after._siblings
            self.other_definitions = tuple(sorted(k for k in a.keys() | b.keys() if a.get(k) != b.get(k)))

        stable = set(common).difference(self.interfaces)
        bits = sorted(key for key in before._nets if key[0] in stable)
        self.splits = _partition(before, after, bits)
        self.joins = _partition(after, before, bits)
        changes = []
        for owner in sorted(stable):
            for index, (_, _, direction) in sorted(before._ports[owner][3].items()):
                if direction == "input":
                    left, right = before._sources(owner, index), after._sources(owner, index)
                    if left != right:
                        changes.append(DriverChange((owner, index), left, right))
        self.driver_changes = tuple(changes)

    def assert_preserved(
        self, *, rewire: Port | Iterable[Port] = (), reroute: Port | Iterable[Port] = (),
    ) -> None:
        """Only the old private runs named here may disappear. Only rewire may change input bits."""
        old, new = self.before, self.after
        if self.dependencies_changed:
            _changed("Project dependencies changed.")
        if self.other_definitions:
            _changed(f"Other circuit definitions changed · {self.other_definitions}")
        if self.removed or self.modified or self.interfaces:
            part = (self.removed[0] if self.removed else self.modified[0][0] if self.modified
                    else old._parts[self.interfaces[0]])
            _changed(f"A component or its interface changed · {part.kind} @ {part.location}")

        inputs = _selection(rewire)
        excluded = set()
        for port in inputs:
            key = old._address(port)
            factory, _, _, ports = old._ports[key[0]]
            if ports[key[1]][2] != "input" or factory in PASSIVE:
                raise SDKError(f"Only a receiving port can be rewired. Check {key}.", code="REFERENCE")
            for group in new._sources(*key):
                if len(group) != 1 or new._ports[group[0][0]][3][group[0][1]][2] != "output":
                    _changed(f"Rewired port {key} has no unique driver.")
            excluded.add(key)
        allowed = coverage(segment for p in inputs + _selection(reroute) for segment in old.branch(p))
        lost = next(difference(coverage(self.removed_wires), allowed), None)
        if lost is not None:
            _changed(f"An original wire is missing · {lost[0]} → {lost[1]}")

        # Compare the partition of every *other* old bit in both directions.
        # A new driver on a surviving net would otherwise pass this comparison.
        forward, reverse = {}, {}
        for key, net in old._nets.items():
            if key[:2] in excluded:
                continue
            current = new._nets[key]
            if forward.setdefault(net, current) != current or reverse.setdefault(current, net) != net:
                _changed(f"A connection between original ports changed · {key}")
        for net, previous in reverse.items():
            if new._drivers.get(net, ()) != old._drivers.get(previous, ()):
                _changed(f"The drivers of an original signal changed · {new._drivers.get(net, ())[:3]}")
