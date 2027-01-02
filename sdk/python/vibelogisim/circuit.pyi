from collections.abc import Iterable, Mapping
from contextlib import AbstractContextManager
from dataclasses import dataclass
from os import PathLike
from typing import Literal, TypeAlias, TypedDict, TypeVar, overload

from ._drawing import Drawing
from ._preserve import SheetSnapshot
from ._routing import _Routes
from ._terminals import Link
from .fragment import Fragment
from .peripherals import Peripherals
from .project import _Document
from .simulation import Simulation

def _point(p: tuple[int, int]) -> dict[str, int]: ...

_Facing: TypeAlias = Literal["north", "south", "east", "west"]

class _Location(TypedDict):
    x: int
    y: int

class _ConflictPoint(TypedDict):
    location: _Location
    width: int

class _WidthConflict(TypedDict):
    points: list[_ConflictPoint]

class _Property(TypedDict):
    value: str
    editable: bool
    choices: list[str]

class _Symbol(TypedDict):
    default: bool
    anchor: tuple[int, int]
    facing: str
    ports: list[tuple[Component, tuple[int, int]]]
    shapes: list[dict[str, str]]

class _Rendered(TypedDict):
    width: int
    height: int
    circuit: str
    revision: str
    format: Literal["png", "svg"]
    notes: list[str]

class _PictureFields(TypedDict, total=False):
    focus: dict[str, object]

class _Picture(_PictureFields):
    circuit: str
    revision: str
    complete: bool
    x: int
    y: int
    width: int
    height: int
    scale: float

_Item_co = TypeVar("_Item_co", covariant=True)

class Matches(tuple[_Item_co, ...]):
    def one(self) -> _Item_co: ...

class _Handle: ...

_Pin = TypeVar("_Pin", bound="str | Component | Port")

class Circuit(_Handle):
    name: str

    def __init__(self, owner: _Document, name: str, *, instance: Component | None = None) -> None: ...
    @property
    def peripherals(self) -> Peripherals: ...
    @property
    def components(self) -> tuple[Component, ...]: ...
    @property
    def wires(self) -> tuple[Wire, ...]: ...
    @property
    def width_errors(self) -> list[_WidthConflict]: ...
    def component(self, id: str) -> Component: ...
    def find(
        self,
        kind: str | None = None,
        *,
        label: str | None = None,
        key: str | None = None,
        at: tuple[int, int] | None = None,
        **attrs: object,
    ) -> Matches[Component]: ...
    def one(
        self,
        kind: str | None = None,
        *,
        label: str | None = None,
        key: str | None = None,
        at: tuple[int, int] | None = None,
        **where: object,
    ) -> Component: ...
    def pin(self, label: str) -> Component: ...
    def signal(self, label: str, *, bit: int | None = None) -> Port: ...
    def snapshot(self, *, other_definitions: bool = False) -> SheetSnapshot: ...
    def render(self, path: str | PathLike[str], *, scale: int = 2) -> _Rendered: ...
    def picture(
        self,
        path: str | PathLike[str],
        *,
        highlight: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None,
        mark: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None,
    ) -> _Picture: ...
    def same_net(self, a: Port, b: Port) -> bool: ...
    def adjacent(
        self, port: Port, *, kind: str | None = None, end: int | str | None = None
    ) -> Matches[Component]: ...
    def fragment(self, *components: Component, wires: Iterable[Wire] | None = None) -> Fragment: ...
    @property
    def symbol(self) -> _Symbol: ...
    # Mapping keys are invariant. Accept both mixed pin references and a
    # precomputed table keyed by a single kind of pin.
    @overload
    def set_symbol(
        self,
        ports: Mapping[str | Component | Port, tuple[int, int]],
        *,
        shapes: Iterable[Mapping[str, object]],
        anchor: tuple[int, int] = (0, 0),
    ) -> None: ...
    @overload
    def set_symbol(
        self,
        ports: Mapping[_Pin, tuple[int, int]] | Iterable[tuple[str | Component | Port, tuple[int, int]]],
        *,
        shapes: Iterable[Mapping[str, object]],
        anchor: tuple[int, int] = (0, 0),
    ) -> None: ...
    def insert_after(self, source: Port, *, entry: Port, output: Port) -> None: ...
    def insert_before(
        self,
        target: Port,
        kind: str | Circuit,
        at: tuple[int, int],
        *,
        entry: int,
        output: int,
        library: str | None = None,
        **attributes: str,
    ) -> Component: ...
    def replace_input(
        self,
        target: Port,
        source: Port,
        *,
        tap: tuple[int, int] | None = None,
        via: Iterable[tuple[int, int]] = (),
        tap_x: int | None = None,
        tap_y: int | None = None,
        x: int | None = None,
        y: int | None = None,
        first: Literal["horizontal", "vertical"] | None = None,
    ) -> None: ...
    @overload
    def connect(
        self, source: tuple[int, int], target: tuple[int, int], *points: tuple[int, int]
    ) -> None: ...
    @overload
    def connect(
        self,
        source: Port,
        target: Port,
        *,
        tap: tuple[int, int] | None = None,
        via: Iterable[tuple[int, int]] = (),
        tap_x: int | None = None,
        tap_y: int | None = None,
        x: int | None = None,
        y: int | None = None,
        first: Literal["horizontal", "vertical"] | None = None,
    ) -> None: ...
    def route(self) -> AbstractContextManager[_Routes]: ...
    def wire(self, start: tuple[int, int], end: tuple[int, int], *rest: tuple[int, int]) -> None: ...
    def move(
        self,
        objects: Component | Wire | Iterable[Component | Wire],
        delta: tuple[int, int],
        *,
        detach: bool = False,
    ) -> None: ...
    def remove(self, *objects: Component | Wire) -> None: ...
    def draw(self) -> AbstractContextManager[Drawing]: ...
    def place(
        self, kind: str | Circuit, at: tuple[int, int], *, library: str | None = None, **attributes: str
    ) -> Component: ...
    def input(
        self,
        name: str,
        at: tuple[int, int],
        *,
        width: int = 1,
        facing: _Facing = "east",
        labelloc: _Facing | None = None,
    ) -> Port: ...
    def output(
        self,
        name: str,
        at: tuple[int, int],
        *,
        width: int = 1,
        facing: _Facing = "west",
        labelloc: _Facing | None = None,
    ) -> Port: ...
    def simulate(
        self,
        *,
        drives: Mapping[str, Component | Port] | None = None,
        observe: Mapping[str, Component | Port] | None = None,
        initial: Mapping[str, int] | None = None,
        engine: Literal["auto", "rust", "compatibility"] = "auto",
    ) -> Simulation: ...

