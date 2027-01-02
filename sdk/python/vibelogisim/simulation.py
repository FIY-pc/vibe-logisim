"""Simulation reads use one settled sample. No implicit wall clock."""
from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from os import PathLike
import re
from threading import current_thread
from types import MappingProxyType
from typing import TYPE_CHECKING, Literal

from .circuit import Bit, Circuit, Component, Port
from .errors import SDKError, WaitTimeout
from .evidence import _DEFAULT_BATCH_LIMIT, Failure, Source, _text
from .peripherals import Display

if TYPE_CHECKING:
    from ._snapshot import DesktopSnapshot
    from .live import AttachedProject
    from .project import Draft, Project


@dataclass(frozen=True)
class Sample:
    """One settled set of observed signals. ticks counts native ticks, so several set()
    calls can produce different samples at the same tick. Read device state directly
    with Simulation.memory() or Simulation.received() before advancing the run.
    Keep selected samples together with Capture([first, second]) for offline use and replay.
    """
    ticks: int
    signals: Mapping[str, str]
    source: Source | None = field(default=None, compare=False, repr=False)

    def _origin(self):
        if self.source is None:
            raise SDKError("This sample has no associated run.", code="REFERENCE")
        return self.source

    def port(self, doc: Project | Draft | AttachedProject | DesktopSnapshot, name: str) -> Port:
        """Resolve this alias to its original port in the matching document, revision and
        dependencies.
        """
        return self._origin().port(doc, name)

    def fork(
        self, doc: Project | Draft | AttachedProject | DesktopSnapshot, *, limit: int,
        max_batches: int = _DEFAULT_BATCH_LIMIT,
    ) -> Simulation:
        """Replay up to limit ticks and max_batches input batches on the same version.
        Return an open run after checking every observed bit. A responder's private
        state cannot be restored.
        """
        origin = self._origin()
        if origin.responders:
            raise SDKError(
                "The recording does not include the response handler's internal state. "
                "Rerun the original experiment.",
                code="EXTERNAL_STATE")
        return origin._replay(doc, self.ticks, self.signals, limit, max_batches)

    def failure(self, name: str, expected: int) -> Failure:
        """Capture a mismatch and its ordered input batches for Failure.replay(). A
        matching or out-of-range expectation raises ValueError.
        """
        bits = self.bits(name)
        origin = self._origin()
        source = replace(origin, observe=MappingProxyType({name: origin.observe[name]}))
        return Failure(source, self.ticks, name, bits, expected)

    def bit(self, name: str, index: int) -> BitReading:
        """Read one physical bit, counting from zero at the least significant end.
        Use .value for the observed character and .resolve(doc) to trace its wiring.
        """
        return BitReading(self, name, index)

    def select_bits(self, name: str, indices: Iterable[int] | None = None) -> tuple[BitReading, ...]:
        """Return readings in the requested order, preserving repetitions. Omit indices
        for all bits, least significant first. Slicing and concatenating these tuples
        keep each reading's original sample and bit number. Compare their .value fields.
        """
        word = self.bits(_text(name))
        if indices is None:
            indices = range(len(word))
        return tuple(self.bit(name, i) for i in indices)

    def bits(self, name: str) -> str:
        """Return the raw signal string, preserving unknown (x) and error (e) bits. Missing
        observations raise NOT_FOUND. Use select_bits() to retain positions when reordering.
        """
        if name not in self.signals:
            raise SDKError(f"Signal {name} was not observed.", code="NOT_FOUND")
        return self.signals[name]

    def read(self, name: str) -> int:
        """Decode one observed port as an unsigned integer. Use bits() for UNKNOWN values.
        For stored values, call Simulation.memory() or Simulation.received() on the
        run before the next action. A sample retains only observed signals.
        """
        bits = self.bits(name)
        if not bits or set(bits) - {"0", "1"}:
            raise SDKError(f"At T{self.ticks}, {name} = {bits} contains unknown or error bits.", code="UNKNOWN")
        return int(bits, 2)


