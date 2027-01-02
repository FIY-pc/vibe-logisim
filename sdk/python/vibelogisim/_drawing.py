"""A batch of independently positioned components and explicit polylines."""
from __future__ import annotations

from contextlib import contextmanager

from .circuit import Circuit, _pin_attrs, _point
from .errors import SDKError


class Drawing:
    """Only known positions go here. Query the circuit for connected ports after commit."""

    def __init__(self, circuit):
        self._sheet = circuit
        self._owner = circuit._owner
        self._version = self._owner._version
        self._parts = []
        self._wires = []
        self._closed = False
        self._labels = {c.label for c in circuit.find("Pin") if c.origin == "builtIn"}

    def _check(self):
        if self._closed or self._owner._closed:
            raise SDKError("This drawing batch has ended.", code="CLOSED")
        if self._version is not self._owner._version:
            raise SDKError("The circuit changed during the drawing batch. Select the objects again.",
                           code="STALE_REVISION")

    def place(
        self, kind: str | Circuit, at: tuple[int, int], *, library: str | None = None, **attributes: str,
    ) -> None:
        """Queue a placement by integer anchor, using the same library and attribute rules
        as Circuit.place().
        """
        self._check()
        item = self._sheet._placement(kind, at, library, attributes)
        self._parts.append(item)
        if item["name"] == "Pin" and item["library"] is not None:
            self._labels.add(attributes.get("label", ""))

    def _pin(self, name, at, width, output, facing, labelloc):
        self._check()
        self.place("Pin", at, library="#Wiring", **_pin_attrs(name, width, output, self._labels, facing, labelloc))

    def input(
        self, name: str, at: tuple[int, int], *, width: int = 1, facing: str = "east",
        labelloc: str | None = None,
    ) -> None:
        """Queue a uniquely labelled input pin at the given terminal position."""
        self._pin(name, at, width, False, facing, labelloc)

    def output(
        self, name: str, at: tuple[int, int], *, width: int = 1, facing: str = "west",
        labelloc: str | None = None,
    ) -> None:
        """Queue a uniquely labelled output pin at the given terminal position."""
        self._pin(name, at, width, True, facing, labelloc)

    def connect(self, *points: tuple[int, int]) -> None:
        """Queue a literal wire through ordered points, including each bend. For port-based
        routing use Circuit.route().
        """
        self._check()
        self._wires.append(dict(kind="wire", points=[_point(p) for p in points]))


@contextmanager
def draw(circuit):
    circuit._check()
    if circuit._path or circuit._owner._draft is None:
        raise SDKError("Start a drawing batch on a circuit definition in a draft.", code="READ_ONLY")
    group = Drawing(circuit)
    try:
        yield group
        group._check()
        if group._parts or group._wires:
            group._owner._change("draw", circuit=circuit.name, edits=group._parts + group._wires)
    finally:
        group._closed = True
