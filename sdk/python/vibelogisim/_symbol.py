"""Explicit Logisim symbol artwork. Pin locations are checked in the native loader."""
from collections.abc import Mapping
from .circuit import Component, Port, _point
from .errors import SDKError


def describe(circuit):
    circuit._check()
    owner = circuit._owner
    if "libraries" not in owner._view:
        raise SDKError("桌面快照只提供外部端口，未共享封装图形", code="READ_ONLY")
    data = owner._request("symbol", circuit=circuit.name)
    anchor = data["anchor"]
    center = tuple(int(anchor[k]) + int(anchor[d]) // 2 for k, d in [("x", "width"), ("y", "height")])
    return {
        "default": data["default"],
        "anchor": center,
        "facing": anchor.get("facing", "east"),
        "ports": [(circuit.one("Pin", at=(p["internalX"], p["internalY"])), (p["x"], p["y"]))
                  for p in data["ports"]],
        "shapes": [dict(s["attrs"], tag=s["tag"], **({"text": s["text"]} if s["tag"] == "text" else {}))
                   for s in data["shapes"]],
    }


def _shape(row, n):
    if not isinstance(row, Mapping) or not isinstance(row.get("tag"), str):
        raise TypeError("每个图形都需要 tag")
    attrs = dict(row)
    kind = attrs.pop("tag")
    text = attrs.pop("text", "")
    if not isinstance(text, str) or text and kind != "text":
        raise ValueError("文字内容请使用 text 图形")
    return dict(id=f"shape-{n}", tag=kind, editable=True, text=text,
                attrs={k: str(v) for k, v in attrs.items()})


def replace(circuit, ports, shapes, anchor):
    circuit._check()
    if circuit._path:
        raise SDKError("请在定义上设置封装", code="REFERENCE")
    positions = {}
    for pin, at in ports.items() if isinstance(ports, Mapping) else ports:
        if isinstance(pin, str):
            pin = circuit.pin(pin)
        if isinstance(pin, Port):
            pin._check()
            pin = pin.component
        if not isinstance(pin, Component) or pin.kind != "Pin":
            raise TypeError("封装端口需要电路内的引脚或唯一的引脚名")
        circuit._require(pin)
        if circuit._owner.libraries.get(pin.library) != "#Wiring":
            raise SDKError("请选择内建引脚", code="REFERENCE")
        key = "%d,%d" % pin.location
        if key in positions:
            raise ValueError("同一引脚只能出现一次")
        positions[key] = _point(at)
    circuit._owner._change("setSymbol", circuit=circuit.name, symbol={
        "ports": positions, "anchor": _point(anchor),
        "shapes": [_shape(shape, i) for i, shape in enumerate(shapes)],
    })
