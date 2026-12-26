"""Build a shared-clock register bank, then change just one placement on a new draft."""
import argparse
from pathlib import Path

from vibelogisim import Project


def memory(draft):
    cell = draft.add_circuit("Memory4")
    d = cell.input("D", (70, 100), width=4)
    clock = cell.input("Clock", (70, 160))
    q = cell.output("Q", (350, 100), width=4)
    reg = cell.place("Register", (230, 100), library="#Memory",
                     width="4", trigger="rising", Select="low")
    cell.connect(d, reg["d"])
    cell.connect(reg.out, q)
    cell.connect(clock, reg["clock"])
    return cell


def bank(top, cell, count):
    clock = top.input("Clock", (70, 50))
    for n in range(1, count + 1):
        y = 100 + (n - 1) * 80
        data = top.input(f"D{n}", (70, y), width=4)
        q = top.output(f"Q{n}", (480, y), width=4)
        unit = top.place(cell, (300, y), label=f"R{n}")
        top.connect(data, unit["D"])
        top.connect(unit["Q"], q)
        top.connect(clock, unit["Clock"])


def verify(doc, count, falling=None, *, engine="auto"):
    """A nonzero first word and a different second word distinguish the edges."""
    first = {f"D{i}": (i - 1) % 15 + 1 for i in range(1, count + 1)}
    second = {name: value ^ 15 for name, value in first.items()}
    with doc.simulate(engine=engine) as sim:
        sim.set(Clock=0, **first)
        rising = sim.set(Clock=1)
        held = sim.set(second)
        low = sim.set(Clock=0)
        high = sim.set(Clock=1)
        for i in range(1, count + 1):
            q, d = f"Q{i}", f"D{i}"
            a, b = first[d], second[d]
            expect = (0, 0, b, b) if i == falling else (a, a, a, b)
            got = tuple(sample.read(q) for sample in (rising, held, low, high))
            if got != expect:
                raise AssertionError(f"{q} expected {expect}, got {got}")
        return sim.engine


def build(path, count, falling):
    if count < 1 or not 1 <= falling <= count:
        raise ValueError("Choose a register in the bank (numbering starts at 1)")
    with Project.new() as project, project.edit() as draft:
        bank(draft.main, memory(draft), count)
        verify(draft, count)
        project.apply(draft, title="Build the register bank")
        project.save(path)

    # Continue from the saved file without any Python objects from construction.
    with Project.open(path) as project, project.edit() as draft:
        unit = draft.main.one(label=f"R{falling}").specialize("Falling4")
        unit.definition.one("Register").update(trigger="falling")
        verify(draft, count, falling)
        verify(project, count)
        project.apply(draft, title=f"Sample R{falling} on falling edges")
        project.save()
    with Project.open(path) as received:
        engine = verify(received, count, falling)
        print(f"Verified {count} registers with {engine}. R{falling} samples on falling edges.")
        print(received.path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Path for a new .circ file")
    parser.add_argument("--count", type=int, default=32)
    parser.add_argument("--falling", type=int, default=17)
    args = parser.parse_args()
    build(args.output, args.count, args.falling)
