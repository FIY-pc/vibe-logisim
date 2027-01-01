"""Use workbench peripherals as circuit devices and instance-local signal sources."""
from __future__ import annotations

import base64
import json
from collections.abc import Iterable, Iterator, Mapping
from contextlib import contextmanager
from copy import deepcopy
from os import PathLike
from pathlib import Path
from typing import Any, Literal, TypedDict
from uuid import uuid4

from ._display import validate
from .circuit import Circuit, Component, Matches, Port, _point
from .errors import SDKError

_ROLES = ("x", "y", "buttons", "valid")
_AUTO: Any = object()


class ScreenPlacement(TypedDict):
    """Display bounds in circuit units. x and y offset the top left from input 0. extent is
    the long edge, scaled to preserve the pixel aspect ratio.
    """

    x: float
    y: float
    extent: float


def _encode(value, *, compact=False):
    try:
        raw = json.dumps(value, allow_nan=False, ensure_ascii=False,
                         indent=None if compact else 2,
                         separators=(",", ":") if compact else None)
        return raw if compact else "\n" + raw + "\n"
    except (TypeError, ValueError) as error:
        raise SDKError("外设属性需要有效的 JSON 值", code="INVALID_REQUEST") from error


def _decode(text):
    try:
        data = json.loads(text)
        if isinstance(data, dict):
            return data
    except ValueError:
        pass
    raise SDKError("无法读取外设属性", code="INVALID_DOCUMENT")


def _library(circuit, descriptor):
    return Matches(row["id"] for row in circuit._owner._view.get("libraries", ())
                   if row["descriptor"] == descriptor).one()


def _require_edit(circuit):
    circuit._check()
    if circuit._owner._draft is None or circuit._path:
        raise SDKError("请在草稿电路定义中修改外设", code="READ_ONLY")


def _cast(kind, part):
    return kind(part.circuit, part.circuit._owner._rows[part.circuit.name][part.id])


def _patch(data, changes):
    for key, value in changes.items():
        if value is None:
            data.pop(key, None)
        else:
            data[key] = value


def _checked(drawing):
    text = _encode(drawing)
    if len(text.encode()) > 2 * 1024 * 1024:
        text = _encode(drawing, compact=True)
    validate(text)
    return text


class Button(Component):
    """A native I/O button. Use directly as a drive or wire its .out."""

    @property
    def appearance(self) -> dict:
        """Read a detached copy of this button's visual and keyboard settings."""
        return _decode(self.attributes["buttonDefinition"])

    def update(self, **changes: object) -> None:
        """Change appearance or key binding on the draft. Pass key=None to remove the
        shortcut.
        """
        data = self.appearance
        _patch(data, changes)
        super().update(buttonDefinition=_encode(data))


class Display(Component):
    """One display placement from Circuit.peripherals. Route wires through signals and call
    Simulation.received() for the most recent accepted inputs.
    """

    @property
    def drawing(self) -> dict:
        """Read a detached copy of the stored display drawing. Use edit() to persist
        changes in the draft.
        """
        attrs = self.attributes
        return _decode(attrs.get("displayDefinition", attrs.get("vibeDisplay")))

    @property
    def signals(self) -> dict[str, Port]:
        """Map display input names to ports for wiring or observe=display.signals. These
        wires may change while the screen holds an older frame. Call
        Simulation.received(display) to check what it accepted.
        """
        pins = self.drawing["inputs"]
        ports = self.inputs
        labels = {p.tooltip: p for p in ports}
        if len(ports) != len(pins) or any(
            f"D{i}" not in labels or labels[f"D{i}"].width != pin["width"]
            for i, pin in enumerate(pins)
        ):
            raise SDKError("显示器的输入与原生端口不匹配", code="REFERENCE")
        return {pin["name"]: labels[f"D{i}"] for i, pin in enumerate(pins)}

    def _checked(self, value):
        text = _checked(value)
        if value["inputs"] != self.drawing["inputs"]:
            raise SDKError("编辑画面时请保留输入顺序、名称和位宽", code="REFERENCE")
        return text

    @contextmanager
    def edit(self) -> Iterator[dict]:
        """Edit a copy with display.edit() as drawing. Normal exit validates and applies
        one change to the draft. Keep input names, widths and order unchanged.
        Set drawing["update"] = "live" for immediate refresh, or use
        {"onChange": "Mark"} to accept a frame on either change of the Mark input.
        Reopen the saved copy and check sim.received(display) with Mark held.
        """
        _require_edit(self.circuit)
        before = self.drawing
        current = deepcopy(before)
        yield current
        if before != self.drawing:
            raise SDKError("画面已改变，请重新读取", code="STALE_REVISION")
        if current != before:
            super().update(displayDefinition=self._checked(current))

    def update_layer(self, layer_id: str, **changes: object) -> None:
        """Change one layer, including a member of a group, by stable id."""
        with self.edit() as drawing:
            layers = []
            for layer in drawing["layers"]:
                layers.append(layer)
                if layer["kind"] == "group":
                    layers.extend(layer["children"])
            _patch(Matches(layer for layer in layers if layer["id"] == layer_id).one(), changes)


