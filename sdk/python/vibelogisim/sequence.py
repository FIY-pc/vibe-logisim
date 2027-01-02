"""Portable pin stimuli and port checks, using the workbench timing format."""
from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from itertools import zip_longest
from os import PathLike
from types import MappingProxyType
from typing import Literal

from .circuit import Circuit
from .errors import SDKError
from .evidence import Failure, _text, _uint
from .simulation import Sample
from .vectors import Comparison, _compare, _load_json, _save_json, _values


def _record(obj, *required, optional=()):
    if (not isinstance(obj, dict) or not set(required) <= obj.keys()
            or obj.keys() - set(required) - set(optional)):
        raise ValueError(f"Check the sequence fields {', '.join(required + optional)}.")


def _array(items, limit):
    if not isinstance(items, list) or len(items) > limit:
        raise ValueError(f"Provide a list of at most {limit} items.")
    return items


@dataclass(frozen=True, slots=True)
class _Action:
    tick: int
    values: Mapping[str, int]
    # Preserve the original spelling in an exported counterexample. A single
    # drive is equivalent to a batch of one when comparing two runs.
    grouped: bool = field(compare=False)

    @classmethod
    def parse(cls, item):
        grouped = isinstance(item, dict) and "values" in item
        if grouped:
            _record(item, "tick", "values")
            values = _values(item["values"])
        else:
            _record(item, "tick", "input", "value")
            values = _values({_text(item["input"]): item["value"]})
        if not values:
            raise ValueError("Each batch requires at least one input.")
        return cls(_uint(item["tick"]), values, grouped)

    def to_dict(self):
        if self.grouped:
            return dict(tick=self.tick, values=dict(self.values))
        (name, value), = self.values.items()
        return dict(tick=self.tick, input=name, value=value)


def _first_difference(left, right):
    # Every check from this step on has a different stimulus prefix.
    for a, b in zip_longest(left, right):
        if a != b:
            return min(action.tick for action in (a, b) if action is not None)
    return None


def _check_size(ticks, count):
    if not 0 <= ticks <= 2048 or not 1 <= count <= 128 or (ticks + 1) * count > 8192:
        raise ValueError("Use 0 to 2048 steps and 1 to 128 ports, with at most 8192 samples including step 0.")


def _count_changes(count, values):
    count += len(values)
    if count > 4096:
        raise ValueError("A sequence can contain at most 4096 input changes.")
    return count


def _initial_inputs(values):
    inputs = _values(values)
    if len(inputs) > 128 or any(len(k.encode("utf-8")) > 128 for k in inputs):
        raise ValueError("Use up to 128 input pins with labels of at most 128 UTF-8 bytes each.")
    return inputs


def _validate(plan):
    _record(plan, "ticks", "watches", optional=("inputs", "events"))
    ticks = _uint(plan["ticks"])
    watches = _array(plan["watches"], 128)
    _check_size(ticks, len(watches))
    inputs = _initial_inputs(plan.get("inputs", {}))

    def step(item):
        tick = _uint(item["tick"])
        if tick > ticks or _uint(item["value"]) > 0xFFFFFFFF:
            raise ValueError("Check the step number and the unsigned 32-bit value.")
        return tick

    changes, actions = set(), []
    for item in _array(plan.get("events", []), 4096):
        action = _Action.parse(item)
        if action.tick > ticks:
            raise ValueError("An input change cannot occur after the last step.")
        _count_changes(len(changes), action.values)
        for name in action.values:
            key = action.tick, name
            if key in changes or name not in inputs:
                raise ValueError("Give each changed input an initial value and change it at most once per step.")
            changes.add(key)
        actions.append(action)
    ports = set()
    for watch in watches:
        if isinstance(watch, dict) and ("pin" in watch or "driver" in watch):
            kind = "pin" if "pin" in watch else "driver"
            _record(watch, kind, optional=("expected",))
            key = (kind, _text(watch[kind]))
            if len(key[1].encode("utf-8")) > 128:
                raise ValueError("Output pin names can contain at most 128 UTF-8 bytes.")
        else:
            _record(watch, "component", "port", optional=("expected",))
            key = _text(watch["component"]), _uint(watch["port"])
            if key[1] > 255:
                raise ValueError("Observed port indices must be between 0 and 255.")
        if key in ports:
            raise ValueError("Each observed port can appear only once.")
        ports.add(key)
        expected = set()
        for item in _array(watch.get("expected", []), ticks + 1):
            _record(item, "tick", "value")
            tick = step(item)
            if tick in expected:
                raise ValueError("Specify at most one expected value per port per step.")
            expected.add(tick)
    return tuple(sorted(actions, key=lambda a: a.tick))


def _value(bits):
    return int(bits, 2) if bits and set(bits) <= {"0", "1"} else None


