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

from ._display import validate, validate_vram_options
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


class Vram(TypedDict):
    """Video memory format. Width and height count cells, and bits is the width
    of each pixel or character word.
    """

    kind: Literal["pixel", "text"]
    width: int
    height: int
    bits: Literal[1, 4, 8, 16]


def _encode(value, *, compact=False):
    try:
        raw = json.dumps(value, allow_nan=False, ensure_ascii=False,
                         indent=None if compact else 2,
                         separators=(",", ":") if compact else None)
        return raw if compact else "\n" + raw + "\n"
    except (TypeError, ValueError) as error:
        raise SDKError("Peripheral attributes must be valid JSON values.", code="INVALID_REQUEST") from error


def _decode(text):
    try:
        data = json.loads(text)
        if isinstance(data, dict):
            return data
    except ValueError:
        pass
    raise SDKError("Could not read the peripheral attributes.", code="INVALID_DOCUMENT")


def _library(circuit, descriptor):
    return Matches(row["id"] for row in circuit._owner._view.get("libraries", ())
                   if row["descriptor"] == descriptor).one()


def _require_edit(circuit):
    circuit._check()
    if circuit._owner._draft is None or circuit._path:
        raise SDKError("Edit peripherals on a circuit definition in a draft.", code="READ_ONLY")


def _cast(kind, part):
    return kind(part.circuit, part.circuit._owner._rows[part.circuit.name][part.id])


def _patch(data, changes):
    for key, value in changes.items():
        if value is None:
            data.pop(key, None)
        else:
            data[key] = value


def _vram_drawing(spec, code="DISPLAY"):
    if not isinstance(spec, dict) or set(spec) != {"kind", "width", "height", "bits"}:
        raise SDKError("A VRAM display requires kind, width, height and bits.", code=code)
    kind, width, height, bits = (spec[k] for k in ("kind", "width", "height", "bits"))
    if not all(type(n) is int for n in (width, height, bits)):
        raise SDKError("VRAM width, height and bits must be integers.", code=code)
    if kind == "pixel":
        if (width, height) not in ((32, 32), (64, 64), (128, 64), (128, 96)) or bits not in (1, 4, 8, 16):
            raise SDKError("Pixel displays support 32x32, 64x64, 128x64 or 128x96 with 1, 4, 8 or 16 bits per pixel.",
                           code=code)
        scale = {32: 5, 64: 3, 128: 2}[width]
        size = [width * scale, height * scale]
    elif kind == "text":
        if (width, height) not in ((32, 16), (40, 25), (80, 25)) or bits not in (8, 16):
            raise SDKError("Text displays support 32x16, 40x25 or 80x25 with 8 or 16 bits per character.", code=code)
        size = [width * 8, height * 16]
    else:
        raise SDKError("VRAM display kind must be pixel or text.", code=code)
    widths = dict(Addr=(width * height - 1).bit_length(), Data=bits, WE=1, Clk=1, Clr=1)
    return dict(version=1, vram=spec, size=size, update="live", layers=[],
                inputs=[dict(name=name, width=n) for name, n in widths.items()])


def _vram(drawing, code):
    if "vram" not in drawing:
        return None
    expected = _vram_drawing(drawing["vram"], code)
    inputs = drawing.get("inputs")
    if (any(drawing.get(k) != expected[k] for k in ("version", "update", "layers", "size"))
            or not isinstance(inputs, list) or len(inputs) != len(expected["inputs"])
            or any(not isinstance(pin, dict) or pin.get("name") != want["name"]
                   or type(pin.get("width")) is not int or pin["width"] != want["width"]
                   for pin, want in zip(inputs, expected["inputs"]))):
        raise SDKError("The inputs, drawing size, layers or update mode do not match the VRAM format.", code=code)
    return drawing["vram"]


def _carrier(drawing):
    return "VibeDisplay_" + ("_".join(str(pin["width"]) for pin in drawing["inputs"]) or "0")


