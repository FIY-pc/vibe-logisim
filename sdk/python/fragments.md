# Test part of a circuit in isolation

[中文](zh/fragments.md)

Two inverters share input `D`. In the full circuit they can only see the same value. Isolate them, drive their inputs with 1 and 0, then check the original wiring with `D=1`. This example starts with an empty project and writes no files.

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    c = draft.main
    source = c.input("D", (60, 120))
    a = c.place("NOT Gate", (190, 80), library="#Gates", size="20")
    b = c.place("NOT Gate", (190, 160), library="#Gates", size="20")
    c.connect(source, a.inputs[0])
    c.connect(source, b.inputs[0])

    probes = {"Y": a.out, "Z": b.out}
    part = c.fragment(a, b)
    assert len(part.inputs) == 2
    first, second = a.inputs[0], b.inputs[0]
    assert part.net(first[0]) is not part.net(second[0])
    assert part.net(first[0]).original == part.net(second[0]).original
    with part.simulate(drives={"A": first, "B": second}, observe=probes) as trial:
        test = trial.set(A=1, B=0)
        assert (test.read("Y"), test.read("Z")) == (0, 1)
    with c.simulate(observe=probes) as whole:
        test = whole.set(D=1)
        assert (test.read("Y"), test.read("Z")) == (0, 0)
```

The fragment gives `(0, 1)`. The whole circuit gives `(0, 0)`. Both results are correct for their wiring. The two inputs have separate local connections but share the same original net.

## Choose which wires to keep

Use `c.fragment(*components)` on a file project, a draft or a [desktop snapshot](desktop.md). By default the selection keeps only wiring known to be entirely internal. Branches from an outside source stay outside.

Pass **all** wires to retain in `wires=` if you want some inputs to stay tied together. Pass `wires=()` to omit all wires. Touching ports, a splitter or two selected tunnels with the same label can still connect bits.

| Inspect | What you get |
| --- | --- |
| `part.wires` | Retained wires from the original sheet. |
| `part.through` | Retained wires with at least two outside connections and no local port. They add no test inputs. |
| `part.net(port[i])` | One connection after the cut. `inside` lists local terminal bits, `outside` the unselected bits on the original net, and `landings` the reconnection points. A tunnel across the boundary leaves a landing on this side. |
| `part.connections` | All local bit connections. Equal, nonempty `original` values identify a common original net. Each `Bit` still belongs to the original sheet, so `port[i].contacts` can recover the full net. |
| `part.inputs`, `part.outputs` | Only bits classified as `input` and `output`. Inspect `connections` for other directions. |

`drivers` and `outside_drivers` list potential drivers on each side. A bit with drivers on both sides has direction `shared`. Bidirectional devices may give `inout`. Splitters and tunnels alone are `passive`. A local driver and receiver with no outside connection give `internal`. Uncertain connections are `unresolved`.

## Run a fragment

`part.simulate(drives=..., observe=...)` binds names to selected ports. Choose an `engine` as for [whole-circuit simulation](projects.md#run-a-simulation), then use `set`, `tick`, `read` and `bits`.

Each input drives an entire port. A duplicate drive, an existing output on the same bit or unverifiable wiring stops the run before it starts. If the selection retains an input pin or button, drive its output port directly. Temporary test pins exist only in the copy.

Each run starts at power-on. Selecting inside an instance uses just that definition, without parent signals or state. A released buffer may read `xx` in isolation while another driver supplies a value on the full sheet. Samples belong to different circuits and cannot stand in for each other on replay. Selecting and running leave the original untouched. After an edit, select the fragment again.

## Test an unsaved desktop revision

With an approved [desktop connection](desktop.md) named `desk`, take a snapshot of a main circuit with exactly two inverters driven by `D`.

```python
with desk.snapshot() as doc:
    c = doc.main
    a, b = c.find("NOT Gate")
    assert c.same_net(a.inputs[0], b.inputs[0])
    assert a.inputs[0].source.component.label == "D"
    part = c.fragment(a, b)
    with part.simulate(drives={"A": a.inputs[0], "B": b.inputs[0]},
                       observe={"Y": a.out, "Z": b.out}) as run:
        v = run.set(A=1, B=0)
        assert (v.read("Y"), v.read("Z")) == (0, 1)