@dataclass(frozen=True, slots=True)
class Check:
    """One expected reading at a sequence step. tick is the plan index. sample.ticks is the
    native clock count and can differ.
    """
    tick: int
    component: str | None
    port: int
    expected: int
    sample: Sample | None
    error: str | None = None
    pin: str | None = None
    driver: str | None = None

    @property
    def target(self) -> dict:
        """Portable query. The component and port fields record where it resolved this time."""
        if self.pin is not None:
            return {"pin": self.pin}
        if self.driver is not None:
            return {"driver": self.driver}
        return {"component": self.component, "port": self.port}

    @property
    def signal(self) -> str:
        """Resolved alias for Sample.bits(). An unresolved target uses its query name."""
        if self.component is not None:
            return f"{self.component}:{self.port}"
        return f"driver:{self.driver}" if self.driver is not None else f"pin:{self.pin}"

    @property
    def bits(self) -> str | None:
        """Raw bits at the end of this step, or None if the step was not measured."""
        return self.sample.bits(self.signal) if self.sample is not None else None

    @property
    def value(self) -> int | None:
        """Unsigned result or None for unmeasured, unknown or erroneous signals. Check bits
        and status to distinguish them.
        """
        return _value(self.bits)

    @property
    def status(self) -> Literal["passed", "failed", "unreached"]:
        """An observed mismatch or unknown value fails. A missing sample is unreached."""
        if self.sample is None:
            return "unreached"
        return "passed" if self.value == self.expected else "failed"

    def failure(self) -> Failure:
        """Preserve the exact batches leading up to this mismatch, including external clocks."""
        if self.sample is None:
            raise ValueError("No signals were recorded at this step.")
        return self.sample.failure(self.signal, self.expected)

    def to_dict(self) -> dict:
        """Export the portable target, resolved address, expected and measured values and
        verdict.
        """
        result = dict(component=self.component, port=self.port, tick=self.tick, expected=self.expected,
                      value=self.value, bits=self.bits, status=self.status)
        result.update(self.target)
        if self.error:
            result["error"] = self.error
        return result


@dataclass(frozen=True, slots=True)
class Change:
    """One pair of timing checks. reason explains an incomparable pair, including a changed
    input history or target.
    """
    before: Check | None
    after: Check | None
    reason: str | None = None

    def to_dict(self) -> dict:
        """Serialize both checks and any reason they could not be compared."""
        return dict(reason=self.reason, before=self.before.to_dict() if self.before else None,
                    after=self.after.to_dict() if self.after else None)


@dataclass(frozen=True, slots=True)
class _Port:
    width: int | None
    signature: tuple
    anchors: frozenset = frozenset()


def _identity(owner, circuit):
    return dict(document=owner.document, revision=owner.revision, dependencies=owner.dependencies,
                circuit=circuit, origin=owner.origin, dirty=owner.dirty)


@dataclass(frozen=True, slots=True)
class _Trace:
    """The observed interval and its bindings, independent of the verdict."""

    document: str
    revision: str
    dependencies: str
    circuit: str
    engine: str | None
    clocked: bool | None
    ticks: int
    samples: tuple[Sample, ...]
    _ports: Mapping[str, _Port] = field(repr=False)
    _inputs: tuple = field(repr=False)
    _events: tuple[_Action, ...] = field(repr=False)
    origin: str
    dirty: bool
    targets: tuple[Mapping, ...]

    def _prefix(self, tick):
        return tuple(event for event in self._events if event.tick <= tick)

    def _names(self):
        # Binding may have stopped before the first sample or even the first target.
        return MappingProxyType({_watch_key(w): _signal(w) if self.samples else None for w in self.targets})

    def _by_step(self, initial, checks):
        names = self._names()
        grouped = [{} for _ in range(self.ticks + 1)]
        for check in checks:
            grouped[check.tick][_watch_key(check.target)] = check
        return tuple(
            StepResult(tick, inputs, self.samples[tick] if tick < len(self.samples) else None,
                       MappingProxyType(grouped[tick]), names)
            for tick, _, _, inputs in _step_inputs(initial, self.ticks, self._events)
        )

    def trace(self, target: _Target, *, bits: bool = False) -> tuple[str, ...] | tuple[int | None, ...]:
        """Read end-of-step values from step zero onward for a target selected in
        Sequence.from_steps(). Use bits=True for raw strings. Unknown or erroneous
        values otherwise become None. For mid-step changes use Record.actions() captured
        with actions=True.
        """
        key = _watch_key(_new_watch(target))
        watch = next((w for w in self.targets if _watch_key(w) == key), None)
        if watch is None:
            raise SDKError(f"Target {target!r} was not observed.", code="NOT_FOUND")
        if not self.completed:
            raise SDKError(f"The sequence check did not finish ({self.error}).", code="UNAVAILABLE")
        name = _signal(watch)
        readings = (sample.bits(name) for sample in self.samples)
        return tuple(readings) if bits else tuple(map(_value, readings))


