from dataclasses import dataclass
from typing import TypeAlias

from .circuit import Port, Wire

_Point: TypeAlias = tuple[int, int]

def _adjacency(focus: dict[str, object]) -> dict[_Point, list[tuple[_Point, str | None]]]: ...
def links(port: Port, direction: str) -> tuple[Link, ...]: ...
def signal(pin: Port, bit: int | None) -> Port: ...
def wires(port: Port) -> tuple[Wire, ...]: ...

@dataclass(frozen=True, slots=True)
class Link:
    port: Port
    bits: tuple[tuple[int, int], ...]
