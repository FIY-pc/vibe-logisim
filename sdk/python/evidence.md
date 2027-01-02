# Save and replay simulation readings

[中文](zh/evidence.md)

Use a `Capture` for a series of readings or a `Failure` for one mismatch with a known expectation. To replay after closing the project, **save the circuit first and measure the saved file**. Keep that file in its original location.

## Share three readings at the same tick

Copy [register.circ](examples/register.circ) into an empty working directory. The file is next to `rows.py` in the installed examples. Find its folder with `vibelogisim guide --json`.

Run this script to write 9, assert reset and release it. Save all three readings of Q.

```python
from vibelogisim import Capture, Project

with Project.open("register.circ") as doc:
    with doc.simulate(initial={"D": 0, "Enable": 1, "Reset": 0}) as sim:
        sim.set(D=9)
        written = sim.tick()
        held = sim.set(Reset=1)
        released = sim.set(Reset=0)

Capture([written, held, released], signals=["Q"]).save("readings.json")
```

Run the next script in the same directory. It reads the saved values offline, then opens the original circuit to replay every saved bit at each stop. The Node SDK can also read this capture.

```python
from vibelogisim import Capture, Project

data = Capture.load("readings.json")
for point in data.samples:
    print(point.ticks, point.source.batch, point.read("Q"))

with Project.open("register.circ") as doc:
    again = data.replay(doc, limit=1, max_batches=3)
    assert [s.read("Q") for s in again.samples] == [9, 0, 0]
```

```text
1 1 9
1 2 0
1 3 0
```

The columns are tick, input batch and Q. All three stops occur at T1. Even the two zeros come from different batches.

To locate the original output pin, continue in the second script.

```python
with Project.open("register.circ") as doc:
    assert data.samples[0].port(doc, "Q").component.label == "Q"
```

### Choose what to save

- Keep the samples in the order you need, including repeats. `Capture([sim.sample])` saves just the current stop. Grouping by tick would lose information here.
- Omitting `signals` keeps every observed signal. Selecting aliases narrows the readings. **Review the file before sharing** because it still contains the input bindings, startup values and inputs needed to reach each stop. `save` protects existing files by default.
- To include readings in your own file, store `data.to_dict()` and load it with `Capture.from_dict(value)`. For JSON text use `to_json()` and `from_json(text)`. Keep labels, expectations and grouping rules in your own fields.

### Check which readings belong together

A capture groups samples by `source.run` and `source.epoch`. Samples in each group must have consistent bindings and share an ordered input history. Replay starts one simulation per group and returns new samples in your selected order.

If your test requires a particular starting state or a pair of readings from the same run, check `source.initial`, the sample count and both identifiers. Two independent runs can each replay successfully.

## Trace a bit to its wire

Continue with `data` from the second script. Q started at `1001` in the capture. Two selected bits both read 1. Keep their original indices while slicing or combining them, then resolve a [Bit](api.md#bit) in the original drawing.

```python
word = data.samples[0]
parts = word.select_bits("Q", [3, 0, 3])
first, second = parts[1:]
assert first.value == second.value == "1"
assert (first.index, second.index) == (0, 3)
with Project.open("register.circ") as doc:
    bit = second.resolve(doc)
    assert bit.index == 3
    assert any(b.port.component.kind == "Register" for b in bit.contacts)
```

- `word.bit("Q", 0)` is the least significant bit, the rightmost character of `word.bits("Q")`.
- `word.select_bits("Q")` starts at bit 0. Supplying indices preserves their order and duplicates. Each `.index` is the position in the original signal. The raw `.value` can be `0`, `1`, `x` or `e`.
- To transfer a selection, save the capture plus each sample's position, `.signal` and `.index`. Rebuild it with `data.samples[i].bit(name, index)`. Use the design specification to decide which bit order you expect.

## Save one reproducible failure

Create a [register bank](examples/register_bank.py) in a fresh directory.

```sh
vibelogisim run --example register_bank bank.circ
```

R17 samples on falling edges. Suppose the test expects every register to capture 6 on a rising edge. The data and clock writes all occur at T0, so their order matters. Save the mismatch at the second input batch.

```python
from pathlib import Path
from vibelogisim import Project

with Project.open("bank.circ") as p:
    reg = p.main.one(label="R17").inside.one("Register")
    inputs = {"d": p.main.pin("D17"), "clk": p.main.pin("Clock")}
    with p.simulate(drives=inputs, observe={"q": reg.out}) as sim:
        sim.set(d=6, clk=0)
        hit = sim.set(clk=1)
        sim.set(clk=0)

    assert (hit.ticks, hit.source.batch, hit.bits("q")) == (0, 2, "0000")
    report = hit.failure("q", expected=6)
    Path("failure.json").write_text(report.to_json(), encoding="utf-8")
```

Run this in another Python process in the same directory. It finds the failing register port and reproduces the original bits in a new run.

```python
from pathlib import Path
from vibelogisim import Failure, Project

report = Failure.from_json(Path("failure.json").read_text(encoding="utf-8"))
with Project.open("bank.circ") as p:
    target = report.port(p)
    print(target, report.expected, report.actual)
    again = report.replay(p, limit=0)
    assert again.source.run != report.source.run
    assert again.bits("q") == "0000"
```

`sample.failure(name, expected)` requires an unsigned value that fits the signal width and differs from the reading. The JSON keeps the actual bits, including unknown `x` and error `e`, the target and its input history. Check names and values before sharing. File paths appear as digests. Desktop credentials and live controls are excluded.

## What a sample remembers

Sample equality uses `ticks` and `signals`. Use `sample.source` to tell where a reading came from.

| Field | What to check |
| --- | --- |
| `document`, `revision`, `dependencies` | Project identity, measured revision and libraries |
| `circuit`, `engine` | Entry circuit and engine that ran |
| `run`, `epoch` | Run ID and number of restarts, beginning at 0 |
| `initial` | Inputs applied before the first propagation, separate from step-zero events |
| `batch`, `batches` | Successful writes since restart and ordered pairs of tick and simultaneous inputs |
| `drives`, `observe[name]` | Input aliases and the instance path, component ID and port for an observation |

Samples share earlier input history. Reading `batches` expands it on demand. Clock ticks alone do not create a batch.

A root input in `drives` uses a component ID. For a nested button, the path lists each placement ID followed by the button ID. `Failure` uses JSON version 3 for nested drives. Root-only drives use version 2 with initial values and version 1 without them.

<a id="复验的边界"></a>

## Replay limits

Supply the original document to `port` and `replay`. Both check identity, revision and dependencies.

| Error | What changed |
| --- | --- |
| `REFERENCE` | Different document, including an identical file at a new normalized path |
| `STALE_REVISION` | Different circuit revision |
| `LIBRARIES` | Different dependencies |
| `REPLAY_LIMIT` | Requested ticks or input batches exceed the budget before replay starts |
| `REPLAY_MISMATCH` | Replay could not reproduce the saved stop or bits |

Drafts, unnamed projects and [desktop snapshots](desktop.md) retain their own identities. `replay` starts from power-on using the recorded engine, repeats the inputs and checks the saved bits. It leaves the document and existing runs untouched.

Set `limit` to the total number of built-in ticks you allow. `max_batches` defaults to 4,096. A capture sums the cost of reaching each group's last stop. Neither budget bounds elapsed time.

A successful replay confirms that the observed bits recur, even if they failed the original check. External replies are replayed as inputs. To test a changed circuit or responder, rerun the experiment or [timing plan](sequence.md). To try another input from the same stop, [fork a sample](continuity.md).
