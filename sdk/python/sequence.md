# When does a register see new input?

[中文](zh/sequence.md)

Run both examples from your Python 3.10+ environment with `vibelogisim` installed. Each starts the same [rising-edge register](examples/register.circ) from power-on. The first reads 0 at the first tick. The second reads 9.

```sh
vibelogisim run --example rows
vibelogisim run --example clock
```

To experiment, run `vibelogisim guide --json` to find the installed examples. Copy [rows.py](examples/rows.py), [clock.py](examples/clock.py) and `register.circ` into one folder. Edit a copy and run `vibelogisim run rows.py` from that folder.

## Tick before setting inputs

In `Sequence.from_rows`, give every row the same set of input names. Row 0 supplies the power-on values. Each later row advances the built-in clock by one tick if present, applies all changed inputs together, then samples the circuit.

A tick can be shorter than a full cycle. Repeating a row still takes a step. A clock driven through an input pin changes with the other inputs. For a fresh start on each row, use [Vectors](continuity.md#compare-two-versions-by-input).

```python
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
```

```text
0 0 -
1 0 failed
```

The columns are step, Q and check status. Step 0 only observes Q, so `step.checks` is empty. Step 1 deliberately expects 9. The register still sees D = 0 on the rising edge, so the check fails.

- `report.completed` means that all steps were measured. Check each item in `step.checks` for `passed`, `failed` or `unreached`.
- Use `step.bits("Q")` to keep unknown and error bits.
- `report.with_expected("Q", {1: 0})` checks a corrected expectation against the same readings. To repeat the test later, save `plan.to_dict()` as JSON, reconstruct `Sequence(data)` and call `check` on the circuit.

## Set inputs before ticking

Use `simulate` to choose the order of writes, ticks and reads. Write D first, advance once, then assert and release reset without advancing the clock again.

```python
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
```

```text
1 9
1 0
1 0
```

Each line shows the built-in tick count and Q. The rising edge stores 9. Reset clears Q to 0, and releasing reset leaves it at 0. If reset only masked the output, 9 would reappear.

Keep all three readings in order. They share a tick, and the first and last have the same inputs.

## Next steps

- [Save the three readings](evidence.md#share-three-readings-at-the-same-tick) or [trace a bit to its wire](evidence.md#trace-a-bit-to-its-wire).
- [Keep your own row names](timing.md#use-your-own-table) or [change one expectation](timing.md#change-one-expectation).
- [Make several writes in one step](timing.md#make-several-writes-in-one-step), [wait for a transfer](events.md) or [read the results](timing.md#read-the-results).

[Getting started](README.md) · [Install from source](projects.md#install-from-source) · [Timing guide](timing.md) · [API reference](api.md)
