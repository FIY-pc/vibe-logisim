"""Static, revision-bound diagnostics from the built-in electrical reader."""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING, Literal

from .errors import SDKError

if TYPE_CHECKING:
    from .project import Draft, Project


@dataclass(frozen=True, slots=True)
class Diagnostic:
    """One finding in a local definition. The component ID is scoped to this
    revision. Port and bit indices start at zero. Location is the terminal
    position when known, otherwise the component anchor.

    Codes include DANGLING_INPUT, WIDTH_MISMATCH, MULTIPLE_DRIVERS,
    MISSING_SUBCIRCUIT and INCOMPLETE. A shared conditional bus or identical
    fixed drives warrant review. A two-input gate may ignore a bare terminal.
    These warnings alone do not fail the check.
    """

    code: str
    severity: Literal["error", "warning"]
    circuit: str
    message: str
    component: str | None = None
    port: int | None = None
    location: tuple[int, int] | None = None
    bits: tuple[int, ...] = ()


@dataclass(frozen=True, slots=True)
class CheckReport:
    """Static findings for one revision, usable after the document closes.
    An INCOMPLETE error identifies unsupported components or connections.
    A clean report still requires functional tests.
    """

    revision: str
    circuits: tuple[str, ...]
    diagnostics: tuple[Diagnostic, ...]

    @property
    def ok(self) -> bool:
        """True when the check completed without errors."""
        return not self.errors

    @property
    def errors(self) -> tuple[Diagnostic, ...]:
        return tuple(d for d in self.diagnostics if d.severity == "error")

    @property
    def warnings(self) -> tuple[Diagnostic, ...]:
        return tuple(d for d in self.diagnostics if d.severity == "warning")

    def to_dict(self) -> dict[str, object]:
        """The same JSON-ready result printed by vibelogisim check FILE --json."""
        return dict(ok=self.ok, revision=self.revision, circuits=list(self.circuits),
                    diagnostics=[{**asdict(d), "bits": list(d.bits),
                                  "location": list(d.location) if d.location else None}
                                 for d in self.diagnostics])


def check(project: Draft | Project, circuit: str | None) -> CheckReport:
    project._ensure_open()
    revision = project.revision
    names = (project.circuit(circuit).name,) if circuit is not None else tuple(c.name for c in project.circuits)
    diagnostics = []
    for name in names:
        result = project._request("observe", circuit=name, mode="static")
        # Older services may silently ignore the mode and return a layout.
        if (result.get("circuit") != name or result.get("revision") != revision
                or not isinstance(result.get("diagnostics"), list)):
            raise SDKError("Could not verify the circuit and revision in the static check. Check your SDK version.",
                           code="PROTOCOL")
        for item in result["diagnostics"]:
            try:
                if (not isinstance(item, dict) or item.get("severity") not in ("error", "warning")
                        or not item.get("code") or not item.get("message")):
                    raise ValueError
                location = item["location"]
                diagnostics.append(Diagnostic(circuit=name, **{
                    **item, "location": tuple(location) if location is not None else None,
                    "bits": tuple(item["bits"]),
                }))
            except (KeyError, TypeError, ValueError):
                raise SDKError("The static check returned incomplete diagnostics.", code="PROTOCOL") from None
    return CheckReport(revision, names, tuple(diagnostics))
