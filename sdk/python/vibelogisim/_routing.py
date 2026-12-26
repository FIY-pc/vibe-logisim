"""Describe orthogonal intent. The service resolves every route on one revision."""
from __future__ import annotations

from contextlib import contextmanager

from .circuit import Port, _point
from .errors import SDKError


def connection(circuit, source, target, *, tap=None, via=(), tap_x=None, tap_y=None,
               x=None, y=None, first=None):
    if not isinstance(source, Port) or not isinstance(target, Port):
        raise TypeError("请选择一个输出端口和一个输入端口")
    circuit._require(source)
    circuit._require(target)
    if circuit._path:
        raise SDKError("请在电路定义中改接", code="REFERENCE")

    if sum(p is not None for p in (tap, tap_x, tap_y)) > 1:
        raise TypeError("tap、tap_x、tap_y 只能选一种")
    if first not in (None, "horizontal", "vertical"):
        raise TypeError('first 需要 "horizontal" 或 "vertical"')
    for v in (tap_x, tap_y, x, y):
        if v is not None and type(v) is not int:
            raise TypeError("走线行列需要整数")
        if v is not None and v % 10:
            raise SDKError("走线行列需要在 10 单位网格上", code="REWIRE")
    via = tuple(via)
    if via and any(value is not None for value in (tap_x, tap_y, x, y, first)):
        raise TypeError("行列走线和完整折点 via 不能同时指定")
    if first is not None and (tap_x is not None or tap_y is not None):
        raise TypeError("从指定行列分支时首段垂直于原线")
    if first is None and x is not None and y is not None and tap_x is None and tap_y is None:
        raise TypeError("同时指定 x 和 y 时请用 first 指定先横走还是先竖走")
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
            raise SDKError("这批接线已结束", code="CLOSED")
        if self._version is not self._sheet._owner._version:
            raise SDKError("批量接线期间电路已改变，请重新选取", code="STALE_REVISION")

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
        raise SDKError("请在草稿的电路定义中批量接线", code="READ_ONLY")
    group = _Routes(circuit)
    try:
        yield group
        group._check()
        if group._requests:
            circuit._owner._change("route", circuit=circuit.name, connections=group._requests)
    finally:
        group._closed = True
