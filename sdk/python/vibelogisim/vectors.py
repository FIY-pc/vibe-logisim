"""Independent, labelled input vectors. Every row starts from power-on."""
from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, fields
from os import PathLike
from pathlib import Path
from tempfile import TemporaryDirectory
from types import MappingProxyType
from typing import Generic, Literal, TypeVar

from .circuit import Circuit
from .errors import SDKError
from .evidence import _unique_items
from .simulation import Sample


def _load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"), object_pairs_hook=_unique_items)


def _save_json(path, data, *, compact=False, overwrite=False):
    style = {"separators": (",", ":")} if compact else {"indent": 2}
    text = json.dumps(data, ensure_ascii=False, allow_nan=False, **style)
    path = Path(path)
    if not isinstance(overwrite, bool):
        raise TypeError("overwrite must be a boolean.")
    if not overwrite:
        with path.open("x", encoding="utf-8") as file:
            file.write(text + "\n")
        return
    # Write beside the destination so even a failed refresh leaves the last file intact.
    with TemporaryDirectory(dir=path.parent) as folder:
        output = Path(folder) / "case.json"
        output.write_text(text + "\n", encoding="utf-8")
        output.replace(path)


def _values(items):
    if not isinstance(items, Mapping) or any(
        not isinstance(k, str) or not k.strip() or type(v) is not int or not 0 <= v <= 0xFFFFFFFF
        for k, v in items.items()
    ):
        raise ValueError("Each signal requires a name and an unsigned 32-bit integer value.")
    return MappingProxyType(dict(items))


def _key(inputs):
    return tuple(sorted(inputs.items()))


@dataclass(frozen=True, slots=True)
class Row:
    """One independent vector and its power-on sample. Missing samples have an error code
    and cannot establish correctness.
    """
    inputs: Mapping[str, int]
    expected: Mapping[str, int]
    sample: Sample | None
    error: str | None = None

    @property
    def actual(self) -> Mapping[str, str]:
        """Raw bits for expected outputs. Empty if the row was unavailable."""
        return MappingProxyType({k: self.sample.bits(k) for k in self.expected} if self.sample else {})

    @property
    def failed_outputs(self) -> tuple[str, ...]:
        """Measured outputs that differ from their expectations, including unknown or error
        bits.
        """
        return tuple(k for k, bits in self.actual.items()
                     if bits != format(self.expected[k], f"0{len(bits)}b"))

    @property
    def status(self) -> Literal["passed", "failed", "unavailable"]:
        """Distinguish matching outputs, measured mismatches and missing samples."""
        if self.sample is None:
            return "unavailable"
        return "failed" if self.failed_outputs else "passed"

    def to_dict(self) -> dict:
        """Export inputs, expected integers, actual bits, status and any error code."""
        return dict(inputs=dict(self.inputs), expected=dict(self.expected),
                    actual=dict(self.actual), status=self.status, error=self.error)


@dataclass(frozen=True, slots=True)
class Change:
    """Paired vector results selected by named inputs. reason identifies incompatible or
    missing measurements.
    """
    before: Row | None
    after: Row | None
    reason: str | None = None

    @property
    def inputs(self) -> Mapping[str, int]:
        """Input assignments that identify this case across reports."""
        return (self.before or self.after).inputs

    @property
    def fixed_outputs(self) -> tuple[str, ...]:
        """Comparable outputs that failed before and passed afterward."""
        if self.reason:
            return ()
        return tuple(sorted(set(self.before.failed_outputs) - set(self.after.failed_outputs)))

    @property
    def regressed_outputs(self) -> tuple[str, ...]:
        """Comparable outputs that passed before and failed afterward."""
        if self.reason:
            return ()
        return tuple(sorted(set(self.after.failed_outputs) - set(self.before.failed_outputs)))

    def to_dict(self) -> dict:
        """Serialize both rows and per-output changes, including any reason for
        incompatibility.
        """
        return dict(inputs=dict(self.inputs), reason=self.reason,
                    fixedOutputs=list(self.fixed_outputs), regressedOutputs=list(self.regressed_outputs),
                    before=self.before.to_dict() if self.before else None,
                    after=self.after.to_dict() if self.after else None)


