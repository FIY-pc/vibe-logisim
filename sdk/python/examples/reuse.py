"""Import a register from another file and change only one nested instance."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from register_bank import bank, memory, verify
from vibelogisim import Project


def make_library(path):
    with Project.new() as project, project.edit() as draft:
        cell = memory(draft)
        row = draft.add_circuit("Lane")
        part = row.place(cell, (250, 100))
        row.connect(row.input("D", (70, 100), width=4), part["D"])
        row.connect(row.input("Clock", (70, 180)), part["Clock"])
        row.connect(part["Q"], row.output("Q", (420, 100), width=4))
        project.apply(draft)
        project.save(path)


def build(source, output):
    with Project.new() as project, project.edit() as draft:
        lane = draft.import_circuit(source, "Lane")
        bank(draft.main, lane, 2)
        verify(draft, 2)
        first = draft.main.one("Lane", label="R1")
        cell = first.inside.one("Memory4").specialize("Falling")
        cell.definition.one("Register").update(trigger="falling")
        verify(draft, 2, falling=1)
        project.apply(draft)
        project.save(output)
    with Project.open(output) as reopened:
        verify(reopened, 2, falling=1)
        print("Verified R1 on the falling edge and R2 on the rising edge.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", nargs="?", type=Path, help="new .circ file to keep")
    parser.add_argument("--source", type=Path, help="file containing Lane and Memory4")
    args = parser.parse_args()
    with TemporaryDirectory() as directory:
        root = Path(directory)
        if not args.source:
            make_library(root / "parts.circ")
        build(args.source or root / "parts.circ", args.output or root / "result.circ")
