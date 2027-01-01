from collections.abc import Iterable, Mapping
from contextlib import AbstractContextManager
from os import PathLike
from typing import Literal, TypedDict

from .circuit import Circuit, Component, Matches, Port

class ScreenPlacement(TypedDict):
    x: float
    y: float
    extent: float

class Vram(TypedDict):
    kind: Literal["pixel", "text"]
    width: int
    height: int
    bits: Literal[1, 4, 8, 16]

class _DisplayInput(TypedDict):
    name: str
    width: int

class _DisplayFields(TypedDict, total=False):
    assets: dict[str, str]
    screen: ScreenPlacement
    screenId: str
    vram: Vram

class _Drawing(_DisplayFields):
    version: int
    size: list[int]
    inputs: list[_DisplayInput]
    layers: list[dict[str, object]]
    update: Literal["live"] | dict[str, str]

class Button(Component):
    @property
    def appearance(self) -> dict[str, object]: ...
    def update(self, **changes: object) -> None: ...

class Display(Component):
    @property
    def drawing(self) -> _Drawing: ...
    @property
    def vram(self) -> Vram | None: ...
    @property
    def signals(self) -> dict[str, Port]: ...
    def edit(self) -> AbstractContextManager[_Drawing]: ...
    def update_layer(self, layer_id: str, **changes: object) -> None: ...

class Mouse:
    def __init__(self, pins: Iterable[Component]) -> None: ...
    @property
    def mapping(self) -> dict[str, object]: ...
    @property
    def axes(self) -> tuple[tuple[int, int, int], tuple[int, int, int]]: ...
    @property
    def location(self) -> tuple[int, int]: ...
    @property
    def x(self) -> Port: ...
    @property
    def y(self) -> Port: ...
    @property
    def buttons(self) -> Port: ...
    @property
    def valid(self) -> Port: ...
    def update(
        self,
        *,
        x: tuple[int, int, int] | None = None,
        y: tuple[int, int, int] | None = None,
        pad: dict[str, int] | None = ...,
        label: str | None = ...,
    ) -> None: ...
    def attach(
        self, screen: Display | None, *, region: tuple[int, int, int, int] | None = None
    ) -> None: ...

class Peripherals:
    circuit: Circuit

    def __init__(self, circuit: Circuit) -> None: ...
    def import_image(self, source: str | PathLike[str]) -> str: ...
    @property
    def buttons(self) -> Matches[Button]: ...
    @property
    def displays(self) -> Matches[Display]: ...
    @property
    def mice(self) -> Matches[Mouse]: ...
    def button(
        self,
        at: tuple[int, int],
        *,
        label: str = "",
        key: str | None = None,
        icon: str | None = None,
        width: int = 100,
        height: int = 60,
        radius: float = 0.32,
        color: str = "#e7edf6",
    ) -> Button: ...
    def display(
        self,
        at: tuple[int, int],
        *,
        inputs: Mapping[str, int] | None = None,
        size: tuple[int, int] = (320, 180),
        update: Literal["live"] | dict[str, str] = "live",
        layers: Iterable[dict[str, object]] = (),
        assets: dict[str, str] | None = None,
        screen: ScreenPlacement | None = None,
    ) -> Display: ...
    def pixel_screen(
        self,
        at: tuple[int, int],
        *,
        width: int = 64,
        height: int = 64,
        bits: Literal[1, 4, 8, 16] = 8,
        screen: ScreenPlacement | None = None,
    ) -> Display: ...
    def text_screen(
        self,
        at: tuple[int, int],
        *,
        width: int = 40,
        height: int = 25,
        bits: Literal[8, 16] = 8,
        screen: ScreenPlacement | None = None,
    ) -> Display: ...
    def mouse(
        self,
        at: tuple[int, int],
        *,
        x: tuple[int, int, int] = (0, 255, 8),
        y: tuple[int, int, int] = (0, 255, 8),
        pad: dict[str, int] | None = None,
        label: str | None = None,
    ) -> Mouse: ...
