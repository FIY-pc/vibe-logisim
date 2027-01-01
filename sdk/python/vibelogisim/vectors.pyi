from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from os import PathLike
from typing import Generic, Literal, TypeVar

from .circuit import Circuit
from .simulation import Sample

@dataclass(frozen=True, slots=True)
class Row:
    inputs: Mapping[str, int]
    expected: Mapping[str, int]
    sample: Sample | None
    error: str | None = None

    @property
    def actual(self) -> Mapping[str, str]: ...
    @property
    def failed_outputs(self) -> tuple[str, ...]: ...
    @property
    def status(self) -> Literal["passed", "failed", "unavailable"]: ...
    def to_dict(self) -> dict[str, object]: ...

@dataclass(frozen=True, slots=True)
class Change:
    before: Row | None
    after: Row | None
    reason: str | None = None

    @property
    def inputs(self) -> Mapping[str, int]: ...
    @property
    def fixed_outputs(self) -> tuple[str, ...]: ...
    @property
    def regressed_outputs(self) -> tuple[str, ...]: ...
    def to_dict(self) -> dict[str, object]: ...

_Item = TypeVar("_Item")

@dataclass(frozen=True, slots=True)
class Comparison(Generic[_Item]):
    fixed: tuple[_Item, ...]
    regressed: tuple[_Item, ...]
    kept: tuple[_Item, ...]
    still_failed: tuple[_Item, ...]
    incomparable: tuple[_Item, ...]

    def to_dict(self) -> dict[str, list[dict[str, object]]]: ...

@dataclass(frozen=True, slots=True)
class Report:
    document: str
    revision: str
    dependencies: str
    circuit: str
    engine: str | None
    widths: Mapping[str, int]
    rows: tuple[Row, ...]
    origin: str
    dirty: bool
    targets: Mapping[str, tuple[str, int]]

    @property
    def completed(self) -> bool: ...
    @property
    def total(self) -> int: ...
    @property
    def passed(self) -> int: ...
    @property
    def failed(self) -> tuple[Row, ...]: ...
    @property
    def unavailable(self) -> tuple[Row, ...]: ...
    def assert_passed(self) -> None: ...
    def to_dict(self) -> dict[str, object]: ...
    def compare(self, other: Report) -> Comparison[Change]: ...

class Vectors:
    def __init__(self, rows: Iterable[Mapping[str, Mapping[str, int]]]) -> None: ...
    @classmethod
    def load(cls, path: str | PathLike[str]) -> Vectors: ...
    def save(self, path: str | PathLike[str], *, overwrite: bool = False) -> None: ...
    def to_list(self) -> list[dict[str, dict[str, int]]]: ...
    def check(
        self, circuit: Circuit, *, engine: Literal["auto", "rust", "compatibility"] = "auto"
    ) -> Report: ...
