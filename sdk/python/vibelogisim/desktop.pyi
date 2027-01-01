import os
import subprocess
from collections.abc import Mapping
from collections.abc import Sequence as Items
from dataclasses import dataclass
from typing import Literal, TypedDict

from ._snapshot import DesktopCandidate, DesktopSnapshot
from .circuit import Component, Port, _Location
from .live import _Frame, _Selection, _Unavailable
from .sequence import Sequence
from .vectors import Vectors

class _Pending(TypedDict):
    id: str
    state: Literal["pending"]
    circuit: str

class _View(_Selection):
    selectionCount: int

class _Component(TypedDict):
    kind: Literal["component"]
    id: str
    part: str
    origin: str
    subcircuit: bool
    location: _Location
    attributes: dict[str, str]

_Wire = TypedDict("_Wire", {"kind": Literal["wire"], "id": str, "from": _Location, "to": _Location})

class _Connections(TypedDict):
    snapshot: str
    circuit: str
    ids: list[str]
    pageWidthConflicts: list[object]
    pageWidthConflictCount: int
    offset: int
    total: int
    next: int | None
    items: list[dict[str, object]]

class Desktop:
    @classmethod
    def connect(
        cls, executable: str | os.PathLike[str], invitation: str, *, approval_timeout: float = 300
    ) -> Desktop: ...
    def __init__(self, proc: subprocess.Popen[bytes]) -> None: ...
    def __enter__(self) -> Desktop: ...
    def __exit__(self, *exc: object) -> None: ...
    def close(self) -> None: ...
    def snapshot(self) -> DesktopSnapshot: ...
    def inspect(self, circuit: str | None = None, *, limit: int = 40) -> DesktopPage: ...

@dataclass(frozen=True)
class DesktopPage:
    _desktop: Desktop
    circuit: str
    snapshot: str
    revision: str
    dirty: bool
    view: _View
    circuits: list[str]
    proposals: dict[str, object]
    items: list[_Component | _Wire]
    next: int | None
    _limit: int
    _scope: str | None = ...
    _document: str | None = ...
    _dependencies: str | None = ...

    def all_items(self) -> list[_Component | _Wire]: ...
    def connections(
        self, ids: Items[str] | None = None, *, offset: int = 0, limit: int = 40
    ) -> _Connections: ...
    def signals(
        self, ids: Items[str] | None = None, *, offset: int = 0, limit: int = 40
    ) -> _Frame | _Unavailable: ...
    def check_vectors(self, vectors: list[dict[str, dict[str, int]]] | Vectors) -> dict[str, object]: ...
    def check_timing(self, sequence: dict[str, object] | Sequence) -> dict[str, object]: ...
    def propose(
        self,
        reason: str,
        *,
        remove_wires: Items[str] = (),
        wires: Items[Items[Items[int]]] = (),
        attributes: Mapping[Component, Mapping[str, str]] | Items[dict[str, object]] = (),
        vectors: Vectors | Items[dict[str, dict[str, int]]] = (),
        sequence: dict[str, object] | Sequence | None = None,
    ) -> _Pending: ...
    def preview(
        self,
        reason: str,
        *,
        remove_wires: Items[str] = (),
        wires: Items[Items[Items[int]]] = (),
        attributes: Mapping[Component, Mapping[str, str]] | Items[dict[str, object]] = (),
        vectors: Vectors | Items[dict[str, dict[str, int]]] = (),
        sequence: dict[str, object] | Sequence | None = None,
    ) -> DesktopCandidate: ...
    def replace_input(
        self,
        target: Port | tuple[str, int],
        source: Port | tuple[str, int],
        *,
        reason: str,
        vectors: Vectors | Items[dict[str, dict[str, int]]] = (),
        sequence: dict[str, object] | Sequence | None = None,
    ) -> _Pending: ...
    def preview_input(
        self,
        target: Port | tuple[str, int],
        source: Port | tuple[str, int],
        *,
        reason: str,
        vectors: Vectors | Items[dict[str, dict[str, int]]] = (),
        sequence: dict[str, object] | Sequence | None = None,
    ) -> DesktopCandidate: ...
