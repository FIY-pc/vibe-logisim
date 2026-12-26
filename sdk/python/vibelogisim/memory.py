"""Word-addressed ROM images, checked by the same decoder as the simulator."""
from collections.abc import Iterable
from itertools import islice

from .circuit import Component
from .errors import SDKError


def _rom(component):
    component._check()
    if component.kind != "ROM":
        raise SDKError("请选择存储器库里的 ROM", code="REFERENCE")
    owner = component.circuit._owner
    if "libraries" not in owner._view:
        raise SDKError("桌面只读连接不共享程序内容", code="READ_ONLY")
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
        raise SDKError("请在电路定义中装入 ROM", code="REFERENCE")
    if at is not None and (type(at) is not int or not 0 <= at < 65536):
        raise ValueError("起始地址应是非负的 ROM 字地址")
    if isinstance(words, (bytes, bytearray, str, dict, set)):
        raise TypeError("请先把镜像解码为按地址排列的无符号整数")
    data = list(islice(words, 65537))
    if len(data) > 65536:
        raise ValueError("ROM 镜像不能超过 65536 个字")
    if any(type(v) is not int or not 0 <= v <= 0xFFFFFFFF for v in data):
        raise ValueError("每个 ROM 字都应为 0 至 2³²−1 的整数")
    owner._change("loadRom", circuit=component.circuit.name, component=component.id, words=data, at=at)