@dataclass(frozen=True, slots=True, eq=False)
class BitReading:
    """One bit of a settled sample, obtained with Sample.bit() or Sample.select_bits().
    Its index always belongs to the original signal. For exchange keep the sample in a
    Capture and the signal name and bit index in your own selection.
    """
    sample: Sample = field(repr=False)
    signal: str
    index: int
    value: Literal["0", "1", "x", "e"] = field(init=False)

    def __post_init__(self):
        word = self.sample.bits(_text(self.signal))
        if type(self.index) is not int:
            raise TypeError("The bit index must be an integer.")
        if not 0 <= self.index < len(word):
            raise IndexError(self.index)
        value = word[-1 - self.index]
        if value not in "01xe":
            raise SDKError("Unrecognized signal bit reading.", code="PROTOCOL")
        object.__setattr__(self, "value", value)

    def resolve(self, doc: Project | Draft | AttachedProject | DesktopSnapshot) -> Bit:
        """Find this bit on the original port in the matching document, revision and
        dependencies. Follow .contacts through passive connections such as splitters.
        """
        return self.sample.port(doc, self.signal)[self.index]


@dataclass(frozen=True)
class Transition:
    """One action and its optional responses. before precedes the action and after follows
    its propagation. Responders see both. Watchers also see settled after all replies.
    inputs holds the initiating set() batch, or None for a tick or reset.
    """
    before: Sample
    after: Sample
    matches: tuple[str, ...] = ()
    settled: Sample | None = None
    inputs: Mapping[str, int] | None = None

    @property
    def restarted(self) -> bool:
        """True when reset() started a new epoch. A restart never counts as an edge."""
        return (self.before.source is not None and self.after.source is not None
                and self.before.source.epoch != self.after.source.epoch)

    def _before_edge(self, name, pair):
        # An action and its reply can each produce an edge. Use the adjacent
        # samples so that a reply-driven clock sees the action's new inputs.
        a, b = self.before.bits(name), self.after.bits(name)
        if len(a) != 1 or len(b) != 1:
            raise ValueError("Edge detection requires a one-bit signal.")
        if not self.restarted:
            if (a, b) == pair:
                return self.before
            if self.settled is not None and (b, self.settled.bits(name)) == pair:
                return self.after
        return None

    def rising(self, name: str) -> bool:
        """Detect a one-bit 0 to 1 edge during the action or the response."""
        return self._before_edge(name, ("0", "1")) is not None

    def falling(self, name: str) -> bool:
        """Detect a one-bit 1 to 0 edge during the action or the response."""
        return self._before_edge(name, ("1", "0")) is not None

    def accepted(self, clock: str, *signals: str) -> bool:
        """Test whether every one-bit qualifier was high immediately before a rising clock
        edge. This checks a protocol condition. Verify storage separately with
        Simulation.memory() or Simulation.received().
        """
        if not signals or any(len(self.before.bits(s)) != 1 for s in signals):
            raise ValueError("Select one or more one-bit enable signals.")
        start = self._before_edge(clock, ("0", "1"))
        return start is not None and all(start.bits(s) == "1" for s in signals)


def _unsigned(value):
    if not isinstance(value, int) or not 0 <= value <= 0xFFFFFFFF:
        raise ValueError("Expected an unsigned 32-bit integer.")
    return int(value)


