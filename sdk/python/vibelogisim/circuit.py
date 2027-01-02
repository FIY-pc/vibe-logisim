"""Sheet-local ports, per-bit electrical connectivity and instance paths."""
from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from contextlib import AbstractContextManager
from dataclasses import dataclass
from os import PathLike
from types import MappingProxyType
from typing import TYPE_CHECKING, Literal, TypeVar

from .errors import SDKError

if TYPE_CHECKING:
    from ._drawing import Drawing
    from ._preserve import SheetSnapshot
    from ._routing import _Routes
    from ._terminals import Link
    from .fragment import Fragment
    from .peripherals import Peripherals
    from .simulation import Simulation

_Item = TypeVar("_Item", covariant=True)


class Matches(tuple[_Item, ...]):
    """Ordered selection from a circuit or its peripherals. Iterate over all matches or
    require exactly one with one().
    """

    def one(self) -> _Item:
        """Return the sole match. An empty selection raises NOT_FOUND and several matches
        raise AMBIGUOUS.
        """
        if not self:
            raise SDKError("No matches found.", code="NOT_FOUND")
        if len(self) > 1:
            raise SDKError(f"Expected one match, found {len(self)}. First matches · {self[:4]}", code="AMBIGUOUS")
        return self[0]


def _point(p):
    x, y = p
    if type(x) is not int or type(y) is not int:
        raise TypeError("Coordinates must be a pair of integers.")
    return {"x": x, "y": y}


def _pin_attrs(name, width, output, labels, facing, labelloc):
    if not isinstance(name, str) or not name.strip() or name in labels:
        raise SDKError("Pin names must be nonempty and unique.", code="INVALID_REQUEST")
    if type(width) is not int or not 1 <= width <= 32:
        raise SDKError("Bit width must be an integer from 1 to 32.", code="INVALID_REQUEST")
    directions = ("north", "south", "east", "west")
    if facing not in directions or (labelloc is not None and labelloc not in directions):
        raise SDKError("Use north, south, east or west for pin facing and label position.", code="INVALID_REQUEST")
    attrs = dict(label=name, width=str(width), facing=facing,
                 tristate="false", output="true" if output else "false")
    if labelloc is not None:
        attrs["labelloc"] = labelloc
    return attrs


class _Handle:
    """Compare selections, not names, mutable attributes or signal values."""

    def __eq__(self, other):
        if type(self) is not type(other):
            return NotImplemented
        return self._identity == other._identity

    def __hash__(self):
        return hash((type(self), self._identity))


def _targets(value):
    """Normalize before iterating. Components and ports also implement __getitem__."""
    if value is None:
        return ()
    if isinstance(value, (Component, Port, Wire)):
        return (value,)
    if isinstance(value, (str, bytes, dict)):
        raise TypeError("Select a component, port or wire in the circuit.")
    return tuple(value)


