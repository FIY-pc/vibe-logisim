# Open, edit and save Logisim projects with Python

[中文](zh/projects.md)

## Install the Python package

Use Python 3.10 or later in a virtual environment. Install the wheel for your platform, then try the bundled inverter.

```sh
python -m pip install vibelogisim
vibelogisim run --example inverter
```

You should see `A=0  Y=1` and `A=1  Y=0`. The wheel includes a local service, examples and guides. After installation you can inspect files, check wiring, build circuits and simulate supported designs offline without the desktop app, Java or Node.js. See [when you need Java](#when-you-need-java), [the portable desktop package](#use-the-portable-desktop-package) or [source installation](#install-from-source) for other setups.

Run scripts with `python measure.py` or `vibelogisim run measure.py`. They can import `vibelogisim` directly and run with your user account's permissions. Only run scripts you trust.

| Task | Start here |
| --- | --- |
| Follow the edit and save workflow | [Repair one output](#edit-a-draft-and-save-a-copy) · [Inspect ports](#find-components-and-trace-signals) |
| Add a branch or protect the existing drawing | [Routing](construction.md) · [Compare changes](changes.md) |
| Work on unfinished wiring | [Repair one branch](partial.md) · [Test or extract a fragment](fragments.md) |
| Change just one copy of a subcircuit | [Reuse definitions](reuse.md) · [Register bank](examples/register_bank.py) |
| Check a RAM write or display refresh | [Read a specific instance](events.md#check-ram-by-instance-and-address) · [Peripherals](peripherals.md) |
| Draw a layout or capture signals | [Render a circuit](#render-a-circuit) |
| Work with unsaved edits | [Connect to a desktop window](desktop.md) · [Highlight a wire](#highlight-a-wire) |
| Share a result | [Replay a failure](evidence.md) · [Compare versions](continuity.md) · [Export a project](export.md) |

Run `vibelogisim guide` to list installed topics and examples. Use `vibelogisim guide --json` for local paths, `vibelogisim guide examples/repair` for source, or `vibelogisim guide projects --lang zh` for this guide in Chinese. Look up a class or method with `vibelogisim guide Simulation` or `vibelogisim guide Simulation.read`. In Python, try `help(type(sim))` or `help(sim.read)`. See the [API reference](api.md) for signatures.

<a id="从一个文件开始"></a>

## Start with a file

If you have a `.circ` file, use the last two commands with your filename and definition name. Otherwise run all three in an empty directory. The [repair example](examples/repair.py) builds a circuit, saves and reopens it, changes `Y` from `A` to `B`, leaves `Copy` connected to `A` and verifies all four inputs after reopening.

```sh
vibelogisim run --example repair outputs.circ
vibelogisim inspect outputs.circ
vibelogisim inspect outputs.circ --circuit main --json
```

`inspect` lists the main circuit, pins, subcircuit placements and declared external libraries. With `--circuit` it also shows components, IDs, coordinates and origins for the named definition. Like `Project.inspect(path)`, it reads the disk file without loading third-party libraries. Use `Project.open(path)` to trace connections, edit or simulate. For unsaved changes, [attach to the window](#work-with-an-open-window).

### Check the wiring

```sh
vibelogisim check outputs.circ
vibelogisim check outputs.circ --circuit main --json
```

Without a case file, `check` and [`Project.check()`](api.md#projectcheck) use the built-in reader to check every local definition, including unused ones. Select one with `--circuit` or `doc.check(circuit="main")`. Use `draft.check()` before applying an edit.

Look at `report.ok` and locate problems by circuit, component ID, port and bit in `report.diagnostics`. The check catches dangling inputs, width mismatches, multiple drivers and missing subcircuits. Some shared tri-state buses produce only warnings. Test their enable signals separately.

Static checks run without Java or simulation. The CLI rejects external libraries in this mode and reports `INCOMPLETE` for unsupported components. Reserve `--engine`, `--before` and `--trust-libraries` for checks with a case file.

### Test the outputs

Save these cases as `cases.json`. You can also paste them into the desktop circuit test panel under Simulation.

```json
[
  {"inputs": {"A": 0, "B": 1}, "expected": {"Copy": 0, "Y": 1}},
  {"inputs": {"A": 1, "B": 0}, "expected": {"Copy": 1, "Y": 0}}
]
```

```sh
vibelogisim check outputs.circ cases.json
vibelogisim check outputs.circ cases.json --engine rust --circuit main --json
```

Both rows should pass. Each vector starts at power-on. For state that carries across steps, use a [sequence](sequence.md). Select a subcircuit with `--circuit NAME`. If the cases already name a circuit, the names must agree.

With `--json`, `inspect`, `diff` and file-based `check` write one object to standard output.

| Exit | Result |
| --- | --- |
| 0 | `ok: true`. Inspection or comparison completed, or all checks passed and were comparable. A successful diff can contain changes. |
| 1 | `ok: false`. The check found errors, was incomplete, lacked expectations, failed cases or could not compare all results. |
| 2 | `ok: false` with `error.code` and `error.message` for argument, file or execution errors. |

## Edit a draft and save a copy

Create an original `inputs.circ` where `A` drives two outputs. The file from the earlier `repair` command already contains the fix, so use this separate starting point.

```python
from vibelogisim import Project

with Project.new() as p, p.edit() as draft:
    c = draft.main
    a = c.input("A", (60, 80))
    c.input("B", (60, 180))
    c.connect(a, c.output("Copy", (260, 80)))
    c.connect(a, c.output("Y", (260, 180)), tap_x=160)
    p.apply(draft)
    p.save("inputs.circ")
```

Change only `Y`. Check the old connection before moving it, then try all four input combinations on the draft. A failure before `apply` leaves the project untouched.

```python
from itertools import product
from vibelogisim import Project

with Project.open("inputs.circ") as project, project.edit() as draft:
    c = draft.main
    y = c.pin("Y")[0]
    if not c.same_net(y, c.pin("A").out):
        raise ValueError("Unexpected initial wiring")
    c.replace_input(y, c.pin("B").out)
    with draft.simulate() as sim:
        for a, b in product((0, 1), repeat=2):
            frame = sim.set(A=a, B=b)
            if (frame.read("Copy"), frame.read("Y")) != (a, b):
                raise ValueError(frame)
    project.apply(draft, title="Connect Y to B")
    project.save("repaired.circ")
```

Run the same cases on the original and the saved copy.

```sh
vibelogisim check repaired.circ cases.json --before inputs.circ --json
vibelogisim diff inputs.circ repaired.circ
```

The two cases distinguish `A` from `B`. Both should change from failing to passing. `--before` tests both files independently and reports fixes, regressions and incomparable results. The [structural diff](changes.md) shows which drivers and wires changed.

### What reaches disk

- A draft is private. Leaving the block discards unapplied work. `project.apply(draft)` closes the draft and updates the file project in memory as one `undo()` or `redo()` step. Closing the project never saves it automatically.
- `project.save()` writes to the current path. A new project needs a filename. On an existing project, `project.save("copy.circ")` creates a new sibling file and switches to it. The SDK refuses to overwrite an unrelated file. Use [export](export.md) to include assets and libraries.
- Applying another draft makes the previous one stale, even after undo restores the same bytes. Reopen and verify if the underlying file or a dependency changes.
- Keep component, port and bit handles across ordinary placements and wiring in one draft. Read ports again after reconfiguration or changes to a subcircuit's pins. Replacing a component at the same site, ambiguous overlaps or specialization can invalidate handles. Wires belong to a single revision. Select objects again after apply, undo, redo or reopen. Never mix handles from different drafts.

Inspect `SDKError.code` for causes such as `NOT_FOUND`, `AMBIGUOUS`, `STALE_REVISION`, `EXTERNAL_CHANGE`, `LIBRARIES`, `REWIRE` or `UNKNOWN`. External libraries can run Java code. Only pass `trust_libraries=True` to `Project.open` or `--trust-libraries` to a compatible command after verifying all dependencies.

For many files, use one `with Project.open(path) as project:` block per file. Exiting closes its drafts and simulations. The SDK can reuse one idle service, reloading each file from disk. Concurrent projects, desktop connections and projects with explicitly trusted libraries use separate services. Python releases the idle service at exit.

## Share a set of cases

Export cases from the desktop test panel or create a [`CircuitTest`](api.md#circuittest) in Python. Each file names one circuit and carries inputs and expectations. Use common pin labels across projects.

```python
from vibelogisim import CircuitTest, Vectors

test = CircuitTest("main", Vectors([
    {"inputs": {"A": 0, "B": 1}, "expected": {"Y": 1, "Copy": 0}},
    {"inputs": {"A": 1, "B": 0}, "expected": {"Y": 0, "Copy": 1}},
]))
test.save("outputs.json")
```

```sh
vibelogisim check outputs.circ outputs.json
vibelogisim run --example batch outputs.json inputs.circ repaired.circ
```

The batch example checks files independently. Here `inputs.circ` intentionally fails and `repaired.circ` passes, so the batch exits with 1. Each JSON line identifies the file by argument order and reports `passed`, `failed`, `incomplete` or `error`. Save a failure's `example` as JSON for a single reproduction. Keep the original cases for full regression testing. The example grants no external library permission and provides no sandbox for untrusted submissions.

The desktop can find the named definition without switching sheets first. Cases start that definition from its initial state. They carry neither a parent instance's context nor the live clock.

For several sets of expectations, measure once with `actual = case.run(circuit)` and call `actual.check(other)` for each. To see an assignment overwritten within a step, use `case.run(circuit, actions=True)`. Generate independent expectations with `case.with_reference(fn)`. See [multiple writes within a step](timing.md#make-several-writes-in-one-step).

If only an expectation changes, `report.with_expected("Y", {1: 0})` revises that check on a sequence report, keeping the other checks and readings even after the project closes. If the design changes, rerun `report.sequence.check(new_circuit)`. For [replay in another program](evidence.md#replay-limits), save the exact design first, reopen it with `Project.open` and measure there. Saving does not associate earlier draft readings with the new file.

## Find components and trace signals

`project.circuits` lists definitions. Use `project.circuit(name)` to select one. A file project reads connectivity on demand and requests the full outline for bounds or routing.

| Question | What to inspect |
| --- | --- |
| What's on this sheet? | `c.components`, `c.wires`, `c.width_errors`. Use `c.find("Pin", label="A")` for all matches. Filter by `at=(x, y)`, `key` or stored attributes. `c.one(...)` requires exactly one match. |
| Which library supplied the part? | `part.origin` is `builtIn`, `local`, `library` or `unknown`. Check it before relying on a name. `c.pin("A")` and default pin bindings use built-ins. |
| Which attributes can I change? | [`part.properties()`](api.md#componentproperties) lists effective values and editability for the current configuration. `part.attributes` shows stored fields. |
| Which terminal do I need? | `part.ports` gives indices, widths, directions, roles and positions. `part[0]` is the first port, `part["D"]` matches a role or exact tooltip, and `part.out` requires one output. |
| Where does this bit go? | `port[0].contacts` lists all contacts on bit 0, including itself and passive contacts. `c.same_net(a, b)` checks bit order across an entire bus. Net IDs are local to this sheet and observation. |

For example, `c.adjacent(rom.address, kind="Splitter", end="trunk").one().branch(0)` follows the ROM address bus to the first branch of its splitter. Use `ram["clock"]` for a clock port and `c.adjacent(clk, kind="RAM", end="clock")` to find RAMs actually clocked by a signal.

Separate-bus RAM ports are `dataOut`, `address`, `chipSelect`, `load`, `clear`, `clock`, `store` and `dataIn` in order. ROM has the first three. Combined-bus RAM uses bidirectional `data` in place of `dataOut` and omits `store` and `dataIn`. Asynchronous RAM also omits `clock`. These roles apply to recognized implementations only.

### Connect or move a component

- For a new load, find the source with `c.signal("A")` and call `c.connect(source, target)`. For an occupied input, use `c.replace_input(target, source)`. Each checks the other bit connections without moving components. An already correct, uniquely driven connection keeps its route and revision.
- Specify `tap`, `via`, `tap_x`, `tap_y`, `x`, `y` or `first` to [guide the router](construction.md). Queue both operations together with `c.route()`. Routing can fail on shared junctions, ambiguous drivers, bidirectional ports or uncertain widths. An [unrelated width error](partial.md) may remain.
- `moved = part.move((20, 0))` moves a part by an offset. `c.move([part, wire], (20, 0))` moves a selection together. Select the objects again afterwards. The default preserves connections or rejects the entire move. Use `detach=True` to leave the old wires behind.
- For direct drawing, use `c.place("Pin", (80, 80), library="#Wiring", label="A")`, `c.connect((80, 80), (180, 80))`, `part.update(label="A1")` or `c.remove(*objects)`. Use string attributes as in the file. Unknown writes fail the operation, including a whole `draw` batch. Existing unknown fields survive reading. Coordinate wiring can leave a drawing unfinished. Check it afterwards.

## Place a definition twice

`draft.add_circuit` creates a local definition. Return it from a function and place it on another sheet of the same draft. Both copies below use the same inverter design.

```python
from vibelogisim import Project

def inverter(draft):
    cell = draft.add_circuit("Invert")
    a = cell.input("D", (70, 100))
    q = cell.output("Q", (280, 100))
    gate = cell.place("NOT Gate", (180, 100), library="#Gates")
    cell.connect(a, gate.inputs[0])
    cell.connect(gate.out, q)
    return cell

with Project.new() as p, p.edit() as draft:
    top = draft.main
    cell = inverter(draft)
    for name, y in (("A", 100), ("B", 200)):
        data = top.input(name, (70, y))
        out = top.output("Y" + name, (380, y))
        unit = top.place(cell, (230, y), label="U" + name)
        top.connect(data, unit["D"])
        top.connect(unit["Q"], out)
    with draft.simulate() as run:
        frame = run.set(A=0, B=1)
        assert (frame.read("YA"), frame.read("YB")) == (1, 0)
    p.apply(draft)
    p.save("inverters.circ")
```

`input(name, at, width=1)` and `output(name, at, width=1)` return ports inside the definition. Widths are integers from 1 to 32. Input pins default to non-tristate and can be driven in `simulate`. A pin's direction reverses on the placed instance.

For pin and label orientation, try `c.input("A", (80, 160), facing="north", labelloc="south")`. Both settings take `north`, `south`, `east` or `west`, including in batch drawing.

- `unit.inside` follows a specific instance for observations. `unit.definition` is shared by all placements. To edit one use, call `unit = unit.specialize("Separate")` first. Start from the main circuit to [isolate a nested instance](reuse.md). Ambiguous overlaps, dangling references and dedicated peripheral bindings can block the copy.
- For a definition already in use, the SDK checks pin identity, position, direction, width and index. Changes that break existing bindings raise `INTERFACE` and leave the draft intact. New ports must remain free.
- Custom symbols and reconnecting affected instances require [Java](#when-you-need-java). For example, `cell.set_symbol({"D": (100, 140), "Q": (220, 140)}, anchor=(100, 140), shapes=[dict(tag="rect", x=100, y=100, width=120, height=80)])` defines a rectangle. The SDK checks connections and overlaps in parent sheets. Select instance ports again after a change.

Try `vibelogisim run --example register_bank bank.circ --count 3 --falling 2`. The [register bank example](examples/register_bank.py) saves and reopens the design, changes only the second register to sample on falling edges and verifies the result. Omit both options for 32 four-bit registers sharing a clock, with register 17 changed. Use a new file each time.

## Choose a built-in component

The wheel supports placing, wiring and editing these components in supported configurations. Check library and property spelling if an unfamiliar variant fails.

| Library | Components |
| --- | --- |
| `#Wiring` | Pin, Tunnel, Clock, Constant, Power, Ground, Splitter, Probe, Bit Extender |
| `#Gates` | NOT Gate, Buffer, AND Gate, OR Gate, NAND Gate, NOR Gate, XOR Gate, XNOR Gate, Odd Parity, Even Parity, Controlled Buffer, Controlled Inverter |
| `#Plexers` | Multiplexer, Demultiplexer, Decoder, Priority Encoder, BitSelector |
| `#Arithmetic` | Adder, Subtractor, Multiplier, Divider, Negator, Comparator, Shifter, BitAdder, BitFinder |
| `#Memory` | Register, Counter, D Flip-Flop, T Flip-Flop, J-K Flip-Flop, S-R Flip-Flop, RAM, ROM |
| `#I/O` | Button, LED, Hex Digit Display, 7-Segment Display, DotMatrix |
| `#Base` | Text |

Registers, counters and flip-flops support rising and falling edges. Older files retain their counter and flip-flop layouts. RAM and ROM support 2–16 address bits and 1–32 data bits. Set `bus="separate"` explicitly for RAM. Load ROM contents with `rom.load(words)`. Run `vibelogisim run --example ram` to check [two independent memory instances](examples/ram.py).

A Probe infers width from its signal, so its static port `width` is `None`. For a straight segment use `c.wire(source.location, probe[0].location)`. Text keeps its font and content. Headless bounds are estimates, so check spacing on the target system.

Specify each bit of a splitter explicitly. Omitted assignments use Logisim defaults and can split contiguous fields unexpectedly. Here bits 0–7 carry data and bits 8–9 carry the opcode.

```python
from vibelogisim import Project

with Project.new() as p, p.edit() as draft:
    c = draft.main
    split = c.place("Splitter", (240, 120), library="#Wiring", incoming="10", fanout="2",
                    **{f"bit{i}": "0" if i < 8 else "1" for i in range(10)})
    data, opcode = split.branch(0), split.branch(1)
    assert (data.width, opcode.width) == (8, 2)
```

For a plain button use `library="#I/O"`. See [write pixels or characters](peripherals.md#write-pixels-or-characters) for displays with video memory. Custom panels validate locally without Node.js. Run `vibelogisim run --example peripherals` to compare refresh modes.

## Run a simulation

Each `simulate()` starts a private run at power-on for one entry point, instance path and revision. Test a definition alone with `project.circuit("unit").simulate()`. To read its state inside a parent, simulate the parent and take observations through `inside`.

Here `Ready` goes high when both the request and the clock are high. Drive the parent's input, observe the nested output, then wait for the next rising clock edge.

```python
from vibelogisim import Project, WaitTimeout

with Project.new() as p, p.edit() as draft:
    cell = draft.add_circuit("unit")
    req = cell.input("Request", (60, 80))
    clk = cell.input("Clock", (60, 160))
    gate = cell.place("AND Gate", (210, 120), library="#Gates", inputs="2")
    cell.connect(req, gate.inputs[0])
    cell.connect(clk, gate.inputs[1])
    cell.connect(gate.out, cell.output("Ready", (300, 120)))

    top = draft.main
    request = top.input("Request", (60, 100))
    clock = top.place("Clock", (60, 180), library="#Wiring")
    unit = top.place(cell, (240, 100))
    top.connect(request, unit["Request"])
    top.connect(clock.out, unit["Clock"])

    probes = {"ack": unit.inside.pin("Ready"), "clk": clock.out}
    with draft.simulate(drives={"req": request}, observe=probes) as s:
        s.set(req=1)
        try:
            hit = s.until("ack", 1, limit=1000)
            print(s.engine, hit.ticks, hit.bits("ack"))
            edge = s.next_edge("clk", limit=100)
            print(edge.before.signals, edge.after.signals)
        except WaitTimeout:
            print(s.sample)
```

The default bindings use pin labels and button keys or titles. Supply `drives` and `observe` mappings to resolve duplicates. Drive input pins on the entry circuit, or select buttons and mouse controls in specific instances. Use unsigned values that fit the signal width, at most 32 bits.

| Operation | Effect |
| --- | --- |
| `s.set(A=1, B=0)` or `s.set({"A": 1})` | Validate the inputs and propagate one simultaneous batch. Two calls settle separately. |
| `s.tick(n)` | Advance all native clocks together by n physical ticks. If the clock is an input pin, drive it with `set`. |
| `s.sample`, `s.bits(name)`, [`s.read(name)`](api.md#simulationread) | Read the latest settled sample without advancing. Bit strings preserve unknown and error bits. Integer reads reject them. |
| [`s.memory(ram, offset, count)`](api.md#simulationmemory) | Read 1–128 words from that RAM or ROM instance. |
| [`s.received(display)`](api.md#simulationreceived) | Read the last accepted display inputs, which may differ from the [current wires](examples/peripherals.py). |
| `s.until(name, value, limit=n)` | Check now, then after each tick through the limit. |
| `s.until_change(name, limit=n)` | Starting on the next tick, detect any bit change, including unknowns. |
| `s.next_edge("a", "b", edge="rising", limit=n)` | Return before and after samples and every matching signal on that tick. Use `falling` for 1 to 0. |
| `s.reset()` | Restart at power-on T0. To test a circuit's own reset input, drive it with `set`. |

`WaitTimeout` leaves the experiment at the last tick and you can continue. Edges compare adjacent settled samples. A pulse within one propagation may be invisible. An edge alone cannot establish which value a register captured. See [timing](timing.md) and [handshake examples](examples/handshake.py).

Use a context manager and drive the simulation from its creating thread. Samples are immutable and can be shared across threads. Editing a file draft leaves an existing run on its original revision. After a desktop edit, refresh the snapshot and start a new experiment. Inputs and clock ticks do not edit or save the drawing.

## Render a circuit

Copy [inverter.circ](examples/inverter.circ) to an empty directory. Draw its layout, then drive `A` high and check that the wire to `Y` is low. These commands use the installed wheel offline, with no desktop, display server, Java or Node.js required.

```sh
vibelogisim render inverter.circ -o layout.svg
vibelogisim render inverter.circ --set A=1 -o high.png --json
```

- Choose a new filename ending in `.png` or `.svg`. Use `--scale 1` to `--scale 4` to adjust the size. The default is 2.
- Select a definition with `--circuit NAME`. Repeat `--set NAME=VALUE` for labeled input pins or buttons. Use a button's key if its name is ambiguous.
- With `--set` or `--ticks`, the CLI starts a fresh Rust simulation. It applies the inputs together and advances the requested number of oscillator ticks. Use `--ticks 0` for power-on or a positive count on a clocked circuit.

### Draw the current state in Python

```python
from vibelogisim import Project

with Project.open("inverter.circ") as doc:
    doc.main.render("wiring.svg")
    with doc.simulate(engine="rust") as sim:
        sim.set(A=1)
        frame = sim.render("state.png")
        print(frame["ticks"], frame["width"], frame["height"], frame["notes"])
```

`doc.render(...)`, `draft.render(...)` and `circuit.render(...)` draw a static definition. `sim.render(...)` captures the settled wires, pin values and video memory on the run's original revision. It does not advance time, apply edits or save the circuit. To inspect one of several running chips, pass `circuit=chip.inside`.

Check the returned `notes` for simplified graphics. Custom Panels show their connectors and frame. The renderer does not execute panel expressions or load external images. Missing glyphs use bracketed Unicode values. Unsupported components can prevent rendering. Use [the original renderer](#highlight-a-wire) for native Logisim symbols or a highlighted path.

## When you need Java

The wheel can inspect more circuits than it can edit or simulate. For example, you can edit a row-driven, row-selected or persistent dot matrix and a tri-state parity gate, but running these configurations requires Logisim-ITA. Combined-bus RAM, custom tool defaults and unsupported layouts may require it even to edit. A component elsewhere on the sheet can block port or geometry queries.

Use JDK 17+ with both `java` and `javac` on `PATH`. Before launching the SDK, set the appropriate variable to the **absolute path** of a trusted runtime JAR, keeping the original filename and extension.

| Circuit source | Runtime to provide |
| --- | --- |
| 2.16 or 2.7.1 | `VIBE_LOGISIM_JAR` for Logisim-ITA 2.16 |
| 2.15 | `VIBE_LOGISIM_LEGACY_JAR` for Logisim-ITA 2.15 |

The desktop package includes the 2.16 runtime only. The standalone wheel includes the bridge sources. First use compiles the bridge. When you configure a matching JAR, even normal property and port queries may use Java. Ensure the JDK is available in that same environment.

`engine="auto"` considers the entry circuit and its reachable definitions when starting a run. Supported 2.7.1, 2.15 and 2.16 designs normally use Rust. Unused sheets need not be simulated. Some devices or timing arrangements, such as gate-generated clocks, require the matching Java engine. A nonstandard runtime JAR can also affect engine selection.

Request `engine="rust"` or `engine="compatibility"` explicitly to require one engine. No engine switch occurs mid-run. Check `s.engine` and `s.revision`. Missing runtime files, invalid inputs and simulation errors can stop a run.

## Highlight a wire

Highlighting wires with `picture()` requires the [Java runtime](#when-you-need-java) and works with the desktop closed. Copy [inverter.circ](examples/inverter.circ) to `example.circ`. Find it next to the script shown by `vibelogisim guide examples/inverter --json`. The example highlights the wire to `Y` and marks the inverter output.

```python
from vibelogisim import Project

with Project.open("example.circ") as doc:
    c = doc.main
    out = c.one("NOT Gate").out
    info = c.picture("output.png", highlight=out.wires, mark=out)
    print(info["revision"], info["focus"]["items"])
```

`highlight` and `mark` accept a component, port, wire or iterable of them. Mark an unconnected port on its own, or omit both arguments for the whole circuit. Choose a new output path. For readings on the drawing, use a [measured row](desktop.md#match-a-diagram-to-a-reading).

You can also render a draft or a directly attached desktop document. For an instance, follow `inside` and select objects there. `info["focus"]` records the items, definition, entry point and instance path. Select up to 128 objects and 64 instance levels. Render separate pictures for different projects, drafts or instances. Select again after applying a draft.

## Work with an open window

`Project.open(path)` reads the disk file. The CLI's `vibelogisim open outputs.circ --app /absolute/path/to/app` launches the desktop's usual open workflow. Supply the desktop executable's absolute path, set `VIBE_SDK_APP` or use the portable launcher. Recovery data may be newer than the disk copy. Launching the app does not attach to an existing window.

To check unsaved edits, enable [desktop access](desktop.md) and open `outputs.circ` there first.

```sh
vibelogisim live list --json
vibelogisim live check cases.json --file outputs.circ --before outputs.circ --json
```

`--file` selects a window. `--before` reads the saved file. If several windows match, use `--window ID` from the list. A missing window or denied connection produces an error.

- In test results, `origin` distinguishes `file`, `desktop`, `draft` and in-memory edits (`memory`). `dirty` records the modification state. Check `document`, `revision`, `dependencies`, `engine`, `targets` and `completed` to identify the tested version and how far it ran.
- On a directly attached document, [`doc.sample(ids)`](api.md#attachedprojectsample) reads one live frame. Omit IDs for the current instance, up to 2,048 components. `available` is false if no matching frame exists. `doc.signals()` can page through signals while the clock continues. For displays, `display` gives the accepted bits in port order and `ports` the current inputs.
- For a copied `VL#` reference, [`Project.reference(text)`](desktop.md#inspect-a-copied-selection) retrieves the selection and available readings at copy time. `Project.attach(reference=text)` verifies the original window, document and revision. Use [`Client.location`](desktop.md#link-back-to-the-circuit) for a local link back to the drawing.

## Use the portable desktop package

From the extracted Linux directory use `./vibelogisim` in place of `vibelogisim`. In Windows PowerShell use `.\vibelogisim.cmd`. The portable `inspect` command works without a Python installation and with the desktop closed.

```sh
./vibelogisim inspect board.circ
./vibelogisim inspect board.circ --circuit main --json
```

Python scripts need a local Python 3.10+ interpreter. To import the packaged SDK from your own program on Linux, run this from the portable root.

```sh
PYTHONPATH="$PWD/resources/workbench/sdk/python" python3 -B script.py
```

The module locates its matching host relative to the installation. If you set `VIBE_SDK_APP` or `VIBE_SDK_BIN` explicitly, supply the matching executable and environment.

## Exchange files with Node.js

The Node.js bindings used by the desktop and host also expose `Project`, `Client`, `Desktop`, `Vectors` and `Sequence`. Exchange saved circuits, cases and failure records. Drafts, simulations and port handles belong to their own workspaces. After reopening, locate the pins, instances and ports again.

Python's `tap_x` and Node's `tapX` specify the same branch column. Multiple candidates produce `AMBIGUOUS`. Keep the service and bindings on matching versions.

<a id="从源码安装"></a>

## Install from source

For development, use Python 3.10+, Node.js 24 (24.15.0 or later in that series), npm, a Rust toolchain and JDK 17+. Run these commands from the repository root. Use new names for the environment and output file.

```sh
npm ci
npm run setup
cargo build --locked -p vibe-circuit-sdk
python3 sdk/python/install.py .venv-sdk
.venv-sdk/bin/python sdk/python/examples/repair.py outputs.circ
```

On Windows, use `py -3` and `.venv-sdk\Scripts\python.exe`. The installer uses uv or venv and pip, copies the built service, 2.16 runtime and Java bridge sources, then builds, saves, reopens and checks a circuit with four input combinations. Keep the environment local. Omitting the repair example's output path uses a temporary directory.

For editable development, build the service first and run `python -m pip install -e sdk/python` in your existing environment. The checkout looks in `target/debug` before `target/release` for `vibe-sdk`. For a custom build, set `VIBE_SDK_BIN` to its trusted absolute path. Desktop connections still require a compatible desktop app.

### Run the source tests

```sh
cargo test -p vibe-circuit-sdk -p vibe-circuit-services -- --include-ignored
.venv-sdk/bin/python -m unittest discover -s sdk/python/tests -v
```
