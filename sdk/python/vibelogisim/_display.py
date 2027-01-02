"""Validate screen definitions before applying an edit, following studio/definition.ts."""
import json
import re

from ._display_formula import MAX_INTEGER, SPACE, content, formula, units, valid_name
from .errors import SDKError


def _check(ok, message):
    if not ok:
        raise SDKError(message, code="DISPLAY")


def _entries(mapping):
    # Object.entries enumerates array indices first, in numerical order.
    # Preserve the editor's first diagnostic even for out-of-order frame keys.
    def order(key):
        if isinstance(key, str) and len(key) <= 10 and re.fullmatch(r"0|[1-9][0-9]*", key):
            return min(int(key), 0xffffffff)
        return 0xffffffff

    for key in sorted(mapping, key=order):
        yield key, mapping[key]


def _placement(drawing):
    if "screenId" in drawing:
        identity = drawing["screenId"]
        _check(isinstance(identity, str) and re.fullmatch(r"[A-Za-z0-9-]{1,64}", identity),
               "Invalid screen ID.")
    if "screen" in drawing:
        screen = drawing["screen"]
        for field, low, high in (("x", -131070, 131070), ("y", -131070, 131070), ("extent", 40, 65535)):
            value = screen.get(field) if isinstance(screen, dict) else None
            _check(type(value) in (int, float) and low <= value <= high,
                   'Invalid screen position or size. Use "screen": {"x": 70, "y": -160, "extent": 680}. '
                   'Set x and y to the top-left offsets from the first pin, each from -131070 to 131070. '
                   'Set extent to the longer side, from 40 to 65535. Use circuit units for all three values.')


def _assets(drawing):
    if "assets" in drawing:
        assets = drawing["assets"]
        _check(isinstance(assets, dict), "Provide assets as a mapping from names to paths.")
        for key, path in _entries(assets):
            _check(key != "" and isinstance(path, str) and not re.search(r"[:\\\x00-\x1f]", path)
                   and all(part not in ("", ".", "..") for part in path.split("/")),
                   f"Use a project-relative path for asset · {key}")


def validate_vram_options(drawing):
    """Check optional fields after the fixed five-port layout and format."""
    _check(not isinstance(drawing["version"], bool), "The display definition must use version 1.")
    _placement(drawing)
    _assets(drawing)


def _integer(n, limit):
    return type(n) in (int, float) and 1 <= n <= limit and n == int(n)


def _label(value):
    # Match JavaScript's string conversion for malformed IDs and asset references.
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return ",".join(_label(v) if v is not None else "" for v in value)
    if isinstance(value, dict):
        if "toString" in value:
            raise SDKError("Cannot convert object to primitive value", code="DISPLAY")
        return "[object Object]"
    if isinstance(value, float):
        if value.is_integer() and abs(value) <= MAX_INTEGER:
            return str(int(value))
        if 1e-6 <= abs(value) < 1e21:
            from decimal import Decimal
            return format(Decimal(repr(value)), "f")
        return json.dumps(value).replace("e-0", "e-")
    return json.dumps(value)


def _color(value):
    return isinstance(value, str) and re.fullmatch(r"#[a-f0-9]{6}|none", value, re.I | re.ASCII)