@dataclass(frozen=True, slots=True)
class Record(_Trace):
    """A complete isolated measurement from Sequence.run() or a completed timing report.
    Use trace() for end-of-step values, actions() for individual changes captured with
    actions=True and check() to grade the same measurements offline.
    """

    _frames: tuple[Sample, ...] | None = field(default=None, repr=False)

    def _initial(self):
        return MappingProxyType({k: v for k, v, _ in self._inputs})

    def by_step(self) -> tuple[StepResult, ...]:
        """Return planned inputs and readings in order, starting at step zero.
        Each StepResult has an empty checks tuple. Use check(case).by_step()
        to include verdicts on these samples.
        """
        return self._by_step(self._initial(), ())

    def actions(self) -> Iterator[Observation]:
        """Iterate Observation objects for each native tick and input batch, including the
        settled readings before and after each action. Requires actions=True at
        measurement time or raises NOT_RECORDED.
        """
        if self._frames is None:
            raise SDKError("Only end-of-step readings were recorded. Run again with actions=True.",
                           code="NOT_RECORDED")
        names = self._names()
        frames = iter(self._frames)
        previous = Readings(next(frames), names)
        drives = _drives(self._initial(), self.ticks, self._events, self.clocked)
        for drive, sample in zip(drives, frames, strict=True):
            current = Readings(sample, names)
            yield Observation(drive, previous, current)
            previous = current

    @property
    def completed(self) -> bool:
        """Always true for a Record. An incomplete Sequence.check() report has no record."""
        return True

    @property
    def sequence(self) -> Sequence:
        """Reconstruct the full stimulus and queries without any expectations.
        To retain checks from a particular verdict, start from report.sequence.
        """
        return Sequence(dict(inputs=dict(self._initial()), ticks=self.ticks,
                             events=[action.to_dict() for action in self._events],
                             watches=[_new_watch(_watch_key(w)) for w in self.targets]))

    def check(self, case: Sequence) -> Report:
        """Grade existing samples offline against the same stimulus or a shorter prefix.
        Changed input order, missing observations, excess duration or oversized
        expectations raise SDKError. Use Sequence.run() for a new experiment.
        """
        if case.ticks > self.ticks:
            raise SDKError(f"The recording ends at step {self.ticks}. This check needs step {case.ticks}.",
                           code="DURATION")
        if case.initial != self._initial():
            raise SDKError("The initial inputs differ from the recording.", code="INPUTS")
        difference = _first_difference(self._prefix(case.ticks), case._events)
        if difference is not None:
            raise SDKError(f"The inputs or batch order at step {difference} differ from the recording.", code="INPUTS")
        measured = {_watch_key(w): w for w in self.targets}
        watches = case.to_dict()["watches"]
        for watch in watches:
            key = _watch_key(watch)
            if key not in measured:
                raise SDKError(f"Target {key!r} was not observed in this run.", code="NOT_OBSERVED")
            watch.update(measured[key])
            width = _exceeded_width(watch, self._ports[_signal(watch)].width, self.samples)
            if width is not None:
                raise SDKError(f"The expected value for {key!r} does not fit in {width} bits.", code="WIDTH")
        return self._grade(case, watches)

    def _grade(self, case, watches):
        samples = self.samples[:case.ticks + 1]
        return Report(**_identity(self, self.circuit), engine=self.engine, clocked=self.clocked,
                      ticks=case.ticks, samples=samples, _ports=self._ports, _inputs=self._inputs,
                      _events=case._events, targets=_targets(watches), rows=_rows(watches, samples),
                      error=None, record=self, _sequence=case)


@dataclass(frozen=True, slots=True)
class Report(_Trace):
    """Result from Sequence.check() or Record.check(). Inspect status before interpreting
    failed. A complete measurement with no expectations is unchecked. For each row
    in report.failed, inspect tick, pin, expected and value. Use with_expected() to
    revise checks on the same readings, or sequence.save(path) to share the plan.
    """
    rows: tuple[Check, ...]
    error: str | None
    record: Record | None = field(repr=False)
    _sequence: Sequence = field(repr=False, compare=False)

    def by_step(self) -> tuple[StepResult, ...]:
        """Group this plan's readings and checks by step, starting at zero.
        Unreached steps retain their planned inputs and checks with sample=None.
        After regrading a prefix or subset, read() and bits() use only this plan's targets.
        """
        return self._by_step(self.sequence.initial, self.rows)

    @property
    def sequence(self) -> Sequence:
        """The input steps, observations and expectations of this verdict. A prefix
        stays a prefix. Use sequence.save(path) to share the plan including inputs.
        An incomplete report still describes the requested plan, not proof it ran.
        """
        return self._sequence

    def with_expected(self, target: _Target, changes: Mapping[int, int]) -> Report:
        """Return a new verdict on the same samples, setting just these expectations.
        All other checks stay in place. For example, report.with_expected("Q", {2: 5}).
        An incomplete measurement raises UNAVAILABLE. To check a changed circuit,
        run the revised report.sequence on it.
        """
        if self.record is None:
            raise SDKError("The measurement is incomplete. Run the sequence again before rechecking.",
                           code="UNAVAILABLE")
        return self.record.check(self.sequence.with_expected(target, changes))

    @property
    def total(self) -> int:
        """Number of expected target and step pairs, including unreached checks."""
        return len(self.rows)

    @property
    def passed(self) -> int:
        """Count of measured checks matching the expected unsigned value."""
        return sum(r.status == "passed" for r in self.rows)

    @property
    def failed(self) -> tuple[Check, ...]:
        """Measured mismatches in step order, including unknown and error bits."""
        return tuple(r for r in self.rows if r.status == "failed")

    @property
    def unavailable(self) -> tuple[Check, ...]:
        """Checks with no measured sample. Inspect error before judging the circuit."""
        return tuple(r for r in self.rows if r.status == "unreached")

    @property
    def completed(self) -> bool:
        """True when all requested steps were measured, regardless of the verdict."""
        return self.error is None and len(self.samples) == self.ticks + 1

    @property
    def status(self) -> Literal["incomplete", "unchecked", "failed", "passed"]:
        """Summarize completion and verdict. Only passed confirms that expectations exist
        and all matched.
        """
        if not self.completed:
            return "incomplete"
        if not self.rows:
            return "unchecked"
        return "failed" if self.failed else "passed"

    def to_dict(self) -> dict:
        """Serialize verdict and step samples without the input history. Export
        report.sequence separately to include the input batches and requirements.
        """
        names = {_signal(w) for w in self.targets} if self.samples else set()
        samples = [
            dict(tick=step, oscillating=False,
                 signals={k: dict(bits=v, value=_value(v)) for k, v in s.signals.items() if k in names})
            for step, s in enumerate(self.samples)
        ]
        return dict(document=self.document, revision=self.revision, dependencies=self.dependencies,
                    circuit=self.circuit, engine=self.engine, clocked=self.clocked, error=self.error,
                    origin=self.origin, dirty=self.dirty, targets=[dict(t) for t in self.targets],
                    isolated=True, completed=self.completed, oscillating=False, status=self.status,
                    requestedTicks=self.ticks, throughTick=len(samples) - 1 if samples else None,
                    passed=self.passed, failed=len(self.failed), unreached=len(self.unavailable),
                    checks=[r.to_dict() for r in self.rows], samples=samples)

    def compare(self, other: Report, *, by_address: bool = False) -> Comparison[Change]:
        """Compare portable queries. Opt in to comparing raw locations after a rewire."""
        different = _first_difference(self._events, other._events)

        def index(report):
            return {(r.tick, _watch_key(r.target)): r for r in report.rows}

        def mismatch(a, b):
            if self.circuit != other.circuit:
                return "CIRCUIT"
            left, right = self._ports[a.signal], other._ports[b.signal]
            if left.signature != right.signature or len(a.bits) != len(b.bits):
                return "PORT"
            if (not by_address and a.pin is None and a.driver is None
                    and self.revision != other.revision
                    and (not left.anchors or left.anchors != right.anchors)):
                return "ADDRESS"
            if self._inputs != other._inputs or (different is not None and a.tick >= different):
                return "INPUTS"
            if self.dependencies != other.dependencies:
                return "LIBRARIES"
            if self.engine != other.engine:
                return "ENGINE"
            return None

        return _compare(index(self), index(other), mismatch, Change)