class _Object(_Handle):
    circuit: Circuit
    id: str
    def __init__(self, circuit: Circuit, row: Mapping[str, object]) -> None: ...

class Wire(_Object):
    start: tuple[int, int]
    end: tuple[int, int]

class Component(_Object):
    kind: str
    library: str | None
    origin: str
    location: tuple[int, int]

    @property
    def attributes(self) -> Mapping[str, str]: ...
    def properties(self) -> dict[str, _Property]: ...
    @property
    def label(self) -> str: ...
    @property
    def key(self) -> str | None: ...
    @property
    def inside(self) -> Circuit: ...
    @property
    def definition(self) -> Circuit: ...
    def specialize(self, name: str) -> Component: ...
    @property
    def ports(self) -> tuple[Port, ...]: ...
    @property
    def bounds(self) -> tuple[int, int, int, int]: ...
    def port(self, name_or_index: str | int) -> Port: ...
    __getitem__ = port

    @property
    def inputs(self) -> tuple[Port, ...]: ...
    @property
    def out(self) -> Port: ...
    def load(self, words: Iterable[int], *, at: int | None = None) -> None: ...
    @property
    def words(self) -> tuple[int, ...]: ...
    @property
    def address(self) -> Port: ...
    def branch(self, index: int) -> Port: ...
    def move(self, delta: tuple[int, int], *, detach: bool = False) -> Component: ...
    def update(self, **attributes: str) -> None: ...

class Port(_Handle):
    component: Component
    circuit: Circuit
    index: int
    direction: str
    role: str | None
    tooltip: str | None
    width: int | None
    location: tuple[int, int]

    def __init__(self, component: Component, data: Mapping[str, object]) -> None: ...
    @property
    def net_ids(self) -> tuple[str, ...]: ...
    @property
    def wires(self) -> tuple[Wire, ...]: ...
    @property
    def loads(self) -> tuple[Link, ...]: ...
    @property
    def drivers(self) -> tuple[Link, ...]: ...
    @property
    def source(self) -> Port: ...
    def __getitem__(self, bit: int) -> Bit: ...

@dataclass(frozen=True)
class Bit:
    port: Port
    index: int

    @property
    def net_id(self) -> str: ...
    @property
    def contacts(self) -> tuple[Bit, ...]: ...
