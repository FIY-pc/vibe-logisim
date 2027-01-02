"""Describe orthogonal intent. The service resolves every route on one revision."""
from __future__ import annotations

from contextlib import contextmanager

from .circuit import Port, _point
from .errors import SDKError


def connection(circuit, source, target, *, tap=None, via=(), tap_x=None, tap_y=None,
               x=None, y=None, first=None):
    if not isinstance(source, Port) or not isinstance(target, Port):
        raise TypeError("Select an output port and an input port.")
    circuit._require(source)
    circuit._require(target)
    if circuit._path:
        raise SDKError("Rewire the circuit definition directly.", code="REFERENCE")

    if sum(p is not None for p in (tap, tap_x, tap_y)) > 1:
        raise TypeError("Specify only one of tap, tap_x and tap_y.")
    if first not in (None, "horizontal", "vertical"):
        raise TypeError('Set first to "horizontal" or "vertical".')
    for v in (tap_x, tap_y, x, y):
        if v is not None and type(v) is not int:
            raise TypeError("Routing coordinates must be integers.")
        if v is not None and v % 10:
            raise SDKError("Routing coordinates must lie on the 10-unit grid.", code="REWIRE")
    via = tuple(via)
    if via and any(value is not None for value in (tap_x, tap_y, x, y, first)):
        raise TypeError("Use either explicit bends in via or row and column routing.")
    if first is not None and (tap_x is not None or tap_y is not None):
        raise TypeError("Omit first when using tap_x or tap_y. The branch starts perpendicular to the original wire.")
    if first is None and x is not None and y is not None and tap_x is None and tap_y is None:
        raise TypeError("When specifying both x and y, set first to horizontal or vertical.")
    options = {"tapX": tap_x, "tapY": tap_y, "x": x, "y": y, "first": first}
    if tap is not None:
        options["tap"] = _point(tuple(tap))
    return dict(action="connect", source=source._address(), target=target._address(),
                via=[_point(p) for p in via],
                **{k: v for k, v in options.items() if v is not None})


class _Routes:
    """Port connections queued by Circuit.route(). Use the group inside the with block
    before any other edit to the draft.
    """

    def __init__(self, circuit):
        self._sheet = circuit
        self._version = circuit._owner._version
        self._requests = []
        self._closed = False

    def _check(self):
        if self._closed or self._sheet._owner._closed:
            raise SDKError("This routing batch has ended.", code="CLOSED")
        if self._version is not self._sheet._owner._version:
            raise SDKError("The circuit changed during the routing batch. Select the ports again.",
                           code="STALE_REVISION")

    def connect(self, source: Port, target: Port, **options: object) -> None:
        """Queue one port pair, using the same options as Circuit.connect."""
        self._check()
        self._requests.append(connection(self._sheet, source, target, **options))

    def replace_input(self, target: Port, source: Port, **options: object) -> None:
        """Queue a private branch replacement. Other receivers keep their old signal."""
        self._check()
        request = connection(self._sheet, source, target, **options)
        self._requests.append(dict(request, action="replaceInput"))


@contextmanager
def route(circuit):
    circuit._check()
    if circuit._path or circuit._owner._draft is None:
        raise SDKError("Start a routing batch on a circuit definition in a draft.", code="READ_ONLY")
    group = _Routes(circuit)
    try:
        yield group
        group._check()
        if group._requests:
            circuit._owner._change("route", circuit=circuit.name, connections=group._requests)
    finally:
        group._closed = True
