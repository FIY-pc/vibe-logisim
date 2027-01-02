# Add a branch to an existing signal

[中文](zh/construction.md)

Give an inverter a second output, `Copy`, that follows `A`. Check that `Y` still inverts `A` and save the result as a new file.

## Try it on an inverter

Copy [inverter.circ](examples/inverter.circ) into an empty working directory. With the installed package, `vibelogisim guide examples/inverter --json` gives the path to `inverter.py`. The circuit is next to that script.

```python
from vibelogisim import Project

def monitor(c, name, position):
    src = c.signal(name)
    copy = c.output("Copy", position, width=src.width)
    c.connect(src, copy)
    return copy

with Project.open("inverter.circ") as doc, doc.edit() as draft:
    c = draft.main
    before = c.snapshot()
    copy = monitor(c, "A", (280, 180))
    assert c.same_net(c.signal("A"), copy)
    before.assert_preserved(c)
    with draft.simulate() as run:
        for a in (0, 1):
            sample = run.set(A=a)
            assert sample.read("Copy") == a
            assert sample.read("Y") == 1 - a
    doc.apply(draft)
    doc.save("branch.circ")
```

To preview the change, omit `apply` and `save`. Closing the draft discards unapplied edits. On a file project or draft, `source()` returns the XML for that revision. If you have the [Java compatibility runtime](projects.md#when-you-need-java), call `draft.picture("branch.png")` before applying to inspect the layout.

For an [authorized desktop window](desktop.md), use `Project.attach` and check the result of `doc.apply(draft)`. The window controls saving. Omit the file project's `doc.save(...)` call.

## Find a source port

- `c.signal("A")` finds a usable port by a unique input or connected output pin label. Each bit needs one driver. The SDK prefers a driver with matching width and bit order, then a matching splitter or tunnel port. On the same wire, it prefers a port near the named pin.
- `c.signal("Data", bit=2)` selects bit 2. Add a splitter first if no port exposes just that bit.
- `c.pin("Data")[0].drivers` shows drivers and bit mappings. `.source` requires a single full-width driver in the same order. Use `src.component` to inspect the component at the chosen port.

`c.input` and `c.output` return ports inside the definition. `c.place` returns a component. For example, after `gate = c.place("AND Gate", (420, 200), library="#Gates", inputs="2")`, use `gate.inputs[0]` and `gate.out`. A named port can be selected with `part["D"]`.

`part.ports` gives each port's `index`, `role`, `tooltip`, `direction`, `width` and `location`. Before editing, check `part.properties()` for the effective `value`, `editable` flag and `choices` of each property, including defaults. Values use the file's string format. An empty choice list still requires valid input. Unrecognized fields from the original remain in `part.attributes`. Select ports again after reconfiguring the component.

## Choose a branch point or bend

Use **one** of these lines in `monitor`. The first lets the router choose, the second branches at x = 130, and the third also bends at y = 150 and x = 240. Use multiples of 10, including negative coordinates.

```python
c.connect(src, copy)
c.connect(src, copy, tap_x=130)
c.connect(src, copy, tap_x=130, y=150, x=240)
```

| Option | How it routes |
| --- | --- |
| `tap_x` or `tap_y` | Select a horizontal wire crossing the given column or a vertical wire crossing the given row. The branch starts perpendicular to the wire. With `tap_x` the first bend goes to `y`, with `tap_y` to `x`. |
| `tap=(x, y)` | Choose one point if several match. An existing T-junction can use its free side. Ports, unconnected crossings and four-way junctions are unavailable. The remaining path is automatic unless specified. |
| `first="horizontal"` or `first="vertical"` | Set the first direction from a port or an explicit `tap`. Use this to order `x` and `y` when you specify both. Omit it with `tap_x` or `tap_y`. |
| `x` or `y` | Choose a column or row for a turn. The target still follows its port when you rerun the function. If all bends collapse to a straight line, the router handles the remaining path. |

Reuse a coordinate such as `column = c.pin("Y").location[0] - 20` across several routes. For a complete path, give bends from source to target, for example `c.connect(src, copy, tap=(130, 100), via=[(130, 180)])`. Use `via` without `first`, `x`, `y`, `tap_x` or `tap_y`.

`src.wires` follows physical junctions. It stops at the local side of a tunnel and stays on the same wire at unconnected crossings. Each segment has `start` and `end`. You can draw directly by coordinates with `c.wire((130, 100), (130, 180), (280, 180))`.

## Route several wires together

Place components and text before routing. This example previews two branches on the original circuit.

```python
from vibelogisim import Project

with Project.open("inverter.circ") as doc, doc.edit() as draft:
    c = draft.main
    a, b = c.signal("A"), c.signal("Y")
    p = c.output("CopyA", (280, 220))
    q = c.output("CopyY", (280, 160))
    with c.route() as r:
        r.connect(b, q)
        r.connect(a, p, tap_x=130)
    assert c.same_net(a, p) and c.same_net(b, q)
```

The router reserves specified paths first and tries several orders for automatic connections when the block exits normally. A failure leaves none of the batch's wiring behind.

- Queue up to 128 connections and a total of 1,000,000 grid steps of new wire. Use ports and taps from the start of the batch. Start another batch to branch from a new wire.
- For an occupied input, queue [`r.replace_input(target, source)`](partial.md#replace-and-add-in-one-batch) alongside `r.connect(source, target)`. Both accept the same routing options.
- Check the resulting layout. Automatic routing tries to avoid text but can still cross it.

## Make room below the circuit

Before adding components, find the lowest edge of any body or wire and leave at least four grid steps below it. `part.bounds` gives x, y, width and height.

```python
edges = [y + h for _, y, _, h in (part.bounds for part in c.components)]
edges.extend(y for w in c.wires for _, y in (w.start, w.end))
top = ((max(edges, default=0) + 9) // 10 + 4) * 10
```

For example, place the extra output with `monitor(c, "A", (280, top + 40))`. Constrain only the routes that need a particular path.

## Check the original drawing

`before.assert_preserved(c)` checks the same named sheet for changes to existing components, properties, wire coverage, bit connections, drivers and dependencies. Subdividing a wire, adding a load or branch, and building a separate circuit region are allowed. Take the snapshot after any intentional text edits or moves.

For file projects, `c.snapshot(other_definitions=True)` also protects sibling definitions. See [insert a gate and compare versions](changes.md) for `before.diff(c)` and `before.assert_preserved(c, rewire=target)`. If bit connections are unresolved or widths conflict, use [local checks](partial.md) first.

Check behavior with distinct inputs and review readability separately. With the Java runtime and a measured row from this draft revision, `draft.picture("preview.png", row=report.rows[0])` renders the readings. Choose an unused filename.
