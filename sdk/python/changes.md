# Insert a gate and check what changed

[中文](zh/changes.md)

## Change one input

Start with a circuit where `Copy` follows `A` and `Y` follows `B`. Run this in an empty directory to create it with the installed SDK.

```sh
vibelogisim run --example repair before.circ
```

Make `Y` the inverse of `B`. Allow the wire into `Y` to change, protect the rest of the drawing, then check all four input combinations before saving a new file.

```python
from vibelogisim import Project

with Project.open("before.circ") as p, p.edit() as draft:
    c = draft.main
    y = c.pin("Y")[0]
    before = c.snapshot(other_definitions=True)
    print(before.branch(y))
    gate = c.insert_before(y, "NOT Gate", (200, 180), library="#Gates",
                           entry=1, output=0, size="20")
    assert y.source == gate.out
    before.assert_preserved(c, rewire=y)
    with draft.simulate() as run:
        for a in (0, 1):
            for b in (0, 1):
                sample = run.set(A=a, B=b)
                assert (sample.read("Copy"), sample.read("Y")) == (a, 1 - b)
    p.apply(draft)
    p.save("after.circ")
```

`insert_before` takes the receiving port and the new component's anchor. The anchor can sit on the wire that will be cut. Port indices start at zero.

- The old input needs a single driver of the same width and bit order. The SDK removes only the branch from that input to the first fork or port.
- It connects the old source to `entry` and `output` to the old input. The returned component's remaining ports are free for `c.connect` or `c.route()`.
- If ports overlap, the branch cannot be isolated, or the new wiring makes accidental contact or fails validation, the draft stays unchanged. For an existing component, use [`replace_input`](partial.md).

For a four-bit multiplexer, use `"Multiplexer"` with `library="#Plexers"`, `entry=0`, `output=3`, `select="1"`, `width="4"` and `enable="false"`. Port 1 takes the other input and port 2 takes the select bit. For an east-facing device, `selloc="tr"` moves select to the top.

## Compare saved files

```sh
vibelogisim diff before.circ after.circ
vibelogisim diff before.circ after.circ --circuit main --json
```

Each file loads independently. The command compares the two main circuits by default. Use `--circuit` for a named definition. Exit code 0 means the comparison completed, even if the circuits differ. Errors return 2. Only pass `--trust-libraries` if you trust both files and their dependencies. External libraries can run code. To compare behavior, [run the same cases on both versions](continuity.md).

A snapshot survives closing the file. Use the original port when you specify what may change.

```python
from vibelogisim import Project

with Project.open("before.circ") as p:
    target = p.main.pin("Y")[0]
    old = p.main.snapshot(other_definitions=True)
with Project.open("after.circ") as q:
    delta = old.diff(q.main)
    print(delta.added, delta.removed_wires, delta.driver_changes)
    delta.assert_preserved(rewire=target)
```

If the receiving component has no label, follow a known output back to its driver. For example, `p.main.pin("Result")[0].source.component["D"]` selects the D input of the component driving `Result`.

## Read the diff

`old.diff(c)` takes a circuit of the same name or a snapshot with the same scope. You can compare a draft, an applied change or a separately edited file.

| Field | What it tells you |
| --- | --- |
| `added`, `removed`, `modified` | Components are matched by site. A move to an empty site counts as removal and addition. A pair at the same site shows observed changes without proving identity. |
| `interfaces` | Changes to component interfaces. |
| `removed_wires`, `added_wires` | Horizontal or vertical intervals, given as endpoint pairs. Reversing or subdividing a wire preserves its coverage. |
| `splits`, `joins` | Which port bits present in both versions stopped or started sharing a net. |
| `driver_changes` | Old and new drivers for each receiver bit with an unchanged interface. Each driver is a tuple of component ID, port index and bit index. |

Use `old.branch(port)` to trace the original branch through bends to the first fork or other port. It returns endpoint pairs, or an empty tuple for an isolated port. Unresolved bit connections and width conflicts prevent a complete comparison.

## Choose what to protect

`old.assert_preserved(c)` and `old.diff(c).assert_preserved()` protect the original components, attributes, interfaces, wire coverage, bit connections and drivers. You can add separate circuitry, branches and loads. Dependency changes fail the check.

- `reroute=port` allows only the route of that input's private branch to change.
- `rewire=port` also allows its driver to change. Each bit must still have one driver. Check `.source` or simulate to verify which driver you got.
- Both options accept a list of original ports. Other branches remain protected.

The default scope is one sheet. For file projects and their drafts, `other_definitions=True` also compares the other definitions, including their contents and custom appearances. `delta.other_definitions` lists the changed names, or is `None` when omitted.

For those other definitions, comparison ignores indentation, wire direction, the order of wires and components at distinct sites, and the order of uniquely named component attributes. Wire endpoints, appearance layer order and unknown content matter. Project options, the current sheet's appearance and simulation state fall outside this check.
