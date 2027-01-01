from collections.abc import Iterable
from dataclasses import dataclass
from typing import TypeAlias

from .circuit import Circuit, Port

_Contact: TypeAlias = tuple[str, int, int]
_Groups: TypeAlias = tuple[tuple[_Contact, ...], ...]
_Segments: TypeAlias = tuple[tuple[tuple[int, int], tuple[int, int]], ...]

@dataclass(frozen=True)
class Part:
    id: str
    kind: str
    library: str | None
    location: tuple[int, int]
    attributes: tuple[tuple[str, str], ...]

@dataclass(frozen=True)
class DriverChange:
    receiver: tuple[str, int]
    before: _Groups
    after: _Groups

class SheetSnapshot:
    name: str
    document: str
    revision: str
    dependencies: str

    def __init__(self, circuit: Circuit, *, other_definitions: bool = False) -> None: ...
    def branch(self, port: Port) -> _Segments: ...
    def diff(self, circuit: Circuit | SheetSnapshot) -> SheetDiff: ...
    def assert_preserved(
        self,
        circuit: Circuit | SheetSnapshot,
        *,
        rewire: Port | Iterable[Port] = (),
        reroute: Port | Iterable[Port] = (),
    ) -> None: ...

class SheetDiff:
    before: SheetSnapshot
    after: SheetSnapshot
    added: tuple[Part, ...]
    removed: tuple[Part, ...]
    modified: tuple[tuple[Part, Part], ...]
    interfaces: tuple[str, ...]
    added_wires: _Segments
    removed_wires: _Segments
    splits: tuple[_Groups, ...]
    joins: tuple[_Groups, ...]
    driver_changes: tuple[DriverChange, ...]
    dependencies_changed: bool
    other_definitions: tuple[str, ...] | None

    def __init__(self, before: SheetSnapshot, after: SheetSnapshot) -> None: ...
    def assert_preserved(
        self, *, rewire: Port | Iterable[Port] = (), reroute: Port | Iterable[Port] = ()
    ) -> None: ...
