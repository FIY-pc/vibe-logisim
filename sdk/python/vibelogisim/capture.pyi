from collections.abc import Iterable
from dataclasses import dataclass
from os import PathLike

from ._snapshot import DesktopSnapshot
from .live import AttachedProject
from .project import Draft, Project
from .simulation import Sample

@dataclass(frozen=True, slots=True, init=False, eq=False)
class Capture:
    samples: tuple[Sample, ...]
    _groups: tuple[tuple[int, ...], ...]

    def __init__(self, samples: Iterable[Sample], *, signals: Iterable[str] | None = None) -> None: ...
    def to_dict(self) -> dict[str, object]: ...
    @classmethod
    def from_dict(cls, data: dict[str, object]) -> Capture: ...
    def to_json(self) -> str: ...
    @classmethod
    def from_json(cls, text: str) -> Capture: ...
    def save(self, path: str | PathLike[str], *, overwrite: bool = False) -> None: ...
    @classmethod
    def load(cls, path: str | PathLike[str]) -> Capture: ...
    def replay(
        self,
        doc: Project | Draft | AttachedProject | DesktopSnapshot,
        *,
        limit: int,
        max_batches: int = ...,
    ) -> Capture: ...
