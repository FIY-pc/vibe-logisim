"""Write one of two RAM instances and check address 3 and its neighbors."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from vibelogisim import Project


def make(path):
    with Project.new() as project, project.edit() as draft:
        cell = draft.add_circuit("Cell")
        ram = cell.place("RAM", (400, 100), library="#Memory", bus="separate",
                         addrWidth="4", dataWidth="8", Select="high")

        def constant(role, at, value, facing="east"):
            pin = ram[role]
            source = cell.place("Constant", at, library="#Wiring", facing=facing,
                                width=str(pin.width), value=hex(value))
            cell.connect(source.out, pin)

        constant("address", (140, 100), 3)
        constant("dataIn", (140, 120), 0xA5)
        constant("chipSelect", (310, 180), 1, "north")
        constant("load", (350, 180), 0, "north")
        constant("clear", (370, 180), 0, "north")
        button = cell.place("Button", (180, 170), library="#I/O", label="Write")
        cell.connect(button.out, ram["store"])
        cell.connect(cell.input("Clock", (180, 220)), ram["clock"])

        top = draft.main
        clock = top.place("Clock", (80, 100), library="#Wiring")
        for name, y in [("A", 100), ("B", 200)]:
            unit = top.place(cell, (300, y), label=name)
            top.connect(clock.out, unit["Clock"])
        project.apply(draft)
        project.save(path)


def check(path):
    with Project.open(path) as project:
        a = project.main.one("Cell", label="A").inside
        b = project.main.one("Cell", label="B").inside
        drives = {"A": a.one("Button"), "B": b.one("Button")}
        with project.simulate(drives=drives) as sim:
            def verify(expected_a, expected_b):
                words_a = sim.memory(a.one("RAM"), offset=2, count=3)
                words_b = sim.memory(b.one("RAM"), offset=2, count=3)
                print(f"T{sim.ticks} A[2..4]={words_a} B[2..4]={words_b}")
                if (words_a, words_b) != (expected_a, expected_b):
                    raise AssertionError(f"Expected A={expected_a}, B={expected_b}")

            empty, written = (0, 0, 0), (0, 0xA5, 0)
            sim.set(A=1, B=0)
            verify(empty, empty)
            sim.tick()
            verify(written, empty)
            sim.set(A=0, B=1)
            sim.tick(2)
            verify(written, written)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, nargs="?", help="Keep a new .circ file")
    args = parser.parse_args()
    with TemporaryDirectory() as folder:
        output = args.file or Path(folder) / "ram.circ"
        make(output)
        check(output)