def _checked(drawing):
    text = _encode(drawing)
    if len(text.encode()) > 2 * 1024 * 1024:
        text = _encode(drawing, compact=True)
    # The presence of a valid VRAM specification distinguishes a memory
    # screen from a custom panel, even if both have the same pins and no layers.
    if _vram(drawing, "DISPLAY") is not None:
        validate_vram_options(drawing)
    else:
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
    """One screen on this circuit or instance. Wire signals, then call Simulation.vram()
    for stored pixel or character words or Simulation.received() for panel inputs.
    """

    @property
    def drawing(self) -> dict:
        """Read a detached copy of the stored display drawing. Use edit() to persist
        changes in the draft.
        """
        attrs = self.attributes
        return _decode(attrs.get("displayDefinition", attrs.get("vibeDisplay")))

    @property
    def vram(self) -> Vram | None:
        """Return the stored kind, width, height and bits, or None for a layer panel.
        Width and height count addressable cells. drawing["size"] is the pixel canvas.
        """
        drawing = self.drawing
        spec = _vram(drawing, "INVALID_DOCUMENT")
        if spec is not None and (self.kind != _carrier(drawing) or self.library is not None
                                 or self.attributes.get("facing", "east") != "east"):
            raise SDKError("The native ports or their directions do not match the VRAM definition.",
                           code="INVALID_DOCUMENT")
        return spec

    @property
    def signals(self) -> dict[str, Port]:
        """Map display input names to ports for wiring or observe=display.signals. These
        wires may change while the screen holds an older frame. Call
        Simulation.vram(display) for stored words or Simulation.received(display) for
        the latest inputs accepted by a layer panel.
        """
        pins = self.drawing["inputs"]
        ports = self.inputs
        labels = {p.tooltip: p for p in ports}
        if len(ports) != len(pins) or any(
            f"D{i}" not in labels or labels[f"D{i}"].width != pin["width"]
            for i, pin in enumerate(pins)
        ):
            raise SDKError("The display inputs do not match the native ports.", code="REFERENCE")
        return {pin["name"]: labels[f"D{i}"] for i, pin in enumerate(pins)}

    def _checked(self, value):
        text = _checked(value)
        if value["inputs"] != self.drawing["inputs"]:
            raise SDKError("Keep input order, names and widths unchanged when editing the drawing.", code="REFERENCE")
        return text

    @contextmanager
    def edit(self) -> Iterator[dict]:
        """Edit a copy with display.edit() as drawing. Normal exit validates and applies
        one change to the draft. Keep input names, widths and order unchanged.
        Move or scale a memory screen with drawing["screen"]. For a layer panel,
        set drawing["update"] = "live" for immediate refresh, or use
        {"onChange": "Mark"} to accept a frame on either change of the Mark input.
        Reopen the saved copy and check sim.received(display) with Mark held.
        """
        _require_edit(self.circuit)
        before = self.drawing
        current = deepcopy(before)
        yield current
        if before != self.drawing:
            raise SDKError("The drawing changed. Read it again.", code="STALE_REVISION")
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
        raise SDKError("Each axis requires a start, end and bit width.", code="INVALID_REQUEST") from error
    if not all(type(n) is int for n in (start, end, bits)):
        raise SDKError("The start, end and bit width must be integers.", code="INVALID_REQUEST")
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
            raise SDKError("Select a display in this circuit.", code="REFERENCE")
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
            raise SDKError("The interaction area must fit inside the screen.", code="INVALID_REQUEST")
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
            raise SDKError("Select an image file.", code="IMAGE")
        maximum = 16 * 1024 * 1024
        with source.open("rb") as stream:
            data = stream.read(maximum + 1)
        if len(data) > maximum:
            raise SDKError("The image cannot exceed 16 MiB.", code="IMAGE")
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
        return self._place_display(at, data)

    def _place_display(self, at, data):
        raw = _checked(data)
        point = _point(at)
        x, y = point["x"], point["y"]
        if x % 10 or y % 10:
            raise SDKError(
                "Place the first display input on the 10-unit grid. "
                f"Both coordinates in ({x}, {y}) must be multiples of 10.",
                code="INVALID_COMMAND",
            )
        return _cast(Display, self.circuit.place(_carrier(data), (x, y), displayDefinition=raw))

    def pixel_screen(
        self, at: tuple[int, int], *, width: int = 64, height: int = 64,
        bits: Literal[1, 4, 8, 16] = 8, screen: ScreenPlacement | None = None,
    ) -> Display:
        """Place Addr at the given position. Choose 32×32, 64×64, 128×64 or 128×96
        cells and 1-bit black/white, 4-bit VGA, 8-bit RGB332 or 16-bit RGB565.
        Defaults to 64×64 RGB332. screen controls placement in circuit units.

        Wire signals in order Addr, Data, WE, Clk, Clr. A rising Clk with WE high
        writes Data at Addr. Clr high clears immediately. Read the stored pixel
        at (x, y) with sim.vram(display)[y * width + x].
        """
        _require_edit(self.circuit)
        data = _vram_drawing(dict(kind="pixel", width=width, height=height, bits=bits))
        _patch(data, dict(screen=screen))
        return self._place_display(at, data)

    def text_screen(
        self, at: tuple[int, int], *, width: int = 40, height: int = 25,
        bits: Literal[8, 16] = 8, screen: ScreenPlacement | None = None,
    ) -> Display:
        """Place a 32×16, 40×25 or 80×25 character screen with Addr at the given
        position. Each cell covers 8×16 pixels. The default is 40×25 ASCII. Use 16-bit words
        with ASCII in bits 0–7 and VGA foreground and background in bits 8–11
        and 12–15. Nonprinting codes leave the cell blank.

        With WE high, a rising Clk stores Data at Addr. Clr high clears immediately.
        Address zero is the top left. sim.vram(display) returns words in row order.
        """
        _require_edit(self.circuit)
        data = _vram_drawing(dict(kind="text", width=width, height=height, bits=bits))
        _patch(data, dict(screen=screen))
        return self._place_display(at, data)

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
                raise SDKError(f"A signal source already exists at {loc}.", code="AMBIGUOUS")
            data = dict(version=2, role=role)
            if role == "x":
                data.update(minX=left, maxX=right, minY=top, maxY=bottom)
                _patch(data, dict(pad=pad, label=label))
            edits.append(dict(kind="place", name="Constant", library=library, location=_point(loc),
                              attributes=dict(value="0x0", facing="east", width=str(width),
                                              vibeMouse=_encode(data, compact=True))))
        self.circuit._edit(kind="batch", edits=edits)
        return Matches(m for m in self.mice if m.location == at).one()
