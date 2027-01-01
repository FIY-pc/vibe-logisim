"""Render the Python reference from the shipping objects without starting a service."""
from __future__ import annotations

import inspect
from importlib import import_module
from pathlib import Path
import sys
import re

ROOT = Path(__file__).resolve().parents[2] / "sdk/python"
sys.path.insert(0, str(ROOT))
import vibelogisim as sdk

# Users reach these objects through public calls. A returned handle is not
# necessarily a supported constructor or a top-level import.
RETURNED = {
    "circuit": "Matches",
    "_drawing": "Drawing",
    "_routing": "_Routes",
    "_terminals": "Link",
    "_preserve": "Part DriverChange SheetSnapshot SheetDiff",
    "_check": "CheckReport Diagnostic",
    "project": "_Drawing",
    "fragment": "Connection Fragment",
    "desktop": "DesktopPage",
    "_snapshot": "DesktopSnapshot DesktopCandidate",
    "live": "AttachedProject",
    "peripherals": "Peripherals Display Mouse Button",
    "sequence": "Check Change Report Drive Readings Observation Step StepResult",
    "vectors": "Change Row Report Comparison",
}
CONSTRUCT = {"Capture", "Client", "Sequence", "Vectors", "CircuitTest"}


def public_objects():
    for name in sorted(sdk.__all__):
        yield name, getattr(sdk, name)
    for module, names in RETURNED.items():
        source = import_module("vibelogisim." + module)
        for name in names.split():
            label = {"_Drawing": "InspectedProject", "_Routes": "Routes"}.get(name, name)
            if name in ("Report", "Change"):
                label = module + "." + name
            yield label, getattr(source, name)


def annotation(value):
    value = getattr(value, "__forward_arg__", value)
    if isinstance(value, str):
        return value.strip("'")
    return inspect.formatannotation(value)


def signature(fn, receiver=False):
    sig = inspect.signature(fn)
    params = list(sig.parameters.values())[int(receiver):]
    # Use the same spelling across Python versions. Opaque omitted-value
    # sentinels in signatures must not leak a process-specific address.
    parts = []
    star = True
    for i, param in enumerate(params):
        if param.kind == param.KEYWORD_ONLY and star:
            parts.append("*")
            star = False
        if param.kind == param.VAR_POSITIONAL:
            star = False
        item = str(param.replace(annotation=param.empty, default=param.empty))
        if param.annotation is not param.empty:
            item += ": " + annotation(param.annotation)
        if param.default is not param.empty:
            value = param.default
            item += " = " + ("..." if type(value) is object else repr(value))
        parts.append(item)
        if param.kind == param.POSITIONAL_ONLY and (
                i == len(params)-1 or params[i+1].kind != param.POSITIONAL_ONLY):
            parts.append("/")
    result = "(" + ", ".join(parts) + ")"
    if sig.return_annotation is not sig.empty:
        result += " -> " + annotation(sig.return_annotation)
    return result


def entries(name, cls):
    if name in CONSTRUCT:
        yield name, name + signature(cls), ""
    # Include methods inherited from the SDK, not built-ins such as tuple.
    names = set()
    fields = {}
    for base in reversed(cls.__mro__):
        if base.__module__.startswith("vibelogisim."):
            names.update(vars(base))
            fields.update(inspect.get_annotations(base))
    for key in sorted(names | fields.keys()):
        if key.startswith("_") and key != "__getitem__":
            continue
        full = f"{name}.{key}"
        member = inspect.getattr_static(cls, key, None)
        if isinstance(member, property):
            ret = inspect.signature(member.fget).return_annotation
            sig = full if ret is inspect.Signature.empty else full + ": " + annotation(ret)
        elif isinstance(member, (classmethod, staticmethod)):
            sig = full + signature(getattr(cls, key))
        elif inspect.isfunction(member):
            sig = full + signature(member, True)
        elif key in fields:
            yield full, full + ": " + annotation(fields[key]), ""
            continue
        else:
            continue
        yield full, sig, inspect.getdoc(member) or ""


def render():
    out = ["# Python API 参考", "",
           "从 [Python 指南](README.md) 开始。按类名或方法名查阅，例如 `vibelogisim guide Simulation.read`。"
           "用 `help(type(obj))` 查看已有对象。签名中的 `...` 代表省略该参数。", "",
           "从 `vibelogisim` 导入", ""]
    objects = dict(public_objects())
    for exported in (True, False):
        if not exported:
            out += ["", "通过方法返回的对象。InspectedProject 指 `Project.inspect()` 的结果，Routes 指 `Circuit.route()` 上下文中的对象。", ""]
        out += [" · ".join(f"[{n}](#{n.lower().replace('.', '')})" for n in objects if (n in sdk.__all__) == exported)]
    out += ["", "签名中的 `_Drawing` 和 `_Routes` 分别对应 InspectedProject 和 Routes。"
            "`_Item` 是集合元素的类型。`_Target`、`_Batches` 和 `_Reference` 的取值见 [Sequence](#sequence)。"]
    for name, cls in objects.items():
        out.extend(("", "## " + name))
        doc = cls.__doc__
        if doc and not doc.startswith(cls.__name__ + "("):
            out.extend(("", inspect.cleandoc(doc)))
        for key, sig, desc in entries(name, cls):
            if re.search(r"0x[0-9a-f]{8,}", sig):
                raise ValueError(f"unstable default: {sig}")
            if key != name:
                out.extend(("", "### " + key))
            out.extend(("", "`" + sig + "`"))
            if desc:
                out.extend(("", desc))
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    target = ROOT / "api.md"
    result = render()
    if "--check" in sys.argv:
        if result != target.read_text(encoding="utf-8"):
            sys.exit("Python API changed. Run npm run docs:sdk.")
    else:
        target.write_text(result, encoding="utf-8", newline="\n")
