"""A temporary electrical selection and its bindings to the surrounding sheet."""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from typing import Literal

from . import _fragment_nets as native
from .circuit import Bit, Circuit, Component, Port, Wire, _point
from .errors import SDKError
from .evidence import Source
from .simulation import Simulation


@dataclass(frozen=True, slots=True)
class Connection:
    """One bit after the cut. Drivers are terminals, not observed drive levels."""
    inside: tuple[Bit, ...]
    outside: tuple[Bit, ...]
    drivers: tuple[Bit, ...]
    outside_drivers: tuple[Bit, ...]
    landings: tuple[tuple[int, int], ...]
    original: str | None
    direction: str


def _key(bit):
    return bit.port.component.id, bit.port.index, bit.index


def _connections(circuit, original, local, selected, outside, locations):
    sheet, signatures = original
    relevant = {n for key, n in sheet.items() if key[0] in selected and n}
    components = {part.id: part for part in circuit.components}
    ports, internal, external = {}, defaultdict(list), defaultdict(list)
    for (part, index, bit), net in sheet.items():
        if part not in selected and net not in relevant:
            continue
        if part not in ports:
            ports[part] = {p.index: p for p in components[part].ports}
        contact = ports[part][index][bit]
        if part in selected:
            key = local[part, index, bit]
            # Never infer a connection from two missing net identifiers.
            internal[key or _key(contact)].append(contact)
        else:
            external[net].append(contact)
    focus = circuit._info
    tunnels = {t["componentId"]: t["sameLabelPeers"] for t in focus["tunnels"]}

    def active(contact):
        return signatures[contact.port.component.id][0] not in native.PASSIVE

    def drivers(contacts):
        return tuple(b for b in contacts if active(b) and b.port.direction in ("output", "inout"))

    for local_id, inside in internal.items():
        known = {sheet[_key(b)] for b in inside}
        original_id = next(iter(known)) if len(known) == 1 else None
        peers = tuple(external[original_id]) if original_id else ()
        local_drivers = drivers(inside)
        remote_drivers = drivers(peers)
        pos = {b.port.location for b in inside} | locations[local_id]
        sites = pos & (outside[original_id] | {b.port.location for b in peers})
        sites.update(b.port.location for b in inside
                     if any(t not in selected for t in tunnels.get(b.port.component.id, ())))
        readers = any(active(b) and b.port.direction == "input" for b in inside)
        if not original_id or not isinstance(local_id, str):
            direction = "unresolved"
        elif any(active(b) and b.port.direction not in ("input", "output") for b in inside):
            direction = "inout"
        elif local_drivers and remote_drivers:
            direction = "shared"
        elif local_drivers:
            direction = "internal" if readers and not peers and not sites else "output"
        else:
            direction = "input" if readers else "passive"
        yield Connection(tuple(inside), peers, local_drivers, remote_drivers, tuple(sorted(sites)),
                         original_id, direction)


def _with_test_pins(before, after):
    """A pin on a splitter trunk can renumber both components at that point."""
    bits, parts = before
    candidates = defaultdict(list)
    for key, signature in after[1].items():
        candidates[signature[2]].append(key)
    names = {}
    for key, signature in parts.items():
        matches = [k for k in candidates[signature[2]] if after[1][k] == signature]
        if len(matches) != 1:
            raise SDKError(f"Could not uniquely match {key} after adding the inputs.", code="UNRESOLVED")
        names[key] = matches[0]
    if len(set(names.values())) != len(names):
        raise SDKError("Components overlap after adding the inputs.", code="UNRESOLVED")
    translated = ({(names[k], i, b): n for (k, i, b), n in bits.items()},
                  {names[k]: sig for k, sig in parts.items()})
    native.verify(translated, after, translated[1], allow_cuts=False)
    return names


