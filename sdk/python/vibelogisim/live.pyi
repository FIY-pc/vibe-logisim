import argparse
from collections.abc import Iterable
from os import PathLike
from typing import Literal, TypedDict, overload

from .circuit import Circuit, Component, Port, Wire, _Picture
from .project import Draft, _EditableProject
from .vectors import Row

class _Selection(TypedDict):
    circuit: str
    selection: list[str]
    instance: list[str]

class _View(_Selection):
    autoSave: bool

class _Window(_Selection):
    window: str
    document: str
    path: str | None
    name: str
    revision: str
    dirty: bool

class _ReferenceFields(TypedDict, total=False):
    # Change references have an entry. Canvas references have a selection instead.
    kind: str
    entry: str
    image: str | None
    root: str
    circuit: str
    instance: list[str]
    selection: list[str]
    items: list[dict[str, object]]
    bounds: dict[str, int]
    sample: dict[str, object]

class _Reference(_ReferenceFields):
    id: str
    window: str
    document: str
    revision: str
    label: str
    status: Literal["current", "inactive", "changed"]

class _VersionFields(TypedDict, total=False):
    xml: str | None

class _Version(_VersionFields):
    revision: str

class _ChangeFields(TypedDict, total=False):
    circuit: str

class _Change(_ChangeFields):
    kind: Literal["change"]
    id: str
    window: str
    document: str
    entry: str
    label: str
    changedCircuits: list[str]
    currentChangedCircuits: list[str]
    before: _Version
    after: _Version
    current: _Version

class _ReceiptFields(TypedDict, total=False):
    detached: bool
    change: str
    revision: str

class _Receipt(_ReceiptFields):
    state: Literal["applied", "unchanged"]
    dirty: bool
    saved: bool

class _Pin(TypedDict):
    id: str
    name: str
    width: str
    direction: Literal["in", "out"]

class _Part(TypedDict):
    id: str
    kind: str
    library: str | None
    origin: str
    label: str
    x: int
    y: int

class _SheetFields(TypedDict, total=False):
    parts: list[_Part]

class _Sheet(_SheetFields):
    name: str
    components: int
    wires: int
    subcircuits: dict[str, int]
    pins: list[_Pin]

class _Outline(TypedDict):
    name: str
    sourceVersion: str | None
    main: str
    revision: str
    libraries: dict[str, str]
    circuits: list[_Sheet]

class _Clock(TypedDict):
    ticks: int
    running: bool
    automatic: bool
    pending: bool
    frequency: float
    oscillating: bool
    failed: bool

class _Value(TypedDict, total=False):
    value: int

class _Signal(_Value):
    width: int
    bits: str

class _PortSignal(_Signal):
    index: int

class _DeviceState(TypedDict, total=False):
    control: str
    input: _Signal
    display: list[str | None]
    vram: str

class _ComponentState(_DeviceState):
    id: str
    ports: list[_PortSignal]

class _Unavailable(TypedDict):
    available: Literal[False]
    snapshot: str

class _Frame(TypedDict):
    available: Literal[True]
    snapshot: str
    root: str
    circuit: str
    instance: list[str]
    startedAt: int
    at: int
    commandSequence: int
    clock: _Clock
    components: list[_ComponentState]
    total: int
    offset: int
    next: int | None

class Client:
    def __init__(self) -> None: ...
    def __enter__(self) -> Client: ...
    def __exit__(self, *_: object) -> None: ...
    def close(self) -> None: ...
    def windows(self) -> list[_Window]: ...
    def reference(self, text: str, *, image: str | PathLike[str] | None = None) -> _Reference: ...
    def change(self, text: str, *, circuit: str | None = None) -> _Change: ...
    def attach(
        self,
        path: str | PathLike[str] | None = None,
        *,
        window: str | None = None,
        reference: str | _Reference | None = None,
        change: _Change | None = None,
    ) -> AttachedProject: ...
    def location(
        self,
        *targets: Component | Port | Wire,
        mark: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None,
    ) -> str: ...
    def show(
        self,
        *targets: Component | Port | Wire,
        mark: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None,
    ) -> str: ...

def reference(text: str, *, image: str | PathLike[str] | None = None) -> _Reference: ...
def windows() -> list[_Window]: ...

class AttachedProject(_EditableProject):
    window: str
    referenced: _Reference | None

    def __init__(
        self,
        path: str | PathLike[str] | None,
        window: str | None,
        reference: str | _Reference | None = None,
        change: _Change | None = None,
    ) -> None: ...
    def close(self) -> None: ...
    @property
    def view(self) -> _View: ...
    def apply(self, draft: Draft, *, title: str = "修改电路") -> _Receipt: ...
    def replace(self, xml: str, *, title: str = "修改电路") -> _Receipt: ...
    def picture(
        self, path: str | PathLike[str], *, circuit: Circuit | str | None = None, row: Row | None = None
    ) -> _Picture: ...
    def signals(
        self, ids: list[str] | tuple[str, ...] | None = None, *, offset: int = 0
    ) -> _Frame | _Unavailable: ...
    def sample(self, ids: list[str] | tuple[str, ...] | None = None) -> _Frame | _Unavailable: ...
    @overload
    def outline(self, circuit: str | None = None, *, json: Literal[True] = True) -> _Outline: ...
    @overload
    def outline(self, circuit: str | None = None, *, json: Literal[False]) -> str: ...
    @overload
    def outline(self, circuit: str | None = None, *, json: bool = True) -> _Outline | str: ...

def add_commands(
    commands: argparse._SubParsersAction[argparse.ArgumentParser],
) -> argparse._SubParsersAction[argparse.ArgumentParser]: ...