def _signal(watch):
    return f"{watch['component']}:{watch['port']}"


def _exceeded_width(watch, width, samples):
    for entry in watch.get("expected", ()):
        actual = width if width is not None else len(samples[entry["tick"]].bits(_signal(watch)))
        if entry["value"].bit_length() > actual:
            return actual
    return None


def _targets(watches):
    return tuple(MappingProxyType({k: v for k, v in w.items() if k != "expected"})
                 for w in watches)


def _rows(watches, samples, error=None):
    rows = [Check(e["tick"], w.get("component"), w.get("port", 0), e["value"],
                  samples[e["tick"]] if samples else None, error, w.get("pin"), w.get("driver"))
            for w in watches for e in w.get("expected", ())]
    return tuple(sorted(rows, key=lambda row: row.tick))


def _named_nets(pins):
    """Index whole, ordered buses by unique interface names, never by coordinates."""
    from collections import Counter
    labels = Counter(p.label for p in pins)
    names = {}
    for part in pins:
        if not part.label or labels[part.label] != 1:
            continue
        port = part[0]
        try:
            key = port.net_ids
        except SDKError as exc:
            if exc.code == "UNRESOLVED":
                continue
            raise
        names.setdefault(key, set()).add((part.label, port.direction))
    return names


_PIN_WIDTHS = {str(n): n for n in range(1, 33)}


def _pin_spec(pin, libraries):
    """A standard wiring Pin declares its interface independently of its nets."""
    if libraries.get(pin.library) == "#Wiring":
        attrs = pin.attributes
        output = attrs.get("output")
        width = _PIN_WIDTHS.get(attrs.get("width"))
        if output in ("true", "false") and width is not None:
            return output == "true", width
    # Redacted library, legacy binding, default or noncanonical value. Let the runtime decide.
    port = pin[0]
    return port.direction == "input", port.width


def _bindings(circuit, inputs, events, watches):
    drives, observe, targets = {}, {}, {}
    pins = [p for p in circuit.find("Pin") if p.origin == "builtIn"]
    owner = circuit._owner
    libraries = owner._descriptors or {}
    if len(libraries) != len(owner._view.get("libraries", ())):
        libraries = {}
    specs = {p.id: _pin_spec(p, libraries) for p in pins}
    named = None
    for pin in pins:
        output, _ = specs[pin.id]
        if not output:
            if pin.label in drives:
                return "AMBIGUOUS"
            drives[pin.label] = pin
    if drives.keys() != inputs.keys():
        return "INPUTS"
    widths = {k: specs[pin.id][1] for k, pin in drives.items()}
    if (any(v.bit_length() > widths[k] for k, v in inputs.items())
            or any(v.bit_length() > widths[k] for e in events for k, v in e.values.items())):
        return "WIDTH"
    for watch in watches:
        try:
            if "pin" in watch or "driver" in watch:
                kind = "driver" if "driver" in watch else "pin"
                pin = circuit.pin(watch[kind])
                output, width = specs[pin.id]
                if not output:
                    return "NOT_OUTPUT"
                if kind == "driver":
                    port = pin[0].source
                    part, index, width, direction = port.component, port.index, port.width, port.direction
                else:
                    # A named output binds directly to its single terminal.
                    part, index, direction = pin, 0, "input"
                watch.update(component=part.id, port=index)
            else:
                part = circuit.component(watch["component"])
                port = part[watch["port"]]
                index, width = port.index, port.width
        except SDKError as exc:
            if exc.code in ("NOT_FOUND", "AMBIGUOUS", "UNRESOLVED"):
                return exc.code
            raise
        if width is not None and _exceeded_width(watch, width, ()) is not None:
            return "WIDTH"
        name = f"{part.id}:{index}"
        if name in observe:
            return "DUPLICATE_PORT"
        observe[name] = part if "pin" in watch else port
        if "pin" in watch or "driver" in watch:
            targets[name] = _Port(width, (kind, watch[kind], direction))
        else:
            if named is None:
                named = _named_nets(pins)
            try:
                anchors = frozenset(named.get(port.net_ids, ()))
            except SDKError as exc:
                if exc.code != "UNRESOLVED":
                    raise
                anchors = frozenset()
            signature = (part.origin, part.kind, part.location, port.location, port.direction,
                         port.role, part.attributes.get("label", ""))
            targets[name] = _Port(port.width, signature, anchors)
    initial = tuple(sorted((k, v, widths[k]) for k, v in inputs.items()))
    return drives, observe, targets, initial


