from collections.abc import Mapping

from .cases import CircuitTest
from .circuit import Component, Port
from .desktop import Desktop, DesktopPage, _Pending
from .evidence import Failure
from .project import _Document
from .sequence import Report as TimingReport
from .sequence import Sequence
from .vectors import Report as VectorReport
from .vectors import Vectors

class DesktopSnapshot(_Document):
    def __init__(self, desktop: Desktop) -> None: ...
    def __exit__(self, exc_type: type[BaseException] | None, *args: object) -> None: ...
    def show(
        self,
        target: Component | Port | Failure | TimingReport | VectorReport,
        *,
        message: str | None = None,
        cases: Vectors | Sequence | CircuitTest | None = None,
    ) -> None: ...
    def close(self) -> None: ...

class DesktopCandidate(DesktopSnapshot):
    def __init__(self, page: DesktopPage, receipt: Mapping[str, object]) -> None: ...
    def propose(self) -> _Pending: ...
    def close(self) -> None: ...
