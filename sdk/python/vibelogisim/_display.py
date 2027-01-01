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
               "屏幕标识无效")
    if "screen" in drawing:
        screen = drawing["screen"]
        for field, low, high in (("x", -131070, 131070), ("y", -131070, 131070), ("extent", 40, 65535)):
            value = screen.get(field) if isinstance(screen, dict) else None
            _check(type(value) in (int, float) and low <= value <= high,
                   '屏幕位置或大小无效。请使用 "screen": {"x": 70, "y": -160, "extent": 680}。'
                   'x 和 y 是左上角相对第一脚的偏移量，范围为 -131070 至 131070。'
                   'extent 是屏幕长边，范围为 40 至 65535。三者均用电路坐标。')


def _assets(drawing):
    if "assets" in drawing:
        assets = drawing["assets"]
        _check(isinstance(assets, dict), "素材需按名称列出")
        for key, path in _entries(assets):
            _check(key != "" and isinstance(path, str) and not re.search(r"[:\\\x00-\x1f]", path)
                   and all(part not in ("", ".", "..") for part in path.split("/")),
                   f"需要工程内相对路径 · {key}")


def validate_vram_options(drawing):
    """Check optional fields after the fixed five-port layout and format."""
    _check(not isinstance(drawing["version"], bool), "需要版本 1 的画面定义")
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
            _check(_color(value), "需要六位十六进制颜色或 none")
        else:
            _check(isinstance(value, dict) and _color(value.get("yes")) and _color(value.get("no")),
                   "两种状态都需要有效颜色")
            self.field("变色条件", value.get("when"))

    def asset(self, key):
        if not isinstance(key, str) or key not in self.assets:
            raise SDKError(f"未声明素材 · {_label(key)}", code="DISPLAY")

    def image(self, layer):
        source = layer.get("source")
        if isinstance(source, str):
            self.asset(source)
        else:
            _check(isinstance(source, dict) and isinstance(source.get("frames"), dict), "缺少图号列表")
            self.field("图号", source.get("index"))
            for number, key in _entries(source["frames"]):
                _check(re.fullmatch(r"0|[1-9][0-9]*", number) and float(number) <= MAX_INTEGER,
                       "图号需要非负整数")
                if key is not None:
                    self.asset(key)
        _check(layer.get("fit", "contain") in ("contain", "cover", "stretch"), "图片适应方式无效")
        for key in ("flipX", "flipY", "pixelated"):
            _check(key not in layer or isinstance(layer[key], bool), "图片选项无效")

    def layer(self, layer, index=None):
        identity = layer.get("id") if isinstance(layer, dict) else None
        try:
            _check(isinstance(identity, str) and identity.strip(SPACE) and identity not in self.ids,
                   "需要唯一的图层 id")
            self.ids.add(identity)
            self.object(layer, child=index is None)
        except SDKError as error:
            if index is None:
                label = _label(identity) if isinstance(layer, dict) and "id" in layer else "undefined"
                prefix = f"成员 {label}"
            else:
                label = _label(identity) if identity or isinstance(identity, (list, dict)) else index
                prefix = f"图层 {label}"
            raise SDKError(f"{prefix} · {error}", code="DISPLAY") from None

    def object(self, layer, *, child):
        _check("name" not in layer or isinstance(layer["name"], str), "名称必须是文字")
        self.field("X", layer.get("x"))
        self.field("Y", layer.get("y"))
        if "visible" in layer:
            self.field("显示条件", layer["visible"])
        kind = layer.get("kind")
        if kind == "group":
            children = layer.get("children")
            _check(not child and isinstance(children, list) and children, "组内需要至少一件对象，不能嵌套组合")
            for member in children:
                self.layer(member)
            return
        _check(layer.get("anchor", "center") in ("center", "left", "right", "top", "bottom"), "定位点无效")
        if "angle" in layer:
            self.field("旋转", layer["angle"])
        if "opacity" in layer:
            self.field("不透明度", layer["opacity"])
        if kind != "image":
            if kind == "text":
                _check({"size", "color", "content"} <= layer.keys(), "文字需要内容、字号和颜色")
            if "size" in layer:
                self.field("字号", layer["size"])
            if "color" in layer:
                self.paint(layer["color"])
            _check("bold" not in layer or isinstance(layer["bold"], bool), "粗体值无效")
            if "content" in layer:
                self.field("内容", layer["content"], content)
        if kind == "text":
            return
        self.field("宽", layer.get("width"))
        self.field("高", layer.get("height"))
        if kind == "image":
            self.image(layer)
            return
        _check(kind in ("rect", "ellipse", "line"), "未知对象类型")
        self.paint(layer.get("fill"))
        _check("stroke" not in layer or _color(layer["stroke"]), "描边颜色无效")
        if "radius" in layer:
            self.field("圆角", layer["radius"])
        if "thickness" in layer:
            self.field("线宽", layer["thickness"])


def validate(text):
    # Check the exact serialized definition, including JSON's conversion of
    # tuples to arrays and numeric frame keys to strings.
    drawing = json.loads(text, parse_int=float)
    _check(isinstance(drawing, dict) and _integer(drawing.get("version"), 1), "需要版本 1 的画面定义")
    _check("vram" not in drawing, "请从「外设」放置显存屏，选中后可设置尺寸和格式。")
    size = drawing.get("size")
    _check(isinstance(size, list) and len(size) == 2 and all(_integer(n, 65535) for n in size),
           "分辨率需要 1 至 65535 之间的两个整数")
    _placement(drawing)
    ports = drawing.get("inputs")
    _check(isinstance(ports, list) and len(ports) <= 64, "需要输入列表，最多 64 路")
    inputs = {}
    for port in ports:
        name = port.get("name") if isinstance(port, dict) else None
        _check(isinstance(name, str) and units(name) <= 64 and valid_name(name),
               "输入名以字母或下划线开头，只能包含字母、数字和下划线")
        _check(name not in inputs, f"输入名重复 · {name}")
        _check(_integer(port.get("width"), 32), f"{name} 需要 1 至 32 位")
        inputs[name] = int(port["width"])
    update = drawing.get("update")
    trigger = update.get("onChange") if isinstance(update, dict) else None
    _check(update == "live" or isinstance(trigger, str) and trigger in inputs, "更新信号不在输入列表中")
    _assets(drawing)
    _check(isinstance(drawing.get("layers"), list), "缺少图层列表")
    layers = _Layers(inputs, drawing.get("assets", {}))
    for index, layer in enumerate(drawing["layers"], 1):
        layers.layer(layer, index)
