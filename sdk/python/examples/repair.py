"""Build a fixture, close it, and repair only one branch as a new owner."""
from itertools import product
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from vibelogisim import Project


def fixture(path):
    with Project.new() as p, p.edit() as change:
        c = change.main
        a = c.input("A", (60, 80))
        c.input("B", (60, 180))
        copy = c.output("Copy", (260, 80))
        y = c.output("Y", (260, 180))
        c.connect(a, copy)
        c.connect(a, y, tap_x=160)
        p.apply(change)
        p.save(path)


def check(doc):
    with doc.simulate() as run:
        for a, b in product((0, 1), repeat=2):
            sample = run.set(A=a, B=b)
            actual = sample.read("Copy"), sample.read("Y")
            if actual != (a, b):
                raise ValueError(f"{a}, {b} → {actual}")


def repair(path):
    with Project.open(path) as p, p.edit() as change:
        c = change.main
        if not c.same_net(c.pin("Y")[0], c.pin("A")[0]):
            raise ValueError("Unexpected wiring")
        c.replace_input(c.pin("Y")[0], c.pin("B")[0])
        check(change)
        p.apply(change, title="Connect Y to B")
        p.save()
    with Project.open(path) as received:
        check(received)
        print(f"Verified all four vectors after reopening {path}")


if __name__ == "__main__":
    with TemporaryDirectory() as temp:
        path = Path(sys.argv[1]) if len(sys.argv) == 2 else Path(temp) / "outputs.circ"
        fixture(path)
        repair(path)