def _schedule(ticks, events):
    changes = iter(events)
    change = next(changes, None)
    for tick in range(ticks + 1):
        batches = []
        while change is not None and change.tick == tick:
            batches.append(change.values)
            change = next(changes, None)
        yield tick, tuple(batches)


def _step_inputs(initial, ticks, events):
    pins = initial
    for tick, batches in _schedule(ticks, events):
        before = pins
        if batches:
            now = dict(before)
            for values in batches:
                now.update(values)
            pins = MappingProxyType(now)
        yield tick, before, batches, pins


def _events_at(tick, batches):
    if isinstance(batches, Mapping):
        batches = (batches,)
    if not isinstance(batches, (list, tuple)):
        raise ValueError("Provide one input dictionary or an ordered sequence of dictionaries per step.")
    for batch in batches:
        values = _values(batch)
        yield _Action(tick, values, grouped=len(values) != 1).to_dict()


_Target = str | tuple[str, int] | tuple[str, str]


def _watch_key(watch):
    if "pin" in watch:
        return watch["pin"]
    if "driver" in watch:
        return "driver", watch["driver"]
    return watch["component"], watch["port"]


def _new_watch(target):
    if isinstance(target, str):
        return dict(pin=_text(target))
    if not isinstance(target, tuple) or len(target) != 2:
        raise ValueError("Use a pin name, ('driver', name) or a (component ID, port index) pair.")
    part, port = target
    if part == "driver" and isinstance(port, str):
        return dict(driver=_text(port))
    return dict(component=_text(part), port=_uint(port))


def _observed_name(names, target):
    key = _watch_key(_new_watch(target))
    if key not in names:
        raise SDKError(f"Target {target!r} was not observed.", code="NOT_FOUND")
    return names[key]


def _add_observations(watches, targets, ticks):
    if isinstance(targets, str):
        raise ValueError("Provide observation targets as a list.")
    seen = {_watch_key(w) for w in watches}
    for target in targets:
        watch = _new_watch(target)
        key = _watch_key(watch)
        if key not in seen:
            _check_size(ticks, len(seen) + 1)
            watches.append(watch)
            seen.add(key)


def _add_expected_row(watches, tick, row, ticks):
    for target, value in row.items():
        fields = _new_watch(target)
        key = _watch_key(fields)
        if key not in watches:
            _check_size(ticks, len(watches) + 1)
            watches[key] = fields
        watch = watches[key]
        watch.setdefault("expected", []).append(dict(tick=tick, value=_uint(value)))


def _find_watch(plan, target):
    fields = _new_watch(target)
    for watch in plan["watches"]:
        if all(watch.get(k) == v for k, v in fields.items()):
            return watch
    raise ValueError(f"This test does not observe {target!r}.")


def _update_expected(watch, changes):
    if not isinstance(changes, Mapping):
        raise ValueError("Provide expected values by step number.")
    values = {e["tick"]: e["value"] for e in watch.get("expected", [])}
    values.update((_uint(tick), value) for tick, value in changes.items())
    watch["expected"] = [dict(tick=tick, value=v) for tick, v in values.items()]


@dataclass(frozen=True, slots=True)
class Drive:
    """One indivisible input batch (1..n) or the preceding native tick (0)."""

    tick: int
    index: int
    before: Mapping[str, int]
    values: Mapping[str, int] | None
    after: Mapping[str, int]

    def rising(self, name: str) -> bool:
        """True if this batch changes the named external input from 0 to 1."""
        return (self.before[name], self.after[name]) == (0, 1)

    def falling(self, name: str) -> bool:
        """True if this batch changes the named external input from 1 to 0."""
        return (self.before[name], self.after[name]) == (1, 0)


@dataclass(frozen=True, slots=True)
class Readings:
    """One settled sample addressed by the same targets as Sequence.from_steps(). Use
    readings[target] for an unsigned value or bits(target) for raw logic levels.
    """

    sample: Sample
    _names: Mapping[_Target, str] = field(repr=False)

    def bits(self, target: _Target) -> str:
        """Return the observed bit string for a pin label, driver query or component and
        port pair.
        """
        return self.sample.bits(_observed_name(self._names, target))

    def __getitem__(self, target: _Target) -> int:
        """Read an unsigned value. Unknown or error bits raise UNKNOWN."""
        return self.sample.read(_observed_name(self._names, target))


@dataclass(frozen=True, slots=True)
class StepResult:
    """One planned step and its end sample, if reached. tick is the plan index,
    even when successive rows share the same native clock count. inputs includes
    all planned assignments through this step. sample is the original measurement.
    """

    tick: int
    inputs: Mapping[str, int]
    sample: Sample | None
    _checks: Mapping[_Target, Check] = field(repr=False)
    _names: Mapping[_Target, str | None] = field(repr=False)

    @property
    def checks(self) -> tuple[Check, ...]:
        """The original checks at this step, in report order. Empty for a Record."""
        return tuple(self._checks.values())

    def check(self, target: _Target) -> Check:
        """Look up a planned check, including an unreached one. An observed target
        without an expectation at this step raises NOT_FOUND.
        """
        key = _watch_key(_new_watch(target))
        if key not in self._checks:
            raise SDKError(f"No expected value for {target!r} at step {self.tick}.", code="NOT_FOUND")
        return self._checks[key]

    def _reading(self, target):
        name = _observed_name(self._names, target)
        if self.sample is None:
            raise SDKError(f"No signals were recorded at step {self.tick}.", code="UNAVAILABLE")
        return self.sample, name

    def bits(self, target: _Target) -> str:
        """Read raw bits, preserving x and e. Unobserved targets raise NOT_FOUND
        and a missing sample raises UNAVAILABLE.
        """
        sample, name = self._reading(target)
        return sample.bits(name)

    def read(self, target: _Target) -> int:
        """Read an unsigned integer. Same errors as bits(), plus UNKNOWN for
        unknown or erroneous bits.
        """
        sample, name = self._reading(target)
        return sample.read(name)


