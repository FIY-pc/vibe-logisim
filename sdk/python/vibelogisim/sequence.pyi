from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass
from os import PathLike
from typing import Literal, TypeAlias, TypeVar, overload

from .circuit import Circuit
from .evidence import Failure
from .simulation import Sample
from .vectors import Comparison

@dataclass(frozen=True, slots=True)
class _Action:
    tick: int
    values: Mapping[str, int]
    grouped: bool
    @classmethod
    def parse(cls, item: dict[str, object]) -> _Action: ...
    def to_dict(self) -> dict[str, object]: ...

@dataclass(frozen=True, slots=True)
class Check:
    tick: int
    component: str | None
    port: int
    expected: int
    sample: Sample | None
    error: str | None = None
    pin: str | None = None
    driver: str | None = None

    @property
    def target(self) -> dict[str, str | int | None]: ...
    @property
    def signal(self) -> str: ...
    @property
    def bits(self) -> str | None: ...
    @property
    def value(self) -> int | None: ...
    @property
    def status(self) -> Literal["passed", "failed", "unreached"]: ...
    def failure(self) -> Failure: ...
    def to_dict(self) -> dict[str, object]: ...

@dataclass(frozen=True, slots=True)
class Change:
    before: Check | None
    after: Check | None
    reason: str | None = None

    def to_dict(self) -> dict[str, object]: ...

@dataclass(frozen=True, slots=True)
class _Port:
    width: int | None
    signature: tuple[object, ...]
    anchors: frozenset[object] = ...

@dataclass(frozen=True, slots=True)
class _Trace:
    document: str
    revision: str
    dependencies: str
    circuit: str
    engine: str | None
    clocked: bool | None
    ticks: int
    samples: tuple[Sample, ...]
    _ports: Mapping[str, _Port]
    _inputs: tuple[tuple[str, int, int | None], ...]
    _events: tuple[_Action, ...]
    origin: str
    dirty: bool
    targets: tuple[Mapping[str, int | str], ...]

    @overload
    def trace(self, target: _Target, *, bits: Literal[False] = False) -> tuple[int | None, ...]: ...
    @overload
    def trace(self, target: _Target, *, bits: Literal[True]) -> tuple[str, ...]: ...
    @overload
    def trace(self, target: _Target, *, bits: bool = False) -> tuple[str, ...] | tuple[int | None, ...]: ...

@dataclass(frozen=True)
class Record(_Trace):
    _frames: tuple[Sample, ...] | None = ...

    def by_step(self) -> tuple[StepResult, ...]: ...
    def actions(self) -> Iterator[Observation]: ...
    @property
    def completed(self) -> bool: ...
    @property
    def sequence(self) -> Sequence: ...
    def check(self, case: Sequence) -> Report: ...

@dataclass(frozen=True)
class Report(_Trace):
    rows: tuple[Check, ...]
    error: str | None
    record: Record | None
    _sequence: Sequence

    def by_step(self) -> tuple[StepResult, ...]: ...
    @property
    def sequence(self) -> Sequence: ...
    def with_expected(self, target: _Target, changes: Mapping[int, int]) -> Report: ...
    @property
    def total(self) -> int: ...
    @property
    def passed(self) -> int: ...
    @property
    def failed(self) -> tuple[Check, ...]: ...
    @property
    def unavailable(self) -> tuple[Check, ...]: ...
    @property
    def completed(self) -> bool: ...
    @property
    def status(self) -> Literal["incomplete", "unchecked", "failed", "passed"]: ...
    def to_dict(self) -> dict[str, object]: ...
    def compare(self, other: Report, *, by_address: bool = False) -> Comparison[Change]: ...

_Target: TypeAlias = str | tuple[str, int] | tuple[Literal["driver"], str]
_Value = TypeVar("_Value")
_ByTarget: TypeAlias = (
    Mapping[_Target, _Value]
    | Mapping[str, _Value]
    | Mapping[tuple[str, int], _Value]
    | Mapping[tuple[Literal["driver"], str], _Value]
)
_Expected: TypeAlias = _ByTarget[int]

