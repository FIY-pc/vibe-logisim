"""Data-only checks that keep their circuit name across workspaces."""
from __future__ import annotations

from dataclasses import dataclass
from os import PathLike
from typing import TYPE_CHECKING, Literal

from .sequence import Report as TimingReport
from .sequence import Sequence
from .vectors import Report as VectorReport
from .vectors import Vectors, _load_json, _save_json

if TYPE_CHECKING:
    from ._snapshot import DesktopSnapshot
    from .live import AttachedProject
    from .project import Draft, Project


def _cases(data):
    if isinstance(data, list):
        return Vectors(data)
    if isinstance(data, dict):
        return Sequence(data)
    raise ValueError("请提供输入输出向量数组或时序检查对象")


@dataclass(frozen=True)
class CircuitTest:
    """Expectations for one named definition. No project, simulation or result is stored."""

    circuit: str
    cases: Vectors | Sequence

    def __post_init__(self):
        if not isinstance(self.circuit, str) or not self.circuit.strip():
            raise ValueError("请指定用例对应的电路名称")
        if isinstance(self.cases, Sequence):
            if not all(w.get("expected") for w in self.cases.to_dict()["watches"]):
                raise ValueError("请为每个采样端口指定预期值")
        elif not isinstance(self.cases, Vectors):
            raise TypeError("请提供 Vectors 或 Sequence")

    @classmethod
    def load(cls, path: str | PathLike[str]) -> CircuitTest:
        """Read a circuit name and its vectors or timing plan from a saved JSON file."""
        return cls._parse(_load_json(path))

    @classmethod
    def _parse(cls, data):
        if not isinstance(data, dict) or set(data) != {"circuit", "cases"}:
            raise ValueError("用例文件应只包含 circuit 和 cases")
        return cls(data["circuit"], _cases(data["cases"]))

    @classmethod
    def from_failure(cls, report: VectorReport | TimingReport) -> CircuitTest:
        """Extract the first failed vector or the timing prefix ending at the first
        mismatch. This creates a smaller test. Keep the original report for evidence and
        the full suite for regression checks.
        """
        if not report.failed:
            raise ValueError("没有可复现的失败项")
        row = report.failed[0]
        if isinstance(report, VectorReport):
            return cls(report.circuit, Vectors([{"inputs": row.inputs, "expected": row.expected}]))
        watch = row.target
        watch["expected"] = [{"tick": row.tick, "value": row.expected}]
        return cls(report.circuit, Sequence({
            "inputs": {k: v for k, v, _ in report._inputs},
            "events": [event.to_dict() for event in report._prefix(row.tick)],
            "ticks": row.tick,
            "watches": [watch],
        }))

    def to_dict(self) -> dict:
        """Return a detached document with the circuit name and portable cases."""
        cases = self.cases
        raw = cases.to_dict() if isinstance(cases, Sequence) else cases.to_list()
        return {"circuit": self.circuit, "cases": raw}

    def save(self, path: str | PathLike[str], *, overwrite: bool = False) -> None:
        """Export to a new file, or replace a generated file with overwrite=True."""
        _save_json(path, self.to_dict(), compact=True, overwrite=overwrite)

    def check(
        self, document: Project | Draft | AttachedProject | DesktopSnapshot, *,
        engine: Literal["auto", "rust", "compatibility"] = "auto",
    ) -> VectorReport | TimingReport:
        """Always resolve this name in the supplied revision. Never fall back to main."""
        return self.cases.check(document.circuit(self.circuit), engine=engine)