@dataclass(frozen=True, slots=True)
class Observation:
    """An actual action, including both sides of the settling boundary."""

    drive: Drive
    before: Readings
    after: Readings


def _batches(tick, state, batches):
    for index, values in enumerate(batches, 1):
        after = MappingProxyType({**state, **values})
        yield Drive(tick, index, state, values, after)
        state = after


def _drives(state, ticks, events, clocked):
    for tick, batches in _schedule(ticks, events):
        if tick and clocked:
            yield Drive(tick, 0, state, None, state)
        for drive in _batches(tick, state, batches):
            yield drive
            state = drive.after


@dataclass(frozen=True, slots=True)
class Step:
    """One sample position in a plan. No simulation or inferred values."""

    tick: int
    before: Mapping[str, int]
    batches: tuple[Mapping[str, int], ...]
    inputs: Mapping[str, int]
    expected: Mapping[_Target, int]

    def actions(self) -> Iterator[Drive]:
        """External drives only. A simultaneous assignment has a single before/after."""
        return _batches(self.tick, self.before, self.batches)

    def before_change(self, name: str) -> Mapping[str, int]:
        """Inputs immediately before the batch assigning name, including earlier batches."""
        state = dict(self.before)
        for batch in self.batches:
            if name in batch:
                return MappingProxyType(state)
            state.update(batch)
        raise ValueError(f"Step {self.tick} does not assign a value to {name}.")

    def rising(self, name: str) -> bool:
        """Did this input change from 0 to 1 during this step?"""
        return (self.before[name], self.inputs[name]) == (0, 1)

    def falling(self, name: str) -> bool:
        """Did this input change from 1 to 0 during this step?"""
        return (self.before[name], self.inputs[name]) == (1, 0)


_Batches = Mapping[str, int] | list[Mapping[str, int]] | tuple[Mapping[str, int], ...]
_Reference = Callable[[Iterator[Step]], Iterable[Mapping[_Target, int]]]