class Fragment:
    """An isolated selection from Circuit.fragment(). Inspect boundary bits through
    connections, inputs and outputs. simulate() leaves the drawing alone. extract()
    edits a draft. Reselect the fragment after any design change.
    """

    circuit: Circuit
    revision: str
    components: tuple[Component, ...]
    wires: tuple[Wire, ...]
    connections: tuple[Connection, ...]
    inputs: tuple[Connection, ...]
    outputs: tuple[Connection, ...]

    def __init__(self, circuit, components, wires):
        circuit._check()
        self.circuit = circuit
        self._owner = circuit._owner
        self._version = self._owner._version
        self.revision = self._owner.revision
        if not components or not all(isinstance(c, Component) for c in components):
            raise TypeError("Select components from a single circuit and pass wires separately using wires.")
        for part in components:
            circuit._require(part)
        self.components = tuple(components)
        self._selected = {c.id for c in components}
        focus = getattr(self._owner, "_fragment_focus", self._owner._focus)(circuit.name)
        if "wireBundles" not in focus or "uncertainNets" not in focus:
            raise SDKError("Fragment analysis requires complete wiring and bit-width diagnostics from the runtime.",
                           code="UNSUPPORTED")
        if wires is None:
            ids = native.private_wires(focus, self._selected)
            wires = (w for w in circuit.wires if w.id in ids)
        self.wires = tuple(wires)
        for wire in self.wires:
            if not isinstance(wire, Wire):
                raise TypeError("Pass wires from the current circuit.")
            circuit._require(wire)
        ids = {w.id for w in self.wires}
        self._keep = sorted(self._selected | ids)
        self._preview = self._request()
        local = self._preview["focus"]
        original = native.terminals(focus)
        self._local = native.terminals(local)
        native.verify(original, self._local, self._selected, allow_cuts=True)
        outside, locations, self.through = native.cuts(
            focus, self.wires, local, self._preview["wires"])
        self.connections = tuple(_connections(
            circuit, original, self._local[0], self._selected, outside, locations))
        self._by_bit = {_key(b): n for n in self.connections for b in n.inside}
        self.inputs = tuple(n for n in self.connections if n.direction == "input")
        self.outputs = tuple(n for n in self.connections if n.direction == "output")

    def _check(self):
        self.circuit._check()
        if self._owner._version is not self._version:
            raise SDKError("The circuit changed. Select the fragment again.", code="STALE_REVISION")

    def _request(self, **kwargs):
        self._check()
        return self._owner._request("fragment", circuit=self.circuit.name, keep=self._keep, **kwargs)

    def net(self, bit: Bit) -> Connection:
        """Find one terminal bit in this selection, retaining its original binding."""
        self._check()
        if not isinstance(bit, Bit):
            raise TypeError("Select one bit of a port.")
        self.circuit._require(bit.port)
        if _key(bit) not in self._by_bit:
            raise SDKError("This port is outside the fragment.", code="REFERENCE")
        return self._by_bit[_key(bit)]

    def _port(self, port):
        if not isinstance(port, Port):
            raise TypeError("Select a port on one of the selected components.")
        self.circuit._require(port)
        if port.component.id not in self._selected:
            raise SDKError("This port is outside the fragment.", code="REFERENCE")
        return port

    def extract(
        self, name: str, *, inputs: Mapping[str, Iterable[Port | tuple[int, int]]] | None = None,
        outputs: Mapping[str, Iterable[Port | tuple[int, int]]] | None = None,
        replace_at: tuple[int, int] | None = None,
    ) -> Circuit:
        """Copy the selection to a new draft definition. Each input or output maps a pin
        label to (port, *bends, at). To replace the original selection with an instance
        at replace_at, expose every crossing and keep all private wires.
        """
        self._check()
        if self.circuit._path or self._owner._draft is None:
            raise SDKError("Select a fragment from a circuit definition in the same draft.", code="READ_ONLY")
        if not isinstance(name, str) or not name.strip() or name.strip() != name or not name.isprintable():
            raise SDKError("Provide a name for the new circuit definition.", code="INVALID_REQUEST")
        if any(n.direction in ("unresolved", "inout", "shared") for n in self.connections):
            raise SDKError("Could not resolve the bit nets or driver directions in the fragment.", code="UNRESOLVED")
        pins = []
        labels = {part.label for part in self.components if part.kind == "Pin"}
        driven, exposed = set(), set()
        for is_output, bindings in ((False, inputs), (True, outputs)):
            if bindings is None:
                continue
            for label, points in bindings.items():
                if not isinstance(label, str) or not label.strip() or label in labels:
                    raise SDKError("Pin names must be nonempty and unique.", code="INVALID_REQUEST")
                labels.add(label)
                first, *route = points
                port = self._port(first)
                if not route:
                    raise TypeError("Specify new pin coordinates for the boundary port.")
                for i in range(port.width or 0):
                    net = self.net(port[i])
                    key = _key(net.inside[0])
                    exposed.add(key)
                    if not is_output:
                        if net.drivers or key in driven:
                            raise SDKError(f"Bit {i} of {port} already has a driver.", code="DRIVER")
                        driven.add(key)
                pins.append(dict(label=label, output=is_output, route=[_point(p) for p in route],
                                 **port._address()))
        if replace_at is not None:
            internal = native.private_wires(self.circuit._info, self._selected)
            if internal != {w.id for w in self.wires} or self.through:
                raise SDKError("Replacing a fragment in place requires preserving all its internal wires.",
                               code="INTERFACE")
            if any((n.outside or n.landings) and _key(n.inside[0]) not in exposed
                   for n in self.connections):
                raise SDKError("Assign a pin to every connection that crosses the fragment boundary.",
                               code="INTERFACE")
        self._owner._change("extract", name=name, circuit=self.circuit.name, keep=self._keep,
                            replaceAt=None if replace_at is None else _point(replace_at),
                            preview=self._preview["revision"], pins=pins)
        return self._owner.circuit(name)

    def simulate(
        self, *, drives: Mapping[str, Port], observe: Mapping[str, Port],
        engine: Literal["auto", "rust", "compatibility"] = "auto",
    ) -> Simulation:
        """Run only the selection from power-on, mapping aliases to selected ports. Drives
        use existing input pins and buttons or temporary pins on undriven buses. Every
        driven bit needs a single source.
        """
        self._check()
        if not all(isinstance(alias, str) for aliases in (drives, observe) for alias in aliases):
            raise TypeError("Signal names must be strings.")
        pins, bound, used = {}, {}, set()
        for name, port in drives.items():
            self._port(port)
            if not port.width:
                raise SDKError("Could not determine the port width.", code="UNRESOLVED")
            attached = [self.net(port[i]) for i in range(port.width)]
            part = port.component
            existing = (part.origin == "builtIn" and part.kind in ("Pin", "Button")
                        and port.index == 0 and port.direction == "output")
            for bit, net in enumerate(attached):
                if net.direction == "unresolved":
                    raise SDKError(f"Could not verify the wiring of {port}.", code="UNRESOLVED")
                if existing:
                    if [_key(b) for b in net.drivers] != [_key(port[bit])]:
                        raise SDKError("Another driver is present inside the fragment.", code="DRIVER")
                elif net.direction not in ("input", "passive"):
                    raise SDKError("Test pins can drive only inputs with no driver inside the fragment.",
                                   code="DRIVER")
                # All bits on one net have the same representative contact.
                representative = _key(net.inside[0])
                if representative in used:
                    raise SDKError("Each bit in the fragment can have only one driver.", code="DRIVER")
                used.add(representative)
            if existing:
                bound[name] = part.id
            else:
                pins[name] = port

        places = [{**p._address(), "location": dict(zip(("x", "y"), p.location)), "width": p.width}
                  for p in pins.values()]
        preview = self._request(pins=places) if places else self._preview
        names = {k: k for k in self._selected}
        if places:
            new = native.terminals(preview["focus"])
            names = _with_test_pins(self._local, new)
            originals = set(names.values())
            bound = {key: names[component] for key, component in bound.items()}
            for name, port in pins.items():
                matches = [key for key, (_, kind, loc, _) in new[1].items()
                           if kind == "Pin" and loc == port.location and key not in originals]
                if len(matches) != 1 or any(
                        new[0].get((matches[0], 0, bit)) != new[0][names[port.component.id], port.index, bit]
                        for bit in range(port.width)):
                    raise SDKError(f"Could not drive {port} independently.", code="UNRESOLVED")
                bound[name] = matches[0]
        probes = {k: dict(component=names[self._port(v).component.id], port=v.index, path=[])
                  for k, v in observe.items()}
        start = dict(op="start", circuit=self.circuit.name, engine=engine, drives=bound, observe=probes)
        frame = self._request(pins=places, preview=preview["revision"], start=start)
        source = Source._start(self._owner, self.circuit.name, bound, probes, frame)
        return Simulation(self._owner._pipe, frame, replace(source, document="fragment:" + source.document))
