# Tick before writing D. Compare clock.py in ../sequence.md.
from pathlib import Path
from vibelogisim import Project, Sequence

first = {"D": 0, "Enable": 1, "Reset": 0}
next_row = {**first, "D": 9}
plan = Sequence.from_rows([first, (next_row, {"Q": 9})], observe=["Q"])
with Project.open(Path(__file__).with_name("register.circ")) as doc:
    report = plan.check(doc.main)
if not report.completed:
    raise RuntimeError(report.error)
for step in report.by_step():
    status = step.check("Q").status if step.checks else "-"
    print(step.tick, step.read("Q"), status)
