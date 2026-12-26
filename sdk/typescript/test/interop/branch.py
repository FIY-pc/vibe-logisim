"""One side of the cross-language round trip. All geometry uses public operations."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "python"))
from vibelogisim import Project, SDKError, Sequence


def build(path):
    with Project.new() as project, project.edit() as draft:
        c = draft.main
        a = c.input("A", (60, 100), width=2)
        s = c.place("Splitter", (200, 100), library="#Wiring", appear="center",
                    fanout="2", incoming="2", facing="east", bit0="1", bit1="0")
        source = s.branch(0)
        y = c.output("Y", (370, source.location[1]))
        c.wire(a.location, s["trunk"].location)
        c.wire(source.location, y.location)
        project.apply(draft)
        project.save(path)


def branch(path):
    with Project.open(path) as project, project.edit() as draft:
        c = draft.main
        source = c.signal("Y")
        assert source.component.kind == "Splitter"
        copy = c.output("Copy", (370, 220))
        old = draft.revision
        try:
            c.connect(source, copy, tap_x=500)
        except SDKError as e:
            assert e.code == "NOT_FOUND"
        else:
            raise AssertionError("missing branch accepted")
        assert draft.revision == old
        c.connect(source, copy, tap_x=300)
        project.apply(draft)
        project.save()


def check(path):
    spec = Sequence.from_steps(inputs={"A": 0}, steps=[{"A": v} for v in (1, 2, 3)],
                               observe=["Y", "Copy"])
    with Project.open(path) as project:
        record = spec.run(project.main, actions=True)
        signal = project.main.signal("Y")
        for target in ("Y", (signal.component.id, signal.index)):
            invalid = Sequence.from_steps(inputs={"A": 0}, steps=[{"A": 1}],
                                          expected={target: {1: 2}})
            bad = invalid.check(project.main)
            assert (bad.status, bad.error, bad.record) == ("incomplete", "WIDTH", None)
    for label in ("Y", "Copy"):
        assert record.trace(label) == (0, 0, 1, 1)
        assert record.check(spec.with_expected(label, {1: 0, 2: 1})).status == "passed"
        assert record.check(spec.with_expected(label, {1: 1})).status == "failed"


if __name__ == "__main__":
    {"build": build, "branch": branch, "check": check}[sys.argv[1]](Path(sys.argv[2]))