def _axis(value):
    try:
        start, end, bits = value
    except (TypeError, ValueError) as error:
        raise SDKError("每条轴需要起点、终点和位宽", code="INVALID_REQUEST") from error
    if not all(type(n) is int for n in (start, end, bits)):
        raise SDKError("起点、终点和位宽必须是整数", code="INVALID_REQUEST")
    return start, end, bits


class Mouse:
    """A local device with X, Y, buttons and valid outputs. Connect them as ordinary
    ports or bind them as simulation drives on a selected instance. Older files can
    still use input pins whose values are supplied by a parent circuit.
    """

    def __init__(self, pins):
        self._pins = tuple(pins)

    @property
    def mapping(self) -> dict:
        """Read a detached copy of axis ranges, pad settings and any display attachment."""
        return _decode(self._pins[0].attributes["vibeMouse"])

    @property
    def axes(self) -> tuple[tuple[int, int, int], tuple[int, int, int]]:
        """X and Y as (start, end, bit width) triples. Reversed ranges are allowed."""
        data = self.mapping
        return tuple((data.get("min"+axis, 0), data.get("max"+axis, 255),
                      int(pin.attributes.get("width", 1)))
                     for axis, pin in zip("XY", self._pins))

    @property
    def location(self) -> tuple[int, int]:
        """Anchor of the X pin in circuit units."""
        self._pins[0]._check()
        return self._pins[0].location

    @property
    def x(self) -> Port:
        """Horizontal coordinate output port."""
        return self._pins[0].out

    @property
    def y(self) -> Port:
        """Vertical coordinate output port."""
        return self._pins[1].out

    @property
    def buttons(self) -> Port:
        """Five-bit mouse button mask output port."""
        return self._pins[2].out

    @property
    def valid(self) -> Port:
        """One-bit port indicating whether the pointer is in the active region."""
        return self._pins[3].out

    def update(
        self, *, x: tuple[int, int, int] | None = None, y: tuple[int, int, int] | None = None,
        pad: dict[str, int] | None = _AUTO, label: str | None = _AUTO,
    ) -> None:
        """Change either axis (start, end, width) or the standalone pad and label on a
        draft. Omit pad or label to retain it. Pass None to remove it.
        """
        data = self.mapping
        for name, value in (("pad", pad), ("label", label)):
            if value is not _AUTO:
                _patch(data, {name: value})
        edits = []
        for axis, value, pin in zip("XY", (x, y), self._pins):
            attrs = pin.attributes
            values = {}
            if value is not None:
                low, high, bits = _axis(value)
                data["min"+axis], data["max"+axis] = low, high
                if int(attrs.get("width", 1)) != bits:
                    values["width"] = str(bits)
            if axis == "X" or values:
                edits.append(dict(kind="attributes", id=pin.id, values=values))
        edits[0]["values"]["vibeMouse"] = _encode(data, compact=True)
        if len(edits) == 2:
            edits[1]["values"]["vibeMouse"] = self._pins[1].attributes["vibeMouse"]
            self._pins[0].circuit._edit(kind="batch", edits=edits)
        else:
            self._pins[0].update(**edits[0]["values"])

    def attach(self, screen: Display | None, *, region: tuple[int, int, int, int] | None = None) -> None:
        """Map the mouse to a display on the same sheet. region is (left, top, width,
        height) in screen pixels and defaults to the whole display. Pass None for screen
        to restore the standalone pad.
        """
        data = self.mapping
        pin = self._pins[0]
        circuit = pin.circuit
        if screen is None:
            data.pop("attachment", None)
            pin.update(vibeMouse=_encode(data, compact=True))
            return
        if (not isinstance(screen, Display) or screen.circuit._owner is not circuit._owner
                or screen.circuit.name != circuit.name or screen.circuit._path != circuit._path):
            raise SDKError("请选择本电路中的显示器", code="REFERENCE")
        drawing = screen.drawing
        identity = drawing.get("screenId")
        if identity:
            Matches(d for d in circuit.peripherals.displays
                    if d.drawing.get("screenId") == identity).one()
        else:
            drawing["screenId"] = str(uuid4())
        width, height = drawing["size"]
        left, top, w, h = (0, 0, width, height) if region is None else region
        if (left < 0 or top < 0 or w <= 0 or h <= 0
                or left + w > width or top + h > height):
            raise SDKError("操作区域必须在屏幕内", code="INVALID_REQUEST")
        data["attachment"] = dict(screenId=drawing["screenId"], x=left, y=top, width=w, height=h)
        values = dict(vibeMouse=_encode(data, compact=True))
        if identity:
            pin.update(**values)
        else:
            circuit._edit(kind="batch", edits=[
                dict(kind="attributes", id=pin.id, values=values),
                dict(kind="attributes", id=screen.id,
                     values=dict(displayDefinition=screen._checked(drawing)))])


