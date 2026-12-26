"""Two candidate circuits can have equal scores and fail different inputs."""
from itertools import product

from vibelogisim import Project, Vectors


def compare():
    spec = Vectors([
        {"inputs": {"A": a, "B": b}, "expected": {"Y": a & b}}
        for a, b in product((0, 1), repeat=2)
    ])
    with Project.new() as p, p.edit() as draft:
        a = draft.main.input("A", (70, 100))
        draft.main.input("B", (70, 180))
        y = draft.main.output("Y", (260, 100))
        draft.main.connect(a, y)
        p.apply(draft)
        old = spec.check(p.main)
        with p.edit() as candidate:
            c = candidate.main
            c.replace_input(c.pin("Y")[0], c.pin("B").out)
            new = spec.check(c)
        changes = old.compare(new)
        assert old.passed == new.passed == 3
        assert [x.inputs for x in changes.fixed] == [{"A": 1, "B": 0}]
        assert [x.inputs for x in changes.regressed] == [{"A": 0, "B": 1}]
        print("Fixed", dict(changes.fixed[0].inputs))
        print("Regressed", dict(changes.regressed[0].inputs))


def branch():
    with Project.new() as p, p.edit() as draft:
        c = draft.main
        d = c.input("D", (70, 100))
        clk = c.input("CLK", (70, 150))
        q = c.output("Q", (320, 100))
        reg = c.place("Register", (230, 100), library="#Memory",
                      width="1", trigger="rising", Select="low")
        c.connect(d, reg["d"])
        c.connect(clk, reg["clock"], via=((210, 150),))
        c.connect(reg.out, q)
        with draft.simulate() as s:
            s.set(D=1, CLK=0)
            s.set(CLK=1)
            held = s.set(CLK=0, D=0)
            assert held.ticks == 0 and held.read("Q") == 1
            with held.fork(draft, limit=0) as other:
                other.set(D=1)
                assert other.set(CLK=1).read("Q") == 1
                assert s.sample is held
            assert s.set(CLK=1).read("Q") == 0
            print("At T0 the two runs captured different bits.")


if __name__ == "__main__":
    branch()
    compare()