@dataclass(frozen=True, slots=True)
class Drive:
    tick: int
    index: int
    before: Mapping[str, int]
    values: Mapping[str, int] | None
    after: Mapping[str, int]

    def rising(self, name: str) -> bool: ...
    def falling(self, name: str) -> bool: ...

@dataclass(frozen=True, slots=True)
class Readings:
    sample: Sample
    _names: Mapping[_Target, str]

    def bits(self, target: _Target) -> str: ...
    def __getitem__(self, target: _Target) -> int: ...

@dataclass(frozen=True, slots=True)
class StepResult:
    tick: int
    inputs: Mapping[str, int]
    sample: Sample | None
    _checks: Mapping[_Target, Check]
    _names: Mapping[_Target, str | None]

    @property
    def checks(self) -> tuple[Check, ...]: ...
    def check(self, target: _Target) -> Check: ...
    def bits(self, target: _Target) -> str: ...
    def read(self, target: _Target) -> int: ...

@dataclass(frozen=True, slots=True)
class Observation:
    drive: Drive
    before: Readings
    after: Readings

@dataclass(frozen=True, slots=True)
class Step:
    tick: int
    before: Mapping[str, int]
    batches: tuple[Mapping[str, int], ...]
    inputs: Mapping[str, int]
    expected: Mapping[_Target, int]

    def actions(self) -> Iterator[Drive]: ...
    def before_change(self, name: str) -> Mapping[str, int]: ...
    def rising(self, name: str) -> bool: ...
    def falling(self, name: str) -> bool: ...

_Batches: TypeAlias = (
    Mapping[str, int] | list[Mapping[str, int]] | list[dict[str, int]] | tuple[Mapping[str, int], ...]
)

_Reference: TypeAlias = Callable[[Iterator[Step]], Iterable[_Expected]]

class Sequence:
    def __init__(self, plan: dict[str, object]) -> None: ...
    @classmethod
    def from_rows(
        cls,
        rows: Iterable[Mapping[str, int] | tuple[Mapping[str, int], _Expected]],
        *,
        observe: Iterable[_Target] = (),
    ) -> Sequence: ...
    @classmethod
    def from_steps(
        cls,
        *,
        inputs: Mapping[str, int],
        steps: Iterable[_Batches],
        expected: _ByTarget[Mapping[int, int]] | None = None,
        observe: Iterable[_Target] = (),
        at_zero: _Batches = (),
    ) -> Sequence: ...
    @property
    def ticks(self) -> int: ...
    @property
    def initial(self) -> Mapping[str, int]: ...
    def steps(self) -> Iterator[Step]: ...
    def actions(self) -> Iterator[Drive]: ...
    def with_reference(self, model: _Reference) -> Sequence: ...
    def with_initial(self, values: Mapping[str, int] | None = None, /, **kwargs: int) -> Sequence: ...
    def prefix(self, tick: int) -> Sequence: ...
    def replace_after(
        self, tick: int, *, steps: Iterable[_Batches], reference: _Reference | None = None
    ) -> Sequence: ...
    def append(self, *batches: Mapping[str, int], expected: _Expected | None = None) -> Sequence: ...
    def with_observed(self, *targets: _Target) -> Sequence: ...
    def with_expected(self, target: _Target, changes: Mapping[int, int]) -> Sequence: ...
    @classmethod
    def load(cls, path: str | PathLike[str]) -> Sequence: ...
    def save(self, path: str | PathLike[str], *, overwrite: bool = False) -> None: ...
    def to_dict(self) -> dict[str, object]: ...
    def run(
        self,
        circuit: Circuit,
        *,
        engine: Literal["auto", "rust", "compatibility"] = "auto",
        actions: bool = False,
    ) -> Record: ...
    def check(
        self,
        circuit: Circuit,
        *,
        engine: Literal["auto", "rust", "compatibility"] = "auto",
        actions: bool = False,
    ) -> Report: ...
