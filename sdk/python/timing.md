# Plan a timing test and reuse its readings

[中文](zh/timing.md)

Start with the [two clock orders](sequence.md) for a short register example. A `Sequence` runs from power-on and keeps state between steps.

| Task | Call |
| --- | --- |
| Run a test and check expectations | `report = case.check(circuit)` |
| Measure without grading | `data = case.run(circuit)` |
| Check other expectations after a completed run | `report.record.check(other)` |
| Inspect values between writes | `case.run(circuit, actions=True)` |
| Start fresh on every row | [Vectors](continuity.md#compare-two-versions-by-input) |

A failed check can still have a complete set of readings. Look at `report.completed` before reusing them.

## Use your own table

Copy [inverter.circ](examples/inverter.circ) into an empty working directory. Run `vibelogisim guide --json` to locate the installed examples. The circuit sits next to `inverter.py`.

Keep the row names in your own table. Pass only inputs and expectations to `Sequence.from_rows`. The second row repeats the first input but deliberately expects a different output.

```python
from vibelogisim import Project, Sequence

rows = [("start", 0, 1), ("hold", 0, 0), ("end", 1, 0)]
plan = Sequence.from_rows(({"A": a}, {"Y": y}) for name, a, y in rows)
with Project.open("inverter.circ") as doc:
    data = plan.run(doc.main)

for (name, a, y), step in zip(rows, data.by_step(), strict=True):
    print(name, step.read("Y"))

report = data.check(plan)
assert report.by_step()[1].check("Y").status == "failed"
assert report.record is data
```

The readings are `start 1`, `hold 1` and `end 0`. The `hold` check fails. If you only need readings, build `Sequence.from_rows([{"A": 0}, {"A": 1}], observe=["Y"])` and call `run`. If you only need the verdict, call `plan.check(doc.main)` while the project is open.

### Match steps to rows

Give every row the same complete set of inputs. Row 0 sets the power-on values. Each later row advances the built-in clock once if present, applies the changed inputs together, then samples. Repeating the input still takes a step.

A standalone sequence accepts 1–2,049 rows. One row measures only the initial state. A desktop timing plan needs at least two rows. Use [separate batches](#make-several-writes-in-one-step) to control the order of writes within a step.

`by_step()` includes every planned step, even those with no checks or no sample.

| Field or call | Meaning |
| --- | --- |
| `step.tick`, `step.inputs` | Row index and planned inputs at the end of that step |
| `step.read(target)`, `step.bits(target)` | Unsigned reading or raw bits, including unknown `x` and error `e` |
| `step.checks` | Checks requested at this step, empty before grading |
| `step.check(target)` | One requested check. An unmeasured check has status `unreached`. A missing expectation raises `NOT_FOUND` |

### Save the plan with your row names

Append this to the first script. Keep the names and plan in the same order if you rearrange rows. Use a fresh filename because `write_text` replaces existing files.

```python
import json
from pathlib import Path

packet = {"test": plan.to_dict(), "names": [r[0] for r in rows]}
Path("job.json").write_text(json.dumps(packet), encoding="utf-8")
```

A second Python script can read the plan from `test`. The Node SDK can consume the same data. The surrounding fields belong to your application.

```python
import json
from pathlib import Path
from vibelogisim import Project, Sequence

job = json.loads(Path("job.json").read_text(encoding="utf-8"))
with Project.open("inverter.circ") as doc:
    report = Sequence(job["test"]).check(doc.main)
if not report.completed:
    raise RuntimeError(report.error)
for name, step in zip(job["names"], report.by_step(), strict=True):
    print(name, step.check("Y").status)
```

The receiver prints `start passed`, `hold failed` and `end passed`.

## Change one expectation

Use the same [inverter](examples/inverter.circ). Both expectations start out wrong. Correct only step 1 and verify that the failure at step 0 remains.

```python
from vibelogisim import Project, Sequence

case = Sequence.from_steps(inputs={"A": 0}, steps=[{"A": 1}], expected={"Y": {0: 0, 1: 1}})
with Project.open("inverter.circ") as doc:
    report = case.check(doc.main)

revised = report.with_expected("Y", {1: 0})
assert (revised.passed, revised.total) == (1, 2)
assert revised.record is report.record
assert report.compare(revised).incomparable[0].reason == "EXPECTATION"
```

`report.with_expected` returns a new report, preserving the other checks and the original readings. An incomplete measurement has no reusable record and raises `UNAVAILABLE` here.

To check **only** step 1, start with `data = report.record` and call `data.check(data.sequence.with_expected("Y", {1: 0}))`. A record's sequence has no expectations.

`revised.sequence` contains all inputs and checks used for that verdict. Save it with `revised.sequence.save("plan.json")` to test another circuit. Node can load it with `await Sequence.load("plan.json")`. The summary from `revised.to_dict()` omits the input history. For a mismatch tied to the original file, [save a failure](evidence.md#save-one-reproducible-failure).

### Find what changed in two plans

If you know which steps and targets need review, [include them alongside the plan](#save-the-plan-with-your-row-names). To let another reader find the differences, add `report.sequence.save("before.json")` and `revised.sequence.save("after.json")` to the previous script.

Run the next script in that directory. It measures once and checks both plans against the same readings.

```python
from vibelogisim import Project, Sequence

with Project.open("inverter.circ") as doc:
    current = Sequence.load("after.json").check(doc.main)
if not current.completed:
    raise RuntimeError(current.error)
previous = current.record.check(Sequence.load("before.json"))
changes = previous.compare(current).incomparable
edited = [item.after for item in changes if item.reason == "EXPECTATION"]
print(current.passed, current.total)
print(sum(row.status == "passed" for row in edited), len(edited))
```

The first line, `1 2`, means one of two checks passed. The second, `1 1`, means the only edited expectation now matches. Added and removed checks have separate reasons. To verify a circuit repair, measure the edited circuit.

## Test two edge choices with one run

Create a [register bank](examples/register_bank.py) once in a fresh working directory. Keep `bank.circ` for the remaining register examples.

```sh
vibelogisim run --example register_bank bank.circ
```

Use the definition behind R16. Set D to 6 before the rising edge and to 9 before the falling edge. Check the two possible requirements even after closing the project.

```python
from vibelogisim import Project, Sequence

stimulus = Sequence.from_steps(
    inputs={"D": 6, "Clock": 0},
    steps=[{"Clock": 1}, {"D": 9}, {"Clock": 0}],
    observe=["Q"],
)
with Project.open("bank.circ") as project:
    actual = stimulus.run(project.main.one(label="R16").definition)

print(actual.trace("Q"))  # Steps 0 through 3
rise = stimulus.with_expected("Q", {3: 6})
fall = stimulus.with_expected("Q", {3: 9})
for case in (rise, fall):
    report = actual.check(case)
    print(report.status, report.passed, report.total, report.failed[:1])
```

The trace is `(0, 6, 6, 6)`. The rising-edge check passes. The falling-edge check fails.

### Decide when to measure again

- `case.run(circuit)` measures all declared targets and ignores expectations. Targets in `expected` are observed automatically. Use `observe` for additional ones.
- A read-only `Record` keeps one settled sample per step, even with no checks. Read `actual.samples[step]` or use `actual.sequence` for a copy of the plan without expectations. The record belongs to the revision and dependencies at startup.
- `actual.check(case)` can check the same inputs or a shorter matching prefix and a subset of targets. `report.trace` and `report.to_dict()` cover that selection. `report.samples` keeps all original signals for that interval. `report.record` keeps the full run.
- To include the driver of Q, build `more = case.with_observed(("driver", "Q"))` and run `more.run(circuit)`. Observing a pin and observing its driver are separate queries. Each `run(circuit)` and `check(circuit)` starts a fresh simulation. Rerun after editing the circuit.

| Error from `actual.check(case)` | What to check |
| --- | --- |
| `INPUTS` | Startup inputs, write order and grouping must match |
| `DURATION` | The requested plan extends beyond the recording |
| `NOT_OBSERVED` | The recording lacks that target |
| `WIDTH` | The expected value is too wide |

If a measurement cannot complete, `run` raises `SDKError`. A binding problem in `check` produces an incomplete report with `report.record is None`. Automatic-width probes use the measured bits to determine width. An unconnected probe without a bit string gives `UNRESOLVED`.

## Make several writes in one step

This script builds a register in a blank project. The clock rises while D is 6. Then D changes to 9 and reset clears Q, all in one step. The reference function predicts Q using only the inputs.

Check the end of the step first. Then confirm that the single rising edge really stored 6 before reset erased it.

```python
from vibelogisim import Project, Sequence

def reference(steps):
    q = 0
    for step in steps:                        # Include step 0
        for action in step.actions():
            if action.rising("C"):
                q = action.before["D"]
            if action.after["Reset"]:
                q = 0
        yield {"Q": q}

plan = Sequence.from_steps(
    inputs={"D": 6, "C": 0, "Reset": 0},
    steps=[({"C": 1}, {"D": 9}, {"Reset": 1})],
    observe=["Q"],
)
case = plan.with_reference(reference)
with Project.new() as doc, doc.edit() as draft:
    c = draft.main
    reg = c.place("Register", (300, 100), library="#Memory", width="8", trigger="rising")
    c.connect(c.input("D", (60, 100), width=8), reg["d"])
    c.connect(c.input("C", (60, 160)), reg["clock"])
    c.connect(c.input("Reset", (60, 220)), reg["clear"])
    c.connect(reg.out, c.output("Q", (400, 100), width=8))
    actual = case.run(c, actions=True)

assert actual.check(case).status == "passed"
assert actual.trace("Q") == (0, 0)
edge, = (e for e in actual.actions() if e.drive.rising("C"))
assert (edge.drive.tick, edge.drive.index) == (1, 1)
assert edge.drive.before["D"] == edge.after["Q"] == 6
```

### Inspect the plan and the measured actions

- `plan.actions()` lists external input batches. `step.actions()` restricts them to one step. Each action has a step number `tick`, a batch number `index` starting at 1, the assigned `values` and all inputs `before` and `after`. A simultaneous batch has one pair of states.
- `with_reference(fn)` calls the function once to create a new plan. It sees steps with empty `step.expected` and yields one dictionary per step, including step 0. Use `{}` to skip a check. It **replaces all expectations**, retains observed targets and adds new targets. JSON stores the results. Keep the function to recalculate after changing inputs.
- `run(c, actions=True)` or `check(c, actions=True).record` also keeps the stable samples on each side of a tick or write. A built-in clock adds an action before external writes at each nonzero step, with `index == 0` and `values is None`. Intermediate propagation is excluded. Without `actions=True`, iterating measured actions raises `NOT_RECORDED`.
- Read `edge.before["Q"]` and `edge.after["Q"]` as integers. On `UNKNOWN`, inspect `edge.after.bits("Q")` for raw bits. Use `edge.after.sample` for the original sample. For decisions during a run, use [events and responders](events.md).

### Keep earlier checks when extending a plan

Continue with `plan` and `reference` above. Keep the entire step containing the first rising edge, including the later reset. Add two steps that release reset and capture 9.

```python
old = plan.with_expected("Q", {1: 0})
first = next(a for a in old.actions() if a.rising("C"))
continued = old.replace_after(
    first.tick,
    steps=[{"C": 0, "Reset": 0}, {"C": 1}],
    reference=reference,
)
assert [dict(s.expected) for s in continued.steps()] == [{}, {"Q": 0}, {"Q": 0}, {"Q": 9}]
```

`replace_after` preserves the checks through the chosen step, including a cut at step 0. The reference runs from step 0 to rebuild its state. Only new steps receive its predictions. Omit `reference` to add just the inputs, or use `prefix(t)` to stop at step `t`.

## Check an output by name

A saved JSON plan can refer to a uniquely labeled output in the selected circuit. This one expects Q to take 6 at the rising edge and hold it when D changes.

```json
{
  "ticks": 2,
  "inputs": {"D": 6, "Clock": 0},
  "events": [
    {"tick": 1, "input": "Clock", "value": 1},
    {"tick": 2, "input": "D", "value": 9}
  ],
  "watches": [{"pin": "Q", "expected": [{"tick": 1, "value": 6}, {"tick": 2, "value": 6}]}]
}
```

Choose one target form per watch. Each resolved port can appear only once.

| Target | How it resolves |
| --- | --- |
| `"pin": "Q"` | Follows a moved output by name. A missing, renamed, ambiguous or input pin prevents completion |
| `"driver": "Q"` | Finds the current unique driver of the entire bus in order. Floating, multiply driven or reordered wires can give `UNRESOLVED` |
| `"component": "c230_100", "port": 0` | Reads the specified internal terminal in this definition |

Select the definition with `--circuit` on the command line or open it in the desktop and choose the case checker.

## Reproduce a failure inside a register

Use `bank.circ` from the [register bank example](#test-two-edge-choices-with-one-run). R17 samples on the falling edge. Test the requirement that it store 6 on the rising edge and hold it. Save the plan, replay the first mismatch and try changing the trigger in a draft.

```python
from vibelogisim import Project, Sequence

with Project.open("bank.circ") as project:
    cell = project.main.one(label="R17").definition
    reg = cell.one("Register")
    case = Sequence({
        "ticks": 3,
        "inputs": {"D": 6, "Clock": 0},
        "events": [
            {"tick": 1, "input": "Clock", "value": 1},
            {"tick": 2, "input": "D", "value": 9},
            {"tick": 3, "input": "Clock", "value": 0},
        ],
        "watches": [{
            "component": reg.id, "port": reg.out.index,
            "expected": [{"tick": t, "value": 6} for t in (1, 2, 3)],
        }],
    })
    case.save("rise.json")
    before = case.check(cell)
    assert [row.value for row in before.rows] == [0, 0, 9]
    failure = before.failed[0].failure()
    assert failure.port(project) == reg.out
    failure.replay(project, limit=0)

    with project.edit() as draft:
        trial = draft.circuit(cell.name)
        trial.one("Register").update(trigger="rising")
        after = Sequence.load("rise.json").check(trial)
        changes = before.compare(after)
        assert [change.after.tick for change in changes.fixed] == [1, 2, 3]
        assert after.status == "passed" and not changes.regressed
```

The original readings are 0, 0 and 9. All three checks pass in the draft. Closing the draft discards the change and leaves `bank.circ` unchanged. This checks the definition used by R17. Test the whole bank separately to verify its wiring.

### Run the saved plan elsewhere

Run the following command against the original file. It reports the original failures and exits with status 1. Replace `Falling4` with the actual `cell.name` for another definition. Add `--before old.circ` to compare revisions.

```sh
vibelogisim check bank.circ rise.json --circuit Falling4 --json
```

- `case.save(path)` creates a file or raises `FileExistsError`. To replace a generated file after writing succeeds, use `overwrite=True`. The same applies to `Vectors` and `CircuitTest`.
- `Sequence.load(path)` reads UTF-8 JSON. Duplicate fields, extra fields, out-of-range values and duplicate assignments are rejected. A sequence stores the inputs, observations and expectations. Choose the project and circuit when running it. `case.to_dict()` returns an editable copy.
- On a [desktop connection](desktop.md), use `desk.inspect(cell.name).check_timing(case)`. For samples you can locate and [replay](evidence.md), use `case.check(doc.circuit(cell.name))` on an authorized snapshot.

## Extend a plan or edit its checks

Test whether Q holds 6 between two rising edges while D changes twice. The second edge should store 9. Then try a shorter sequence and an alternate expectation for the original five steps.

```python
from vibelogisim import Project, Sequence

hold = Sequence.from_steps(
    inputs={"D": 6, "Clock": 0},
    steps=[{"Clock": 1}, {"D": 8}, {"D": 9}, {"Clock": 0}, {"Clock": 1}],
    expected={"Q": {1: 6, 2: 6, 3: 6, 4: 6, 5: 9}},
)
hold.save("hold.json")
case = Sequence.load("hold.json")
edge = next(p for p in case.steps() if p.rising("Clock") and p.before_change("Clock")["D"] == 6)
trial = case.prefix(edge.tick).append({"D": 2}, expected=edge.expected)
trial = trial.append({"Clock": 0}, expected={"Q": 6}).append({"Clock": 1}, expected={"Q": 2})
assert [p.tick for p in trial.steps() if p.rising("Clock")] == [1, 4]

# Reuse all five steps to test whether Q follows D.
follow = case.with_expected("Q", {2: 8, 3: 9, 4: 9})
assert follow.to_dict()["events"] == case.to_dict()["events"]
```

| Method | What changes |
| --- | --- |
| `case.with_initial(Enable=1)` | Adds or updates a startup input |
| `case.prefix(t)` | Keeps steps 0 through `t`, where `0 <= t <= case.ticks` |
| `case.append(..., expected={...})` | Adds one step with optional expectations |
| `case.with_expected("Q", {2: 8})` | Sets the selected checks and keeps the other expectations |

Each method returns a new sequence. `append` and `with_expected` use targets already observed by the plan.

### Inspect the inputs at an edge

`case.initial` gives the startup values. `case.ticks` is the last step number. `case.steps()` includes step 0 and steps without writes. For a step `p`, inspect `p.before`, `p.batches` and `p.inputs` for the inputs before, during and after the step.

For `({"EN": 1}, {"Clock": 1}, {"CLR": 0})`, `p.before_change("Clock")` includes the EN write and excludes the later CLR write. It also excludes assignments in the clock's own batch and raises an error if the step never sets Clock.

`p.rising(name)` and `p.falling(name)` test external changes from 0 to 1 and 1 to 0. If data changes after the clock edge, combinational outputs may follow the newer data while a register retains the earlier value. For simultaneous writes, verify the actual stored value in simulation.

`p.expected` contains only declared checks for that step. Index by `"Q"`, `("driver", "Q")` or `(reg.id, reg.out.index)`. To observe without checking, set `observe=["Q"]` and use `case.run(circuit).trace("Q")`.

## How one step runs

1. Set all named input pins together before the first propagation. For a circuit with no inputs the JSON may omit `inputs`. An external clock starting high does not create a rising edge.
2. At step 0, apply any `at_zero` batches. At later steps, advance the built-in clock once if present, then apply the batches in order. Each batch is one [sim.set](events.md) and settles before the next. Key order inside a batch has no effect.
3. Sample after the last batch. `report.samples[0]` through `report.samples[case.ticks]` include every completed step. Use `sample.bits("c230_100:0")` for an observed component ID and port.

| Order | One item in `steps` | Equivalent extension |
| --- | --- | --- |
| Together | `{"D": 9, "Clock": 1}` | `case.append({"D": 9, "Clock": 1})` |
| Data first | `({"D": 9}, {"Clock": 1})` | `case.append({"D": 9}, {"Clock": 1})` |
| Clock first | `({"Clock": 1}, {"D": 9})` | `case.append({"Clock": 1}, {"D": 9})` |
| No writes | `()` | `case.append()` |

In JSON, use one event `{"tick": 1, "values": {"D": 9, "Clock": 1}}` to write both together. For two writes, use `{"tick": 1, "input": "D", "value": 9}` followed by `{"tick": 1, "input": "Clock", "value": 1}`. Each event uses one form. `values` must be nonempty.

Without a built-in clock, `report.clocked` is false. `row.tick` advances with the plan while `row.sample.ticks` stays at 0. That is why `limit=0` can replay the R17 failure. The initial values and ordered input batches still matter.

## Read the results

Use `trial` from the [extended plan](#extend-a-plan-or-edit-its-checks) and the original `bank.circ`.

```python
with Project.open("bank.circ") as project:
    report = trial.check(project.main.one(label="R16").definition)
# Include step 0 and steps without expectations. Slice by step index.
q = report.trace("Q")
assert q[1:5] == (6, 6, 6, 2)
```

`report.trace(target)` begins at step 0. Use the same target as in the plan, such as `("driver", "Q")`. Unknown or erroneous bits give `None` in integer traces and fail integer checks. Use `bits=True` to retain `x` and `e`. An unobserved target or incomplete run raises an error.

| `report.status` | Meaning |
| --- | --- |
| `passed` | Every requested check matched |
| `failed` | At least one measured value disagreed |
| `unchecked` | The measurement completed without any expectations |
| `incomplete` | Check `report.error` for missing inputs, ports or a width mismatch |

Propagation errors raise `SDKError`. Each item in `report.rows` has a step, query, resolved component and port, expected value, raw bits, integer value, status and sample. `passed` and `total` are counts. `failed` and `unavailable` list mismatches and missing measurements.

### Compare two reports

`before.compare(after)` pairs checks by step and original query. Named output and driver queries follow moved pins. Check `fixed`, `regressed`, `kept` and `still_failed` for outcomes. Each change has `before`, `after` and `reason`.

Inspect `incomparable` for added or removed checks, changed expectations, different input histories through that step, circuit or port changes, different dependencies or different engines. Removing a failing check cannot count as a fix.

Across revisions, a raw terminal address also needs the same whole-bus connections to named pins. A missing or changed connection gives `ADDRESS`. When you explicitly want to compare a fixed location, `before.compare(after, by_address=True)` skips that wiring check while still checking the component type, label and port.

`report.to_dict()` exports `checks`, `samples` and `targets` with the queries and their resolved ports. `changes.to_dict()` exports paired results. Use `row.failure().to_json()` to share one mismatch from a specific revision.

## Plan limits

| Where the plan runs | Steps after 0 | Ports | Sampled values | Input changes |
| --- | --- | --- | --- | --- |
| Standalone `Sequence` | 0–2,048 | 1–128 | 8,192 | 4,096 |
| Desktop JSON file, up to 512 KiB | 1–2,048 | 1–128 | 8,192 | 4,096 |
| Direct desktop check or display | 1–128 | 1–12 | 512 | 64 |

Count samples as `(ticks + 1) × ports`. Each input key in a batch counts as one change. Assign an input at most once per step and give at most one expectation per port per step. Use unsigned values that fit their widths. A plan accepts up to 128 input pins and pin labels up to 128 UTF-8 bytes.

Desktop case checks require an expectation for each watched port. A direct request allows up to 64 expectations. With an edit proposal, use at most 4 ports, 16 input changes and 16 expectations.

[Clock example](sequence.md) · [Events and devices](events.md) · [Getting started](README.md) · [API reference](api.md)