class Sequence:
    """Portable timing plan for one continuous experiment. Use from_rows() for
    complete input rows or from_steps() to declare batches and observations.
    run() records measurements and check() also evaluates expectations. Use Vectors
    for independent power-on cases.

    A _Target is an output pin label, ("driver", label) or (component_id, port_index).
    _Batches is one input mapping or an ordered list or tuple of mappings.
    A _Reference takes an iterator of Step objects and yields a mapping from targets
    to expected integers for each step, including zero.
    """

    def __init__(self, plan: dict) -> None:
        self._events = _validate(plan)
        self._ticks = plan["ticks"]
        self._initial = _values(plan.get("inputs", {}))
        self._json = json.dumps(plan, ensure_ascii=False, allow_nan=False, indent=2)

    @classmethod
    def from_rows(
        cls, rows: Iterable[Mapping[str, int] | tuple[Mapping[str, int], Mapping[_Target, int]]],
        *, observe: Iterable[_Target] = (),
    ) -> Sequence:
        """Build a continuous plan in one pass over 1–2049 rows. Each row is a full
        input mapping or (inputs, expected). All rows must name the same inputs.
        Expected targets are observed throughout, but checked only where specified.
        Add targets with observe. Use a pin label, ("driver", label) or (component_id, port_index).

        The first row sets power-on inputs at step zero. Each later row advances
        the native clock if present, then drives all changed inputs simultaneously.
        Repeating a row still takes one step. Pair rows with run(...).by_step()
        or check(...).by_step() in the same order. Compare [both clock orders](sequence.md)
        with `vibelogisim guide sequence`.
        """
        events, watches = [], {}
        tick = -1
        changes_count = 0
        for tick, row in enumerate(rows):
            # Even when a row adds no checks, every target uses one more sample.
            if tick:
                _check_size(tick, len(watches) or 1)
            if isinstance(row, Mapping):
                inputs, expected = row, {}
            elif isinstance(row, (tuple, list)) and len(row) == 2 and isinstance(row[1], Mapping):
                inputs, expected = row
            else:
                raise ValueError(f"At step {tick}, supply all inputs or a pair of input and expected-output dictionaries.")
            if tick == 0:
                current = initial = _initial_inputs(inputs)
            else:
                current = _values(inputs)
                if current.keys() != initial.keys():
                    raise ValueError(f"The input names at step {tick} must match those at step 0.")
                changes = {k: v for k, v in current.items() if v != previous[k]}
                if changes:
                    changes_count = _count_changes(changes_count, changes)
                    events.extend(_events_at(tick, changes))
            previous = current
            _add_expected_row(watches, tick, expected, tick)
        if tick < 0:
            raise ValueError("Provide at least one row of initial inputs.")
        targets = list(watches.values())
        _add_observations(targets, observe, tick)
        return cls(dict(ticks=tick, inputs=dict(initial), events=events, watches=targets))

    @classmethod
    def from_steps(
        cls, *, inputs: Mapping[str, int], steps: Iterable[_Batches],
        expected: Mapping[_Target, Mapping[int, int]] | None = None, observe: Iterable[_Target] = (),
        at_zero: _Batches = (),
    ) -> Sequence:
        """Build steps 1 through N from initial inputs. Each mapping drives one
        simultaneous batch. A list or tuple of mappings sends separate batches in order.
        Assign each input at most once per step. at_zero runs after power-on before
        sampling step zero.

        Targets are an output pin label, ("driver", label) for its current whole-bus
        source, or (component_id, port_index). expected maps each target to step numbers
        and values. Add extra targets with observe. End-of-step readings can miss a
        change between batches. Use run(actions=True) to inspect individual actions.
        """
        events = list(_events_at(0, at_zero))
        ticks = 0
        for ticks, batches in enumerate(steps, 1):
            if ticks > 2048:
                raise ValueError("A sequence can contain at most 2048 steps.")
            events.extend(_events_at(ticks, batches))
        if expected is None:
            expected = {}
        if not isinstance(expected, Mapping):
            raise ValueError("Provide expected values for each step by observation target.")
        watches = []
        for target, checks in expected.items():
            watch = _new_watch(target)
            _update_expected(watch, checks)
            watches.append(watch)
        _add_observations(watches, observe, ticks)
        return cls(dict(ticks=ticks, inputs=dict(_values(inputs)), events=events, watches=watches))

    @property
    def ticks(self) -> int:
        """Number of plan steps after step zero. Native tick counts advance only when the
        circuit has a clock.
        """
        return self._ticks

    @property
    def initial(self) -> Mapping[str, int]:
        """Read-only pin values at power-on, before any at_zero batches."""
        return self._initial

    def steps(self) -> Iterator[Step]:
        """Iterate the planned inputs and expectations, including step zero."""
        checks = [{} for _ in range(self.ticks + 1)]
        for watch in self.to_dict()["watches"]:
            target = _watch_key(watch)
            for e in watch.get("expected", []):
                checks[e["tick"]][target] = e["value"]
        yield from self._steps(checks)

    def _steps(self, checks):
        for tick, before, batches, pins in _step_inputs(self.initial, self.ticks, self._events):
            yield Step(tick, before, batches, pins, MappingProxyType(checks[tick] if checks is not None else {}))

    def actions(self) -> Iterator[Drive]:
        """Iterate external drives in order. No circuit, inferred ticks or expectations."""
        return _drives(self.initial, self.ticks, self._events, False)

    def with_reference(self, model: _Reference) -> Sequence:
        """Replace checks using one input-only pass. Yield a mapping per step, including 0.

        Existing observations remain. The returned plan contains only static data.
        """
        return self._reference(model, start=0)

    def _reference(self, model, start):
        plan = self.to_dict()
        watches = {_watch_key(w): w for w in plan["watches"]}
        if start == 0:
            for watch in watches.values():
                watch.pop("expected", None)
        # Run the prefix as well so a stateful reference can warm up. Only
        # new steps receive its verdicts when continuing a previous case.
        rows = iter(model(self._steps(None)))
        missing = object()
        for tick in range(self.ticks + 1):
            row = next(rows, missing)
            if row is missing:
                raise ValueError(f"The reference program did not provide expectations for step {tick}.")
            if not isinstance(row, Mapping):
                raise ValueError(f"Provide an expectation dictionary for step {tick}. Use an empty dictionary to skip it.")
            if tick < start:
                continue
            _add_expected_row(watches, tick, row, self.ticks)
        if next(rows, missing) is not missing:
            raise ValueError(f"The reference program supplied expectations beyond step {self.ticks}.")
        plan["watches"] = list(watches.values())
        return Sequence(plan)

    def with_initial(self, values: Mapping[str, int] | None = None, /, **kwargs: int) -> Sequence:
        """Return a new plan with initial inputs added or changed."""
        updates = {} if values is None else dict(_values(values))
        if updates.keys() & kwargs.keys():
            raise ValueError("The same input was specified twice.")
        plan = self.to_dict()
        plan["inputs"] = {**self.initial, **updates, **kwargs}
        return Sequence(plan)

    def prefix(self, tick: int) -> Sequence:
        """Keep all actions and checks through this sample, inclusive."""
        return self.replace_after(tick, steps=())

    def replace_after(
        self, tick: int, *, steps: Iterable[_Batches], reference: _Reference | None = None,
    ) -> Sequence:
        """Keep the entire step at tick, then replace the suffix with new steps.

        A reference sees the full new stimulus from zero. Only its suffix
        predictions are used. All old checks up to and including tick survive.
        """
        if _uint(tick) > self.ticks:
            raise ValueError("The cutoff step is outside the test sequence.")
        plan = self.to_dict()
        plan["ticks"] = tick
        if "events" in plan:
            plan["events"] = [e for e in plan["events"] if e["tick"] <= tick]
        for watch in plan["watches"]:
            if "expected" in watch:
                watch["expected"] = [e for e in watch["expected"] if e["tick"] <= tick]
        for batches in steps:
            plan["ticks"] += 1
            _check_size(plan["ticks"], len(plan["watches"]))
            plan.setdefault("events", []).extend(_events_at(plan["ticks"], batches))
        extended = Sequence(plan)
        return extended if reference is None else extended._reference(reference, start=tick + 1)

    def append(self, *batches: Mapping[str, int], expected: Mapping[_Target, int] | None = None) -> Sequence:
        """Return a new sequence with one extra step. Each argument is one drive."""
        plan = self.to_dict()
        tick = plan["ticks"] = self.ticks + 1
        plan.setdefault("events", []).extend(_events_at(tick, batches))
        if expected is not None:
            if not isinstance(expected, Mapping):
                raise ValueError("Provide expected values for this step by observation target.")
            for target, value in expected.items():
                _update_expected(_find_watch(plan, target), {tick: value})
        return Sequence(plan)

    def with_observed(self, *targets: _Target) -> Sequence:
        """Include additional signals in the next run without changing any checks."""
        plan = self.to_dict()
        _add_observations(plan["watches"], targets, self.ticks)
        return Sequence(plan)

    def with_expected(self, target: _Target, changes: Mapping[int, int]) -> Sequence:
        """Set only the specified expectations, without changing any actions."""
        plan = self.to_dict()
        _update_expected(_find_watch(plan, target), changes)
        return Sequence(plan)

    @classmethod
    def load(cls, path: str | PathLike[str]) -> Sequence:
        """Read a saved timing plan from a JSON file. No simulation starts until run() or
        check().
        """
        return cls(_load_json(path))

    def save(self, path: str | PathLike[str], *, overwrite: bool = False) -> None:
        """Export to a new file, or replace a generated file with overwrite=True."""
        _save_json(path, self.to_dict(), overwrite=overwrite)

    def to_dict(self) -> dict:
        """Return a detached copy of the timing plan, including watches and expectations."""
        return json.loads(self._json)

    def run(
        self, circuit: Circuit, *, engine: Literal["auto", "rust", "compatibility"] = "auto",
        actions: bool = False,
    ) -> Record:
        """Measure every target from power-on without grading. At each nonzero step a
        native clock, if present, advances once before the input batches. Record.trace()
        reads the final sample of each step.

        Use actions=True for Record.actions() to compare values before and after each
        tick or batch. To inspect RAM or display reception during a run, use
        Circuit.simulate() with Simulation.memory() or received().
        """
        watches = self.to_dict()["watches"]
        for watch in watches:
            watch.pop("expected", None)
        result = self._measure(circuit, engine, watches, actions)
        if isinstance(result, Report):
            raise SDKError(f"Could not start the sequence measurement ({result.error}).", code=result.error)
        return result

    def check(
        self, circuit: Circuit, *, engine: Literal["auto", "rust", "compatibility"] = "auto",
        actions: bool = False,
    ) -> Report:
        """Run once and grade end-of-step expectations. Check report.status for incomplete
        or unchecked results. Change individual expectations with report.with_expected(),
        or check another plan with report.record.check(other). Both reuse the original
        samples after the project closes. Set actions=True for intermediate readings.
        """
        watches = self.to_dict()["watches"]
        result = self._measure(circuit, engine, watches, actions)
        if isinstance(result, Report):
            return result
        return result._grade(self, watches)

    def _measure(self, circuit, engine, watches, actions) -> Record | Report:
        # Resolve the detached queries before starting so an invalid one-shot
        # check can still return an incomplete report without running anything.
        identity = _identity(circuit._owner, circuit.name)

        def incomplete(error):
            return Report(**identity, engine=None, clocked=None, ticks=self.ticks, samples=(),
                          _ports=MappingProxyType({}), _inputs=(), _events=self._events,
                          targets=_targets(watches), rows=_rows(watches, (), error),
                          error=error, record=None, _sequence=self)

        bindings = _bindings(circuit, self.initial, self._events, watches)
        if isinstance(bindings, str):
            return incomplete(bindings)
        drives, observe, ports, initial = bindings
        samples = []
        with circuit.simulate(drives=drives, observe=observe, initial=dict(self.initial), engine=engine) as run:
            # The draft can change during sampling. Attribute every result to
            # the version that supplied the bindings and actually started.
            source = run.sample.source
            if (source.revision != identity["revision"] or source.document != identity["document"]
                    or source.dependencies != identity["dependencies"] or source.circuit != identity["circuit"]):
                raise SDKError("The circuit changed between binding the ports and starting the simulation.",
                               code="STALE_REVISION")
            actual_engine, clocked = run.engine, run.clocked
            if type(clocked) is not bool:
                raise SDKError("Could not verify the circuit clock. Check the simulation service version.",
                               code="PROTOCOL")
            # Retain references to existing settled samples only on request.
            frames = [run.sample] if actions else None
            # A slot does not create a clock in an externally driven circuit.
            # Keep Sample.ticks intact so a counterexample replays at the right edge.
            for tick, batches in _schedule(self.ticks, self._events):
                if tick and clocked:
                    run.tick()
                    if frames is not None:
                        frames.append(run.sample)
                for values in batches:
                    run.set(values)
                    if frames is not None:
                        frames.append(run.sample)
                samples.append(run.sample)
        # Auto-sized probes expose their width only in the settled readings.
        # An unbound probe can report "-" instead of a bit string.
        for watch in watches:
            name = _signal(watch)
            if ports[name].width is None:
                for sample in samples:
                    bits = sample.bits(name)
                    if not bits or set(bits) - set("01xe"):
                        return incomplete("UNRESOLVED")
                if _exceeded_width(watch, None, samples) is not None:
                    return incomplete("WIDTH")
        return Record(**identity, engine=actual_engine, clocked=clocked, ticks=self.ticks,
                      samples=tuple(samples), _ports=MappingProxyType(ports), _inputs=initial,
                      _frames=tuple(frames) if frames is not None else None,
                      _events=self._events, targets=_targets(watches))