class Circuit(_Handle):
    """A shared definition from project.main or project.circuit(name), or an observation
    path from Component.inside. Make edits on draft definitions. To change just one
    occurrence, first call Component.specialize() and edit the returned component's
    definition.
    """

    name: str

    def __init__(self, owner, name, *, instance=None):
        self._owner = owner
        self.name = name
        self._instance = instance
        self._root = instance.circuit._root if instance else name
        self._path = instance.circuit._path + (instance.id,) if instance else ()
        if name not in owner._sheets:
            raise SDKError(f"Could not find circuit {name}.", code="NOT_FOUND")

        self._sheet_id = owner._sheet_ids[name]
        self._identity = (owner, name, instance, self._sheet_id)

    def _check(self):
        self._owner._ensure_open()
        if self._instance:
            self._instance._check()
        if self._owner._sheet_ids.get(self.name) is not self._sheet_id:
            raise SDKError("This circuit definition is no longer valid.", code="STALE_REVISION")

    @property
    def _info(self):
        self._check()
        return self._owner._focus(self.name)

    @property
    def peripherals(self) -> Peripherals:
        """Find displays, buttons and mice on this sheet. Use the same collection on a
        draft definition to place new devices.
        """
        from .peripherals import Peripherals
        return Peripherals(self)

    @property
    def components(self) -> tuple[Component, ...]:
        """Components placed directly on this sheet, in document order. Follow
        Component.inside for a nested occurrence.
        """
        self._check()
        return tuple(Component(self, row) for row in self._owner._sheets[self.name]["components"])

    @property
    def wires(self) -> tuple[Wire, ...]:
        """Drawn wire segments on this revision. For electrical connectivity use
        Port.drivers, loads or net_ids.
        """
        self._check()
        return tuple(Wire(self, row) for row in self._owner._sheets[self.name]["wires"])

    @property
    def width_errors(self) -> list[dict]:
        """Native width conflicts with affected locations and widths. A conflicted
        connection may raise UNRESOLVED during tracing.
        """
        return self._info["widthIncompatibilities"]

    def component(self, id: str) -> Component:
        """Look up a component ID on this sheet. IDs can be reused after edits. Recheck the
        target when the revision changes.
        """
        self._check()
        row = self._owner._rows[self.name].get(id)
        if row is None:
            raise SDKError(f"Could not find component {self.name}/{id}.", code="NOT_FOUND")
        return Component(self, row)

    def find(
        self, kind: str | None = None, *, label: str | None = None, key: str | None = None,
        at: tuple[int, int] | None = None, **attrs: object,
    ) -> Matches[Component]:
        """Filter direct placements by kind, label, button key, integer anchor point and
        stored attributes. Matches all supplied filters. Use one() to enforce
        uniqueness.
        """
        return Matches(
            c for c in self.components
            if (kind is None or c.kind == kind)
            and (at is None or tuple(at) == c.location)
            and (label is None or c.label == label)
            and (key is None or c.key == key)
            and all(c.attributes.get(k) == str(v) for k, v in attrs.items())
        )

    def one(self, kind: str | None = None, **where: object) -> Component:
        """Require one find() result. Use label, key or at=(x, y) to distinguish repeated
        placements. Missing and ambiguous targets raise SDKError.
        """
        return self.find(kind, **where).one()

    def pin(self, label: str) -> Component:
        """Select one built-in Pin by label. pin(label)[0] gives its terminal. Use signal()
        to find a place to branch from the driver.
        """
        return Matches(p for p in self.find("Pin", label=label) if p.origin == "builtIn").one()

    def signal(self, label: str, *, bit: int | None = None) -> Port:
        """Find a driven terminal by pin name, optionally for one bit. Never insert a splitter."""
        from ._terminals import signal
        return signal(self.pin(label)[0], bit)

    def snapshot(self, *, other_definitions: bool = False) -> SheetSnapshot:
        """Capture a sheet for diff() and assert_preserved(), optionally guarding siblings."""
        from ._preserve import SheetSnapshot
        return SheetSnapshot(self, other_definitions=other_definitions)

    def _require(self, obj):
        self._check()
        obj._check()
        other = obj.circuit
        if (other._owner is not self._owner or other.name != self.name
                or other._path != self._path or other._root != self._root):
            raise SDKError("The objects must belong to the same circuit and draft.", code="REFERENCE")

    def _point_at(self, highlight, mark):
        """Resolve one drawing and its exact placement, without following a net."""
        self._check()
        items = {}
        for targets, marked in ((highlight, False), (mark, True)):
            for target in targets:
                if not isinstance(target, (Component, Port, Wire)):
                    raise TypeError("Select a component, port or wire in the circuit.")
                self._require(target)
                if target not in items:
                    if isinstance(target, Port):
                        item = dict(kind="port", id=target.component.id, port=target.index)
                    else:
                        item = dict(kind="wire" if isinstance(target, Wire) else "component", id=target.id)
                    items[target] = item
                if marked:
                    items[target]["mark"] = True
        if not items:
            return None
        if len(items) > 128 or len(self._path) > 64:
            raise ValueError("Select up to 128 objects and use an instance path no deeper than 64 levels.")
        return dict(root=self._root, instance=list(self._path), items=list(items.values()))

    def render(self, path: str | PathLike[str], *, scale: int = 2) -> dict:
        """Write a new PNG or SVG of this definition in a file project or draft.

        Use run.render(path, circuit=instance.inside) to include the state of
        one occurrence of a subcircuit in a Rust simulation.
        """
        from ._render import schematic
        self._check()
        return schematic(self._owner, path, self.name, scale)

    def picture(
        self, path: str | PathLike[str], *,
        highlight: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None,
        mark: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None,
    ) -> dict:
        """Write a new static PNG, optionally emphasizing parts, ports or wire segments.

        Use highlight for context and mark for the point of interest. Both take
        one object or an iterable from this definition or this exact instance.
        """
        focus = self._point_at(_targets(highlight), _targets(mark))
        return self._owner._picture(path, self.name, None, focus=focus)

    def same_net(self, a: Port, b: Port) -> bool:
        """Full bus equality requires matching bit order and known net IDs."""
        self._require(a)
        self._require(b)
        return a.net_ids == b.net_ids

    def adjacent(
        self, port: Port, *, kind: str | None = None, end: int | str | None = None,
    ) -> Matches[Component]:
        """Find other components sharing the entire ordered bus, optionally by kind and
        port role or index. Use Port.drivers or loads to follow partial connections.
        """
        self._require(port)
        wanted = port.net_ids
        result = []
        for c in self.find(kind):
            if c.id == port.component.id:
                continue
            for other in c.ports:
                if end is not None and end not in (other.index, other.role):
                    continue
                if other.width != port.width:
                    continue
                try:
                    candidate = other.net_ids
                except SDKError as exc:
                    if exc.code == "UNRESOLVED":
                        continue
                    raise
                if candidate == wanted:
                    result.append(c)
                    break
        return Matches(result)

    def _edit(self, **edit):
        self._check()
        if self._path:
            raise SDKError("Edit the circuit definition. Instance paths are for observation only.", code="REFERENCE")
        self._owner._change("edit", circuit=self.name, edit=edit)

    def fragment(self, *components: Component, wires: Iterable[Wire] | None = None) -> Fragment:
        """Select components for isolated simulation or extraction. Omit wires to keep
        private connections or supply the exact segments to retain.
        """
        from .fragment import Fragment
        return Fragment(self, components, wires)

    @property
    def symbol(self) -> dict:
        """Inspect the native appearance and its Pin-to-position mapping."""
        from ._symbol import describe
        return describe(self)

    def set_symbol(
        self,
        ports: Mapping[str | Component | Port, tuple[int, int]] | Iterable[tuple[str | Component | Port, tuple[int, int]]],
        *, shapes: Iterable[Mapping[str, object]], anchor: tuple[int, int] = (0, 0),
    ) -> None:
        """Draw a complete east-facing symbol. Preserve existing instance terminals."""
        from ._symbol import replace
        return replace(self, ports, shapes, anchor)

    def insert_after(self, source: Port, *, entry: Port, output: Port) -> None:
        """Insert an unwired device at the source, keeping all old branches."""
        if self._path:
            raise SDKError("Rewire the circuit definition directly.", code="REFERENCE")
        for port in (source, entry, output):
            if not isinstance(port, Port):
                raise TypeError("Select the original output and the input and output ports of the new component.")
            self._require(port)
        self._owner._change("insertAfter", circuit=self.name, source=source._address(),
                            input=entry._address(), output=output._address())

    def insert_before(
        self, target: Port, kind: str | Circuit, at: tuple[int, int], *, entry: int, output: int,
        library: str | None = None, **attributes: str,
    ) -> Component:
        """Insert a new device on one input branch. Keep other loads on the old source."""
        if self._path:
            raise SDKError("Rewire the circuit definition directly.", code="REFERENCE")
        if not isinstance(target, Port):
            raise TypeError("Select the original receiving port.")
        self._require(target)
        if any(type(i) is not int or i < 0 for i in (entry, output)) or entry == output:
            raise ValueError("Use different input and output port indices for the new component.")
        at = tuple(at)
        item = self._placement(kind, at, library, attributes)
        if self.find(item["name"], at=at):
            raise SDKError(f"A component of the same type already exists at {at}.", code="AMBIGUOUS")
        self._owner._change("insertBefore", circuit=self.name, target=target._address(),
                            edit=item, entry=entry, output=output)
        return self.one(item["name"], at=at)

    def replace_input(
        self, target: Port, source: Port, *, tap: tuple[int, int] | None = None,
        via: Iterable[tuple[int, int]] = (), tap_x: int | None = None, tap_y: int | None = None,
        x: int | None = None, y: int | None = None, first: Literal["horizontal", "vertical"] | None = None,
    ) -> None:
        """Replace the receiver's private branch, using the same routing options as connect."""
        from ._routing import connection
        request = connection(self, source, target, tap=tap, via=via, tap_x=tap_x,
                             tap_y=tap_y, x=x, y=y, first=first)
        request["action"] = "replaceInput"
        self._owner._change("route", circuit=self.name, connections=[request])

    def connect(
        self, source: Port | tuple[int, int], target: Port | tuple[int, int], *points: tuple[int, int],
        tap: tuple[int, int] | None = None, via: Iterable[tuple[int, int]] = (), tap_x: int | None = None,
        tap_y: int | None = None, x: int | None = None, y: int | None = None,
        first: Literal["horizontal", "vertical"] | None = None,
    ) -> None:
        """Route a source port to a target port. Use x or y for a routing column or row on
        the 10-unit grid. tap_x branches vertically from a horizontal run and tap_y
        branches horizontally from a vertical run.

        For exact geometry use tap and via instead of row and column options. Passing
        coordinates for both endpoints and all bends calls wire(). Use replace_input()
        to change an existing driver.
        """
        if any(isinstance(p, Port) for p in (source, target, *points)):
            if points:
                raise TypeError("Select two ports to connect. Use tap for a branch and via for bends.")
            from ._routing import connection
            request = connection(self, source, target, tap=tap, via=via, tap_x=tap_x,
                                 tap_y=tap_y, x=x, y=y, first=first)
            return self._owner._change("route", circuit=self.name, connections=[request])
        if via or any(v is not None for v in (tap, tap_x, tap_y, x, y, first)):
            raise TypeError("Supply all bend points explicitly when drawing wires by coordinates.")
        self.wire(source, target, *points)

    def route(self) -> AbstractContextManager[_Routes]:
        """Use with circuit.route() as r to queue r.connect() and r.replace_input() against
        one revision. Normal exit submits the batch as one checked edit.
        """
        from ._routing import route
        return route(self)

    def wire(self, start: tuple[int, int], end: tuple[int, int], *rest: tuple[int, int]) -> None:
        """Draw a literal polyline through the given points without choosing a route."""
        self._edit(kind="wire", points=[_point(p) for p in (start, end, *rest)])

    def move(
        self, objects: Component | Wire | Iterable[Component | Wire], delta: tuple[int, int], *,
        detach: bool = False,
    ) -> None:
        """Translate a part, wire or selection by (dx, dy) as a single edit."""
        items = [objects] if isinstance(objects, (Component, Wire)) else list(objects)
        for item in items:
            if not isinstance(item, (Component, Wire)):
                raise TypeError("Only components and wires can be moved.")
            self._require(item)
        self._edit(kind="move", ids=[item.id for item in items], delta=_point(delta), detach=detach)

    def remove(self, *objects: Component | Wire) -> None:
        """Remove the specified components or wire segments from this draft definition in
        one edit.
        """
        for item in objects:
            if not isinstance(item, (Component, Wire)):
                raise TypeError("Only components and wires can be removed.")
            self._require(item)
        self._edit(kind="delete", ids=[item.id for item in objects])

    def draw(self) -> AbstractContextManager[Drawing]:
        """Use with circuit.draw() as group for one atomic batch of placements and explicit
        wires. Query components and ports after the block exits.
        """
        from ._drawing import draw
        return draw(self)

    def _placement(self, kind, at, library, attributes):
        if isinstance(kind, Circuit):
            if library is not None or kind._owner is not self._owner or kind._path:
                raise SDKError("Select a circuit definition from the same draft.", code="REFERENCE")
            kind._check()
            kind = kind.name
        if library is not None:
            libraries = self._owner.libraries
            matches = Matches(k for k, desc in libraries.items() if desc == library)
            if not matches:
                if isinstance(library, str) and library.startswith("#"):
                    return dict(kind="place", name=kind, location=_point(at), library=library,
                                builtin=library, attributes=attributes)
                hint = f"Use library='#{library}'." if f"#{library}" in libraries.values() else (
                    "Use the exact descriptor from project.libraries."
                )
                raise SDKError(f"No library named {library!r} in this project. {hint}", code="NOT_FOUND")
            library = matches.one()
        return dict(kind="place", name=kind, location=_point(at), library=library, attributes=attributes)

    def place(
        self, kind: str | Circuit, at: tuple[int, int], *, library: str | None = None, **attributes: str,
    ) -> Component:
        """Place a part at its integer anchor. Specify a library descriptor such as
        "#Gates" for built-ins or pass a local definition without library. Supply native
        attribute values as strings.
        """
        self._check()
        if self._owner._draft is None:
            raise SDKError("Place components in an editable draft.", code="READ_ONLY")
        at = tuple(at)
        item = self._placement(kind, at, library, attributes)
        if self.find(item["name"], at=at):
            raise SDKError(f"A component of the same type already exists at {at}.", code="AMBIGUOUS")
        self._edit(**item)
        return self.one(item["name"], at=at)

    def _pin(self, name, at, width, output, facing, labelloc):
        labels = {c.label for c in self.find("Pin") if c.origin == "builtIn"}
        return self.place("Pin", at, library="#Wiring", **_pin_attrs(name, width, output, labels, facing, labelloc))[0]

    def input(
        self, name: str, at: tuple[int, int], *, width: int = 1, facing: str = "east",
        labelloc: str | None = None,
    ) -> Port:
        """Place an input pin and return the source inside this definition."""
        return self._pin(name, at, width, False, facing, labelloc)

    def output(
        self, name: str, at: tuple[int, int], *, width: int = 1, facing: str = "west",
        labelloc: str | None = None,
    ) -> Port:
        """Place an output pin and return the sink inside this definition."""
        return self._pin(name, at, width, True, facing, labelloc)

    def simulate(
        self, *, drives: Mapping[str, Component | Port] | None = None,
        observe: Mapping[str, Component | Port] | None = None, initial: Mapping[str, int] | None = None,
        engine: Literal["auto", "rust", "compatibility"] = "auto",
    ) -> Simulation:
        """Start a private run from this definition at power-on. Project.simulate()
        describes automatic pin bindings, drive aliases and initial values. Follow
        Component.inside from here for nested observations.

        Use read() for observed ports and memory(), vram(), received(), registers() or matrix()
        for device state at the current settled instant. A display can hold earlier
        inputs after its wires change.
        """
        return self._owner.simulate(circuit=self, drives=drives, observe=observe,
                                    initial=initial, engine=engine)