```

The desktop makes a temporary copy of the authorized revision. Test pins take the selected ports' locations and widths. If a pin already occupies a location, keep and drive the original input pin or select just the internal receiver. The test leaves the desktop clock and project untouched.

On this connection you can run two experiments at once, counting whole circuits and fragments together. Each selection allows up to 4,096 components and wires combined, 128 drives and 128 observations. A new selection leaves running experiments alone. After the design changes or the connection expires, obtain a fresh snapshot and select again.

## Extract a reusable subcircuit

Use `part.extract` in the same editable draft. Here a four-bit splitter puts even and odd bit positions on separate branches. Test it, keep the original splitter on the main sheet and place two copies of the extracted definition on `Pair`.

```python
from vibelogisim import Project

with Project.new() as p, p.edit() as draft:
    c = draft.main
    s = c.place("Splitter", (160, 120), library="#Wiring", appear="center",
                facing="east", incoming="4", fanout="2",
                bit0="0", bit1="1", bit2="0", bit3="1")
    part = c.fragment(s)
    bus, even, odd = s["trunk"], s.branch(0), s.branch(1)
    with part.simulate(drives={"D": bus}, observe={"E": even, "O": odd}) as trial:
        v = trial.set(D=0b0110)
        assert (v.read("E"), v.read("O")) == (2, 1)

    cell = part.extract("Halves", inputs={"D": (bus, (60, 120))},
                        outputs={"E": (even, (280, even.location[1])),
                                 "O": (odd, (280, odd.location[1]))})
    board = draft.add_circuit("Pair")
    probes = {}
    for name, row in (("L", 100), ("R", 200)):
        chip = board.place(cell, (200, row))
        x, y = chip["D"].location
        board.connect(board.input(name, (x - 80, y), width=4), chip["D"])
        probes[name] = chip["E"]
    with board.simulate(observe=probes) as run:
        v = run.set(L=0b0001, R=0b0100)
        assert (v.read("L"), v.read("R")) == (1, 2)
    p.apply(draft)
```

### Define the pins

Map each unique name to `(port, *bends, pin_position)`. For example, `"EN": (enable, (300, 230), (110, 230))` adds one bend. Start at the port and keep each segment horizontal or vertical. Each pin preserves the whole port's width and order. Include a splitter in the selection if you need to reorder bits.

Existing pins are copied. If the selection already has a complete interface with at least one output, use `part.extract("Cell")`. The new definition copies components, original attributes, ROM data and selected wires. References to other subcircuits stay shared. It gets a default symbol. For a custom symbol, use [`cell.set_symbol(...)`](api.md#circuitset_symbol) with the Java runtime before placing instances.

### Replace the original selection

By default the original sheet stays unchanged. To put an instance in its place, pass `replace_at=(x, y)` as the anchor. Include all internal wires, no extra wires and no original sheet pins. Expose every connection crossing the boundary. Instance pins must align exactly with the corresponding ports. The SDK checks the parent connections and drivers and leaves the parent's wires in place.

Extraction checks connections bit by bit. Shared, bidirectional, unresolved or undriven signals, changed internal connectivity and peripheral bindings can block extraction. On failure earlier draft edits survive. On success, select again from the updated draft.

The definition and optional replacement form one edit. After `p.apply(draft)`, `p.undo()` undoes the entire application. Use `p.save(...)` separately to keep the project. Extraction requires an editable file draft. A read-only desktop snapshot supports isolated tests. Extraction starts with no running state and cannot prove equivalence for every input.