class _Layers:
    def __init__(self, inputs, assets):
        self.inputs = inputs
        self.assets = assets
        self.ids = set()

    def field(self, name, value, parse=formula):
        try:
            parse(value, self.inputs)
        except ValueError as error:
            raise SDKError(f"{name} · {error}", code="DISPLAY") from None

    def paint(self, value):
        if isinstance(value, str):
            _check(_color(value), "Use a six-digit hex color or none.")
        else:
            _check(isinstance(value, dict) and _color(value.get("yes")) and _color(value.get("no")),
                   "Provide a valid color for both states.")
            self.field("Color condition", value.get("when"))

    def asset(self, key):
        if not isinstance(key, str) or key not in self.assets:
            raise SDKError(f"Undeclared asset · {_label(key)}", code="DISPLAY")

    def image(self, layer):
        source = layer.get("source")
        if isinstance(source, str):
            self.asset(source)
        else:
            _check(isinstance(source, dict) and isinstance(source.get("frames"), dict), "Missing image frame mapping.")
            self.field("Frame index", source.get("index"))
            for number, key in _entries(source["frames"]):
                _check(re.fullmatch(r"0|[1-9][0-9]*", number) and float(number) <= MAX_INTEGER,
                       "Frame indices must be nonnegative integers.")
                if key is not None:
                    self.asset(key)
        _check(layer.get("fit", "contain") in ("contain", "cover", "stretch"),
               "Image fit must be contain, cover or stretch.")
        for key in ("flipX", "flipY", "pixelated"):
            _check(key not in layer or isinstance(layer[key], bool), "Image options must be boolean.")

    def layer(self, layer, index=None):
        identity = layer.get("id") if isinstance(layer, dict) else None
        try:
            _check(isinstance(identity, str) and identity.strip(SPACE) and identity not in self.ids,
                   "Each layer needs a unique, nonempty ID.")
            self.ids.add(identity)
            self.object(layer, child=index is None)
        except SDKError as error:
            if index is None:
                label = _label(identity) if isinstance(layer, dict) and "id" in layer else "undefined"
                prefix = f"Member {label}"
            else:
                label = _label(identity) if identity or isinstance(identity, (list, dict)) else index
                prefix = f"Layer {label}"
            raise SDKError(f"{prefix} · {error}", code="DISPLAY") from None

    def object(self, layer, *, child):
        _check("name" not in layer or isinstance(layer["name"], str), "The layer name must be a string.")
        self.field("X", layer.get("x"))
        self.field("Y", layer.get("y"))
        if "visible" in layer:
            self.field("Visibility", layer["visible"])
        kind = layer.get("kind")
        if kind == "group":
            children = layer.get("children")
            _check(not child and isinstance(children, list) and children,
                   "A group needs at least one member and cannot contain another group.")
            for member in children:
                self.layer(member)
            return
        _check(layer.get("anchor", "center") in ("center", "left", "right", "top", "bottom"), "Invalid anchor.")
        if "angle" in layer:
            self.field("Rotation", layer["angle"])
        if "opacity" in layer:
            self.field("Opacity", layer["opacity"])
        if kind != "image":
            if kind == "text":
                _check({"size", "color", "content"} <= layer.keys(), "Text requires content, size and color.")
            if "size" in layer:
                self.field("Font size", layer["size"])
            if "color" in layer:
                self.paint(layer["color"])
            _check("bold" not in layer or isinstance(layer["bold"], bool), "The bold option must be boolean.")
            if "content" in layer:
                self.field("Content", layer["content"], content)
        if kind == "text":
            return
        self.field("Width", layer.get("width"))
        self.field("Height", layer.get("height"))
        if kind == "image":
            self.image(layer)
            return
        _check(kind in ("rect", "ellipse", "line"), "Unknown layer type.")
        self.paint(layer.get("fill"))
        _check("stroke" not in layer or _color(layer["stroke"]), "Invalid stroke color.")
        if "radius" in layer:
            self.field("Corner radius", layer["radius"])
        if "thickness" in layer:
            self.field("Stroke width", layer["thickness"])


def validate(text):
    # Check the exact serialized definition, including JSON's conversion of
    # tuples to arrays and numeric frame keys to strings.
    drawing = json.loads(text, parse_int=float)
    _check(isinstance(drawing, dict) and _integer(drawing.get("version"), 1),
           "The display definition must use version 1.")
    _check("vram" not in drawing,
           "Use pixel_screen() or text_screen() to add a VRAM display and set its size and format.")
    size = drawing.get("size")
    _check(isinstance(size, list) and len(size) == 2 and all(_integer(n, 65535) for n in size),
           "Resolution requires two integers from 1 to 65535.")
    _placement(drawing)
    ports = drawing.get("inputs")
    _check(isinstance(ports, list) and len(ports) <= 64, "Provide a list of up to 64 inputs.")
    inputs = {}
    for port in ports:
        name = port.get("name") if isinstance(port, dict) else None
        _check(isinstance(name, str) and units(name) <= 64 and valid_name(name),
               "Start input names with a letter or underscore. Use only letters, numbers and underscores.")
        _check(name not in inputs, f"Duplicate input name · {name}")
        _check(_integer(port.get("width"), 32), f"The width of {name} must be between 1 and 32 bits.")
        inputs[name] = int(port["width"])
    update = drawing.get("update")
    trigger = update.get("onChange") if isinstance(update, dict) else None
    _check(update == "live" or isinstance(trigger, str) and trigger in inputs,
           "The update signal must be one of the declared inputs.")
    _assets(drawing)
    _check(isinstance(drawing.get("layers"), list), "Missing layer list.")
    layers = _Layers(inputs, drawing.get("assets", {}))
    for index, layer in enumerate(drawing["layers"], 1):
        layers.layer(layer, index)
