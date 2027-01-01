from contextlib import AbstractContextManager

from .circuit import Circuit, _Facing

def draw(circuit: Circuit) -> AbstractContextManager[Drawing]: ...

class Drawing:
    def __init__(self, circuit: Circuit) -> None: ...
    def place(
        self, kind: str | Circuit, at: tuple[int, int], *, library: str | None = None, **attributes: str
    ) -> None: ...
    def input(
        self,
        name: str,
        at: tuple[int, int],
        *,
        width: int = 1,
        facing: _Facing = "east",
        labelloc: _Facing | None = None,
    ) -> None: ...
    def output(
        self,
        name: str,
        at: tuple[int, int],
        *,
        width: int = 1,
        facing: _Facing = "west",
        labelloc: _Facing | None = None,
    ) -> None: ...
    def connect(self, *points: tuple[int, int]) -> None: ...
