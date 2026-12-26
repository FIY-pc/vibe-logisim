# Write D before ticking. Compare rows.py in ../sequence.md.
from pathlib import Path
from vibelogisim import Project

initial = {"D": 0, "Enable": 1, "Reset": 0}
with Project.open(Path(__file__).with_name("register.circ")) as doc:
    with doc.simulate(initial=initial) as sim:
        sim.set(D=9)
        sim.tick(1)
        print(sim.ticks, sim.read("Q"))
        sim.set(Reset=1)
        print(sim.ticks, sim.read("Q"))
        sim.set(Reset=0)
        print(sim.ticks, sim.read("Q"))