class Peripherals:
    """Devices on one circuit definition or observation path. Find existing devices with
    buttons, displays and mice. Place or edit them on a draft definition.
    """

    circuit: Circuit

    def __init__(self, circuit):
        self.circuit = circuit

    def import_image(self, source: str | PathLike[str]) -> str:
        """Stage a PNG, JPEG or WebP up to 16 MiB and return a relative path. Saving or
        exporting includes only referenced images.
        """
        _require_edit(self.circuit)
        source = Path(source)
        if not source.is_file():
            raise SDKError("请选择图片文件", code="IMAGE")
        maximum = 16 * 1024 * 1024
        with source.open("rb") as stream:
            data = stream.read(maximum + 1)
        if len(data) > maximum:
            raise SDKError("图片不能超过 16 MiB", code="IMAGE")
        return self.circuit._owner._request("importImage", data=base64.b64encode(data).decode("ascii"))

    def _builtins(self, kind, descriptor):
        library_ids = {row["id"] for row in self.circuit._owner._view.get("libraries", ())
                       if row["descriptor"] == descriptor}
        return (part for part in self.circuit.find(kind) if part.library in library_ids)

    @property
    def buttons(self) -> Matches[Button]:
        """Workbench buttons with stored appearance data. Circuit.find("Button") also
        includes ordinary native buttons.
        """
        return Matches(_cast(Button, p) for p in self._builtins("Button", "#I/O")
                       if "buttonDefinition" in p.attributes)

    @property
    def displays(self) -> Matches[Display]:
        """Display placements on this sheet. Use displays.one() when exactly one screen is
        expected.
        """
        return Matches(_cast(Display, p) for p in self.circuit.components
                       if p.library is None and p.kind.startswith("VibeDisplay_")
                       and ("displayDefinition" in p.attributes or "vibeDisplay" in p.attributes))

    @property
    def mice(self) -> Matches[Mouse]:
        """Complete mouse inputs, including legacy groups backed by interface pins."""
        by_position = {}
        for part in self.circuit.components:
            if part.kind in ("Pin", "Constant"):
                by_position.setdefault(part.location, []).append(part)
        groups = []
        for x, y in by_position:
            rows = [by_position.get((x, y + 30*i), ()) for i in range(4)]
            if not all(len(row) == 1 for row in rows):
                continue
            parts = [row[0] for row in rows]
            first = parts[0]
            version = 1 if first.kind == "Pin" else 2
            if not all(p.origin == "builtIn" and p.kind == first.kind and p.library == first.library
                       and "vibeMouse" in p.attributes for p in parts):
                continue
            try:
                markers = [_decode(p.attributes["vibeMouse"]) for p in parts]
            except SDKError:
                continue
            if all(m.get("version") == version and m.get("role") == role
                   for m, role in zip(markers, _ROLES)):
                groups.append(Mouse(parts))
        return Matches(groups)

    def button(
        self, at: tuple[int, int], *, label: str = "", key: str | None = None, icon: str | None = None,
        width: int = 100, height: int = 60, radius: float = 0.32, color: str = "#e7edf6",
    ) -> Button:
        """Place a workbench button at its output terminal. Wire button.out or bind the
        button itself in drives.
        """
        data = dict(version=1, width=width, height=height, radius=radius, color=color, label=label)
        _patch(data, dict(key=key, icon=icon))
        return _cast(Button, self.circuit.place("Button", at, library="#I/O",
                                               buttonDefinition=_encode(data)))

    def display(
        self, at: tuple[int, int], *, inputs: Mapping[str, int] | None = None,
        size: tuple[int, int] = (320, 180), update: Literal["live"] | dict[str, str] = "live",
        layers: Iterable[dict] = (), assets: dict[str, str] | None = None,
        screen: ScreenPlacement | None = None,
    ) -> Display:
        """Place input 0 at the given position. inputs maps names to widths in wiring
        order. size sets pixel resolution and screen sets placement in circuit units.

        The default updates live. With update={"onChange": "Frame"}, a change on the
        declared Frame input captures a new frame. Use Simulation.received() to inspect
        accepted input bits.
        """
        _require_edit(self.circuit)
        if inputs is None:
            inputs = {"Q": 4}
        data = dict(version=1, size=list(size), update=update, layers=list(layers),
                    inputs=[dict(name=name, width=width) for name, width in inputs.items()])
        _patch(data, dict(assets=assets, screen=screen))
        raw = _checked(data)
        carrier = "VibeDisplay_" + ("_".join(str(w) for w in inputs.values()) or "0")
        return _cast(Display, self.circuit.place(carrier, at, displayDefinition=raw))

    def mouse(
        self, at: tuple[int, int], *, x: tuple[int, int, int] = (0, 255, 8),
        y: tuple[int, int, int] = (0, 255, 8), pad: dict[str, int] | None = None, label: str | None = None,
    ) -> Mouse:
        """Place a local mouse input starting at the X output. Give each axis as (start, end, bit
        width). Use Mouse.attach() to select a display region.
        """
        _require_edit(self.circuit)
        left, right, x_bits = _axis(x)
        top, bottom, y_bits = _axis(y)
        library = _library(self.circuit, "#Wiring")
        at = tuple(at)
        edits = []
        for i, (role, width) in enumerate(zip(_ROLES, (x_bits, y_bits, 5, 1))):
            loc = at[0], at[1] + i * 30
            if any(self.circuit.find(kind, at=loc) for kind in ("Pin", "Constant")):
                raise SDKError(f"{loc} 已有信号源", code="AMBIGUOUS")
            data = dict(version=2, role=role)
            if role == "x":
                data.update(minX=left, maxX=right, minY=top, maxY=bottom)
                _patch(data, dict(pad=pad, label=label))
            edits.append(dict(kind="place", name="Constant", library=library, location=_point(loc),
                              attributes=dict(value="0x0", facing="east", width=str(width),
                                              vibeMouse=_encode(data, compact=True))))
        self.circuit._edit(kind="batch", edits=edits)
        return Matches(m for m in self.mice if m.location == at).one()
