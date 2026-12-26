"""Open a drawing next to this script and check both inputs of its NOT gate."""
from pathlib import Path

from vibelogisim import Project


def check(path):
    with Project.open(path) as project, project.simulate() as circuit:
        for a in (0, 1):
            y = circuit.set(A=a).read("Y")
            print(f"A={a}  Y={y}")
            if y != 1 - a:
                raise ValueError(f"Expected Y={1 - a}")


if __name__ == "__main__":
    check(Path(__file__).with_suffix(".circ"))
