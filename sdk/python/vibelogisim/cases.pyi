from dataclasses import dataclass
from os import PathLike
from typing import Literal

from ._snapshot import DesktopSnapshot
from .live import AttachedProject
from .project import Draft, Project
from .sequence import Report as TimingReport
from .sequence import Sequence
from .vectors import Report as VectorReport
from .vectors import Vectors

@dataclass(frozen=True)
class CircuitTest:
    circuit: str
    cases: Vectors | Sequence

    def __post_init__(self) -> None: ...
    @classmethod
    def load(cls, path: str | PathLike[str]) -> CircuitTest: ...
    @classmethod
    def from_failure(cls, report: VectorReport | TimingReport) -> CircuitTest: ...
    def to_dict(self) -> dict[str, object]: ...
    def save(self, path: str | PathLike[str], *, overwrite: bool = False) -> None: ...
    def check(
        self,
        document: Project | Draft | AttachedProject | DesktopSnapshot,
        *,
        engine: Literal["auto", "rust", "compatibility"] = "auto",
    ) -> VectorReport | TimingReport: ...