_Item = TypeVar("_Item")


@dataclass(frozen=True, slots=True)
class Comparison(Generic[_Item]):
    """Paired checks grouped as fixed, regressed, kept passing, still failing or
    incomparable. Inspect each incomparable change’s reason before drawing conclusions.
    """
    fixed: tuple[_Item, ...]
    regressed: tuple[_Item, ...]
    kept: tuple[_Item, ...]
    still_failed: tuple[_Item, ...]
    incomparable: tuple[_Item, ...]

    def to_dict(self) -> dict[str, list[dict]]:
        """Export the five groups of changes as lists of paired results."""
        return {f.name: [change.to_dict() for change in getattr(self, f.name)]
                for f in fields(self)}


def _compare(old, new, mismatch, change):
    groups = {f.name: [] for f in fields(Comparison)}
    for key in old | new:
        a, b = old.get(key), new.get(key)
        if a is None or b is None:
            reason = "ADDED" if a is None else "REMOVED"
        elif a.expected != b.expected:
            reason = "EXPECTATION"
        elif a.error or b.error:
            reason = "UNAVAILABLE"
        else:
            reason = mismatch(a, b)
        if reason:
            group = "incomparable"
        elif a.status == "passed":
            group = "kept" if b.status == "passed" else "regressed"
        else:
            group = "fixed" if b.status == "passed" else "still_failed"
        groups[group].append(change(a, b, reason))
    return Comparison(**{key: tuple(items) for key, items in groups.items()})


@dataclass(frozen=True, slots=True)
class Report:
    """Independent power-on results from Vectors.check(). Rows remain in input order. Use
    assert_passed() to reject both mismatches and missing measurements.
    """
    document: str
    revision: str
    dependencies: str
    circuit: str
    engine: str | None
    widths: Mapping[str, int]
    rows: tuple[Row, ...]
    origin: str
    dirty: bool
    targets: Mapping[str, tuple[str, int]]

    @property
    def completed(self) -> bool:
        """True when every row was measured. Some measurements may still have failed."""
        return not self.unavailable

    @property
    def total(self) -> int:
        """Number of input vectors, including unavailable rows."""
        return len(self.rows)

    @property
    def passed(self) -> int:
        """Count of rows with all expected outputs measured and matched."""
        return sum(r.status == "passed" for r in self.rows)

    @property
    def failed(self) -> tuple[Row, ...]:
        """Measured rows with at least one mismatch. Check unavailable separately."""
        return tuple(r for r in self.rows if r.status == "failed")

    @property
    def unavailable(self) -> tuple[Row, ...]:
        """Rows lacking measurements, with a reason in each row’s error field."""
        return tuple(r for r in self.rows if r.status == "unavailable")

    def assert_passed(self) -> None:
        """Require an actual matching sample for every vector, including after edits."""
        for index, row in enumerate(self.rows, 1):
            if row.sample is None:
                raise SDKError(f"Row {index} was not measured ({row.error}) for inputs {dict(row.inputs)}.",
                               code="UNAVAILABLE")
            if row.failed_outputs:
                raise SDKError(f"Row {index} with inputs {dict(row.inputs)} expected {dict(row.expected)}, "
                               f"observed {dict(row.actual)}.", code="MISMATCH")

    def to_dict(self) -> dict:
        """Serialize all rows with the measured design version, dependencies and actual
        engine.
        """
        return dict(document=self.document, revision=self.revision, dependencies=self.dependencies,
                    circuit=self.circuit, engine=self.engine, widths=dict(self.widths),
                    origin=self.origin, dirty=self.dirty, completed=self.completed,
                    targets=[dict(pin=k, component=part, port=index) for k, (part, index) in self.targets.items()],
                    passed=self.passed, total=self.total, rows=[r.to_dict() for r in self.rows])

    def compare(self, other: Report) -> Comparison[Change]:
        """Pair by named inputs across the two selected designs, never by row index."""
        old = {_key(r.inputs): r for r in self.rows}
        new = {_key(r.inputs): r for r in other.rows}

        def mismatch(a, b):
            if any(self.widths[k] != other.widths[k] for k in a.inputs.keys() | a.expected.keys()):
                return "WIDTH"
            if self.dependencies != other.dependencies:
                return "LIBRARIES"
            if self.engine != other.engine:
                return "ENGINE"
            return None

        return _compare(old, new, mismatch, Change)


