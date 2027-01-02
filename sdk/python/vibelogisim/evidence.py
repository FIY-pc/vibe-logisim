"""Stable observation addresses and reproducible mismatches, independent of a running pipe."""
from __future__ import annotations

import json
from contextlib import ExitStack
from dataclasses import dataclass, field, replace
from types import MappingProxyType
from typing import TYPE_CHECKING, Mapping
from uuid import uuid4

from .circuit import Port
from .errors import SDKError

if TYPE_CHECKING:
    from ._snapshot import DesktopSnapshot
    from .live import AttachedProject
    from .project import Draft, Project
    from .simulation import Sample

_DEFAULT_BATCH_LIMIT = 4096


def _implicit_probe(component):
    # These components can be observed directly at port zero without resolving the drawing.
    return component.origin == "builtIn" and component.kind in ("Pin", "Button")


@dataclass(frozen=True, slots=True)
class Probe:
    """A terminal reached from the simulation root through local placements."""

    path: tuple[str, ...]
    component: str
    port: int


@dataclass(frozen=True, slots=True)
class _Batch:
    # Share the immutable prefix with earlier samples. No entry per clock tick.
    ticks: int
    values: Mapping[str, int]
    previous: _Batch | None


@dataclass(frozen=True, slots=True)
class Source:
    """Bindings and input order at one stable sample. No live run handles."""

    document: str
    revision: str
    dependencies: str
    circuit: str
    engine: str
    run: str
    drives: Mapping[str, str | tuple[str, ...]]
    observe: Mapping[str, Probe]
    epoch: int = 0
    batch: int = 0
    _last: _Batch | None = field(default=None, compare=False, repr=False)
    responders: tuple[str, ...] = ()
    initial: Mapping[str, int] = field(default_factory=lambda: MappingProxyType({}))

    @classmethod
    def _start(cls, document, circuit, drives, observe, frame, *, initial=None):
        probes = {alias: Probe(tuple(p["path"]), p["component"], p["port"])
                  for alias, p in observe.items()}
        return cls(document.document, frame["revision"], document.dependencies, circuit,
                   frame["engine"], uuid4().hex, MappingProxyType(dict(drives)),
                   MappingProxyType(probes),
                   initial=MappingProxyType(dict(initial or {})))

    def _after_set(self, ticks, values):
        step = _Batch(ticks, MappingProxyType(dict(values)), self._last)
        return replace(self, batch=self.batch + 1, _last=step)

    def _reset(self, initial):
        return replace(self, epoch=self.epoch + 1, batch=0, _last=None,
                       initial=MappingProxyType(dict(initial)))

    @property
    def batches(self) -> tuple[tuple[int, Mapping[str, int]], ...]:
        """Pairs of (tick, simultaneous inputs), in order since the latest reset."""
        step = self._last
        items = []
        while step is not None:
            items.append((step.ticks, step.values))
            step = step.previous
        return tuple(reversed(items))

    def _check(self, doc):
        if doc.document != self.document:
            raise SDKError("This record belongs to another circuit. Select the original project.", code="REFERENCE")
        if doc.revision != self.revision:
            raise SDKError("The circuit revision differs from the recorded revision.", code="STALE_REVISION")
        if doc.dependencies != self.dependencies:
            raise SDKError("The external libraries differ from the recorded versions.", code="LIBRARIES")

    def port(self, doc: Project | Draft | AttachedProject | DesktopSnapshot, name: str) -> Port:
        """Resolve a fresh port in the matching document and revision only."""
        component, index = self._target(doc, name)
        return component[index]

    def _target(self, doc, name):
        self._check(doc)
        if name not in self.observe:
            raise SDKError(f"Signal {name} was not observed.", code="NOT_FOUND")
        probe = self.observe[name]
        circuit = doc.circuit(self.circuit)
        for placement in probe.path:
            circuit = circuit.component(placement).inside
        return circuit.component(probe.component), probe.port

    def _replay(self, doc, ticks, signals, limit, max_batches):
        """Rebuild a circuit from power-on. The caller owns the new run on success."""
        run, _ = self._replay_points(doc, [(self.batch, ticks, signals)], limit, max_batches)
        return run

    def _replay_points(self, doc, points, limit, max_batches):
        """Check ordered (batch, tick, signals) stops on one run. Transfer ownership on success."""
        self._check(doc)
        final_batch, ticks, signals = points[-1]
        if _uint(ticks) > _uint(limit) or self.batch > _uint(max_batches):
            raise SDKError("Replay exceeds the tick or input batch limit.", code="REPLAY_LIMIT")
        if not signals or signals.keys() != self.observe.keys():
            raise SDKError("No recorded observations are available for comparison.", code="REPLAY_MISMATCH")
        batches = self.batches
        if len(batches) != self.batch or final_batch != self.batch:
            raise SDKError("The input history is incomplete.", code="REPLAY_MISMATCH")
        root = doc.circuit(self.circuit)
        drives = {}
        for name, key in self.drives.items():
            local = root
            if isinstance(key, tuple):
                for placement in key[:-1]:
                    local = local.component(placement).inside
                key = key[-1]
            drives[name] = local.component(key)
        observe = {}
        for name in signals:
            component, index = self._target(doc, name)
            observe[name] = component if index == 0 and _implicit_probe(component) else component[index]
        with ExitStack() as stack:
            run = stack.enter_context(root.simulate(drives=drives, observe=observe,
                                                    initial=self.initial, engine=self.engine))
            if run.revision != self.revision or run.engine != self.engine:
                raise SDKError("The circuit revision or simulation engine changed during replay.",
                               code="REPLAY_MISMATCH")
            seen = []
            cursor = 0
            for batch, tick, expected in points:
                while cursor < batch:
                    t, values = batches[cursor]
                    if not run.ticks <= t <= tick:
                        raise SDKError("The recorded inputs are out of chronological order.", code="REPLAY_MISMATCH")
                    run._advance_to(t)
                    run.set(values)
                    cursor += 1
                run._advance_to(tick)
                if run.ticks != tick or run.sample.signals != expected:
                    raise SDKError(f"The reading at T{tick}, input batch {batch}, differs from the original.",
                                   code="REPLAY_MISMATCH")
                seen.append(run.sample)
            stack.pop_all()
            return run, seen


