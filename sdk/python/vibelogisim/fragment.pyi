from collections.abc import Iterable, Mapping
from collections.abc import Sequence as Items
from dataclasses import dataclass
from typing import Literal

from .circuit import Bit, Circuit, Component, Port, Wire
from .simulation import Simulation

@dataclass(frozen=True, slots=True)
class Connection:
    inside: tuple[Bit, ...]
    outside: tuple[Bit, ...]
    drivers: tuple[Bit, ...]
    outside_drivers: tuple[Bit, ...]
    landings: tuple[tuple[int, int], ...]
    original: str | None
    direction: Literal["unresolved", "inout", "shared", "internal", "output", "input", "passive"]

class Fragment:
    circuit: Circuit
    revision: str
    components: tuple[Component, ...]
    wires: tuple[Wire, ...]
    through: tuple[Wire, ...]
    connections: tuple[Connection, ...]
    inputs: tuple[Connection, ...]
    outputs: tuple[Connection, ...]

    def __init__(
        self, circuit: Circuit, components: Items[Component], wires: Iterable[Wire] | None
    ) -> None: ...
    def net(self, bit: Bit) -> Connection: ...
    def extract(
        self,
        name: str,
        *,
        inputs: Mapping[str, Iterable[Port | tuple[int, int]]] | None = None,
        outputs: Mapping[str, Iterable[Port | tuple[int, int]]] | None = None,
        replace_at: tuple[int, int] | None = None,
    ) -> Circuit: ...
    def simulate(
        self,
        *,
        drives: Mapping[str, Port],
        observe: Mapping[str, Port],
        engine: Literal["auto", "rust", "compatibility"] = "auto",
    ) -> Simulation: ...
