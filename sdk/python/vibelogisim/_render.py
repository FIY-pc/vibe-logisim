"""Shared file and response checks for static and running schematics."""
from __future__ import annotations

import base64
import binascii
import os
from pathlib import Path

from .errors import SDKError


def _format(path, scale):
    if type(scale) is not int or not 1 <= scale <= 4:
        raise ValueError("scale must be an integer from 1 to 4")
    fmt = Path(path).suffix.lower()[1:]
    if fmt not in ("png", "svg"):
        raise ValueError("Choose a file ending in .png or .svg")
    return fmt


def _save(path, fmt, reply, **expected):
    invalid = SDKError("Invalid or stale render response", code="PROTOCOL")
    if (not isinstance(reply, dict) or reply.get("format") != fmt
            or any(reply.get(key) != value for key, value in expected.items())
            or any(type(reply.get(key)) is not int or reply[key] < 1 for key in ("width", "height"))
            or not isinstance(reply.get("notes"), list)
            or not all(isinstance(note, str) for note in reply["notes"])):
        raise invalid
    try:
        data = base64.b64decode(reply.pop("data"), validate=True)
    except (KeyError, TypeError, ValueError, binascii.Error) as exc:
        raise invalid from exc
    if not data.startswith(b"<svg " if fmt == "svg" else b"\x89PNG\r\n\x1a\n"):
        raise invalid
    target = Path(path)
    output = target.open("xb")
    created = None
    try:
        with output:
            created = os.fstat(output.fileno())
            output.write(data)
    except BaseException:
        # Only remove the incomplete file we opened. A concurrent replacement
        # or a pre-existing destination belongs to the caller.
        try:
            if created and os.path.samestat(created, target.lstat()):
                target.unlink()
        except OSError:
            pass
        raise
    return reply


def schematic(owner, path, circuit, scale):
    from .circuit import Circuit
    if circuit is None:
        circuit = owner.main
    elif isinstance(circuit, str):
        circuit = owner.circuit(circuit)
    if not isinstance(circuit, Circuit) or circuit._owner is not owner or circuit._path:
        raise SDKError("Select a circuit definition from this project.", code="REFERENCE")
    circuit._check()
    fmt = _format(path, scale)
    reply = owner._request("render", circuit=circuit.name, format=fmt, scale=scale)
    return _save(path, fmt, reply, circuit=circuit.name, revision=owner.revision)


def frame(run, path, circuit, scale):
    from .circuit import Circuit
    run._check_open()
    if run.engine != "rust":
        raise SDKError("To render a running circuit, use engine='rust'.", code="UNSUPPORTED_DEVICE")
    name, instance = run._source.circuit, ()
    if circuit is not None:
        if not isinstance(circuit, Circuit) or circuit._root != name:
            raise SDKError("Select the simulation root or use instance.inside.", code="REFERENCE")
        circuit._check()
        run._source._check(circuit._owner)
        name, instance = circuit.name, circuit._path
    fmt = _format(path, scale)
    reply = run._pipe.request("renderRun", run=run._id, circuit=name,
                              instance=instance, format=fmt, scale=scale)
    return _save(path, fmt, reply, run=run._id, circuit=name, revision=run.revision,
                 engine=run.engine, ticks=run.ticks, instance=list(instance))