def _uint(number):
    if type(number) is not int or number < 0:
        raise ValueError("Expected a nonnegative integer.")
    return number


def _text(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Expected a nonempty string.")
    return value


def _unique_items(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError("Duplicate JSON field")
    return data


@dataclass(frozen=True, slots=True)
class Failure:
    """One unsigned expectation and its observed bits at a reproducible stop."""

    source: Source
    ticks: int
    signal: str
    actual: str
    expected: int

    def __post_init__(self):
        if (not self.actual or any(bit not in "01xe" for bit in self.actual)
                or _uint(self.expected).bit_length() > len(self.actual)):
            raise ValueError("Check the observed bits and the width of the expected value.")
        if self.actual == format(self.expected, f"0{len(self.actual)}b"):
            raise ValueError("The observed value matches the expectation.")

    def port(self, doc: Project | Draft | AttachedProject | DesktopSnapshot) -> Port:
        """Locate the failing port in a matching document, revision and dependency set."""
        return self.source.port(doc, self.signal)

    def replay(
        self, doc: Project | Draft | AttachedProject | DesktopSnapshot, *, limit: int,
        max_batches: int = _DEFAULT_BATCH_LIMIT,
    ) -> Sample:
        """Replay recorded batches within the tick and input budgets. Verify the observed
        bits and return a new sample. Responses are replayed as inputs without rerunning
        their models.
        """
        signals = {self.signal: self.actual}
        with self.source._replay(doc, self.ticks, signals, limit, max_batches) as run:
            sample = run.sample
            if self.source.responders:
                # The outputs of the temporary programs were replayed, not their private state.
                origin = replace(sample.source, responders=self.source.responders)
                return replace(sample, source=origin)
            return sample

    def to_json(self) -> str:
        """Include the failing terminal and external drives, never dump a document."""
        s = self.source
        probe = s.observe[self.signal]
        nested = any(isinstance(v, tuple) for v in s.drives.values())
        return json.dumps({
            "version": 3 if nested else 2 if s.initial else 1, "document": s.document, "revision": s.revision,
            **({"initial": dict(s.initial)} if nested or s.initial else {}),
            "dependencies": s.dependencies, "circuit": s.circuit, "engine": s.engine,
            "run": s.run, "epoch": s.epoch, "ticks": self.ticks, "signal": self.signal,
            "path": probe.path, "component": probe.component, "port": probe.port,
            "actual": self.actual, "expected": self.expected, "drives": dict(s.drives),
            "batches": [[t, dict(values)] for t, values in s.batches],
            **({"responders": s.responders} if s.responders else {}),
        }, ensure_ascii=False, separators=(",", ":"))

    @classmethod
    def from_json(cls, text: str) -> Failure:
        """Read a passive record. Only replay() starts a run, on a caller-supplied target."""
        obj = json.loads(text, object_pairs_hook=_unique_items)
        try:
            if (type(obj["version"]) is not int or obj["version"] not in (1, 2, 3)
                    or ("initial" in obj) != (obj["version"] >= 2)
                    or obj["engine"] not in ("rust", "compatibility")
                    or not isinstance(obj["path"], list) or not isinstance(obj["batches"], list)):
                raise ValueError("Unsupported record format or version.")
            probe = Probe(tuple(map(_text, obj["path"])), _text(obj["component"]), _uint(obj["port"]))
            drives = {}
            for alias, key in obj["drives"].items():
                if obj["version"] == 3 and isinstance(key, list) and len(key) >= 2:
                    drives[_text(alias)] = tuple(map(_text, key))
                else:
                    drives[_text(alias)] = _text(key)
            initial = obj.get("initial", {})
            if (not isinstance(initial, dict) or not initial.keys() <= drives.keys()
                    or any(_uint(v) > 0xFFFFFFFF for v in initial.values())):
                raise ValueError("Invalid name or value for an initial input.")
            signal = _text(obj["signal"])
            responders = obj.get("responders", [])
            if not isinstance(responders, list) or any(name not in drives for name in responders):
                raise ValueError("Invalid input for the response handler.")
            source = Source(_text(obj["document"]), _text(obj["revision"]), _text(obj["dependencies"]),
                            _text(obj["circuit"]), obj["engine"], _text(obj["run"]),
                            MappingProxyType(drives), MappingProxyType({signal: probe}),
                            epoch=_uint(obj["epoch"]), responders=tuple(responders),
                            initial=MappingProxyType(initial))
            ticks = _uint(obj["ticks"])
            previous = 0
            for event in obj["batches"]:
                if not isinstance(event, list) or len(event) != 2:
                    raise ValueError("Invalid input batch format.")
                t, values = event
                if (not previous <= _uint(t) <= ticks or not isinstance(values, dict)
                        or not values.keys() <= drives.keys()
                        or any(_uint(v) > 0xFFFFFFFF for v in values.values())):
                    raise ValueError("Check the input names, values and order.")
                source = source._after_set(t, values)
                previous = t
            return cls(source, ticks, signal, _text(obj["actual"]), _uint(obj["expected"]))
        except (KeyError, TypeError, AttributeError) as exc:
            raise ValueError("The record is missing a field or has an invalid field type.") from exc
