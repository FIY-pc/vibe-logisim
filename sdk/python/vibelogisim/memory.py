"""Word-addressed ROM images, checked by the same decoder as the simulator."""
from collections.abc import Iterable
from itertools import islice

from .circuit import Component
from .errors import SDKError


def _rom(component):
    component._check()
    if component.kind != "ROM":
        raise SDKError("Select a ROM from the Memory library.", code="REFERENCE")
    owner = component.circuit._owner
    if "libraries" not in owner._view:
        raise SDKError("Read-only desktop connections do not expose ROM contents.", code="READ_ONLY")
    return owner


def words(component: Component) -> tuple[int, ...]:
    """Read the design's zero-padded ROM image in increasing address order.

    For RAM or ROM words at a particular instant use Simulation.memory().
    """
    owner = _rom(component)
    return tuple(owner._request("romWords", circuit=component.circuit.name, component=component.id))


def load(component: Component, words: Iterable[int], *, at: int | None = None) -> None:
    """Replace a draft ROM image or patch it from an explicit word address.

    Pass unsigned integer words in address order. Use Component.load() on the
    definition to update every instance of that ROM.
    """
    owner = _rom(component)
    if component.circuit._path:
        raise SDKError("Load the ROM on the circuit definition.", code="REFERENCE")
    if at is not None and (type(at) is not int or not 0 <= at < 65536):
        raise ValueError("The starting ROM word address must be an integer from 0 to 65535.")
    if isinstance(words, (bytes, bytearray, str, dict, set)):
        raise TypeError("Decode the image into unsigned integers in address order first.")
    data = list(islice(words, 65537))
    if len(data) > 65536:
        raise ValueError("A ROM image can contain at most 65536 words.")
    if any(type(v) is not int or not 0 <= v <= 0xFFFFFFFF for v in data):
        raise ValueError("Each ROM word must be an unsigned 32-bit integer.")
    owner._change("loadRom", circuit=component.circuit.name, component=component.id, words=data, at=at)
