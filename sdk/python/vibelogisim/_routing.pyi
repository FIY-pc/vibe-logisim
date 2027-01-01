from collections.abc import Iterable
from contextlib import AbstractContextManager
from typing import Literal

from .circuit import Circuit, Port

def route(circuit: Circuit) -> AbstractContextManager[_Routes]: ...
def connection(
    circuit: Circuit,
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
) -> dict[str, object]: ...

class _Routes:
    def __init__(self, circuit: Circuit) -> None: ...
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
