# Circuit SDK quick reference for AI agents

[中文](zh/agent.md)

Read this page offline with `vibelogisim guide agent`. For a signature or a working script, try `vibelogisim guide Circuit.connect` or `vibelogisim guide examples/repair`.

- **New** — Set pin names, widths, clock edges and expected outputs first. Use Python 3.10+ with `python -m pip install vibelogisim`.
- **Saved** — Start with `vibelogisim inspect design.circ --json`. Check the main circuit, pins and libraries. Review third-party JARs before trusting them to execute code.
- **Unsaved** — With desktop access enabled, use `vibelogisim live list --json` and [attach to the window](desktop.md). Let the window save. If access fails, stop to avoid editing a stale copy.

## Connect ports on the 10-unit grid

- **First wire** — `c.connect(src, dst)` takes two ports. Let it route, or choose a bend column with `x=120` or row with `y=80`. For literal coordinates only, use `c.wire(start, bend, end)`.
- **Branch** — `tap_x=110` must hit one existing horizontal run. Use `tap_y` on a vertical run. Avoid corners. For multiple hits, specify `tap=(110, 80)` exactly.
- **Exact bends** — Use `via=[(110, 160), (210, 160)]` as a keyword. You can add `tap`. Omit `x`, `y`, `first`, `tap_x` and `tap_y`. If a bend hits another part or wire, move it or retry without hints.

## Build a half adder and test every input

In an empty directory, save this as `build.py`. Run `python build.py` to produce `half.circ`. The expected bits come from integer addition. The same four cases check the draft and the reopened file.

```python
from vibelogisim import Project

def verify(doc, monitor=False):
    if not (report := doc.check()).ok:
        raise ValueError(report.diagnostics)
    with doc.simulate(engine="rust") as sim:
        for a, b in [(0, 0), (0, 1), (1, 0), (1, 1)]:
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

Read the JSON before changing the design. For these commands, 0 means success, 1 a failed or incomplete check, and 2 a usage, file or execution error.

- Inspect `diagnostics` for wiring errors. For behavior, add a [case file](projects.md) or test independent expectations. A successful `diff` can report changes.
- To [rewire](changes.md) Copy, get a fresh snapshot. Use `y = c.pin("Copy")[0]`, then `c.replace_input(y, c.signal("Sum"))` and `before.assert_preserved(c, rewire=y)`. Test again.
- `p.apply(d)` changes the open project. Closing an unapplied draft discards it. Use `p.save("new.circ")` for a new sibling file. A bare `p.save()` writes back to the current file.

## Find the right port or instance

`c.place` without `library` looks for a local subcircuit. For built-ins, keep the `#` and pass attributes as strings. Read `part.ports`, `port.location` and `port.width`. Reacquire ports after edits.

| Library and part | Attributes | Ports on the returned part |
| --- | --- | --- |
| `#Gates` AND Gate, XOR Gate | `inputs="2"` | `.inputs[0]`, `.inputs[1]`, `.out` |
| `#Wiring` Constant, Splitter | `width="4", value="0xa"` or `incoming="2", fanout="2"` | Constant `.out` or splitter `["trunk"]`, `.branch(0)` |
| `#Arithmetic` Adder | `width="4"` | `[0]` A, `[1]` B, `[2]` sum, `[3]` carry in, `[4]` carry out |
| `#Memory` Register | `width="8", trigger="rising"` | `["d"]`, `["q"]`, `["clock"]`, `["enable"]`, `["clear"]`, `["chipSelect"]`, `["preset"]` |
| `#Memory` RAM | `addrWidth="4", dataWidth="8", bus="separate"` | `["address"]`, `["dataIn"]`, `["dataOut"]`, `["store"]`, `["load"]`, `["chipSelect"]`, `["clear"]`, `["clock"]` |
| `#Plexers` Multiplexer | `select="1", width="4", enable="false"` | `[0]` and `[1]` data, `[2]` select, `[3]` out |

- [Reuse](reuse.md) — Add pins to `unit = d.add_circuit("Unit")`. Place `part = c.place(unit, (600, 200))`. Access pins by name, e.g. `part["D"]`. Editing the definition affects every instance.
- [Displays](peripherals.md) — `screen = c.peripherals.pixel_screen((600, 80))` or `c.peripherals.text_screen((600, 80))`. Use `screen.signals["Addr"]` and keys `Data`, `WE`, `Clk`, `Clr`. Read `sim.vram(screen)[y * width + x]`.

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

- **Timing** — Set inputs before the active edge. For an input pin named Clk, call `sim.set(Clk=0)` then `sim.set(Clk=1)` for a rising edge. For a [built-in clock](sequence.md), `sim.tick(1)` advances one tick, which can be shorter than a cycle.
- Use `sim.bits("Q")` for unknown or error bits. Check [memory](events.md) and [display contents](peripherals.md) on the intended instance before advancing again.
- Report the saved path, inputs, expected and observed outputs, and any untested cases. For a project with assets or libraries, use `p.export("project.zip")` and [verify the extracted entry](export.md).