class Simulation:
    """An isolated run from Project.simulate() or Circuit.simulate(). Use a with block on
    the creating thread. set() and tick() advance the experiment explicitly. They leave
    the drawing and any running desktop simulation untouched. engine reports the
    selected runtime. clocked indicates whether a native clock can advance.

    read() and bits() report observed ports. To inspect a device at the current stable
    instant, call memory(), vram(), received(), registers() or matrix() before the next action.
    Select nested devices through Component.inside from the run root. Unsupported
    devices or layouts raise UNSUPPORTED_DEVICE.
    """

    engine: str
    clocked: bool | None
    revision: str

    def __init__(self, pipe, frame, source):
        self._pipe = pipe
        self._source = source
        self._initial = source.initial
        self._owner = current_thread()
        self._id = frame["run"]
        self._responders = []
        self._reserved = set()
        self._observers = []
        self._dispatching = False
        self._incomplete = False
        self.engine = frame["engine"]
        self.clocked = frame.get("clocked")
        self.revision = frame["revision"]
        self._update(frame)

    def __enter__(self) -> Simulation:
        return self

    def __exit__(self, exc_type, *_):
        try:
            self.close()
        except (SDKError, OSError):
            if exc_type is None:
                raise

    def _check_owner(self):
        if current_thread() is not self._owner:
            raise SDKError(
                "Advance the clock on the thread that started the experiment. Samples can be shared across threads.",
                code="RUN_OWNER")
        if self._dispatching:
            raise SDKError("A callback cannot control the experiment that invoked it.", code="RUN_OWNER")

    def _check_open(self):
        self._check_owner()
        if self._id is None:
            raise SDKError("The simulation is closed.", code="CLOSED")
        if self._incomplete:
            raise SDKError("The response did not finish. Restart the experiment.", code="RESPONSE_FAILED")

    def close(self) -> None:
        """Release this run. Previously captured samples remain readable."""
        self._check_owner()
        run, self._id = self._id, None
        if run is not None and not self._pipe.closed:
            self._pipe.request("stop", run=run)

    def _update(self, frame):
        self._sample = Sample(frame["ticks"], MappingProxyType(frame["signals"]), self._source)
        return self._sample

    def _command(self, op, **args):
        self._check_open()
        # After a failed propagation never let an old sample masquerade as current.
        self._sample = None
        frame = self._pipe.request(op, run=self._id, **args)
        if op == "set":
            self._source = self._source._after_set(frame["ticks"], args["values"])
        elif op == "reset":
            self._source = self._source._reset(args.get("initial", self._initial))
        sample = self._update(frame)
        if frame.get("timeout"):
            raise WaitTimeout(f"Timed out waiting for {args['signal']} at T{sample.ticks}.")
        return sample

    @property
    def sample(self) -> Sample:
        """Latest settled observations, including any response batch. Keep this value for
        later comparison.
        """
        if self._sample is None or self._incomplete:
            return self._command("read")
        return self._sample

    @property
    def ticks(self) -> int:
        """Native clock ticks since power-on or reset. Input changes consume zero ticks."""
        return self.sample.ticks

    def bits(self, name: str) -> str:
        """Read the current observed port as raw bits, retaining x and e. Use read() for an
        unsigned value.
        """
        return self.sample.bits(name)

    def read(self, name: str) -> int:
        """Read a bound port as an unsigned integer without advancing. Use bits() if the
        signal has unknown or error bits (UNKNOWN).

        A display input can change while the previous frame is held. Use
        received(display) for the last accepted panel inputs, vram(display) for
        stored screen words, memory(component) for RAM or ROM words, registers(component)
        for a register bank and matrix(component) for LED rows.
        """
        return self.sample.read(name)

    def render(
        self, path: str | PathLike[str], *, circuit: Circuit | None = None, scale: int = 2,
    ) -> dict:
        """Draw the current Rust state to a new PNG or SVG without consuming a tick.

        The root is drawn by default. Pass circuit=instance.inside to show one
        running occurrence. Wire colors, pin readings and VRAM all come from the
        same settled frame. The result includes the revision and tick count.
        """
        from ._render import frame
        return frame(self, path, circuit, scale)

    def _device(self, component, kind, **options):
        self._check_open()
        component._check()
        circuit = component.circuit
        self._source._check(circuit._owner)
        if circuit._root != self._source.circuit:
            raise SDKError("Follow the instance path from the simulation root to select a device.", code="REFERENCE")
        target = dict(component=component.id, path=circuit._path, kind=kind, **options)
        frame = self._pipe.request("device", run=self._id, target=target)
        if (frame["run"] != self._id or frame["engine"] != self.engine
                or frame["revision"] != self.revision or frame["ticks"] != self.ticks):
            raise SDKError("The device reading does not match the current simulation.", code="PROTOCOL")
        if not frame["supported"]:
            raise SDKError(f"The {self.engine} engine cannot read {kind} from this component.",
                           code="UNSUPPORTED_DEVICE")
        return frame["values"]

    def memory(self, component: Component, offset: int = 0, count: int = 1) -> tuple[int, ...]:
        """Read 1 to 128 unsigned RAM or ROM words starting at the zero-based word offset.
        An out-of-range span fails as a whole. Component.words reads the design's ROM
        image.
        """
        return tuple(self._device(component, "memory", offset=_unsigned(offset), count=_unsigned(count)))

    def vram(self, display: Display) -> tuple[int, ...]:
        """Read all unsigned pixel or character words from this instance without
        advancing time. Address zero is the top left. For cell (x, y) read
        sim.vram(display)[y * display.vram["width"] + x]. The initial image and
        cleared cells contain zero. Use display.signals to observe the bus.
        """
        spec = display.vram
        if spec is None:
            raise SDKError("Use received() to read the inputs of a standard panel.", code="UNSUPPORTED_DEVICE")
        raw = self._device(display, "vram")
        digits = (spec["bits"] + 3) // 4
        pattern = "[01]+" if spec["bits"] == 1 else "[0-9a-f]+"
        if (not isinstance(raw, str) or len(raw) != spec["width"] * spec["height"] * digits
                or not re.fullmatch(pattern, raw)):
            raise SDKError("The VRAM data does not match the display format.", code="PROTOCOL")
        return tuple(int(raw[i:i+digits], 16) for i in range(0, len(raw), digits))

    def received(self, display: Display) -> dict[str, str | None] | None:
        """Read the last input bits accepted by this display, keyed by input name. None
        means no frame. A None entry means an unconnected input. A zero bit string is a
        received value.

        With an onChange update, observe=display.signals and read() can show new wire
        values while this result holds the previous frame. This method does not render
        pixels. For a pixel or character screen use vram(display).
        """
        drawing = display.drawing
        if "vram" in drawing:
            raise SDKError("Use vram() to read the stored contents of a VRAM display.", code="UNSUPPORTED_DEVICE")
        names = [pin["name"] for pin in drawing["inputs"]]
        data = self._device(display, "display")
        return None if data is None else dict(zip(names, data, strict=True))

    def registers(self, component: Component) -> tuple[str, ...]:
        """Read the bit string at each register index in a bank recognized by the Rust
        engine. Preserve unknown and error bits.
        """
        return tuple(self._device(component, "registers"))

    def matrix(self, component: Component) -> tuple[str, ...]:
        """Read a nonpersistent column-input LED matrix as rows from top to bottom,
        leftmost bit first.
        """
        return tuple(self._device(component, "matrix"))

    def watch(self, callback: Callable[[Transition], object]) -> None:
        """Call the observer once per action after all replies settle, including each tick,
        set() and reset(). Inspect Transition.settled inside the callback. Callbacks
        cannot advance this run.
        """
        self._check_open()
        if not callable(callback):
            raise TypeError("Provide an observation callback.")
        self._observers.append(callback)

    def respond(
        self, callback: Callable[[Transition], Mapping[str, int]], *, drives: str | Iterable[str],
    ) -> None:
        """Reserve drive aliases for a synchronous model. Each responder sees the same
        Transition.after and returns updates or {} to hold. Replies propagate together
        once before watch() runs.

        Reserved inputs reject competing writes. If a response fails, start a new run
        because a model may have already changed its own state.
        """
        self._check_open()
        if not callable(callback):
            raise TypeError("Provide a response callback.")
        names = frozenset([drives] if isinstance(drives, str) else drives)
        if not names or not names <= self._source.drives.keys():
            raise SDKError("Bind the response handler to existing inputs.", code="REFERENCE")
        self._check_free(names)
        self._reserved.update(names)
        self._responders.append((names, callback))
        self._source = replace(self._source, responders=tuple(sorted(self._reserved)))
        if self._sample is not None:
            self._sample = replace(self._sample, source=self._source)

    def _check_free(self, names):
        if clash := self._reserved.intersection(names):
            raise SDKError(f"A response handler already drives inputs {sorted(clash)}.", code="DRIVE_CONFLICT")

    @contextmanager
    def _callback(self):
        self._dispatching = True
        try:
            yield
        finally:
            self._dispatching = False

    def _responses(self, event):
        # Everyone reads the same event. No calling into this run until all writers return.
        values = {}
        with self._callback():
            for names, callback in self._responders:
                updates = callback(event)
                if not isinstance(updates, Mapping):
                    raise TypeError("Return a mapping from input names to values. Return {} to keep the current values.")
                if not updates.keys() <= names:
                    raise SDKError("The response handler wrote to an input outside its bindings.",
                                   code="DRIVE_CONFLICT")
                values.update({k: _unsigned(v) for k, v in updates.items()})
        return values

    def _action(self, op, *, conditions=None, **args):
        self._check_open()
        if op == "set":
            self._check_free(args["values"])
        before = self.sample
        after = self._command(op, **args)
        inputs = MappingProxyType(args["values"]) if op == "set" else None
        event = Transition(before, after, inputs=inputs)
        if self._responders:
            try:
                if values := self._responses(event):
                    self._command("set", values=values)
            except BaseException:
                # An external model may already have advanced. Never retry its effects.
                self._incomplete = True
                raise
        event = replace(event, settled=self.sample)
        with self._callback():
            if conditions:
                hits = tuple(name for name, test in conditions.items() if test(event))
                event = replace(event, matches=hits)
            for observe in self._observers:
                observe(event)
        return event

    @staticmethod
    def _inputs(values, kwargs):
        updates = {} if values is None else dict(values)
        if any(not isinstance(key, str) for key in updates):
            raise TypeError("Input names must be strings.")
        if updates.keys() & kwargs.keys():
            raise ValueError("The same input was specified twice.")
        updates.update(kwargs)
        return {k: _unsigned(v) for k, v in updates.items()}

    def set(self, values: Mapping[str, int] | None = None, /, **kwargs: int) -> Sample:
        """Drive one simultaneous batch by alias using a positional mapping or keywords.
        Values must fit their widths. Returns the settled sample after any replies,
        without advancing native ticks. A driven clock pin can still produce an edge.
        """
        updates = self._inputs(values, kwargs)
        if self._responders or self._observers:
            return self._action("set", values=updates).settled
        return self._command("set", values=updates)

    def _budget(self, count):
        if _unsigned(count) > getattr(self._pipe, "max_ticks", 0xFFFFFFFF):
            raise SDKError("The requested tick count exceeds the limit for one advance.", code="LIMIT")
        return count

    def tick(self, count: int = 1) -> Sample:
        """Advance by count native ticks and return the final settled sample. One tick need
        not be a full clock cycle. Use next_edge() to stop on a particular edge.
        See [setting inputs before a tick](sequence.md#set-inputs-before-ticking) or `vibelogisim guide clock`.
        """
        if self._responders or self._observers:
            self._check_open()
            for _ in range(self._budget(count)):
                self._action("tick", count=1)
            return self.sample
        return self._command("tick", count=_unsigned(count))

    def _advance_to(self, ticks):
        # A desktop call may have a smaller per-request budget than the experiment.
        step = getattr(self._pipe, "max_ticks", 0xFFFFFFFF)
        while self.ticks < ticks:
            stop = min(self.ticks + step, ticks)
            if self.tick(stop - self.ticks).ticks != stop:
                raise SDKError("Replay did not stop at the specified tick.", code="REPLAY_MISMATCH")

    def until(self, signal: str, value: int, *, limit: int) -> Sample:
        """Test the observed signal now and after each settled tick through limit.
        WaitTimeout leaves the run at the deadline.
        """
        if self._responders or self._observers:
            return self._wait(signal, limit, _unsigned(value))
        return self._command("until", signal=signal, value=_unsigned(value), limit=_unsigned(limit))

    def until_change(self, signal: str, *, limit: int) -> Sample:
        """Wait up to limit ticks for a change in raw bits. WaitTimeout leaves the last
        sample available.
        """
        if self._responders or self._observers:
            return self._wait(signal, limit)
        return self._command("until", signal=signal, limit=_unsigned(limit))

    def _wait(self, signal, limit, value=None):
        self._check_open()
        budget = self._budget(limit)
        initial = self.bits(signal)
        target = None
        if value is not None:
            if value.bit_length() > len(initial):
                raise ValueError("The target value does not fit the signal width.")
            target = format(value, f"0{len(initial)}b")
            if initial == target:
                return self.sample
        for _ in range(budget):
            sample = self._action("tick", count=1).settled
            bits = sample.bits(signal)
            if bits == target or (target is None and bits != initial):
                return sample
        raise WaitTimeout(f"Timed out waiting for {signal} at T{self.ticks}.")

    def next_event(
        self, *, limit: int, steps: Iterable[Mapping[str, int] | None] | None = None,
        **conditions: Callable[[Transition], bool],
    ) -> Transition:
        """Stop on the first action satisfying any named condition. matches holds all
        matching names. limit counts actions. By default each is a tick. In steps, None
        ticks and a mapping drives one batch. Exhaustion raises NO_STIMULUS, a missed
        deadline raises WaitTimeout.
        """
        if not conditions or not all(callable(test) for test in conditions.values()):
            raise ValueError("Provide at least one event condition.")
        return self._next(conditions, limit, steps)

    def _next(self, conditions, limit, steps=None):
        self._check_open()
        budget = self._budget(limit)
        with self._callback():
            actions = iter(steps) if steps is not None else None
        for _ in range(budget):
            action = None
            if actions is not None:
                with self._callback():
                    try:
                        action = next(actions)
                    except StopIteration:
                        raise SDKError("The input sequence has ended.", code="NO_STIMULUS") from None
            if action is None:
                event = self._action("tick", conditions=conditions, count=1)
            elif isinstance(action, Mapping):
                event = self._action("set", conditions=conditions, values=self._inputs(action, {}))
            else:
                raise TypeError("Each step must be a set of inputs or None.")
            if event.matches:
                return event
        raise WaitTimeout(f"Timed out waiting for an event at T{self.ticks}.")

    def next_edge(self, *signals: str, edge: Literal["rising", "falling"] = "rising", limit: int) -> Transition:
        """Advance up to limit ticks to the first matching one-bit edge. matches lists
        every matching signal in that action. Use next_event() for external input
        batches.
        """
        if not signals or len(set(signals)) != len(signals):
            raise ValueError("Select one or more distinct signals.")
        if edge not in ("rising", "falling"):
            raise ValueError("Set edge to rising or falling.")
        for signal in signals:
            if len(self.bits(signal)) != 1:
                raise ValueError("Edge detection requires a one-bit signal.")
        check = Transition.rising if edge == "rising" else Transition.falling
        return self._next({s: lambda e, s=s: check(e, s) for s in signals}, limit)

    def reset(self, *, initial: Mapping[str, int] | None = None) -> Sample:
        """Restart the whole run at tick zero. Omit initial to reuse startup values or
        supply a replacement for this restart only. Omitted pins in a replacement take
        default values. Responders see Transition.restarted.
        """
        options = {}
        if initial is not None:
            values = self._inputs(initial, {})
            if not values.keys() <= self._source.drives.keys():
                raise SDKError("Set initial values only for bound input pins.", code="REFERENCE")
            self._check_free(values)
            options["initial"] = values
        if self._responders or self._observers:
            return self._action("reset", **options).settled
        return self._command("reset", **options)
