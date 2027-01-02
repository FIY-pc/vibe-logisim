# Circuit SDK quick reference for AI agents

[中文](zh/agent.md)

Use `vibelogisim guide agent` for this page offline. Look up a signature with `vibelogisim guide Circuit.connect` or read a complete script with `vibelogisim guide examples/repair`.

## Choose what to edit

- **New circuit** — Agree on pin names, widths, clock edges and expected outputs. Install with `python -m pip install vibelogisim` in a Python 3.10+ environment.
- **Saved file** — Run `vibelogisim inspect design.circ --json` first. Check the main circuit, pins and libraries. Loading third-party JARs can execute code. Review them before granting trust.
- **Unsaved work** — With desktop access enabled, use `vibelogisim live list --json` and [attach to the intended window](desktop.md). The window owns saving. If access fails, stop to avoid editing a stale disk copy.

Run `vibelogisim guide --json` to locate installed guides and examples. Use `vibelogisim guide agent --lang zh` to read this guide in Chinese.

## Build a half adder and test every input

In an empty directory, save this as `build.py`. Run `python build.py` to produce `half.circ`. The expected bits come from integer addition. The same four cases check the draft and the reopened file.

```python
from itertools import product
from vibelogisim import Project

def verify(doc, monitor=False):
    report = doc.check()
    if not report.ok:
        raise ValueError(report.diagnostics)
    with doc.simulate(engine="rust") as sim:
        for a, b in product((0, 1), repeat=2):
            frame = sim.set(A=a, B=b)
            got = frame.read("Sum"), frame.read("Carry")
            expected = (a + b) % 2, (a + b) // 2
            if monitor:
                got += (frame.read("Copy"),)
                expected += (expected[1],)
            if got != expected:
                raise ValueError((a, b, got, expected))

with Project.new() as p, p.edit() as d:
    c = d.main
    a = c.input("A", (60, 80))
    b = c.input("B", (60, 220))
    xor = c.place("XOR Gate", (260, 100), library="#Gates", inputs="2")
    carry = c.place("AND Gate", (260, 200), library="#Gates", inputs="2")
    c.connect(a, xor.inputs[0])
    c.connect(b, carry.inputs[1])
    c.connect(a, carry.inputs[0], tap_x=110)
    c.connect(b, xor.inputs[1], tap_x=160)
    c.connect(xor.out, c.output("Sum", (400, 100)))
    c.connect(carry.out, c.output("Carry", (400, 200)))
    verify(d)
    p.apply(d)
    p.save("half.circ")

with Project.open("half.circ") as p:
    verify(p)
```

## Add a branch without disturbing the original

To create both files in one run, append this block to `build.py` **before** running it in a fresh directory. The extra output must follow Carry for every input.

```python
with Project.open("half.circ") as p, p.edit() as d:
    c = d.main
    before = c.snapshot(other_definitions=True)
    copy = c.output("Copy", (400, 300))
    c.connect(c.signal("Carry"), copy, tap_x=320)
    before.assert_preserved(c)
    verify(d, monitor=True)
    p.apply(d)
    p.save("monitor.circ")

with Project.open("monitor.circ") as p:
    verify(p, monitor=True)
```

```sh
vibelogisim inspect half.circ --circuit main --json
vibelogisim check monitor.circ --json
vibelogisim diff half.circ monitor.circ --json
```

For these three commands, exit 0 means success, 1 means a failed or incomplete check, and 2 means a usage, file or execution error. Read the JSON before deciding what to fix.

- `check` finds wiring errors. Inspect `diagnostics` for affected circuits and ports. For a functional test, add a [case file](projects.md) or run independent expectations as above.
- A successful `diff` may contain changes. Here only the new output and its wiring should change.
- To [rewire one input](changes.md), start a fresh draft and snapshot of `monitor.circ`. To make Copy follow Sum, use `y = c.pin("Copy")[0]`, `c.replace_input(y, c.signal("Sum"))` and `before.assert_preserved(c, rewire=y)`. Test the new behavior before applying.
- `p.apply(d)` changes the open project. Closing an unapplied draft discards it. Use `p.save("new.circ")` for a new sibling file. A bare `p.save()` writes back to the current file.

## Find the right port or instance

| Need | Use |
| --- | --- |
| Place and route | Work on a 10-unit grid. Leave space for labels. Pin helpers return ports. `c.place` returns a component and takes string attributes. |
| Inspect geometry | Read `part.ports`, `part.bounds` and `part.properties()`. Reacquire ports after changing width or orientation. |
| Trace a bus | Check `c.pin("Data")[0].drivers`. Use `c.signal("Data", bit=2)` if a port exposes bit 2 (zero-based). Otherwise add a splitter. |
| Reuse logic | Create `unit = d.add_circuit("Unit")`, add its pins, then place it with `part = c.place(unit, (600, 200))`. Edits to the definition affect every instance. |
| Inspect one copy | Follow `part.inside` from the simulation root. For edits to one copy, see [specialization](reuse.md). |

## Review the layout and the settled state

The built-in PNG/SVG renderer works without Java and refuses to overwrite files. The first command draws the definition. Adding `--set` or `--ticks` runs a simulation. On a clocked design, `--ticks 4` advances four ticks.

```sh
vibelogisim render half.circ -o overview.svg --circuit main --scale 2
vibelogisim render half.circ -o both.png --set A=1 --set B=1
```

```python
from vibelogisim import Project

with Project.open("half.circ") as p:
    p.render("plan.svg", circuit="main", scale=2)
    with p.simulate(engine="rust") as sim:
        sim.set(A=1, B=1)
        sim.render("state.png", scale=2)
        assert (sim.ticks, sim.read("Sum"), sim.read("Carry")) == (0, 0, 1)
```

- `d.render("draft.svg")` previews an unapplied draft. Call `c.render("sheet.png")` on a circuit. Project and draft accept `circuit="Unit"` to select a definition.
- State rendering requires `engine="rust"`. Use `sim.render("inside.svg", circuit=part.inside)` for a placed instance. Rendering reads the current state without ticking. Check for label overlap, confusing crossings and reversed bit order.
- The separate `picture()` API, third-party Java parts and compatibility simulation require a JDK and matching Logisim JAR. See [runtime requirements](projects.md).

## Check timing and hand off

- A new run starts at power-on. On the [example register](sequence.md), call `sim.set(D=9, Enable=1, Reset=0)` before `sim.tick(1)`. A tick may be shorter than a clock cycle. `Sequence.from_rows` ticks before applying each later row.
- Use `sim.bits("Q")` for unknown or error bits. Check [memory](events.md) and [display contents](peripherals.md) on the intended instance before advancing again.
- Report the saved path, inputs, expected and observed outputs, and any untested cases. For a project with assets or libraries, use `p.export("project.zip")` and [verify the extracted entry](export.md).
