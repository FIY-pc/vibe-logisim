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


# Keep the index short enough to skim. Returned handles are documented alongside
# the classes that produce them, but only public exports can be imported by name.
INDEX = {
    "Open and edit a project": "Project Draft Circuit InspectedProject Drawing Matches Fragment",
    "Connect components": "Component Port Wire Bit Connection Link Routes",
    "Check wiring and review edits": "CheckReport Diagnostic SheetSnapshot SheetDiff Part DriverChange",
    "Test input combinations": "CircuitTest Vectors Row vectors.Report vectors.Change Comparison",
    "Test a sequence": "Sequence Drive Check Step StepResult sequence.Report sequence.Change",
    "Run a simulation": "Simulation Probe Sample Transition WaitTimeout Failure",
    "Record and replay": "Capture Record Source Readings BitReading Observation",
    "Add peripherals": "ScreenPlacement Vram Peripherals Display Button Mouse",
    "Use the desktop": "Client AttachedProject Desktop DesktopPage DesktopSnapshot DesktopCandidate",
    "Handle errors": "SDKError",
}


def render():
    out = [
        "# Python API reference", "",
        "New to the SDK? [Open a circuit](projects.md) or [run a timing test](sequence.md).", "",
        "Look up a class or method offline.", "",
        "```sh",
        "vibelogisim guide Project",
        "vibelogisim guide Simulation.read",
        "```", "",
        "In a Python session, use `help(type(obj))` to inspect an object you already have.", "",
        "| Task | Import from `vibelogisim` | Returned by the SDK |",
        "| --- | --- | --- |",
    ]
    objects = dict(public_objects())
    indexed = set()
    for task, names in INDEX.items():
        columns = [[], []]
        for name in names.split():
            if name in indexed or name not in objects:
                raise ValueError(f"Duplicate or unknown index entry {name}")
            indexed.add(name)
            column = 0 if name in sdk.__all__ else 1
            columns[column].append(f"[{name}](#{name.lower().replace('.', '')})")
        out.append(f"| {task} | " + " | ".join(", ".join(items) for items in columns) + " |")
    if missing := objects.keys() - indexed:
        raise ValueError(f"Add these entries to the reference index: {sorted(missing)}")
    out += [
        "", "**Reading signatures**", "",
        "- `...` means you can omit that argument. `_Item` is the element type of a collection.",
        "- `_Drawing` is the [InspectedProject](#inspectedproject) returned by `Project.inspect()`.",
        "- `_Routes` is the [Routes](#routes) object inside a `Circuit.route()` block.",
        "- See [Sequence](#sequence) for the accepted values of `_Target`, `_Batches` and `_Reference`.",
    ]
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