class _Object(_Handle):
    """An object on one circuit sheet."""

    circuit: Circuit
    id: str

    def __init__(self, circuit, row):
        self.circuit = circuit
        self.id = row["id"]
        self._version = circuit._owner._version

    def _check(self):
        if self._version is not self.circuit._owner._version:
            raise SDKError(f"{self.id} belongs to an earlier revision. Select it again.", code="STALE_REVISION")


class Wire(_Object):
    """A straight segment between start and end on one revision. Reacquire wires after
    edits. Port.wires follows physical connections and Port.net_ids follows electrical
    ones.
    """

    start: tuple[int, int]
    end: tuple[int, int]

    def __init__(self, circuit, row):
        super().__init__(circuit, row)
        self._identity = (circuit, self._version, self.id)
        self.start = row["from"]["x"], row["from"]["y"]
        self.end = row["to"]["x"], row["to"]["y"]


class Component(_Object):
    """A placement on a particular circuit path. Use part[role] or part[index] to select a
    port. After a move, removal or replacement, old selections may raise STALE_REVISION.
    """

    kind: str
    library: str | None
    origin: str
    location: tuple[int, int]

    def __init__(self, circuit, row):
        super().__init__(circuit, row)
        self.kind = row["name"]
        self.library = row["library"]
        self.origin = circuit._owner._origin(row)
        self.location = row["location"]["x"], row["location"]["y"]
        self._key = circuit._owner._keys[circuit.name][self.id][0]
        self._identity = (circuit, self._key)

    def _check(self):
        self.circuit._check()
        keys = self.circuit._owner._keys[self.circuit.name].get(self.id)
        if not keys or keys[0] is not self._key:
            raise SDKError(f"{self.id} is no longer valid. Select it again.", code="STALE_REVISION")

    @property
    def attributes(self) -> Mapping[str, str]:
        """Read-only stored attributes. Use properties() for native defaults and editable
        fields, then update() on a draft.
        """
        self._check()
        return MappingProxyType(self.circuit._owner._rows[self.circuit.name][self.id]["attributes"])

    def properties(self) -> dict[str, dict]:
        """Query native fields for this configuration, including defaults and choices."""
        self._check()
        return self.circuit._owner._request("properties", circuit=self.circuit.name, component=self.id)

    def _configuration(self):
        owner = self.circuit._owner
        interface = owner._interfaces.get(self.kind) if self.library is None else None
        return owner._keys[self.circuit.name][self.id][1], interface

    def __repr__(self):
        return f"{self.circuit.name}/{self.kind}@{self.location}"

    @property
    def _button(self):
        if self.origin != "builtIn" or self.kind != "Button":
            return {}
        return json.loads(self.attributes.get("buttonDefinition", "{}"))

    @property
    def label(self) -> str:
        """Displayed label, or an empty string when absent. A button can also have a key
        binding.
        """
        return self._button.get("label", self.attributes.get("label", ""))

    @property
    def key(self) -> str | None:
        """Configured keyboard shortcut for a workbench button, or None."""
        return self._button.get("key")

    @property
    def inside(self) -> Circuit:
        """Follow this local placement for observations. Select a nested RAM or display
        through inside from the simulation root. For shared edits use definition. To
        isolate this placement first use specialize().
        """
        self._check()
        if self.library is not None:
            raise SDKError(f"{self} is not a subcircuit defined in this file.", code="REFERENCE")
        return Circuit(self.circuit._owner, self.kind, instance=self)

    @property
    def definition(self) -> Circuit:
        """Open the shared local definition. Draft changes affect every instance of it. Use
        inside for instance-specific readings or specialize() before editing one
        placement.
        """
        self._check()
        if self.library is not None:
            raise SDKError(f"{self} is not a subcircuit defined in this file.", code="REFERENCE")
        return self.circuit._owner.circuit(self.kind)

    def specialize(self, name: str) -> Component:
        """Copy this draft definition and its ancestors along the selected path.

        Start from main to isolate one occurrence in the whole design. Starting
        from another shared definition affects every instance of that root.
        Edit the returned component's definition and reacquire the old path.
        """
        self._check()
        if self.library is not None:
            raise SDKError("Select a local subcircuit instance in its parent circuit definition.", code="REFERENCE")
        if self.circuit._path:
            from ._reuse import specialize_path
            return specialize_path(self, name)
        self.circuit._owner._change("specialize", circuit=self.circuit.name,
                                    component=self.id, name=name)
        return self.circuit.component(self.id)

    @property
    def ports(self) -> tuple[Port, ...]:
        """All native terminals for the current configuration. Reacquire them after an
        attribute or symbol change.
        """
        self._check()
        ends = self.circuit._owner._ends(self.circuit.name, self.id)
        return tuple(Port(self, data) for data in ends)

    @property
    def bounds(self) -> tuple[int, int, int, int]:
        """Native body rectangle (x, y, width, height) in circuit coordinates."""
        self._check()
        sheet = self.circuit._owner._focus(self.circuit.name, geometry=True)
        for row in sheet["components"]:
            if row["componentId"] == self.id:
                box = row["bounds"]
                return box["x"], box["y"], box["width"], box["height"]
        raise SDKError(f"Could not locate the bounds of {self}.", code="NOT_FOUND")

    def port(self, name_or_index: str | int) -> Port:
        """Select exactly one terminal by role, native tooltip or zero-based index.
        part[name] is equivalent. For repeated splitter branches use branch(index).
        """
        return Matches(p for p in self.ports if name_or_index is not None and
                       name_or_index in (p.index, p.role, p.tooltip)).one()

    __getitem__ = port

    @property
    def inputs(self) -> tuple[Port, ...]:
        """Receiving terminals in native order. A circuit output pin receives a signal
        inside its definition.
        """
        return tuple(p for p in self.ports if p.direction == "input")

    @property
    def out(self) -> Port:
        """Require one output terminal. Use ports for multiple outputs. A circuit input pin
        drives its definition through this terminal.
        """
        return Matches(p for p in self.ports if p.direction == "output").one()

    def load(self, words: Iterable[int], *, at: int | None = None) -> None:
        """Replace the entire ROM image in a draft definition or patch it starting at word
        address at. This edits the design. Simulation.memory() reads current device
        state.
        """
        from .memory import load
        return load(self, words, at=at)

    @property
    def words(self) -> tuple[int, ...]:
        """Read the design's zero-padded ROM image in address order. Use
        Simulation.memory() for a range of RAM or ROM words in a running experiment.
        """
        from .memory import words
        return words(self)

    @property
    def address(self) -> Port:
        """Address terminal of a built-in RAM or ROM. Read stored words with
        Simulation.memory().
        """
        if self.origin != "builtIn" or self.kind not in ("RAM", "ROM"):
            raise SDKError("Select the address port of a RAM or ROM.", code="REFERENCE")
        return self.port("address")

    def branch(self, index: int) -> Port:
        """Select a zero-based splitter branch. The trunk is port 0 and branch(0) is port
        1.
        """
        if self.origin != "builtIn" or self.kind != "Splitter" or index < 0:
            raise SDKError("Select a splitter branch.", code="REFERENCE")
        return self.port(index + 1)

    def move(self, delta: tuple[int, int], *, detach: bool = False) -> Component:
        """Move and return the component at its new location."""
        dx, dy = delta
        x, y = self.location
        self.circuit.move(self, (dx, dy), detach=detach)
        return self.circuit.one(self.kind, at=(x + dx, y + dy))

    def update(self, **attributes: str) -> None:
        """Set native attributes on a draft using string values. Check properties() for
        editable fields and valid choices. Reacquire ports after changes.
        """
        self._check()
        self.circuit._edit(kind="attributes", id=self.id, values=attributes)


