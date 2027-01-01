from collections.abc import Mapping
from dataclasses import dataclass

from ._snapshot import DesktopSnapshot
from .circuit import Port
from .live import AttachedProject
from .project import Draft, Project
from .simulation import Sample

@dataclass(frozen=True, slots=True)
class Probe:
    path: tuple[str, ...]
    component: str
    port: int

@dataclass(frozen=True, slots=True)
class _Batch:
    ticks: int
    values: Mapping[str, int]
    previous: _Batch | None

@dataclass(frozen=True, slots=True)
class Source:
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
    _last: _Batch | None = ...
    responders: tuple[str, ...] = ()
    initial: Mapping[str, int] = ...
    @property
    def batches(self) -> tuple[tuple[int, Mapping[str, int]], ...]: ...
    def port(self, doc: Project | Draft | AttachedProject | DesktopSnapshot, name: str) -> Port: ...

@dataclass(frozen=True, slots=True)
class Failure:
    source: Source
    ticks: int
    signal: str
    actual: str
    expected: int
    def __post_init__(self) -> None: ...
    def port(self, doc: Project | Draft | AttachedProject | DesktopSnapshot) -> Port: ...
    def replay(
        self,
        doc: Project | Draft | AttachedProject | DesktopSnapshot,
        *,
        limit: int,
        max_batches: int = ...,
    ) -> Sample: ...
    def to_json(self) -> str: ...
    @classmethod
    def from_json(cls, text: str) -> Failure: ...
