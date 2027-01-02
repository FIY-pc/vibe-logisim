# Try another input or compare circuit revisions

[中文](zh/continuity.md)

Run [continuity.py](examples/continuity.py) to try two experiments. First, branch from a register holding 1. Then compare two circuits that each pass three of four tests.

```sh
vibelogisim run --example continuity
```

| Goal | Method |
| --- | --- |
| Read a previous value, including unknown bits | `point.bits(name)` |
| Try a different next input on the same design | `point.fork(doc, limit=...)` |
| Reproduce a recorded mismatch | [Failure.replay](evidence.md#save-one-reproducible-failure) returns a new sample |
| Test a changed design | Rerun the test so any external models can respond to the new circuit |

## Branch from a sample

Raise CLK to store 1, then return CLK and D to 0. The register still holds 1. Try setting D to 1 in the new run and leave D at 0 in the original. The next rising edges capture different bits.

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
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
        point = s.set(CLK=0, D=0)
        assert point.ticks == 0 and point.read("Q") == 1

        with point.fork(draft, limit=0) as other:
            other.set(D=1)
            assert other.set(CLK=1).read("Q") == 1

        assert s.sample is point
        assert s.set(CLK=1).read("Q") == 0
```

Both runs stay at T0 because CLK is an input pin. The tick count and last inputs alone cannot tell you what the register stored.

`fork` starts an independent simulation from power-on. It replays every tick and input batch since the last restart, then checks every observed bit before returning the open run. The original run can continue or already be closed.

### When a fork can reproduce the state

- Use the same document, revision, dependencies and engine. Supply `limit` in built-in ticks. `max_batches` defaults to 4,096. Exceeding either budget raises `REPLAY_LIMIT` before replay begins.
- A fork needs a complete input history, at least one observation and matching readings. It reconstructs state by running the circuit. It cannot copy an arbitrary desktop RAM image or pending propagation events.
- Random sources, files and other external effects can leave hidden state different even when the observations match. A [responder](events.md#let-python-answer-a-request) can also have private state. `source.responders` lists the inputs it owns. Forking such a sample raises `EXTERNAL_STATE`. Run the experiment again with the model, or use `Failure.replay` to verify the recorded inputs.

## Compare two versions by input

Check Y against A AND B. The first circuit connects Y to A. The edit connects it to B. Both pass three rows, but a different input now fails.

```python
from itertools import product
from vibelogisim import Project, Vectors

spec = Vectors([
    {"inputs": {"A": a, "B": b}, "expected": {"Y": a & b}}
    for a, b in product((0, 1), repeat=2)
])
with Project.new() as project, project.edit() as draft:
    c = draft.main
    a = c.input("A", (70, 100))
    c.input("B", (70, 180))
    y = c.output("Y", (260, 100))
    c.connect(a, y)
    project.apply(draft)
    before = spec.check(project.main)
    with project.edit() as candidate:
        c = candidate.main
        c.replace_input(c.pin("Y")[0], c.pin("B").out)
        after = spec.check(c)

changes = before.compare(after)
assert before.passed == after.passed == 3
assert [x.inputs for x in changes.fixed] == [{"A": 1, "B": 0}]
for change in changes.regressed:
    print(dict(change.inputs), dict(change.after.expected), dict(change.after.actual))
```

```text
{'A': 0, 'B': 1} {'Y': 0} {'Y': '1'}
```

The printed values are the input, expected integer and measured bits. A = 1, B = 0 now passes. A = 0, B = 1 used to pass and now fails.

### Build an independent test table

1. Give `Vectors` rows with `inputs` and `expected` mappings, or load a JSON array. Include every uniquely labeled input and at least one output per row. Use integers from 0 through 2³² − 1 that fit each pin.
2. Each vector must be unique. Reordering keys cannot make a duplicate valid. The SDK copies the values, so later edits to the original list leave existing reports intact.
3. Call `spec.check(circuit)` on a project, draft or desktop snapshot. Each row starts from power-on with all inputs applied before the first propagation. For a continuous run, use [Sequence](sequence.md) or [simulate](events.md).

The engine defaults to `"auto"`. You can request `engine="rust"` or, with a matching compatibility runtime, `engine="compatibility"`.

### Read the differences

`report.rows` preserves input order. `passed` and `total` count rows. `failed` includes unknown or erroneous bits when compared with integers. For `unavailable` rows, inspect `row.error` for missing or ambiguous pins and width errors. Simulation errors raise `SDKError`.

`before.compare(after)` pairs rows by named inputs across your chosen files or revisions. Pin positions and column order can change. Each item has `before`, `after` and `reason`. A missing side is `None`.

| Group | Outcome |
| --- | --- |
| `fixed`, `regressed` | Newly passing or newly failing |
| `kept`, `still_failed` | Passed both times or failed both times |
| `incomparable` | Added or removed row, changed expectation, missing reading, different relevant width, dependencies or engine |

For a row with several outputs, inspect `change.fixed_outputs` and `change.regressed_outputs` even if the row is in `still_failed`. One output may improve while another breaks. Both lists are empty for incomparable rows. JSON uses `fixedOutputs` and `regressedOutputs`.

### Save a test or a result

- `spec.save(path)` creates a new file. Use `overwrite=True` to replace one. `Vectors.load(path)` reads UTF-8 JSON and rejects duplicate fields. `spec.to_list()` returns an editable copy. A connected desktop also accepts `page.check_vectors(spec)`.
- On a measured mismatch at Y, use `row.sample.failure("Y", row.expected["Y"])` even after the run closes. `report.to_dict()` and `changes.to_dict()` export summaries without live simulation state.

## Keep a desktop simulation running while editing

The [desktop](desktop.md) can preserve state for some edits. An independent Python simulation stays tied to its original revision. Take a fresh snapshot to check a changed drawing.

### Reroute wires

Adding a branch to an observed wire or rerouting around a component in a single edit can preserve the clock, registers and waveform history.

Keep the edits to wires on the same visible circuit, with automatic propagation settled and components and libraries unchanged. The desktop checks actual connections, port widths, visible segments and junctions. Joining a crossing, adding a port, deleting and restoring a wire in separate edits or leaving connectivity uncertain can restart the simulation.

### Change how an output is displayed

Suppose a register holds `0xc7`. Its output passes through an AND gate and a constant mask to a probe. Changing the mask from `0x7f` to `0xff` changes the probe from `0x47` to `0xc7` at the same instant. The register waits for the next rising edge even if the clock is high.

The desktop keeps the play or pause state. If an edit affects any recorded output, recording restarts for the whole group at the current instant. Otherwise it keeps the existing history.

This works with the built-in stable timing engine under these conditions.

- Edit one circuit's constant values, extension modes, comparator signedness, shift modes or XOR/XNOR rules. In every instance, each affected path must have a single driver, pass through combinational logic without feedback and end at a readout such as a pin, probe or LED.
- Keep component positions and interfaces unchanged. State preservation also requires a run with no earlier live rerouting.

A path to a register input, memory, latched display or splitter triggers a restart. Other backends and the original runtime do not preserve state this way. Extracting or copying a subcircuit does not transfer state by position.
