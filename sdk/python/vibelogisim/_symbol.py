"""Explicit Logisim symbol artwork. Pin locations are checked in the native loader."""
from collections.abc import Mapping
from .circuit import Component, Port, _point
from .errors import SDKError


def describe(circuit):
    circuit._check()
    owner = circuit._owner
    if "libraries" not in owner._view:
        raise SDKError("Desktop snapshots expose external ports without the symbol artwork.", code="READ_ONLY")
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
        raise TypeError("Each shape needs a tag.")
    attrs = dict(row)
    kind = attrs.pop("tag")
    text = attrs.pop("text", "")
    if not isinstance(text, str) or text and kind != "text":
        raise ValueError("Use a text shape for text content.")
    return dict(id=f"shape-{n}", tag=kind, editable=True, text=text,
                attrs={k: str(v) for k, v in attrs.items()})


def replace(circuit, ports, shapes, anchor):
    circuit._check()
    if circuit._path:
        raise SDKError("Set the symbol on a circuit definition.", code="REFERENCE")
    positions = {}
    for pin, at in ports.items() if isinstance(ports, Mapping) else ports:
        if isinstance(pin, str):
            pin = circuit.pin(pin)
        if isinstance(pin, Port):
            pin._check()
            pin = pin.component
        if not isinstance(pin, Component) or pin.kind != "Pin":
            raise TypeError("Identify each symbol port by a pin in this circuit or a unique pin name.")
        circuit._require(pin)
        if circuit._owner.libraries.get(pin.library) != "#Wiring":
            raise SDKError("Select a built-in pin.", code="REFERENCE")
        key = "%d,%d" % pin.location
        if key in positions:
            raise ValueError("Each pin can appear only once.")
        positions[key] = _point(at)
    circuit._owner._change("setSymbol", circuit=circuit.name, symbol={
        "ports": positions, "anchor": _point(anchor),
        "shapes": [_shape(shape, i) for i, shape in enumerate(shapes)],
    })
