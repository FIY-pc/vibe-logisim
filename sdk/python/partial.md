# Repair one branch in an unfinished circuit

[中文](zh/partial.md)

`A` feeds both `Tap` and `Y`. You want `Y` to follow `B` while `Tap` stays on `A`. An unrelated bus has a width mismatch. You can fix the branch and leave the bus and annotations alone.

## Create a practice file

If you already have `logic.circ` with these pin labels and connections, skip this step. Otherwise run this in an empty directory. The last wire deliberately connects a four-bit input to an eight-bit output.

```python
from vibelogisim import Project

with Project.new() as p, p.edit() as d:
    c = d.main
    a = c.input("A", (60, 80))
    b = c.input("B", (60, 220))
    c.connect(a, c.output("Tap", (360, 80)))
    c.connect(a, c.output("Y", (360, 160)), tap_x=160)
    c.connect(b, c.output("WatchB", (360, 220)))
    bus = c.input("Bus", (60, 380), width=4)
    end = c.output("Unfinished", (360, 380), width=8)
    c.wire(bus.location, end.location)
    p.apply(d)
    p.save("logic.circ")
```

## Replace one input

List the width conflicts, verify the starting connections and save your change to a new file.

```python
from vibelogisim import Project

with Project.open("logic.circ") as project, project.edit() as draft:
    sheet = draft.main
    a, b, tap, y = (sheet.pin(name)[0] for name in ("A", "B", "Tap", "Y"))
    for group in sheet.width_errors:
        print([(p["location"], p["width"]) for p in group["points"]])

    assert sheet.same_net(a, tap) and sheet.same_net(a, y)
    sheet.replace_input(y, b)
    assert sheet.same_net(b, y)
    assert sheet.same_net(a, tap)
    project.apply(draft)
    project.save("fixed.circ")
```

Run `vibelogisim check fixed.circ` on the practice file. Expect `WIDTH_MISMATCH` and exit code 1. The two branch assertions pass and the unrelated bus still needs repair. Rust simulation requires consistent widths. After fixing the bus and any missing dependencies, reopen the saved file and test several inputs.

| Goal | Call |
| --- | --- |
| Add a load on an unused port | `sheet.connect(source, target)`. Even a wire stub counts as occupied. |
| Change the source of a connected input | `sheet.replace_input(target, source)`. Only the branch to the first fork or other port is removed. |
| Put a new component just before one receiver | [`sheet.insert_before(...)`](changes.md) |
| Send a new component's output to **all** the old loads | [`sheet.insert_after(...)`](#insert-a-component-before-all-loads) |

`connect` and `replace_input` take the same [routing options](construction.md#choose-a-branch-point-or-bend). List bends from source to target in both calls. If the ports already match bit for bit with exactly one driver per bit, the call preserves the wiring, revision and undo history.

If the SDK cannot verify the source, target, route or preservation of other connections and existing faults, it raises `SDKError`. Earlier edits remain in the draft.

## Inspect the bits you can trust

- `sheet.width_errors` groups conflicting widths by location. The standalone SDK can report conflicts on the current sheet of a supported design.
- `port.net_ids` lists net IDs from low to high bit for the current observation. If information is missing, it raises `UNRESOLVED`. Use `port[i].net_id` and `port[i].contacts` on a known bit, and read IDs again after rewiring.
- `sheet.same_net(a, b)` checks matching bit order. Check drivers separately. Two outputs driving a bit still count as two drivers even when their current values agree.
- `part.branch(0)` selects the first splitter branch and `part["trunk"]` the trunk. Bit order can change across a splitter. A splitter or tunnel port with known drivers can serve as a source. Wiring a free splitter port also joins the corresponding bits on the other side. Existing drivers there can block the connection. A fault on one branch may leave other bits independently verifiable.

A full-sheet [preservation check](changes.md) requires resolved connections and widths. When that succeeds, `snapshot.assert_preserved(sheet)` allows additions by default. Pass `rewire=target` to allow a specific original input to change.

## Replace and add in one batch

Keep `Tap` on `A` and add another output, `Copy`, to the same signal. The practice file has a horizontal wire from `B` crossing x = 220. In the replacement example, substitute these lines for `sheet.replace_input(y, b)` and choose another output filename if necessary.

```python
copy = sheet.output("Copy", (360, 300), width=a.width)
with sheet.route() as r:
    r.replace_input(y, b, tap_x=220)
    r.connect(a, copy)
assert sheet.same_net(copy, a)
```

If `Tap` should follow `Y` to `B`, also queue `r.replace_input(tap, b)` and change the final tap assertion to `assert sheet.same_net(b, tap)`. The old wiring alone cannot tell you what the probe should observe.

- Specify each target once. A tap must exist when the batch starts and still connect directly to the source after old branches are removed.
- Routing starts on normal exit. The SDK checks bit connections before removal, after removal and on the final sheet. It also checks existing width conflicts by location and width.
- A conflict affecting a source or target, a new mismatch, an unintended short or a broken connection rejects the entire batch. `Copy` was placed before the block, so the component stays in the draft.

## Insert a component before all loads

Start with a four-bit signal from `A` to `Y`. Insert a multiplexer so `Y` can select `A` or `B`. Inspect the old loads first. Looking only for ports of equal width would miss the two halves of a split bus.

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    c = draft.main
    a = c.input("A", (80, 120), width=4)
    y = c.output("Y", (420, 120), width=4)
    c.connect(a, y)
    old = a.loads
    assert old[0].port.component.label == "Y"
    mux = c.place("Multiplexer", (220, 220), library="#Plexers",
                  width="4", select="1", enable="false")
    c.insert_after(a, entry=mux[0], output=mux.out)
    c.connect(c.input("B", (80, 260), width=4), mux[1])
    c.connect(c.input("Select", (130, 310)), mux[2])
    assert c.same_net(a, mux[0])
    assert c.same_net(y.source, mux.out)
    with c.simulate() as run:
        assert run.set(A=3, B=9, Select=0).read("Y") == 3
        assert run.set(Select=1).read("Y") == 9
```

`port.loads` lists receivers and `port.drivers` lists possible drivers. Each result carries a `port` and pairs of `bits` in ascending order of the queried bit. For example, `((1, 0), (3, 1))` connects queried bits 1 and 3 to bits 0 and 1 on the other port. Read again after editing to refresh the result.

`port.source` requires a single full-width driver in order. For partial or reordered connections, look at `drivers`. Bidirectional ports, unknown directions or incomplete bit nets can raise `UNRESOLVED`. Try `port[i].contacts` on a known bit.

`insert_after` needs an isolated branch from the source to the first fork or receiver, a unique original driver, identifiable loads and three equally wide ports. Insert the unwired component first, then connect its other inputs. This keeps the new input on the old source while the original loads move to the new output.

The operation checks bit connections across the sheet and leaves the draft unchanged if verification fails. Check for combinational loops separately after wiring the remaining inputs.