class Vectors:
    """Independent labelled pin cases. Each row contains inputs and expected mappings of
    labels to unsigned integers. Provide every input pin and at least one output.
    Duplicate inputs are rejected. Use Sequence when state must persist between steps.
    """

    def __init__(self, rows: Iterable[Mapping[str, Mapping[str, int]]]) -> None:
        cases = []
        seen = set()
        try:
            rows = iter(rows)
        except TypeError as exc:
            raise ValueError("Provide a table of input vectors and expected outputs.") from exc
        for row in rows:
            if not isinstance(row, Mapping) or row.keys() != {"inputs", "expected"}:
                raise ValueError("Each row requires inputs and expected.")
            inputs, expected = _values(row["inputs"]), _values(row["expected"])
            if not expected or inputs.keys() & expected.keys():
                raise ValueError("Specify at least one expected output and keep output names distinct from input names.")
            if cases and cases[0][0].keys() != inputs.keys():
                raise ValueError("Each row must provide the same set of inputs.")
            key = _key(inputs)
            if key in seen:
                raise ValueError(f"Duplicate input vector {dict(inputs)}.")
            seen.add(key)
            cases.append((inputs, expected))
        if not cases:
            raise ValueError("Provide at least one input vector and its expected outputs.")
        self._cases = tuple(cases)

    @classmethod
    def load(cls, path: str | PathLike[str]) -> Vectors:
        """Read independent input and expected-output rows from a JSON array file."""
        return cls(_load_json(path))

    def save(self, path: str | PathLike[str], *, overwrite: bool = False) -> None:
        """Export to a new file, or replace a generated file with overwrite=True."""
        _save_json(path, self.to_list(), overwrite=overwrite)

    def to_list(self) -> list[dict[str, dict[str, int]]]:
        """Return detached inputs and expectations suitable for JSON or a fresh Vectors
        object.
        """
        return [dict(inputs=dict(i), expected=dict(e)) for i, e in self._cases]

    def check(self, circuit: Circuit, *, engine: Literal["auto", "rust", "compatibility"] = "auto") -> Report:
        """Run each valid row from power-on. Invalid pin bindings or widths can leave rows
        unavailable. Unknown bits count as mismatches. Use report.assert_passed() to
        require a match for every row.
        """
        doc = circuit._owner
        names = self._cases[0][0].keys()
        outputs = {k for _, expected in self._cases for k in expected}
        inputs, observed, widths = {}, {}, {}
        invalid = {}
        for part in circuit.find("Pin"):
            if part.origin != "builtIn":
                continue
            name = part.label
            if name in widths:
                invalid[name] = "AMBIGUOUS"
            else:
                pin = part[0]
                widths[name] = pin.width
                if pin.direction == "output":  # An input pin drives the circuit.
                    inputs[name] = part
                elif name in outputs:
                    observed[name] = part

        def issue(values, expected):
            if names != inputs.keys():
                return "INPUTS"
            for key in sorted(values.keys() | expected.keys()):
                if key in invalid:
                    return invalid[key]
                if key in expected and key not in observed:
                    return "NOT_FOUND"
                if (expected[key] if key in expected else values[key]).bit_length() > widths[key]:
                    return "WIDTH"
            return None

        rows = [Row(i, e, None, issue(i, e)) for i, e in self._cases]
        ready = [n for n, row in enumerate(rows) if row.error is None]
        actual_engine = None
        if ready:
            with circuit.simulate(drives=inputs, observe=observed, engine=engine,
                                  initial=rows[ready[0]].inputs) as run:
                actual_engine = run.engine
                for pos, n in enumerate(ready):
                    row = rows[n]
                    sample = run.reset(initial=row.inputs) if pos else run.sample
                    rows[n] = Row(row.inputs, row.expected, sample)
        return Report(doc.document, doc.revision, doc.dependencies, circuit.name, actual_engine,
                      MappingProxyType(widths), tuple(rows), doc.origin, doc.dirty,
                      MappingProxyType({k: (part.id, 0) for k, part in observed.items() if k not in invalid}))