class Port(_Handle):
    """A terminal of one configured component. Index port[bit] from zero at the least
    significant bit. Bind the port in observe to read a signal or inspect drivers and
    loads to trace its wiring.
    """

    component: Component
    circuit: Circuit
    index: int
    direction: str
    role: str | None
    tooltip: str | None
    width: int | None
    location: tuple[int, int]

    def __init__(self, component, data):
        self.component = component
        self.circuit = component.circuit
        self.index = data["index"]
        self.direction = data["direction"]
        self.role = data.get("semanticRole")
        if component.kind == "Splitter" and component.origin == "builtIn":
            self.role = "trunk" if self.index == 0 else "branch"
        self.tooltip = data.get("runtimeTooltip")
        self.width = data["width"]
        self.location = data["location"]["x"], data["location"]["y"]
        self._config = component._configuration()
        self._identity = (component, self.index, self._config)

    def __repr__(self):
        return f"{self.component}[{self.role or self.index}]"

    def _check(self):
        self.component._check()
        if self._config != self.component._configuration():
            raise SDKError(f"The interface of {self} may have changed. Select the port again.", code="STALE_REVISION")

    def _address(self):
        self._check()
        return {"component": self.component.id, "port": self.index}

    def _nets(self, indices):
        self._check()
        owner = self.circuit._owner
        ends = owner._ends(self.circuit.name, self.component.id, networks=True)
        data = next((e for e in ends if e["index"] == self.index), {})
        bits = {b["bit"]: b.get("netId") for b in data.get("netBits", ())}
        if self.location in owner._conflicts[self.circuit.name]:
            raise SDKError(f"Conflicting bit widths at the connection to {self}.", code="UNRESOLVED")
        uncertain = owner._uncertain[self.circuit.name]
        if not self.width or data.get("width") != self.width:
            raise SDKError(f"Could not determine the width of {self}.", code="UNRESOLVED")
        for i in indices:
            if not bits.get(i) or bits[i] in uncertain:
                raise SDKError(f"Could not determine the connection for bit {i} of {self}.", code="UNRESOLVED")
        return tuple(bits[i] for i in indices)

    @property
    def net_ids(self) -> tuple[str, ...]:
        """Require the entire bus. Use port[i].net_id for just one bit."""
        return self._nets(range(self.width or 0))

    @property
    def wires(self) -> tuple[Wire, ...]:
        """Document wires physically connected to this port, stopping at tunnels and splitters."""
        from ._terminals import wires
        return wires(self)

    @property
    def loads(self) -> tuple[Link, ...]:
        """All receiving terminals on this signal, with exact bit mappings."""
        from ._terminals import links
        return links(self, "input")

    @property
    def drivers(self) -> tuple[Link, ...]:
        """All candidate drivers on this signal, with exact bit mappings."""
        from ._terminals import links
        return links(self, "output")

    @property
    def source(self) -> Port:
        """Resolve a unique driver for every bit in order. On UNRESOLVED inspect drivers
        for partial mappings or use Circuit.signal() to find a physical branch point.
        """
        self._nets(range(self.width or 0))
        ends = self.circuit._owner._ends(self.circuit.name, self.component.id, networks=True)
        end = next(e for e in ends if e["index"] == self.index)
        if "wholeSource" not in end:
            raise SDKError("The service did not provide whole-bus driver information.", code="PROTOCOL")
        if not (source := end["wholeSource"]):
            raise SDKError(f"No single driver supplies all bits of {self} in order. Inspect drivers.",
                           code="UNRESOLVED")
        return self.circuit.component(source["component"]).port(source["port"])

    def __getitem__(self, bit: int) -> Bit:
        """Select a single bit, counting from zero at the least significant end."""
        self._check()
        if not 0 <= bit < self.width:
            raise IndexError(bit)
        return Bit(self, bit)


@dataclass(frozen=True)
class Bit:
    """One indexed bit from port[index]. Follow contacts to trace individual lanes through
    splitters.
    """
    port: Port
    index: int

    @property
    def net_id(self) -> str:
        """Electrical identity within this sheet revision. Uncertain wiring raises
        UNRESOLVED.
        """
        return self.port._nets((self.index,))[0]

    @property
    def contacts(self) -> tuple[Bit, ...]:
        """All electrical contacts of this bit, including itself and passive ports."""
        c = self.port.circuit
        net_id = self.net_id
        net = Matches(net for net in c._info["bitNets"] if net["netId"] == net_id).one()
        return tuple(c.component(t["componentId"])[t["endIndex"]][t["bit"]]
                     for t in net["contacts"])
