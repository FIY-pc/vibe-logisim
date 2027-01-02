# Python API reference

New to the SDK? [Open a circuit](projects.md) or [run a timing test](sequence.md).

Look up a class or method offline.

```sh
vibelogisim guide Project
vibelogisim guide Simulation.read
```

In a Python session, use `help(type(obj))` to inspect an object you already have.

| Task | Import from `vibelogisim` | Returned by the SDK |
| --- | --- | --- |
| Open and edit a project | [Project](#project), [Draft](#draft), [Circuit](#circuit) | [InspectedProject](#inspectedproject), [Drawing](#drawing), [Matches](#matches), [Fragment](#fragment) |
| Connect components | [Component](#component), [Port](#port), [Wire](#wire), [Bit](#bit) | [Connection](#connection), [Link](#link), [Routes](#routes) |
| Check wiring and review edits |  | [CheckReport](#checkreport), [Diagnostic](#diagnostic), [SheetSnapshot](#sheetsnapshot), [SheetDiff](#sheetdiff), [Part](#part), [DriverChange](#driverchange) |
| Test input combinations | [CircuitTest](#circuittest), [Vectors](#vectors) | [Row](#row), [vectors.Report](#vectorsreport), [vectors.Change](#vectorschange), [Comparison](#comparison) |
| Test a sequence | [Sequence](#sequence) | [Drive](#drive), [Check](#check), [Step](#step), [StepResult](#stepresult), [sequence.Report](#sequencereport), [sequence.Change](#sequencechange) |
| Run a simulation | [Simulation](#simulation), [Probe](#probe), [Sample](#sample), [Transition](#transition), [WaitTimeout](#waittimeout), [Failure](#failure) |  |
| Record and replay | [Capture](#capture), [Record](#record), [Source](#source), [BitReading](#bitreading) | [Readings](#readings), [Observation](#observation) |
| Add peripherals | [ScreenPlacement](#screenplacement), [Vram](#vram) | [Peripherals](#peripherals), [Display](#display), [Button](#button), [Mouse](#mouse) |
| Use the desktop | [Client](#client), [Desktop](#desktop) | [AttachedProject](#attachedproject), [DesktopPage](#desktoppage), [DesktopSnapshot](#desktopsnapshot), [DesktopCandidate](#desktopcandidate) |
| Handle errors | [SDKError](#sdkerror) |  |

**Reading signatures**

- `...` means you can omit that argument. `_Item` is the element type of a collection.
- `_Drawing` is the [InspectedProject](#inspectedproject) returned by `Project.inspect()`.
- `_Routes` is the [Routes](#routes) object inside a `Circuit.route()` block.
- See [Sequence](#sequence) for the accepted values of `_Target`, `_Batches` and `_Reference`.

## Bit

One indexed bit from port[index]. Follow contacts to trace individual lanes through
splitters.

### Bit.contacts

`Bit.contacts: tuple[Bit, ...]`

All electrical contacts of this bit, including itself and passive ports.

### Bit.index

`Bit.index: int`

### Bit.net_id

`Bit.net_id: str`

Electrical identity within this sheet revision. Uncertain wiring raises
UNRESOLVED.

### Bit.port

`Bit.port: Port`

## BitReading

One bit of a settled sample, obtained with Sample.bit() or Sample.select_bits().
Its index always belongs to the original signal. For exchange keep the sample in a
Capture and the signal name and bit index in your own selection.

### BitReading.index

`BitReading.index: int`

### BitReading.resolve

`BitReading.resolve(doc: Project | Draft | AttachedProject | DesktopSnapshot) -> Bit`

Find this bit on the original port in the matching document, revision and
dependencies. Follow .contacts through passive connections such as splitters.

### BitReading.sample

`BitReading.sample: Sample`

### BitReading.signal

`BitReading.signal: str`

### BitReading.value

`BitReading.value: Literal['0', '1', 'x', 'e']`

## Capture

Keep actual samples without an expected answer. Selection order and repeated
samples survive JSON exchange. Each run and reset epoch shares its input history.
Optionally restrict output to selected aliases with signals=["Q"]. The input
history is still included. Read [recorded signals](evidence.md) before sharing.

`Capture(samples: Iterable[Sample], *, signals: Iterable[str] | None = None)`

### Capture.from_dict

`Capture.from_dict(data: dict) -> Capture`

Read and validate a detached capture without starting the simulator.

### Capture.from_json

`Capture.from_json(text: str) -> Capture`

Load JSON text from either SDK. Reject duplicate keys.

### Capture.load

`Capture.load(path: str | PathLike[str]) -> Capture`

Load samples offline. No circuit or simulator is required.

### Capture.replay

`Capture.replay(doc: Project | Draft | AttachedProject | DesktopSnapshot, *, limit: int, max_batches: int = 4096) -> Capture`

Verify each selected position in one pass per run and epoch on the same
version. Budgets cover all groups combined. Return fresh samples in selection
order. Replay recorded response inputs without executing the external model.

### Capture.samples

`Capture.samples: tuple[Sample, ...]`

### Capture.save

`Capture.save(path: str | PathLike[str], *, overwrite: bool = False) -> None`

Write JSON. Existing files are protected unless overwrite=True.

### Capture.to_dict

`Capture.to_dict() -> dict`

Return detached data for a field in a caller-owned JSON document.

### Capture.to_json

`Capture.to_json() -> str`

Serialize the selected readings, bindings and ordered inputs as JSON text.

## Circuit

A shared definition from project.main or project.circuit(name), or an observation
path from Component.inside. Make edits on draft definitions. To change just one
occurrence, first call Component.specialize() and edit the returned component's
definition.

### Circuit.adjacent

`Circuit.adjacent(port: Port, *, kind: str | None = None, end: int | str | None = None) -> Matches[Component]`

Find other components sharing the entire ordered bus, optionally by kind and
port role or index. Use Port.drivers or loads to follow partial connections.

### Circuit.component

`Circuit.component(id: str) -> Component`

Look up a component ID on this sheet. IDs can be reused after edits. Recheck the
target when the revision changes.

### Circuit.components

`Circuit.components: tuple[Component, ...]`

Components placed directly on this sheet, in document order. Follow
Component.inside for a nested occurrence.

### Circuit.connect

`Circuit.connect(source: Port | tuple[int, int], target: Port | tuple[int, int], *points: tuple[int, int], tap: tuple[int, int] | None = None, via: Iterable[tuple[int, int]] = (), tap_x: int | None = None, tap_y: int | None = None, x: int | None = None, y: int | None = None, first: Literal['horizontal', 'vertical'] | None = None) -> None`

Route a source port to a target port. Use x or y for a routing column or row on
the 10-unit grid. tap_x branches vertically from a horizontal run and tap_y
branches horizontally from a vertical run.

For exact geometry use tap and via instead of row and column options. Passing
coordinates for both endpoints and all bends calls wire(). Use replace_input()
to change an existing driver.

### Circuit.draw

`Circuit.draw() -> AbstractContextManager[Drawing]`

Use with circuit.draw() as group for one atomic batch of placements and explicit
wires. Query components and ports after the block exits.

### Circuit.find

`Circuit.find(kind: str | None = None, *, label: str | None = None, key: str | None = None, at: tuple[int, int] | None = None, **attrs: object) -> Matches[Component]`

Filter direct placements by kind, label, button key, integer anchor point and
stored attributes. Matches all supplied filters. Use one() to enforce
uniqueness.

### Circuit.fragment

`Circuit.fragment(*components: Component, wires: Iterable[Wire] | None = None) -> Fragment`

Select components for isolated simulation or extraction. Omit wires to keep
private connections or supply the exact segments to retain.

### Circuit.input

`Circuit.input(name: str, at: tuple[int, int], *, width: int = 1, facing: str = 'east', labelloc: str | None = None) -> Port`

Place an input pin and return the source inside this definition.

### Circuit.insert_after

`Circuit.insert_after(source: Port, *, entry: Port, output: Port) -> None`

Insert an unwired device at the source, keeping all old branches.

### Circuit.insert_before

`Circuit.insert_before(target: Port, kind: str | Circuit, at: tuple[int, int], *, entry: int, output: int, library: str | None = None, **attributes: str) -> Component`

Insert a new device on one input branch. Keep other loads on the old source.

### Circuit.move

`Circuit.move(objects: Component | Wire | Iterable[Component | Wire], delta: tuple[int, int], *, detach: bool = False) -> None`

Translate a part, wire or selection by (dx, dy) as a single edit.

### Circuit.name

`Circuit.name: str`

### Circuit.one

`Circuit.one(kind: str | None = None, **where: object) -> Component`

Require one find() result. Use label, key or at=(x, y) to distinguish repeated
placements. Missing and ambiguous targets raise SDKError.

### Circuit.output

`Circuit.output(name: str, at: tuple[int, int], *, width: int = 1, facing: str = 'west', labelloc: str | None = None) -> Port`

Place an output pin and return the sink inside this definition.

### Circuit.peripherals

`Circuit.peripherals: Peripherals`

Find displays, buttons and mice on this sheet. Use the same collection on a
draft definition to place new devices.

### Circuit.picture

`Circuit.picture(path: str | PathLike[str], *, highlight: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None, mark: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None) -> dict`

Write a new static PNG, optionally emphasizing parts, ports or wire segments.

Use highlight for context and mark for the point of interest. Both take
one object or an iterable from this definition or this exact instance.

### Circuit.pin

`Circuit.pin(label: str) -> Component`

Select one built-in Pin by label. pin(label)[0] gives its terminal. Use signal()
to find a place to branch from the driver.

### Circuit.place

`Circuit.place(kind: str | Circuit, at: tuple[int, int], *, library: str | None = None, **attributes: str) -> Component`

Place a part at its integer anchor. Specify a library descriptor such as
"#Gates" for built-ins or pass a local definition without library. Supply native
attribute values as strings.

### Circuit.remove

`Circuit.remove(*objects: Component | Wire) -> None`

Remove the specified components or wire segments from this draft definition in
one edit.

### Circuit.render

`Circuit.render(path: str | PathLike[str], *, scale: int = 2) -> dict`

Write a new PNG or SVG of this definition in a file project or draft.

Use run.render(path, circuit=instance.inside) to include the state of
one occurrence of a subcircuit in a Rust simulation.

### Circuit.replace_input

`Circuit.replace_input(target: Port, source: Port, *, tap: tuple[int, int] | None = None, via: Iterable[tuple[int, int]] = (), tap_x: int | None = None, tap_y: int | None = None, x: int | None = None, y: int | None = None, first: Literal['horizontal', 'vertical'] | None = None) -> None`

Replace the receiver's private branch, using the same routing options as connect.

### Circuit.route

`Circuit.route() -> AbstractContextManager[_Routes]`

Use with circuit.route() as r to queue r.connect() and r.replace_input() against
one revision. Normal exit submits the batch as one checked edit.

### Circuit.same_net

`Circuit.same_net(a: Port, b: Port) -> bool`

Full bus equality requires matching bit order and known net IDs.

### Circuit.set_symbol

`Circuit.set_symbol(ports: Mapping[str | Component | Port, tuple[int, int]] | Iterable[tuple[str | Component | Port, tuple[int, int]]], *, shapes: Iterable[Mapping[str, object]], anchor: tuple[int, int] = (0, 0)) -> None`

Draw a complete east-facing symbol. Preserve existing instance terminals.

### Circuit.signal

`Circuit.signal(label: str, *, bit: int | None = None) -> Port`

Find a driven terminal by pin name, optionally for one bit. Never insert a splitter.

### Circuit.simulate

`Circuit.simulate(*, drives: Mapping[str, Component | Port] | None = None, observe: Mapping[str, Component | Port] | None = None, initial: Mapping[str, int] | None = None, engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> Simulation`

Start a private run from this definition at power-on. Project.simulate()
describes automatic pin bindings, drive aliases and initial values. Follow
Component.inside from here for nested observations.

Use read() for observed ports and memory(), vram(), received(), registers() or matrix()
for device state at the current settled instant. A display can hold earlier
inputs after its wires change.

### Circuit.snapshot

`Circuit.snapshot(*, other_definitions: bool = False) -> SheetSnapshot`

Capture a sheet for diff() and assert_preserved(), optionally guarding siblings.

### Circuit.symbol

`Circuit.symbol: dict`

Inspect the native appearance and its Pin-to-position mapping.

### Circuit.width_errors

`Circuit.width_errors: list[dict]`

Native width conflicts with affected locations and widths. A conflicted
connection may raise UNRESOLVED during tracing.

### Circuit.wire

`Circuit.wire(start: tuple[int, int], end: tuple[int, int], *rest: tuple[int, int]) -> None`

Draw a literal polyline through the given points without choosing a route.

### Circuit.wires

`Circuit.wires: tuple[Wire, ...]`

Drawn wire segments on this revision. For electrical connectivity use
Port.drivers, loads or net_ids.

## CircuitTest

Expectations for one named definition. No project, simulation or result is stored.

`CircuitTest(circuit: str, cases: Vectors | Sequence) -> None`

### CircuitTest.cases

`CircuitTest.cases: Vectors | Sequence`

### CircuitTest.check

`CircuitTest.check(document: Project | Draft | AttachedProject | DesktopSnapshot, *, engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> VectorReport | TimingReport`

Always resolve this name in the supplied revision. Never fall back to main.

### CircuitTest.circuit

`CircuitTest.circuit: str`

### CircuitTest.from_failure

`CircuitTest.from_failure(report: VectorReport | TimingReport) -> CircuitTest`

Extract the first failed vector or the timing prefix ending at the first
mismatch. This creates a smaller test. Keep the original report for evidence and
the full suite for regression checks.

### CircuitTest.load

`CircuitTest.load(path: str | PathLike[str]) -> CircuitTest`

Read a circuit name and its vectors or timing plan from a saved JSON file.

### CircuitTest.save

`CircuitTest.save(path: str | PathLike[str], *, overwrite: bool = False) -> None`

Export to a new file, or replace a generated file with overwrite=True.

### CircuitTest.to_dict

`CircuitTest.to_dict() -> dict`

Return a detached document with the circuit name and portable cases.

## Client

One program's desktop access. Use a context manager or call close().

Discovery is lazy and reusable. Every attachment owns a separate channel.
Use one caller at a time. File projects do not belong to a client.

`Client() -> None`

### Client.attach

`Client.attach(path: str | PathLike[str] | None = None, *, window: str | None = None, reference: str | dict | None = None, change: dict | None = None) -> AttachedProject`

Connect to one enabled workbench document, including unsaved changes. Use path
or window to select it, reference alone for a copied selection, or change alone
for a Client.change() result. The latter checks the current revision from
that read, even if the original edit was earlier. Stale selections fail.

### Client.change

`Client.change(text: str, *, circuit: str | None = None) -> dict`

Read one workbench edit from a receipt's change or a copied VL# reference.
changedCircuits covers before to after, currentChangedCircuits covers after
to current. Pass circuit to include that definition's XML in all three
versions (None when absent). Use attach(change=result) for the current design.

### Client.close

`Client.close() -> None`

Release this client's channels, leaving the user's integration enabled.

### Client.location

`Client.location(*targets: Component | Port | Wire, mark: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None) -> str`

Return a local link without moving the viewport. Select objects from one
instance in an attachment owned by this client. Use mark for emphasis.

### Client.reference

`Client.reference(text: str, *, image: str | PathLike[str] | None = None) -> dict`

Resolve a copied VL# reference. For kind='change', call change(text) to
review the edit. Otherwise this is a canvas selection. Optionally save its
original PNG to a new file. Clock and input values may have changed.

### Client.show

`Client.show(*targets: Component | Port | Wire, mark: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None) -> str`

Immediately point to the selected objects in the workbench and return the link.
Use location() to leave navigation to the reader.

### Client.windows

`Client.windows() -> list[dict]`

List enabled desktop windows. Pass a window identifier to attach() when multiple
documents match.

## Component

A placement on a particular circuit path. Use part[role] or part[index] to select a
port. After a move, removal or replacement, old selections may raise STALE_REVISION.

### Component.__getitem__

`Component.__getitem__(name_or_index: str | int) -> Port`

Select exactly one terminal by role, native tooltip or zero-based index.
part[name] is equivalent. For repeated splitter branches use branch(index).

### Component.address

`Component.address: Port`

Address terminal of a built-in RAM or ROM. Read stored words with
Simulation.memory().

### Component.attributes

`Component.attributes: Mapping[str, str]`

Read-only stored attributes. Use properties() for native defaults and editable
fields, then update() on a draft.

### Component.bounds

`Component.bounds: tuple[int, int, int, int]`

Native body rectangle (x, y, width, height) in circuit coordinates.

### Component.branch

`Component.branch(index: int) -> Port`

Select a zero-based splitter branch. The trunk is port 0 and branch(0) is port
1.

### Component.circuit

`Component.circuit: Circuit`

### Component.definition

`Component.definition: Circuit`

Open the shared local definition. Draft changes affect every instance of it. Use
inside for instance-specific readings or specialize() before editing one
placement.

### Component.id

`Component.id: str`

### Component.inputs

`Component.inputs: tuple[Port, ...]`

Receiving terminals in native order. A circuit output pin receives a signal
inside its definition.

### Component.inside

`Component.inside: Circuit`

Follow this local placement for observations. Select a nested RAM or display
through inside from the simulation root. For shared edits use definition. To
isolate this placement first use specialize().

### Component.key

`Component.key: str | None`

Configured keyboard shortcut for a workbench button, or None.

### Component.kind

`Component.kind: str`

### Component.label

`Component.label: str`

Displayed label, or an empty string when absent. A button can also have a key
binding.

### Component.library

`Component.library: str | None`

### Component.load

`Component.load(words: Iterable[int], *, at: int | None = None) -> None`

Replace the entire ROM image in a draft definition or patch it starting at word
address at. This edits the design. Simulation.memory() reads current device
state.

### Component.location

`Component.location: tuple[int, int]`

### Component.move

`Component.move(delta: tuple[int, int], *, detach: bool = False) -> Component`

Move and return the component at its new location.

### Component.origin

`Component.origin: str`

### Component.out

`Component.out: Port`

Require one output terminal. Use ports for multiple outputs. A circuit input pin
drives its definition through this terminal.

### Component.port

`Component.port(name_or_index: str | int) -> Port`

Select exactly one terminal by role, native tooltip or zero-based index.
part[name] is equivalent. For repeated splitter branches use branch(index).

### Component.ports

`Component.ports: tuple[Port, ...]`

All native terminals for the current configuration. Reacquire them after an
attribute or symbol change.

### Component.properties

`Component.properties() -> dict[str, dict]`

Query native fields for this configuration, including defaults and choices.

### Component.specialize

`Component.specialize(name: str) -> Component`

Copy this draft definition and its ancestors along the selected path.

Start from main to isolate one occurrence in the whole design. Starting
from another shared definition affects every instance of that root.
Edit the returned component's definition and reacquire the old path.

### Component.update

`Component.update(**attributes: str) -> None`

Set native attributes on a draft using string values. Check properties() for
editable fields and valid choices. Reacquire ports after changes.

### Component.words

`Component.words: tuple[int, ...]`

Read the design's zero-padded ROM image in address order. Use
Simulation.memory() for a range of RAM or ROM words in a running experiment.

## Desktop

An invitation-based connection approved in one workbench window. Use inspect() to
read a page or offer changes for review and snapshot() to run private experiments.
Keep the connection open for review. Client.attach() uses a separate desktop grant
for direct edits.

### Desktop.close

`Desktop.close() -> None`

Disconnect this adapter. A pending review expires on disconnect.

### Desktop.connect

`Desktop.connect(executable: str | os.PathLike, invitation: str, *, approval_timeout: float = 300) -> Desktop`

Start the trusted executable by absolute path and wait up to approval_timeout
seconds for approval of this one-time invitation.

### Desktop.inspect

`Desktop.inspect(circuit: str | None = None, *, limit: int = 40) -> DesktopPage`

Inspect an open definition. The default is the visible instance's definition.

### Desktop.snapshot

`Desktop.snapshot() -> DesktopSnapshot`

Use this file's unsaved design for independent experiments from power-on.

## Draft

A private editable revision from project.edit(). Inspect and simulate it before
applying. Exiting the with block discards unapplied changes.

### Draft.add_circuit

`Draft.add_circuit(name: str) -> Circuit`

Create an empty native definition in this draft.

### Draft.add_jar_library

`Draft.add_jar_library(path: str | PathLike[str], class_name: str | None = None, *, trust_library: bool = False) -> str`

Load a trusted Logisim JAR in a saved standalone project. This can execute
Java code. Supply class_name if the manifest lacks Library-Class. Pass the
returned descriptor to Circuit.place() to use a component.

### Draft.add_library

`Draft.add_library(descriptor: str) -> str`

Enable an optional builtin. Ordinary placement does this automatically.

### Draft.check

`Draft.check(*, circuit: str | None = None) -> CheckReport`

Run Project.check on the private draft without applying or saving it.

### Draft.circuit

`Draft.circuit(name: str) -> Circuit`

Look up a shared local definition by exact name. Missing definitions raise
NOT_FOUND.

### Draft.circuits

`Draft.circuits: tuple[Circuit, ...]`

All local definitions, including main. A definition can have multiple instances.

### Draft.close

`Draft.close() -> None`

Discard an unapplied draft and invalidate its handles.

### Draft.delete_circuit

`Draft.delete_circuit(circuit: str | Circuit) -> None`

Remove an unused definition. Switch main and remove dependent instances first.

### Draft.dependencies

`Draft.dependencies: str`

Fingerprint of the resolved libraries. Compare it alongside document and
revision when reusing observations.

### Draft.dirty

`Draft.dirty: bool`

Whether the current design has unsaved changes. An applied edit may still need
saving.

### Draft.document

`Draft.document: str`

Evidence scope. Equal contents at two paths do not identify one document.

### Draft.import_circuit

`Draft.import_circuit(path: str | PathLike[str] | Circuit, circuit: str | None = None, *, name: str | None = None, rename: Mapping[str, str] | None = None) -> Circuit`

Copy a saved definition and its local dependencies into this draft. Pass a file
path or an unchanged, saved Circuit. Use name for the imported definition and
rename for dependencies.

### Draft.libraries

`Draft.libraries: dict[str, str]`

Library descriptors recorded in this design, keyed by local library id.

### Draft.link_library

`Draft.link_library(path: str | PathLike[str], *, trust_libraries: bool = False) -> str`

Link a verified .circ library relative to a saved standalone project.

Pass trust_libraries=True only for trusted dependencies. Use the returned
descriptor with Circuit.place(). Use import_circuit() to copy a definition.

### Draft.main

`Draft.main: Circuit`

Entry circuit definition. Use circuit(name) for another definition or
Component.inside to follow a specific instance.

### Draft.origin

`Draft.origin: str`

Where this snapshot came from. A draft never identifies the published version.

### Draft.path

`Draft.path: Path | None`

Current file path, or None for an untitled design or a view without a shared
path.

### Draft.picture

`Draft.picture(path: str | PathLike[str], *, circuit: Circuit | str | None = None, row: Row | None = None) -> dict`

Preview a draft definition in a new PNG without applying or saving it.

Defaults to the main circuit, or the circuit measured by a Vectors row.

### Draft.rename_circuit

`Draft.rename_circuit(circuit: str | Circuit, name: str) -> Circuit`

Rename a definition and its uses. Return the new handle.

### Draft.render

`Draft.render(path: str | PathLike[str], *, circuit: Circuit | str | None = None, scale: int = 2) -> dict`

Draw a definition in its current revision to a new PNG or SVG file with Rust.

Choose the format by file extension. Scale is an integer from 1 to 4.
Returns dimensions, circuit, revision, format and notes. No Java or GUI
is used. For a live view of a Rust experiment, use Simulation.render().

### Draft.revision

`Draft.revision: str`

Design version used to bind edits and runs. Inputs and clock ticks leave it
unchanged.

### Draft.set_main

`Draft.set_main(circuit: str | Circuit) -> None`

Make a local definition the project entry point for opening and default
simulations.

### Draft.simulate

`Draft.simulate(circuit: Circuit | str | None = None, *, drives: Mapping[str, Component | Port] | None = None, observe: Mapping[str, Component | Port] | None = None, initial: Mapping[str, int] | None = None, engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> Simulation`

Start a private run at power-on on this revision, using the main definition by
default. The desktop clock and live inputs stay unchanged. Use
AttachedProject.sample() for a live frame.

Bind drives to root input pins, buttons or local mouse outputs. By default,
labelled input pins and named buttons are bound. Map observation aliases
to pins, buttons or individual ports with observe. By default, labelled
output pins are observed. Pass {} to disable either automatic binding.
Use Component.inside to select nested buttons or probes. The initial
mapping sets bound root pins before propagation. Buttons require set().

Use Simulation.set() or tick() to advance, then read() or bits() for wires. For
stored values call memory(), registers(), matrix() or received() on the run
before advancing again. For example, observe=display.signals can change while
received(display) still holds an earlier frame.

### Draft.source

`Draft.source() -> str`

Read the current draft as .circ text without publishing the edit.

## Failure

One unsigned expectation and its observed bits at a reproducible stop.

### Failure.actual

`Failure.actual: str`

### Failure.expected

`Failure.expected: int`

### Failure.from_json

`Failure.from_json(text: str) -> Failure`

Read a passive record. Only replay() starts a run, on a caller-supplied target.

### Failure.port

`Failure.port(doc: Project | Draft | AttachedProject | DesktopSnapshot) -> Port`

Locate the failing port in a matching document, revision and dependency set.

### Failure.replay

`Failure.replay(doc: Project | Draft | AttachedProject | DesktopSnapshot, *, limit: int, max_batches: int = 4096) -> Sample`

Replay recorded batches within the tick and input budgets. Verify the observed
bits and return a new sample. Responses are replayed as inputs without rerunning
their models.

### Failure.signal

`Failure.signal: str`

### Failure.source

`Failure.source: Source`

### Failure.ticks

`Failure.ticks: int`

### Failure.to_json

`Failure.to_json() -> str`

Include the failing terminal and external drives, never dump a document.

## Port

A terminal of one configured component. Index port[bit] from zero at the least
significant bit. Bind the port in observe to read a signal or inspect drivers and
loads to trace its wiring.

### Port.__getitem__

`Port.__getitem__(bit: int) -> Bit`

Select a single bit, counting from zero at the least significant end.

### Port.circuit

`Port.circuit: Circuit`

### Port.component

`Port.component: Component`

### Port.direction

`Port.direction: str`

### Port.drivers

`Port.drivers: tuple[Link, ...]`

All candidate drivers on this signal, with exact bit mappings.

### Port.index

`Port.index: int`

### Port.loads

`Port.loads: tuple[Link, ...]`

All receiving terminals on this signal, with exact bit mappings.

### Port.location

`Port.location: tuple[int, int]`

### Port.net_ids

`Port.net_ids: tuple[str, ...]`

Require the entire bus. Use port[i].net_id for just one bit.

### Port.role

`Port.role: str | None`

### Port.source

`Port.source: Port`

Resolve a unique driver for every bit in order. On UNRESOLVED inspect drivers
for partial mappings or use Circuit.signal() to find a physical branch point.

### Port.tooltip

`Port.tooltip: str | None`

### Port.width

`Port.width: int | None`

### Port.wires

`Port.wires: tuple[Wire, ...]`

Document wires physically connected to this port, stopping at tunnels and splitters.

## Probe

A terminal reached from the simulation root through local placements.

### Probe.component

`Probe.component: str`

### Probe.path

`Probe.path: tuple[str, ...]`

### Probe.port

`Probe.port: int`

## Project

A standalone circuit file or untitled design. Start with Project.open() or
Project.new() in a with block. Inspect main, try an edit(), apply() the draft and
save() explicitly. For unsaved work in an open window use Client.attach().

### Project.apply

`Project.apply(draft: Draft, *, title: str = '修改电路') -> dict | None`

Accept a draft from this branch as one undoable edit. A successful apply closes
the draft. Select components again from the updated project. Stale drafts
require a fresh edit.

A file Project returns None and needs save() to write to disk. An
AttachedProject updates the desktop and returns a receipt. Check saved and dirty
separately. Pass its optional change to Client.change() to look back later.
If detached is true, the receipt stands and you must reconnect
before further work.

### Project.attach

`Project.attach(path: str | PathLike[str] | None = None, *, window: str | None = None, reference: str | dict | None = None, change: dict | None = None) -> AttachedProject`

Attach to an enabled desktop document including unsaved edits. Select by path or
window, a copied canvas reference, or a Client.change() result for the current
revision. Use Client.attach() when you also need location() or show().

### Project.check

`Project.check(*, circuit: str | None = None) -> CheckReport`

Check wiring in every local definition, or only the named definition.
Reads the current revision without simulation, Java or external code.
Review report.errors before simulating and report.warnings for shared buses.

From the terminal, use `vibelogisim check DESIGN.circ [--json]`.
Exit codes are 0 for no errors, 1 for errors or incomplete analysis
and 2 for invalid arguments or an unreadable project. Supplying a
CASES.json file runs the functional tests instead.

### Project.circuit

`Project.circuit(name: str) -> Circuit`

Look up a shared local definition by exact name. Missing definitions raise
NOT_FOUND.

### Project.circuits

`Project.circuits: tuple[Circuit, ...]`

All local definitions, including main. A definition can have multiple instances.

### Project.close

`Project.close() -> None`

Release this branch and its experiments. Closing never applies drafts or saves a
file.

### Project.dependencies

`Project.dependencies: str`

Fingerprint of the resolved libraries. Compare it alongside document and
revision when reusing observations.

### Project.dirty

`Project.dirty: bool`

Whether the current design has unsaved changes. An applied edit may still need
saving.

### Project.document

`Project.document: str`

Evidence scope. Equal contents at two paths do not identify one document.

### Project.edit

`Project.edit() -> Draft`

Create a private draft of this version. Edit draft.main or draft.circuit(name),
then call apply(draft) inside the with block to keep changes. Otherwise exit
discards them.

### Project.export

`Project.export(path: str | PathLike[str]) -> dict`

Write the current design, libraries and referenced assets to a new ZIP without
requiring save(). The receipt's entry identifies the circuit to open after
extraction. For interactive components, logisim reports a separate ITA 2.16
copy and its entry or explains why only the editable project was included.
It is None for a design without those components.

### Project.inspect

`Project.inspect(path: str | PathLike[str]) -> _Drawing`

Read stored components and wires without loading external libraries. Use open()
after checking dependencies to trace nets or simulate.

### Project.libraries

`Project.libraries: dict[str, str]`

Library descriptors recorded in this design, keyed by local library id.

### Project.main

`Project.main: Circuit`

Entry circuit definition. Use circuit(name) for another definition or
Component.inside to follow a specific instance.

### Project.new

`Project.new() -> Project`

Start an untitled project with an empty main definition. Give the first save() a
new path.

### Project.new_from_circuit

`Project.new_from_circuit(path: str | PathLike[str], circuit: str | None = None, *, name: str | None = None, main: str | None = None, trust_libraries: bool = False) -> Project`

Copy one definition and its dependencies into an untitled project.

Omit circuit to copy the source main. Use name to rename the copy and
main to add an empty parent definition. Check external libraries before
enabling trust_libraries. Save the result to a new path.

### Project.open

`Project.open(path: str | PathLike[str], *, trust_libraries: bool = False) -> Project`

Open a .circ file from disk for independent editing and simulation. Use
inspect() for untrusted drawings. Enable trust_libraries only after verifying
dependencies because external libraries can execute code.

### Project.origin

`Project.origin: str`

Where this snapshot came from. A draft never identifies the published version.

### Project.path

`Project.path: Path | None`

Current file path, or None for an untitled design or a view without a shared
path.

### Project.picture

`Project.picture(path: str | PathLike[str], *, circuit: Circuit | str | None = None, row: Row | None = None) -> dict`

Write a new PNG and return render metadata. A measured Vectors row must match
this version and reproduce its outputs. The project file stays unchanged.

### Project.redo

`Project.redo() -> None`

Reapply one undone edit in memory, checking that its dependencies are still
available.

### Project.reference

`Project.reference(text: str, *, image: str | PathLike[str] | None = None) -> dict`

Read a copied selection or change reference. For kind='change' use Client.change().

### Project.render

`Project.render(path: str | PathLike[str], *, circuit: Circuit | str | None = None, scale: int = 2) -> dict`

Draw a definition in its current revision to a new PNG or SVG file with Rust.

Choose the format by file extension. Scale is an integer from 1 to 4.
Returns dimensions, circuit, revision, format and notes. No Java or GUI
is used. For a live view of a Rust experiment, use Simulation.render().

### Project.revision

`Project.revision: str`

Design version used to bind edits and runs. Inputs and clock ticks leave it
unchanged.

### Project.save

`Project.save(path: str | PathLike[str] | None = None) -> None`

Write the applied design in place, or choose a new sibling file and switch to
it. An untitled project requires a path. Existing unrelated files and changed
dependencies block saving. Use export() to package dependencies.

### Project.simulate

`Project.simulate(circuit: Circuit | str | None = None, *, drives: Mapping[str, Component | Port] | None = None, observe: Mapping[str, Component | Port] | None = None, initial: Mapping[str, int] | None = None, engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> Simulation`

Start a private run at power-on on this revision, using the main definition by
default. The desktop clock and live inputs stay unchanged. Use
AttachedProject.sample() for a live frame.

Bind drives to root input pins, buttons or local mouse outputs. By default,
labelled input pins and named buttons are bound. Map observation aliases
to pins, buttons or individual ports with observe. By default, labelled
output pins are observed. Pass {} to disable either automatic binding.
Use Component.inside to select nested buttons or probes. The initial
mapping sets bound root pins before propagation. Buttons require set().

Use Simulation.set() or tick() to advance, then read() or bits() for wires. For
stored values call memory(), registers(), matrix() or received() on the run
before advancing again. For example, observe=display.signals can change while
received(display) still holds an earlier frame.

### Project.source

`Project.source() -> str`

Get the current branch's original .circ text, including unsaved edits.

### Project.undo

`Project.undo() -> None`

Revert one applied edit in memory. Reacquire handles before making further
changes.

### Project.windows

`Project.windows() -> list[dict]`

List only desktop workspaces enabled by the user.

## Record

A complete isolated measurement from Sequence.run() or a completed timing report.
Use trace() for end-of-step values, actions() for individual changes captured with
actions=True and check() to grade the same measurements offline.

### Record.actions

`Record.actions() -> Iterator[Observation]`

Iterate Observation objects for each native tick and input batch, including the
settled readings before and after each action. Requires actions=True at
measurement time or raises NOT_RECORDED.

### Record.by_step

`Record.by_step() -> tuple[StepResult, ...]`

Return planned inputs and readings in order, starting at step zero.
Each StepResult has an empty checks tuple. Use check(case).by_step()
to include verdicts on these samples.

### Record.check

`Record.check(case: Sequence) -> Report`

Grade existing samples offline against the same stimulus or a shorter prefix.
Changed input order, missing observations, excess duration or oversized
expectations raise SDKError. Use Sequence.run() for a new experiment.

### Record.circuit

`Record.circuit: str`

### Record.clocked

`Record.clocked: bool | None`

### Record.completed

`Record.completed: bool`

Always true for a Record. An incomplete Sequence.check() report has no record.

### Record.dependencies

`Record.dependencies: str`

### Record.dirty

`Record.dirty: bool`

### Record.document

`Record.document: str`

### Record.engine

`Record.engine: str | None`

### Record.origin

`Record.origin: str`

### Record.revision

`Record.revision: str`

### Record.samples

`Record.samples: tuple[Sample, ...]`

### Record.sequence

`Record.sequence: Sequence`

Reconstruct the full stimulus and queries without any expectations.
To retain checks from a particular verdict, start from report.sequence.

### Record.targets

`Record.targets: tuple[Mapping, ...]`

### Record.ticks

`Record.ticks: int`

### Record.trace

`Record.trace(target: _Target, *, bits: bool = False) -> tuple[str, ...] | tuple[int | None, ...]`

Read end-of-step values from step zero onward for a target selected in
Sequence.from_steps(). Use bits=True for raw strings. Unknown or erroneous
values otherwise become None. For mid-step changes use Record.actions() captured
with actions=True.

## SDKError

A checked SDK failure. Branch on code, such as NOT_FOUND or STALE_REVISION. Use the
message for context. A simulation deadline raises WaitTimeout separately.

### SDKError.code

`SDKError.code: str`

## Sample

One settled set of observed signals. ticks counts native ticks, so several set()
calls can produce different samples at the same tick. Read device state directly
with Simulation.memory() or Simulation.received() before advancing the run.
Keep selected samples together with Capture([first, second]) for offline use and replay.

### Sample.bit

`Sample.bit(name: str, index: int) -> BitReading`

Read one physical bit, counting from zero at the least significant end.
Use .value for the observed character and .resolve(doc) to trace its wiring.

### Sample.bits

`Sample.bits(name: str) -> str`

Return the raw signal string, preserving unknown (x) and error (e) bits. Missing
observations raise NOT_FOUND. Use select_bits() to retain positions when reordering.

### Sample.failure

`Sample.failure(name: str, expected: int) -> Failure`

Capture a mismatch and its ordered input batches for Failure.replay(). A
matching or out-of-range expectation raises ValueError.

### Sample.fork

`Sample.fork(doc: Project | Draft | AttachedProject | DesktopSnapshot, *, limit: int, max_batches: int = 4096) -> Simulation`

Replay up to limit ticks and max_batches input batches on the same version.
Return an open run after checking every observed bit. A responder's private
state cannot be restored.

### Sample.port

`Sample.port(doc: Project | Draft | AttachedProject | DesktopSnapshot, name: str) -> Port`

Resolve this alias to its original port in the matching document, revision and
dependencies.

### Sample.read

`Sample.read(name: str) -> int`

Decode one observed port as an unsigned integer. Use bits() for UNKNOWN values.
For stored values, call Simulation.memory() or Simulation.received() on the
run before the next action. A sample retains only observed signals.

### Sample.select_bits

`Sample.select_bits(name: str, indices: Iterable[int] | None = None) -> tuple[BitReading, ...]`

Return readings in the requested order, preserving repetitions. Omit indices
for all bits, least significant first. Slicing and concatenating these tuples
keep each reading's original sample and bit number. Compare their .value fields.

### Sample.signals

`Sample.signals: Mapping[str, str]`

### Sample.source

`Sample.source: Source | None`

### Sample.ticks

`Sample.ticks: int`

## ScreenPlacement

Display bounds in circuit units. x and y offset the top left from input 0. extent is
the long edge, scaled to preserve the pixel aspect ratio.

### ScreenPlacement.extent

`ScreenPlacement.extent: float`

### ScreenPlacement.x

`ScreenPlacement.x: float`

### ScreenPlacement.y

`ScreenPlacement.y: float`

## Sequence

Portable timing plan for one continuous experiment. Use from_rows() for
complete input rows or from_steps() to declare batches and observations.
run() records measurements and check() also evaluates expectations. Use Vectors
for independent power-on cases.

A _Target is an output pin label, ("driver", label) or (component_id, port_index).
_Batches is one input mapping or an ordered list or tuple of mappings.
A _Reference takes an iterator of Step objects and yields a mapping from targets
to expected integers for each step, including zero.

`Sequence(plan: dict) -> None`

### Sequence.actions

`Sequence.actions() -> Iterator[Drive]`

Iterate external drives in order. No circuit, inferred ticks or expectations.

### Sequence.append

`Sequence.append(*batches: Mapping[str, int], expected: Mapping[_Target, int] | None = None) -> Sequence`

Return a new sequence with one extra step. Each argument is one drive.

### Sequence.check

`Sequence.check(circuit: Circuit, *, engine: Literal['auto', 'rust', 'compatibility'] = 'auto', actions: bool = False) -> Report`

Run once and grade end-of-step expectations. Check report.status for incomplete
or unchecked results. Change individual expectations with report.with_expected(),
or check another plan with report.record.check(other). Both reuse the original
samples after the project closes. Set actions=True for intermediate readings.

### Sequence.from_rows

`Sequence.from_rows(rows: Iterable[Mapping[str, int] | tuple[Mapping[str, int], Mapping[_Target, int]]], *, observe: Iterable[_Target] = ()) -> Sequence`

Build a continuous plan in one pass over 1–2049 rows. Each row is a full
input mapping or (inputs, expected). All rows must name the same inputs.
Expected targets are observed throughout, but checked only where specified.
Add targets with observe. Use a pin label, ("driver", label) or (component_id, port_index).

The first row sets power-on inputs at step zero. Each later row advances
the native clock if present, then drives all changed inputs simultaneously.
Repeating a row still takes one step. Pair rows with run(...).by_step()
or check(...).by_step() in the same order. Compare [both clock orders](sequence.md)
with `vibelogisim guide sequence`.

### Sequence.from_steps

`Sequence.from_steps(*, inputs: Mapping[str, int], steps: Iterable[_Batches], expected: Mapping[_Target, Mapping[int, int]] | None = None, observe: Iterable[_Target] = (), at_zero: _Batches = ()) -> Sequence`

Build steps 1 through N from initial inputs. Each mapping drives one
simultaneous batch. A list or tuple of mappings sends separate batches in order.
Assign each input at most once per step. at_zero runs after power-on before
sampling step zero.

Targets are an output pin label, ("driver", label) for its current whole-bus
source, or (component_id, port_index). expected maps each target to step numbers
and values. Add extra targets with observe. End-of-step readings can miss a
change between batches. Use run(actions=True) to inspect individual actions.

### Sequence.initial

`Sequence.initial: Mapping[str, int]`

Read-only pin values at power-on, before any at_zero batches.

### Sequence.load

`Sequence.load(path: str | PathLike[str]) -> Sequence`

Read a saved timing plan from a JSON file. No simulation starts until run() or
check().

### Sequence.prefix

`Sequence.prefix(tick: int) -> Sequence`

Keep all actions and checks through this sample, inclusive.

### Sequence.replace_after

`Sequence.replace_after(tick: int, *, steps: Iterable[_Batches], reference: _Reference | None = None) -> Sequence`

Keep the entire step at tick, then replace the suffix with new steps.

A reference sees the full new stimulus from zero. Only its suffix
predictions are used. All old checks up to and including tick survive.

### Sequence.run

`Sequence.run(circuit: Circuit, *, engine: Literal['auto', 'rust', 'compatibility'] = 'auto', actions: bool = False) -> Record`

Measure every target from power-on without grading. At each nonzero step a
native clock, if present, advances once before the input batches. Record.trace()
reads the final sample of each step.

Use actions=True for Record.actions() to compare values before and after each
tick or batch. To inspect RAM or display reception during a run, use
Circuit.simulate() with Simulation.memory() or received().

### Sequence.save

`Sequence.save(path: str | PathLike[str], *, overwrite: bool = False) -> None`

Export to a new file, or replace a generated file with overwrite=True.

### Sequence.steps

`Sequence.steps() -> Iterator[Step]`

Iterate the planned inputs and expectations, including step zero.

### Sequence.ticks

`Sequence.ticks: int`

Number of plan steps after step zero. Native tick counts advance only when the
circuit has a clock.

### Sequence.to_dict

`Sequence.to_dict() -> dict`

Return a detached copy of the timing plan, including watches and expectations.

### Sequence.with_expected

`Sequence.with_expected(target: _Target, changes: Mapping[int, int]) -> Sequence`

Set only the specified expectations, without changing any actions.

### Sequence.with_initial

`Sequence.with_initial(values: Mapping[str, int] | None = None, /, **kwargs: int) -> Sequence`

Return a new plan with initial inputs added or changed.

### Sequence.with_observed

`Sequence.with_observed(*targets: _Target) -> Sequence`

Include additional signals in the next run without changing any checks.

### Sequence.with_reference

`Sequence.with_reference(model: _Reference) -> Sequence`

Replace checks using one input-only pass. Yield a mapping per step, including 0.

Existing observations remain. The returned plan contains only static data.

## Simulation

An isolated run from Project.simulate() or Circuit.simulate(). Use a with block on
the creating thread. set() and tick() advance the experiment explicitly. They leave
the drawing and any running desktop simulation untouched. engine reports the
selected runtime. clocked indicates whether a native clock can advance.

read() and bits() report observed ports. To inspect a device at the current stable
instant, call memory(), vram(), received(), registers() or matrix() before the next action.
Select nested devices through Component.inside from the run root. Unsupported
devices or layouts raise UNSUPPORTED_DEVICE.

### Simulation.bits

`Simulation.bits(name: str) -> str`

Read the current observed port as raw bits, retaining x and e. Use read() for an
unsigned value.

### Simulation.clocked

`Simulation.clocked: bool | None`

### Simulation.close

`Simulation.close() -> None`

Release this run. Previously captured samples remain readable.

### Simulation.engine

`Simulation.engine: str`

### Simulation.matrix

`Simulation.matrix(component: Component) -> tuple[str, ...]`

Read a nonpersistent column-input LED matrix as rows from top to bottom,
leftmost bit first.

### Simulation.memory

`Simulation.memory(component: Component, offset: int = 0, count: int = 1) -> tuple[int, ...]`

Read 1 to 128 unsigned RAM or ROM words starting at the zero-based word offset.
An out-of-range span fails as a whole. Component.words reads the design's ROM
image.

### Simulation.next_edge

`Simulation.next_edge(*signals: str, edge: Literal['rising', 'falling'] = 'rising', limit: int) -> Transition`

Advance up to limit ticks to the first matching one-bit edge. matches lists
every matching signal in that action. Use next_event() for external input
batches.

### Simulation.next_event

`Simulation.next_event(*, limit: int, steps: Iterable[Mapping[str, int] | None] | None = None, **conditions: Callable[[Transition], bool]) -> Transition`

Stop on the first action satisfying any named condition. matches holds all
matching names. limit counts actions. By default each is a tick. In steps, None
ticks and a mapping drives one batch. Exhaustion raises NO_STIMULUS, a missed
deadline raises WaitTimeout.

### Simulation.read

`Simulation.read(name: str) -> int`

Read a bound port as an unsigned integer without advancing. Use bits() if the
signal has unknown or error bits (UNKNOWN).

A display input can change while the previous frame is held. Use
received(display) for the last accepted panel inputs, vram(display) for
stored screen words, memory(component) for RAM or ROM words, registers(component)
for a register bank and matrix(component) for LED rows.

### Simulation.received

`Simulation.received(display: Display) -> dict[str, str | None] | None`

Read the last input bits accepted by this display, keyed by input name. None
means no frame. A None entry means an unconnected input. A zero bit string is a
received value.

With an onChange update, observe=display.signals and read() can show new wire
values while this result holds the previous frame. This method does not render
pixels. For a pixel or character screen use vram(display).

### Simulation.registers

`Simulation.registers(component: Component) -> tuple[str, ...]`

Read the bit string at each register index in a bank recognized by the Rust
engine. Preserve unknown and error bits.

### Simulation.render

`Simulation.render(path: str | PathLike[str], *, circuit: Circuit | None = None, scale: int = 2) -> dict`

Draw the current Rust state to a new PNG or SVG without consuming a tick.

The root is drawn by default. Pass circuit=instance.inside to show one
running occurrence. Wire colors, pin readings and VRAM all come from the
same settled frame. The result includes the revision and tick count.

### Simulation.reset

`Simulation.reset(*, initial: Mapping[str, int] | None = None) -> Sample`

Restart the whole run at tick zero. Omit initial to reuse startup values or
supply a replacement for this restart only. Omitted pins in a replacement take
default values. Responders see Transition.restarted.

### Simulation.respond

`Simulation.respond(callback: Callable[[Transition], Mapping[str, int]], *, drives: str | Iterable[str]) -> None`

Reserve drive aliases for a synchronous model. Each responder sees the same
Transition.after and returns updates or {} to hold. Replies propagate together
once before watch() runs.

Reserved inputs reject competing writes. If a response fails, start a new run
because a model may have already changed its own state.

### Simulation.revision

`Simulation.revision: str`

### Simulation.sample

`Simulation.sample: Sample`

Latest settled observations, including any response batch. Keep this value for
later comparison.

### Simulation.set

`Simulation.set(values: Mapping[str, int] | None = None, /, **kwargs: int) -> Sample`

Drive one simultaneous batch by alias using a positional mapping or keywords.
Values must fit their widths. Returns the settled sample after any replies,
without advancing native ticks. A driven clock pin can still produce an edge.

### Simulation.tick

`Simulation.tick(count: int = 1) -> Sample`

Advance by count native ticks and return the final settled sample. One tick need
not be a full clock cycle. Use next_edge() to stop on a particular edge.
See [setting inputs before a tick](sequence.md#set-inputs-before-ticking) or `vibelogisim guide clock`.

### Simulation.ticks

`Simulation.ticks: int`

Native clock ticks since power-on or reset. Input changes consume zero ticks.

### Simulation.until

`Simulation.until(signal: str, value: int, *, limit: int) -> Sample`

Test the observed signal now and after each settled tick through limit.
WaitTimeout leaves the run at the deadline.

### Simulation.until_change

`Simulation.until_change(signal: str, *, limit: int) -> Sample`

Wait up to limit ticks for a change in raw bits. WaitTimeout leaves the last
sample available.

### Simulation.vram

`Simulation.vram(display: Display) -> tuple[int, ...]`

Read all unsigned pixel or character words from this instance without
advancing time. Address zero is the top left. For cell (x, y) read
sim.vram(display)[y * display.vram["width"] + x]. The initial image and
cleared cells contain zero. Use display.signals to observe the bus.

### Simulation.watch

`Simulation.watch(callback: Callable[[Transition], object]) -> None`

Call the observer once per action after all replies settle, including each tick,
set() and reset(). Inspect Transition.settled inside the callback. Callbacks
cannot advance this run.

## Source

Bindings and input order at one stable sample. No live run handles.

### Source.batch

`Source.batch: int`

### Source.batches

`Source.batches: tuple[tuple[int, Mapping[str, int]], ...]`

Pairs of (tick, simultaneous inputs), in order since the latest reset.

### Source.circuit

`Source.circuit: str`

### Source.dependencies

`Source.dependencies: str`

### Source.document

`Source.document: str`

### Source.drives

`Source.drives: Mapping[str, str | tuple[str, ...]]`

### Source.engine

`Source.engine: str`

### Source.epoch

`Source.epoch: int`

### Source.initial

`Source.initial: Mapping[str, int]`

### Source.observe

`Source.observe: Mapping[str, Probe]`

### Source.port

`Source.port(doc: Project | Draft | AttachedProject | DesktopSnapshot, name: str) -> Port`

Resolve a fresh port in the matching document and revision only.

### Source.responders

`Source.responders: tuple[str, ...]`

### Source.revision

`Source.revision: str`

### Source.run

`Source.run: str`

## Transition

One action and its optional responses. before precedes the action and after follows
its propagation. Responders see both. Watchers also see settled after all replies.
inputs holds the initiating set() batch, or None for a tick or reset.

### Transition.accepted

`Transition.accepted(clock: str, *signals: str) -> bool`

Test whether every one-bit qualifier was high immediately before a rising clock
edge. This checks a protocol condition. Verify storage separately with
Simulation.memory() or Simulation.received().

### Transition.after

`Transition.after: Sample`

### Transition.before

`Transition.before: Sample`

### Transition.falling

`Transition.falling(name: str) -> bool`

Detect a one-bit 1 to 0 edge during the action or the response.

### Transition.inputs

`Transition.inputs: Mapping[str, int] | None`

### Transition.matches

`Transition.matches: tuple[str, ...]`

### Transition.restarted

`Transition.restarted: bool`

True when reset() started a new epoch. A restart never counts as an edge.

### Transition.rising

`Transition.rising(name: str) -> bool`

Detect a one-bit 0 to 1 edge during the action or the response.

### Transition.settled

`Transition.settled: Sample | None`

## Vectors

Independent labelled pin cases. Each row contains inputs and expected mappings of
labels to unsigned integers. Provide every input pin and at least one output.
Duplicate inputs are rejected. Use Sequence when state must persist between steps.

`Vectors(rows: Iterable[Mapping[str, Mapping[str, int]]]) -> None`

### Vectors.check

`Vectors.check(circuit: Circuit, *, engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> Report`

Run each valid row from power-on. Invalid pin bindings or widths can leave rows
unavailable. Unknown bits count as mismatches. Use report.assert_passed() to
require a match for every row.

### Vectors.load

`Vectors.load(path: str | PathLike[str]) -> Vectors`

Read independent input and expected-output rows from a JSON array file.

### Vectors.save

`Vectors.save(path: str | PathLike[str], *, overwrite: bool = False) -> None`

Export to a new file, or replace a generated file with overwrite=True.

### Vectors.to_list

`Vectors.to_list() -> list[dict[str, dict[str, int]]]`

Return detached inputs and expectations suitable for JSON or a fresh Vectors
object.

## Vram

Video memory format. Width and height count cells, and bits is the width
of each pixel or character word.

### Vram.bits

`Vram.bits: Literal[1, 4, 8, 16]`

### Vram.height

`Vram.height: int`

### Vram.kind

`Vram.kind: Literal['pixel', 'text']`

### Vram.width

`Vram.width: int`

## WaitTimeout

An experiment reached its wait limit without a match. The run remains usable at its
latest settled sample. Inspect Simulation.sample before advancing again.

## Wire

A straight segment between start and end on one revision. Reacquire wires after
edits. Port.wires follows physical connections and Port.net_ids follows electrical
ones.

### Wire.circuit

`Wire.circuit: Circuit`

### Wire.end

`Wire.end: tuple[int, int]`

### Wire.id

`Wire.id: str`

### Wire.start

`Wire.start: tuple[int, int]`

## Matches

Ordered selection from a circuit or its peripherals. Iterate over all matches or
require exactly one with one().

### Matches.one

`Matches.one() -> _Item`

Return the sole match. An empty selection raises NOT_FOUND and several matches
raise AMBIGUOUS.

## Drawing

Only known positions go here. Query the circuit for connected ports after commit.

### Drawing.connect

`Drawing.connect(*points: tuple[int, int]) -> None`

Queue a literal wire through ordered points, including each bend. For port-based
routing use Circuit.route().

### Drawing.input

`Drawing.input(name: str, at: tuple[int, int], *, width: int = 1, facing: str = 'east', labelloc: str | None = None) -> None`

Queue a uniquely labelled input pin at the given terminal position.

### Drawing.output

`Drawing.output(name: str, at: tuple[int, int], *, width: int = 1, facing: str = 'west', labelloc: str | None = None) -> None`

Queue a uniquely labelled output pin at the given terminal position.

### Drawing.place

`Drawing.place(kind: str | Circuit, at: tuple[int, int], *, library: str | None = None, **attributes: str) -> None`

Queue a placement by integer anchor, using the same library and attribute rules
as Circuit.place().

## Routes

Port connections queued by Circuit.route(). Use the group inside the with block
before any other edit to the draft.

### Routes.connect

`Routes.connect(source: Port, target: Port, **options: object) -> None`

Queue one port pair, using the same options as Circuit.connect.

### Routes.replace_input

`Routes.replace_input(target: Port, source: Port, **options: object) -> None`

Queue a private branch replacement. Other receivers keep their old signal.

## Link

Pairs (queried bit, other bit), in increasing queried-bit order.

### Link.bits

`Link.bits: tuple[tuple[int, int], ...]`

### Link.port

`Link.port: vibelogisim.circuit.Port`

## Part

A captured placement in a SheetDiff. Its ID identifies a site within the observed
definition.

### Part.attributes

`Part.attributes: tuple[tuple[str, str], ...]`

### Part.id

`Part.id: str`

### Part.kind

`Part.kind: str`

### Part.library

`Part.library: str | None`

### Part.location

`Part.location: tuple[int, int]`

## DriverChange

Each tuple entry lists the active driving contacts of one receiver bit, low first.

### DriverChange.after

`DriverChange.after: tuple`

### DriverChange.before

`DriverChange.before: tuple`

### DriverChange.receiver

`DriverChange.receiver: tuple[str, int]`

## SheetSnapshot

A frozen observation of one definition, usable after the original file closes.

### SheetSnapshot.assert_preserved

`SheetSnapshot.assert_preserved(circuit: Circuit | SheetSnapshot, *, rewire: Port | Iterable[Port] = (), reroute: Port | Iterable[Port] = ()) -> None`

Check that old components, interfaces, wiring and bit drivers survive. Give old
input ports in rewire to allow driver changes or use reroute to allow only
private wire geometry changes. Violations raise NOT_PRESERVED.

### SheetSnapshot.branch

`SheetSnapshot.branch(port: Port) -> tuple[tuple[tuple[int, int], tuple[int, int]], ...]`

Pairs of points, from a captured port to the first fork or other terminal.

### SheetSnapshot.dependencies

`SheetSnapshot.dependencies: str`

### SheetSnapshot.diff

`SheetSnapshot.diff(circuit: Circuit | SheetSnapshot) -> SheetDiff`

Compare to a circuit or another captured version. No editing or validation policy.

### SheetSnapshot.document

`SheetSnapshot.document: str`

### SheetSnapshot.name

`SheetSnapshot.name: str`

### SheetSnapshot.revision

`SheetSnapshot.revision: str`

## SheetDiff

Compare placements, wire coverage and electrical changes by site. driver_changes
records the source contacts of each affected input bit. splits and joins compare
connectivity among terminals with unchanged interfaces.

### SheetDiff.added

`SheetDiff.added: tuple[Part, ...]`

### SheetDiff.after

`SheetDiff.after: SheetSnapshot`

### SheetDiff.assert_preserved

`SheetDiff.assert_preserved(*, rewire: Port | Iterable[Port] = (), reroute: Port | Iterable[Port] = ()) -> None`

Only the old private runs named here may disappear. Only rewire may change input bits.

### SheetDiff.before

`SheetDiff.before: SheetSnapshot`

### SheetDiff.dependencies_changed

`SheetDiff.dependencies_changed: bool`

### SheetDiff.driver_changes

`SheetDiff.driver_changes: tuple[DriverChange, ...]`

### SheetDiff.interfaces

`SheetDiff.interfaces: tuple[str, ...]`

### SheetDiff.modified

`SheetDiff.modified: tuple[tuple[Part, Part], ...]`

### SheetDiff.other_definitions

`SheetDiff.other_definitions: tuple[str, ...] | None`

### SheetDiff.removed

`SheetDiff.removed: tuple[Part, ...]`

## CheckReport

Static findings for one revision, usable after the document closes.
An INCOMPLETE error identifies unsupported components or connections.
A clean report still requires functional tests.

### CheckReport.circuits

`CheckReport.circuits: tuple[str, ...]`

### CheckReport.diagnostics

`CheckReport.diagnostics: tuple[Diagnostic, ...]`

### CheckReport.errors

`CheckReport.errors: tuple[Diagnostic, ...]`

### CheckReport.ok

`CheckReport.ok: bool`

True when the check completed without errors.

### CheckReport.revision

`CheckReport.revision: str`

### CheckReport.to_dict

`CheckReport.to_dict() -> dict[str, object]`

The same JSON-ready result printed by vibelogisim check FILE --json.

### CheckReport.warnings

`CheckReport.warnings: tuple[Diagnostic, ...]`

## Diagnostic

One finding in a local definition. The component ID is scoped to this
revision. Port and bit indices start at zero. Location is the terminal
position when known, otherwise the component anchor.

Codes include DANGLING_INPUT, WIDTH_MISMATCH, MULTIPLE_DRIVERS,
MISSING_SUBCIRCUIT and INCOMPLETE. A shared conditional bus or identical
fixed drives warrant review. A two-input gate may ignore a bare terminal.
These warnings alone do not fail the check.

### Diagnostic.bits

`Diagnostic.bits: tuple[int, ...]`

### Diagnostic.circuit

`Diagnostic.circuit: str`

### Diagnostic.code

`Diagnostic.code: str`

### Diagnostic.component

`Diagnostic.component: str | None`

### Diagnostic.location

`Diagnostic.location: tuple[int, int] | None`

### Diagnostic.message

`Diagnostic.message: str`

### Diagnostic.port

`Diagnostic.port: int | None`

### Diagnostic.severity

`Diagnostic.severity: Literal['error', 'warning']`

## InspectedProject

Structure-only view from Project.inspect(). Inspect components, attributes and wires
without resolving libraries. Operations requiring the runtime raise STRUCTURE_ONLY.

### InspectedProject.circuit

`InspectedProject.circuit(name: str) -> Circuit`

Look up a shared local definition by exact name. Missing definitions raise
NOT_FOUND.

### InspectedProject.circuits

`InspectedProject.circuits: tuple[Circuit, ...]`

All local definitions, including main. A definition can have multiple instances.

### InspectedProject.close

`InspectedProject.close() -> None`

Release this drawing and invalidate its circuit handles.

### InspectedProject.dependencies

`InspectedProject.dependencies: str`

Fingerprint of the resolved libraries. Compare it alongside document and
revision when reusing observations.

### InspectedProject.dirty

`InspectedProject.dirty: bool`

Whether the current design has unsaved changes. An applied edit may still need
saving.

### InspectedProject.document

`InspectedProject.document: str`

Evidence scope. Equal contents at two paths do not identify one document.

### InspectedProject.libraries

`InspectedProject.libraries: dict[str, str]`

Library descriptors recorded in this design, keyed by local library id.

### InspectedProject.main

`InspectedProject.main: Circuit`

Entry circuit definition. Use circuit(name) for another definition or
Component.inside to follow a specific instance.

### InspectedProject.origin

`InspectedProject.origin: str`

Where this snapshot came from. A draft never identifies the published version.

### InspectedProject.path

`InspectedProject.path: Path | None`

Current file path, or None for an untitled design or a view without a shared
path.

### InspectedProject.revision

`InspectedProject.revision: str`

Design version used to bind edits and runs. Inputs and clock ticks leave it
unchanged.

### InspectedProject.simulate

`InspectedProject.simulate(circuit: Circuit | str | None = None, *, drives: Mapping[str, Component | Port] | None = None, observe: Mapping[str, Component | Port] | None = None, initial: Mapping[str, int] | None = None, engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> Simulation`

Start a private run at power-on on this revision, using the main definition by
default. The desktop clock and live inputs stay unchanged. Use
AttachedProject.sample() for a live frame.

Bind drives to root input pins, buttons or local mouse outputs. By default,
labelled input pins and named buttons are bound. Map observation aliases
to pins, buttons or individual ports with observe. By default, labelled
output pins are observed. Pass {} to disable either automatic binding.
Use Component.inside to select nested buttons or probes. The initial
mapping sets bound root pins before propagation. Buttons require set().

Use Simulation.set() or tick() to advance, then read() or bits() for wires. For
stored values call memory(), registers(), matrix() or received() on the run
before advancing again. For example, observe=display.signals can change while
received(display) still holds an earlier frame.

## Connection

One bit after the cut. Drivers are terminals, not observed drive levels.

### Connection.direction

`Connection.direction: str`

### Connection.drivers

`Connection.drivers: tuple[Bit, ...]`

### Connection.inside

`Connection.inside: tuple[Bit, ...]`

### Connection.landings

`Connection.landings: tuple[tuple[int, int], ...]`

### Connection.original

`Connection.original: str | None`

### Connection.outside

`Connection.outside: tuple[Bit, ...]`

### Connection.outside_drivers

`Connection.outside_drivers: tuple[Bit, ...]`

## Fragment

An isolated selection from Circuit.fragment(). Inspect boundary bits through
connections, inputs and outputs. simulate() leaves the drawing alone. extract()
edits a draft. Reselect the fragment after any design change.

### Fragment.circuit

`Fragment.circuit: Circuit`

### Fragment.components

`Fragment.components: tuple[Component, ...]`

### Fragment.connections

`Fragment.connections: tuple[Connection, ...]`

### Fragment.extract

`Fragment.extract(name: str, *, inputs: Mapping[str, Iterable[Port | tuple[int, int]]] | None = None, outputs: Mapping[str, Iterable[Port | tuple[int, int]]] | None = None, replace_at: tuple[int, int] | None = None) -> Circuit`

Copy the selection to a new draft definition. Each input or output maps a pin
label to (port, *bends, at). To replace the original selection with an instance
at replace_at, expose every crossing and keep all private wires.

### Fragment.inputs

`Fragment.inputs: tuple[Connection, ...]`

### Fragment.net

`Fragment.net(bit: Bit) -> Connection`

Find one terminal bit in this selection, retaining its original binding.

### Fragment.outputs

`Fragment.outputs: tuple[Connection, ...]`

### Fragment.revision

`Fragment.revision: str`

### Fragment.simulate

`Fragment.simulate(*, drives: Mapping[str, Port], observe: Mapping[str, Port], engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> Simulation`

Run only the selection from power-on, mapping aliases to selected ports. Drives
use existing input pins and buttons or temporary pins on undriven buses. Every
driven bit needs a single source.

### Fragment.wires

`Fragment.wires: tuple[Wire, ...]`

## DesktopPage

Object IDs belong to this snapshot. Reinspect after a change.

### DesktopPage.all_items

`DesktopPage.all_items() -> list[dict]`

Collect all pages of components and wires from this snapshot.

### DesktopPage.check_timing

`DesktopPage.check_timing(sequence: dict | Sequence) -> dict`

Check an isolated sequence of ticks. Tick zero precedes clock advance.

### DesktopPage.check_vectors

`DesktopPage.check_vectors(vectors: list[dict] | Vectors) -> dict`

Run independent pin combinations in fresh isolated simulations.

### DesktopPage.circuit

`DesktopPage.circuit: str`

### DesktopPage.circuits

`DesktopPage.circuits: list[str]`

### DesktopPage.connections

`DesktopPage.connections(ids: Items[str] | None = None, *, offset: int = 0, limit: int = 40) -> dict`

Trace electrical contacts and wire bits. Omit ids for the current selection.

### DesktopPage.dirty

`DesktopPage.dirty: bool`

### DesktopPage.items

`DesktopPage.items: list[dict]`

### DesktopPage.next

`DesktopPage.next: int | None`

### DesktopPage.preview

`DesktopPage.preview(reason: str, *, remove_wires: Items[str] = (), wires: Items[Items[Items[int]]] = (), attributes: Mapping[Component, Mapping[str, str]] | Items[dict] = (), vectors: Vectors | Items[dict] = (), sequence: dict | Sequence | None = None) -> DesktopCandidate`

Try one private change. Only candidate.propose() sends it for review.

### DesktopPage.preview_input

`DesktopPage.preview_input(target: Port | tuple[str, int], source: Port | tuple[str, int], *, reason: str, vectors: Vectors | Items[dict] = (), sequence: dict | Sequence | None = None) -> DesktopCandidate`

Try a replacement in private, keeping the original available for comparison.

### DesktopPage.proposals

`DesktopPage.proposals: dict`

### DesktopPage.propose

`DesktopPage.propose(reason: str, *, remove_wires: Items[str] = (), wires: Items[Items[Items[int]]] = (), attributes: Mapping[Component, Mapping[str, str]] | Items[dict] = (), vectors: Vectors | Items[dict] = (), sequence: dict | Sequence | None = None) -> dict`

Offer one change for desktop review. Keep this connection open for the decision.

### DesktopPage.replace_input

`DesktopPage.replace_input(target: Port | tuple[str, int], source: Port | tuple[str, int], *, reason: str, vectors: Vectors | Items[dict] = (), sequence: dict | Sequence | None = None) -> dict`

Propose a driver replacement for desktop review using snapshot ports or
(component ID, port index) pairs. Use preview_input() for a private trial.

### DesktopPage.revision

`DesktopPage.revision: str`

### DesktopPage.signals

`DesktopPage.signals(ids: Items[str] | None = None, *, offset: int = 0, limit: int = 40) -> dict`

Read one page of a matching visible frame without driving the clock. Later pages
may see a newer frame.

### DesktopPage.snapshot

`DesktopPage.snapshot: str`

### DesktopPage.view

`DesktopPage.view: dict`

## DesktopSnapshot

Read-only design, including unsaved work. Closing it leaves the desktop connected.

### DesktopSnapshot.circuit

`DesktopSnapshot.circuit(name: str) -> Circuit`

Look up a shared local definition by exact name. Missing definitions raise
NOT_FOUND.

### DesktopSnapshot.circuits

`DesktopSnapshot.circuits: tuple[Circuit, ...]`

All local definitions, including main. A definition can have multiple instances.

### DesktopSnapshot.close

`DesktopSnapshot.close() -> None`

End this snapshot's experiments and leave the approved desktop connection open.

### DesktopSnapshot.dependencies

`DesktopSnapshot.dependencies: str`

Fingerprint of the resolved libraries. Compare it alongside document and
revision when reusing observations.

### DesktopSnapshot.dirty

`DesktopSnapshot.dirty: bool`

Whether the current design has unsaved changes. An applied edit may still need
saving.

### DesktopSnapshot.document

`DesktopSnapshot.document: str`

Evidence scope. Equal contents at two paths do not identify one document.

### DesktopSnapshot.libraries

`DesktopSnapshot.libraries: dict[str, str]`

Library descriptors recorded in this design, keyed by local library id.

### DesktopSnapshot.main

`DesktopSnapshot.main: Circuit`

Entry circuit definition. Use circuit(name) for another definition or
Component.inside to follow a specific instance.

### DesktopSnapshot.path

`DesktopSnapshot.path: Path | None`

Current file path, or None for an untitled design or a view without a shared
path.

### DesktopSnapshot.revision

`DesktopSnapshot.revision: str`

Design version used to bind edits and runs. Inputs and clock ticks leave it
unchanged.

### DesktopSnapshot.show

`DesktopSnapshot.show(target: Component | Port | Failure | TimingReport | VectorReport, *, message: str | None = None, cases: Vectors | Sequence | CircuitTest | None = None) -> None`

Offer an exact location without moving the pointer or changing the visible circuit.

The user can choose to visit the latest location while connected.
Optional expectations are tested on the target definition, from power-on,
only when the user asks. No live signal is changed and no edit is proposed.

### DesktopSnapshot.simulate

`DesktopSnapshot.simulate(circuit: Circuit | str | None = None, *, drives: Mapping[str, Component | Port] | None = None, observe: Mapping[str, Component | Port] | None = None, initial: Mapping[str, int] | None = None, engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> Simulation`

Start a private run at power-on on this revision, using the main definition by
default. The desktop clock and live inputs stay unchanged. Use
AttachedProject.sample() for a live frame.

Bind drives to root input pins, buttons or local mouse outputs. By default,
labelled input pins and named buttons are bound. Map observation aliases
to pins, buttons or individual ports with observe. By default, labelled
output pins are observed. Pass {} to disable either automatic binding.
Use Component.inside to select nested buttons or probes. The initial
mapping sets bound root pins before propagation. Buttons require set().

Use Simulation.set() or tick() to advance, then read() or bits() for wires. For
stored values call memory(), registers(), matrix() or received() on the run
before advancing again. For example, observe=display.signals can change while
received(display) still holds an earlier frame.

## DesktopCandidate

One private, immutable desk edit. Exit without proposing to discard it.

### DesktopCandidate.circuit

`DesktopCandidate.circuit(name: str) -> Circuit`

Look up a shared local definition by exact name. Missing definitions raise
NOT_FOUND.

### DesktopCandidate.circuits

`DesktopCandidate.circuits: tuple[Circuit, ...]`

All local definitions, including main. A definition can have multiple instances.

### DesktopCandidate.close

`DesktopCandidate.close() -> None`

Discard the private trial if it has not been proposed. Submitted offers stay
under desktop review.

### DesktopCandidate.dependencies

`DesktopCandidate.dependencies: str`

Fingerprint of the resolved libraries. Compare it alongside document and
revision when reusing observations.

### DesktopCandidate.dirty

`DesktopCandidate.dirty: bool`

Whether the current design has unsaved changes. An applied edit may still need
saving.

### DesktopCandidate.document

`DesktopCandidate.document: str`

Evidence scope. Equal contents at two paths do not identify one document.

### DesktopCandidate.libraries

`DesktopCandidate.libraries: dict[str, str]`

Library descriptors recorded in this design, keyed by local library id.

### DesktopCandidate.main

`DesktopCandidate.main: Circuit`

Entry circuit definition. Use circuit(name) for another definition or
Component.inside to follow a specific instance.

### DesktopCandidate.path

`DesktopCandidate.path: Path | None`

Current file path, or None for an untitled design or a view without a shared
path.

### DesktopCandidate.propose

`DesktopCandidate.propose() -> dict`

Send this exact change once. Only a decision in the window can apply it.

### DesktopCandidate.revision

`DesktopCandidate.revision: str`

Design version used to bind edits and runs. Inputs and clock ticks leave it
unchanged.

### DesktopCandidate.show

`DesktopCandidate.show(target: Component | Port | Failure | TimingReport | VectorReport, *, message: str | None = None, cases: Vectors | Sequence | CircuitTest | None = None) -> None`

Offer an exact location without moving the pointer or changing the visible circuit.

The user can choose to visit the latest location while connected.
Optional expectations are tested on the target definition, from power-on,
only when the user asks. No live signal is changed and no edit is proposed.

### DesktopCandidate.simulate

`DesktopCandidate.simulate(circuit: Circuit | str | None = None, *, drives: Mapping[str, Component | Port] | None = None, observe: Mapping[str, Component | Port] | None = None, initial: Mapping[str, int] | None = None, engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> Simulation`

Start a private run at power-on on this revision, using the main definition by
default. The desktop clock and live inputs stay unchanged. Use
AttachedProject.sample() for a live frame.

Bind drives to root input pins, buttons or local mouse outputs. By default,
labelled input pins and named buttons are bound. Map observation aliases
to pins, buttons or individual ports with observe. By default, labelled
output pins are observed. Pass {} to disable either automatic binding.
Use Component.inside to select nested buttons or probes. The initial
mapping sets bound root pins before propagation. Buttons require set().

Use Simulation.set() or tick() to advance, then read() or bits() for wires. For
stored values call memory(), registers(), matrix() or received() on the run
before advancing again. For example, observe=display.signals can change while
received(display) still holds an earlier frame.

## AttachedProject

A branch from Client.attach() or Project.attach() including unsaved work. simulate()
starts privately from power-on. signals() and sample() read the running desktop.
apply() and replace() commit to its undo history under the workbench save policy.

### AttachedProject.apply

`AttachedProject.apply(draft: Draft, *, title: str = '修改电路') -> dict | None`

Accept a draft from this branch as one undoable edit. A successful apply closes
the draft. Select components again from the updated project. Stale drafts
require a fresh edit.

A file Project returns None and needs save() to write to disk. An
AttachedProject updates the desktop and returns a receipt. Check saved and dirty
separately. Pass its optional change to Client.change() to look back later.
If detached is true, the receipt stands and you must reconnect
before further work.

### AttachedProject.circuit

`AttachedProject.circuit(name: str) -> Circuit`

Look up a shared local definition by exact name. Missing definitions raise
NOT_FOUND.

### AttachedProject.circuits

`AttachedProject.circuits: tuple[Circuit, ...]`

All local definitions, including main. A definition can have multiple instances.

### AttachedProject.close

`AttachedProject.close() -> None`

Disconnect this attachment and end its experiments. The workbench stays open.

### AttachedProject.dependencies

`AttachedProject.dependencies: str`

Fingerprint of the resolved libraries. Compare it alongside document and
revision when reusing observations.

### AttachedProject.dirty

`AttachedProject.dirty: bool`

Whether the current design has unsaved changes. An applied edit may still need
saving.

### AttachedProject.document

`AttachedProject.document: str`

Evidence scope. Equal contents at two paths do not identify one document.

### AttachedProject.edit

`AttachedProject.edit() -> Draft`

Create a private draft of this version. Edit draft.main or draft.circuit(name),
then call apply(draft) inside the with block to keep changes. Otherwise exit
discards them.

### AttachedProject.libraries

`AttachedProject.libraries: dict[str, str]`

Library descriptors recorded in this design, keyed by local library id.

### AttachedProject.main

`AttachedProject.main: Circuit`

Entry circuit definition. Use circuit(name) for another definition or
Component.inside to follow a specific instance.

### AttachedProject.outline

`AttachedProject.outline(circuit: str | None = None, *, json: bool = True) -> dict | str`

Summarize the selected circuit as structured data or as text with json=False.

### AttachedProject.path

`AttachedProject.path: Path | None`

Current file path, or None for an untitled design or a view without a shared
path.

### AttachedProject.picture

`AttachedProject.picture(path: str | PathLike[str], *, circuit: Circuit | str | None = None, row: Row | None = None) -> dict`

Write a new PNG, optionally verifying and showing a measured Vectors row.

### AttachedProject.referenced

`AttachedProject.referenced: dict | None`

### AttachedProject.replace

`AttachedProject.replace(xml: str, *, title: str = '修改电路') -> dict`

Commit complete .circ text as one undoable desktop edit. Inspect saved and dirty
in the receipt. Pass its optional change to Client.change() to look back later.
A detached receipt requires reconnecting, never resubmitting.

### AttachedProject.revision

`AttachedProject.revision: str`

Design version used to bind edits and runs. Inputs and clock ticks leave it
unchanged.

### AttachedProject.sample

`AttachedProject.sample(ids: list[str] | tuple[str, ...] | None = None) -> dict`

Read up to 2048 live components from one desktop frame. Use simulate() for a
separate, controllable experiment from power-on.

### AttachedProject.signals

`AttachedProject.signals(ids: list[str] | tuple[str, ...] | None = None, *, offset: int = 0) -> dict`

Read a page of component signals without advancing the desktop clock. Separate
requests can see different frames. Use sample() for a coherent set.

### AttachedProject.simulate

`AttachedProject.simulate(circuit: Circuit | str | None = None, *, drives: Mapping[str, Component | Port] | None = None, observe: Mapping[str, Component | Port] | None = None, initial: Mapping[str, int] | None = None, engine: Literal['auto', 'rust', 'compatibility'] = 'auto') -> Simulation`

Start a private run at power-on on this revision, using the main definition by
default. The desktop clock and live inputs stay unchanged. Use
AttachedProject.sample() for a live frame.

Bind drives to root input pins, buttons or local mouse outputs. By default,
labelled input pins and named buttons are bound. Map observation aliases
to pins, buttons or individual ports with observe. By default, labelled
output pins are observed. Pass {} to disable either automatic binding.
Use Component.inside to select nested buttons or probes. The initial
mapping sets bound root pins before propagation. Buttons require set().

Use Simulation.set() or tick() to advance, then read() or bits() for wires. For
stored values call memory(), registers(), matrix() or received() on the run
before advancing again. For example, observe=display.signals can change while
received(display) still holds an earlier frame.

### AttachedProject.source

`AttachedProject.source() -> str`

Get the current branch's original .circ text, including unsaved edits.

### AttachedProject.view

`AttachedProject.view: dict`

Workbench view and selection captured with this branch. referenced retains the
original copied selection, if supplied.

### AttachedProject.window

`AttachedProject.window: str`

## Peripherals

Devices on one circuit definition or observation path. Find existing devices with
buttons, displays and mice. Place or edit them on a draft definition.

### Peripherals.button

`Peripherals.button(at: tuple[int, int], *, label: str = '', key: str | None = None, icon: str | None = None, width: int = 100, height: int = 60, radius: float = 0.32, color: str = '#e7edf6') -> Button`

Place a workbench button at its output terminal. Wire button.out or bind the
button itself in drives.

### Peripherals.buttons

`Peripherals.buttons: Matches[Button]`

Workbench buttons with stored appearance data. Circuit.find("Button") also
includes ordinary native buttons.

### Peripherals.circuit

`Peripherals.circuit: Circuit`

### Peripherals.display

`Peripherals.display(at: tuple[int, int], *, inputs: Mapping[str, int] | None = None, size: tuple[int, int] = (320, 180), update: Literal['live'] | dict[str, str] = 'live', layers: Iterable[dict] = (), assets: dict[str, str] | None = None, screen: ScreenPlacement | None = None) -> Display`

Place input 0 at the given position. inputs maps names to widths in wiring
order. size sets pixel resolution and screen sets placement in circuit units.

The default updates live. With update={"onChange": "Frame"}, a change on the
declared Frame input captures a new frame. Use Simulation.received() to inspect
accepted input bits.

### Peripherals.displays

`Peripherals.displays: Matches[Display]`

Display placements on this sheet. Use displays.one() when exactly one screen is
expected.

### Peripherals.import_image

`Peripherals.import_image(source: str | PathLike[str]) -> str`

Stage a PNG, JPEG or WebP up to 16 MiB and return a relative path. Saving or
exporting includes only referenced images.

### Peripherals.mice

`Peripherals.mice: Matches[Mouse]`

Complete mouse inputs, including legacy groups backed by interface pins.

### Peripherals.mouse

`Peripherals.mouse(at: tuple[int, int], *, x: tuple[int, int, int] = (0, 255, 8), y: tuple[int, int, int] = (0, 255, 8), pad: dict[str, int] | None = None, label: str | None = None) -> Mouse`

Place a local mouse input starting at the X output. Give each axis as (start, end, bit
width). Use Mouse.attach() to select a display region.

### Peripherals.pixel_screen

`Peripherals.pixel_screen(at: tuple[int, int], *, width: int = 64, height: int = 64, bits: Literal[1, 4, 8, 16] = 8, screen: ScreenPlacement | None = None) -> Display`

Place Addr at the given position. Choose 32×32, 64×64, 128×64 or 128×96
cells and 1-bit black/white, 4-bit VGA, 8-bit RGB332 or 16-bit RGB565.
Defaults to 64×64 RGB332. screen controls placement in circuit units.

Wire signals in order Addr, Data, WE, Clk, Clr. A rising Clk with WE high
writes Data at Addr. Clr high clears immediately. Read the stored pixel
at (x, y) with sim.vram(display)[y * width + x].

### Peripherals.text_screen

`Peripherals.text_screen(at: tuple[int, int], *, width: int = 40, height: int = 25, bits: Literal[8, 16] = 8, screen: ScreenPlacement | None = None) -> Display`

Place a 32×16, 40×25 or 80×25 character screen with Addr at the given
position. Each cell covers 8×16 pixels. The default is 40×25 ASCII. Use 16-bit words
with ASCII in bits 0–7 and VGA foreground and background in bits 8–11
and 12–15. Nonprinting codes leave the cell blank.

With WE high, a rising Clk stores Data at Addr. Clr high clears immediately.
Address zero is the top left. sim.vram(display) returns words in row order.

## Display

One screen on this circuit or instance. Wire signals, then call Simulation.vram()
for stored pixel or character words or Simulation.received() for panel inputs.

### Display.__getitem__

`Display.__getitem__(name_or_index: str | int) -> Port`

Select exactly one terminal by role, native tooltip or zero-based index.
part[name] is equivalent. For repeated splitter branches use branch(index).

### Display.address

`Display.address: Port`

Address terminal of a built-in RAM or ROM. Read stored words with
Simulation.memory().

### Display.attributes

`Display.attributes: Mapping[str, str]`

Read-only stored attributes. Use properties() for native defaults and editable
fields, then update() on a draft.

### Display.bounds

`Display.bounds: tuple[int, int, int, int]`

Native body rectangle (x, y, width, height) in circuit coordinates.

### Display.branch

`Display.branch(index: int) -> Port`

Select a zero-based splitter branch. The trunk is port 0 and branch(0) is port
1.

### Display.circuit

`Display.circuit: Circuit`

### Display.definition

`Display.definition: Circuit`

Open the shared local definition. Draft changes affect every instance of it. Use
inside for instance-specific readings or specialize() before editing one
placement.

### Display.drawing

`Display.drawing: dict`

Read a detached copy of the stored display drawing. Use edit() to persist
changes in the draft.

### Display.edit

`Display.edit() -> Iterator[dict]`

Edit a copy with display.edit() as drawing. Normal exit validates and applies
one change to the draft. Keep input names, widths and order unchanged.
Move or scale a memory screen with drawing["screen"]. For a layer panel,
set drawing["update"] = "live" for immediate refresh, or use
{"onChange": "Mark"} to accept a frame on either change of the Mark input.
Reopen the saved copy and check sim.received(display) with Mark held.

### Display.id

`Display.id: str`

### Display.inputs

`Display.inputs: tuple[Port, ...]`

Receiving terminals in native order. A circuit output pin receives a signal
inside its definition.

### Display.inside

`Display.inside: Circuit`

Follow this local placement for observations. Select a nested RAM or display
through inside from the simulation root. For shared edits use definition. To
isolate this placement first use specialize().

### Display.key

`Display.key: str | None`

Configured keyboard shortcut for a workbench button, or None.

### Display.kind

`Display.kind: str`

### Display.label

`Display.label: str`

Displayed label, or an empty string when absent. A button can also have a key
binding.

### Display.library

`Display.library: str | None`

### Display.load

`Display.load(words: Iterable[int], *, at: int | None = None) -> None`

Replace the entire ROM image in a draft definition or patch it starting at word
address at. This edits the design. Simulation.memory() reads current device
state.

### Display.location

`Display.location: tuple[int, int]`

### Display.move

`Display.move(delta: tuple[int, int], *, detach: bool = False) -> Component`

Move and return the component at its new location.

### Display.origin

`Display.origin: str`

### Display.out

`Display.out: Port`

Require one output terminal. Use ports for multiple outputs. A circuit input pin
drives its definition through this terminal.

### Display.port

`Display.port(name_or_index: str | int) -> Port`

Select exactly one terminal by role, native tooltip or zero-based index.
part[name] is equivalent. For repeated splitter branches use branch(index).

### Display.ports

`Display.ports: tuple[Port, ...]`

All native terminals for the current configuration. Reacquire them after an
attribute or symbol change.

### Display.properties

`Display.properties() -> dict[str, dict]`

Query native fields for this configuration, including defaults and choices.

### Display.signals

`Display.signals: dict[str, Port]`

Map display input names to ports for wiring or observe=display.signals. These
wires may change while the screen holds an older frame. Call
Simulation.vram(display) for stored words or Simulation.received(display) for
the latest inputs accepted by a layer panel.

### Display.specialize

`Display.specialize(name: str) -> Component`

Copy this draft definition and its ancestors along the selected path.

Start from main to isolate one occurrence in the whole design. Starting
from another shared definition affects every instance of that root.
Edit the returned component's definition and reacquire the old path.

### Display.update

`Display.update(**attributes: str) -> None`

Set native attributes on a draft using string values. Check properties() for
editable fields and valid choices. Reacquire ports after changes.

### Display.update_layer

`Display.update_layer(layer_id: str, **changes: object) -> None`

Change one layer, including a member of a group, by stable id.

### Display.vram

`Display.vram: Vram | None`

Return the stored kind, width, height and bits, or None for a layer panel.
Width and height count addressable cells. drawing["size"] is the pixel canvas.

### Display.words

`Display.words: tuple[int, ...]`

Read the design's zero-padded ROM image in address order. Use
Simulation.memory() for a range of RAM or ROM words in a running experiment.

## Mouse

A local device with X, Y, buttons and valid outputs. Connect them as ordinary
ports or bind them as simulation drives on a selected instance. Older files can
still use input pins whose values are supplied by a parent circuit.

### Mouse.attach

`Mouse.attach(screen: Display | None, *, region: tuple[int, int, int, int] | None = None) -> None`

Map the mouse to a display on the same sheet. region is (left, top, width,
height) in screen pixels and defaults to the whole display. Pass None for screen
to restore the standalone pad.

### Mouse.axes

`Mouse.axes: tuple[tuple[int, int, int], tuple[int, int, int]]`

X and Y as (start, end, bit width) triples. Reversed ranges are allowed.

### Mouse.buttons

`Mouse.buttons: Port`

Five-bit mouse button mask output port.

### Mouse.location

`Mouse.location: tuple[int, int]`

Anchor of the X pin in circuit units.

### Mouse.mapping

`Mouse.mapping: dict`

Read a detached copy of axis ranges, pad settings and any display attachment.

### Mouse.update

`Mouse.update(*, x: tuple[int, int, int] | None = None, y: tuple[int, int, int] | None = None, pad: dict[str, int] | None = ..., label: str | None = ...) -> None`

Change either axis (start, end, width) or the standalone pad and label on a
draft. Omit pad or label to retain it. Pass None to remove it.

### Mouse.valid

`Mouse.valid: Port`

One-bit port indicating whether the pointer is in the active region.

### Mouse.x

`Mouse.x: Port`

Horizontal coordinate output port.

### Mouse.y

`Mouse.y: Port`

Vertical coordinate output port.

## Button

A native I/O button. Use directly as a drive or wire its .out.

### Button.__getitem__

`Button.__getitem__(name_or_index: str | int) -> Port`

Select exactly one terminal by role, native tooltip or zero-based index.
part[name] is equivalent. For repeated splitter branches use branch(index).

### Button.address

`Button.address: Port`

Address terminal of a built-in RAM or ROM. Read stored words with
Simulation.memory().

### Button.appearance

`Button.appearance: dict`

Read a detached copy of this button's visual and keyboard settings.

### Button.attributes

`Button.attributes: Mapping[str, str]`

Read-only stored attributes. Use properties() for native defaults and editable
fields, then update() on a draft.

### Button.bounds

`Button.bounds: tuple[int, int, int, int]`

Native body rectangle (x, y, width, height) in circuit coordinates.

### Button.branch

`Button.branch(index: int) -> Port`

Select a zero-based splitter branch. The trunk is port 0 and branch(0) is port
1.

### Button.circuit

`Button.circuit: Circuit`

### Button.definition

`Button.definition: Circuit`

Open the shared local definition. Draft changes affect every instance of it. Use
inside for instance-specific readings or specialize() before editing one
placement.

### Button.id

`Button.id: str`

### Button.inputs

`Button.inputs: tuple[Port, ...]`

Receiving terminals in native order. A circuit output pin receives a signal
inside its definition.

### Button.inside

`Button.inside: Circuit`

Follow this local placement for observations. Select a nested RAM or display
through inside from the simulation root. For shared edits use definition. To
isolate this placement first use specialize().

### Button.key

`Button.key: str | None`

Configured keyboard shortcut for a workbench button, or None.

### Button.kind

`Button.kind: str`

### Button.label

`Button.label: str`

Displayed label, or an empty string when absent. A button can also have a key
binding.

### Button.library

`Button.library: str | None`

### Button.load

`Button.load(words: Iterable[int], *, at: int | None = None) -> None`

Replace the entire ROM image in a draft definition or patch it starting at word
address at. This edits the design. Simulation.memory() reads current device
state.

### Button.location

`Button.location: tuple[int, int]`

### Button.move

`Button.move(delta: tuple[int, int], *, detach: bool = False) -> Component`

Move and return the component at its new location.

### Button.origin

`Button.origin: str`

### Button.out

`Button.out: Port`

Require one output terminal. Use ports for multiple outputs. A circuit input pin
drives its definition through this terminal.

### Button.port

`Button.port(name_or_index: str | int) -> Port`

Select exactly one terminal by role, native tooltip or zero-based index.
part[name] is equivalent. For repeated splitter branches use branch(index).

### Button.ports

`Button.ports: tuple[Port, ...]`

All native terminals for the current configuration. Reacquire them after an
attribute or symbol change.

### Button.properties

`Button.properties() -> dict[str, dict]`

Query native fields for this configuration, including defaults and choices.

### Button.specialize

`Button.specialize(name: str) -> Component`

Copy this draft definition and its ancestors along the selected path.

Start from main to isolate one occurrence in the whole design. Starting
from another shared definition affects every instance of that root.
Edit the returned component's definition and reacquire the old path.

### Button.update

`Button.update(**changes: object) -> None`

Change appearance or key binding on the draft. Pass key=None to remove the
shortcut.

### Button.words

`Button.words: tuple[int, ...]`

Read the design's zero-padded ROM image in address order. Use
Simulation.memory() for a range of RAM or ROM words in a running experiment.

## Check

One expected reading at a sequence step. tick is the plan index. sample.ticks is the
native clock count and can differ.

### Check.bits

`Check.bits: str | None`

Raw bits at the end of this step, or None if the step was not measured.

### Check.component

`Check.component: str | None`

### Check.driver

`Check.driver: str | None`

### Check.error

`Check.error: str | None`

### Check.expected

`Check.expected: int`

### Check.failure

`Check.failure() -> Failure`

Preserve the exact batches leading up to this mismatch, including external clocks.

### Check.pin

`Check.pin: str | None`

### Check.port

`Check.port: int`

### Check.sample

`Check.sample: Sample | None`

### Check.signal

`Check.signal: str`

Resolved alias for Sample.bits(). An unresolved target uses its query name.

### Check.status

`Check.status: Literal['passed', 'failed', 'unreached']`

An observed mismatch or unknown value fails. A missing sample is unreached.

### Check.target

`Check.target: dict`

Portable query. The component and port fields record where it resolved this time.

### Check.tick

`Check.tick: int`

### Check.to_dict

`Check.to_dict() -> dict`

Export the portable target, resolved address, expected and measured values and
verdict.

### Check.value

`Check.value: int | None`

Unsigned result or None for unmeasured, unknown or erroneous signals. Check bits
and status to distinguish them.

## sequence.Change

One pair of timing checks. reason explains an incomparable pair, including a changed
input history or target.

### sequence.Change.after

`sequence.Change.after: Check | None`

### sequence.Change.before

`sequence.Change.before: Check | None`

### sequence.Change.reason

`sequence.Change.reason: str | None`

### sequence.Change.to_dict

`sequence.Change.to_dict() -> dict`

Serialize both checks and any reason they could not be compared.

## sequence.Report

Result from Sequence.check() or Record.check(). Inspect status before interpreting
failed. A complete measurement with no expectations is unchecked. For each row
in report.failed, inspect tick, pin, expected and value. Use with_expected() to
revise checks on the same readings, or sequence.save(path) to share the plan.

### sequence.Report.by_step

`sequence.Report.by_step() -> tuple[StepResult, ...]`

Group this plan's readings and checks by step, starting at zero.
Unreached steps retain their planned inputs and checks with sample=None.
After regrading a prefix or subset, read() and bits() use only this plan's targets.

### sequence.Report.circuit

`sequence.Report.circuit: str`

### sequence.Report.clocked

`sequence.Report.clocked: bool | None`

### sequence.Report.compare

`sequence.Report.compare(other: Report, *, by_address: bool = False) -> Comparison[Change]`

Compare portable queries. Opt in to comparing raw locations after a rewire.

### sequence.Report.completed

`sequence.Report.completed: bool`

True when all requested steps were measured, regardless of the verdict.

### sequence.Report.dependencies

`sequence.Report.dependencies: str`

### sequence.Report.dirty

`sequence.Report.dirty: bool`

### sequence.Report.document

`sequence.Report.document: str`

### sequence.Report.engine

`sequence.Report.engine: str | None`

### sequence.Report.error

`sequence.Report.error: str | None`

### sequence.Report.failed

`sequence.Report.failed: tuple[Check, ...]`

Measured mismatches in step order, including unknown and error bits.

### sequence.Report.origin

`sequence.Report.origin: str`

### sequence.Report.passed

`sequence.Report.passed: int`

Count of measured checks matching the expected unsigned value.

### sequence.Report.record

`sequence.Report.record: Record | None`

### sequence.Report.revision

`sequence.Report.revision: str`

### sequence.Report.rows

`sequence.Report.rows: tuple[Check, ...]`

### sequence.Report.samples

`sequence.Report.samples: tuple[Sample, ...]`

### sequence.Report.sequence

`sequence.Report.sequence: Sequence`

The input steps, observations and expectations of this verdict. A prefix
stays a prefix. Use sequence.save(path) to share the plan including inputs.
An incomplete report still describes the requested plan, not proof it ran.

### sequence.Report.status

`sequence.Report.status: Literal['incomplete', 'unchecked', 'failed', 'passed']`

Summarize completion and verdict. Only passed confirms that expectations exist
and all matched.

### sequence.Report.targets

`sequence.Report.targets: tuple[Mapping, ...]`

### sequence.Report.ticks

`sequence.Report.ticks: int`

### sequence.Report.to_dict

`sequence.Report.to_dict() -> dict`

Serialize verdict and step samples without the input history. Export
report.sequence separately to include the input batches and requirements.

### sequence.Report.total

`sequence.Report.total: int`

Number of expected target and step pairs, including unreached checks.

### sequence.Report.trace

`sequence.Report.trace(target: _Target, *, bits: bool = False) -> tuple[str, ...] | tuple[int | None, ...]`

Read end-of-step values from step zero onward for a target selected in
Sequence.from_steps(). Use bits=True for raw strings. Unknown or erroneous
values otherwise become None. For mid-step changes use Record.actions() captured
with actions=True.

### sequence.Report.unavailable

`sequence.Report.unavailable: tuple[Check, ...]`

Checks with no measured sample. Inspect error before judging the circuit.

### sequence.Report.with_expected

`sequence.Report.with_expected(target: _Target, changes: Mapping[int, int]) -> Report`

Return a new verdict on the same samples, setting just these expectations.
All other checks stay in place. For example, report.with_expected("Q", {2: 5}).
An incomplete measurement raises UNAVAILABLE. To check a changed circuit,
run the revised report.sequence on it.

## Drive

One indivisible input batch (1..n) or the preceding native tick (0).

### Drive.after

`Drive.after: Mapping[str, int]`

### Drive.before

`Drive.before: Mapping[str, int]`

### Drive.falling

`Drive.falling(name: str) -> bool`

True if this batch changes the named external input from 1 to 0.

### Drive.index

`Drive.index: int`

### Drive.rising

`Drive.rising(name: str) -> bool`

True if this batch changes the named external input from 0 to 1.

### Drive.tick

`Drive.tick: int`

### Drive.values

`Drive.values: Mapping[str, int] | None`

## Readings

One settled sample addressed by the same targets as Sequence.from_steps(). Use
readings[target] for an unsigned value or bits(target) for raw logic levels.

### Readings.__getitem__

`Readings.__getitem__(target: _Target) -> int`

Read an unsigned value. Unknown or error bits raise UNKNOWN.

### Readings.bits

`Readings.bits(target: _Target) -> str`

Return the observed bit string for a pin label, driver query or component and
port pair.

### Readings.sample

`Readings.sample: Sample`

## Observation

An actual action, including both sides of the settling boundary.

### Observation.after

`Observation.after: Readings`

### Observation.before

`Observation.before: Readings`

### Observation.drive

`Observation.drive: Drive`

## Step

One sample position in a plan. No simulation or inferred values.

### Step.actions

`Step.actions() -> Iterator[Drive]`

External drives only. A simultaneous assignment has a single before/after.

### Step.batches

`Step.batches: tuple[Mapping[str, int], ...]`

### Step.before

`Step.before: Mapping[str, int]`

### Step.before_change

`Step.before_change(name: str) -> Mapping[str, int]`

Inputs immediately before the batch assigning name, including earlier batches.

### Step.expected

`Step.expected: Mapping[_Target, int]`

### Step.falling

`Step.falling(name: str) -> bool`

Did this input change from 1 to 0 during this step?

### Step.inputs

`Step.inputs: Mapping[str, int]`

### Step.rising

`Step.rising(name: str) -> bool`

Did this input change from 0 to 1 during this step?

### Step.tick

`Step.tick: int`

## StepResult

One planned step and its end sample, if reached. tick is the plan index,
even when successive rows share the same native clock count. inputs includes
all planned assignments through this step. sample is the original measurement.

### StepResult.bits

`StepResult.bits(target: _Target) -> str`

Read raw bits, preserving x and e. Unobserved targets raise NOT_FOUND
and a missing sample raises UNAVAILABLE.

### StepResult.check

`StepResult.check(target: _Target) -> Check`

Look up a planned check, including an unreached one. An observed target
without an expectation at this step raises NOT_FOUND.

### StepResult.checks

`StepResult.checks: tuple[Check, ...]`

The original checks at this step, in report order. Empty for a Record.

### StepResult.inputs

`StepResult.inputs: Mapping[str, int]`

### StepResult.read

`StepResult.read(target: _Target) -> int`

Read an unsigned integer. Same errors as bits(), plus UNKNOWN for
unknown or erroneous bits.

### StepResult.sample

`StepResult.sample: Sample | None`

### StepResult.tick

`StepResult.tick: int`

## vectors.Change

Paired vector results selected by named inputs. reason identifies incompatible or
missing measurements.

### vectors.Change.after

`vectors.Change.after: Row | None`

### vectors.Change.before

`vectors.Change.before: Row | None`

### vectors.Change.fixed_outputs

`vectors.Change.fixed_outputs: tuple[str, ...]`

Comparable outputs that failed before and passed afterward.

### vectors.Change.inputs

`vectors.Change.inputs: Mapping[str, int]`

Input assignments that identify this case across reports.

### vectors.Change.reason

`vectors.Change.reason: str | None`

### vectors.Change.regressed_outputs

`vectors.Change.regressed_outputs: tuple[str, ...]`

Comparable outputs that passed before and failed afterward.

### vectors.Change.to_dict

`vectors.Change.to_dict() -> dict`

Serialize both rows and per-output changes, including any reason for
incompatibility.

## Row

One independent vector and its power-on sample. Missing samples have an error code
and cannot establish correctness.

### Row.actual

`Row.actual: Mapping[str, str]`

Raw bits for expected outputs. Empty if the row was unavailable.

### Row.error

`Row.error: str | None`

### Row.expected

`Row.expected: Mapping[str, int]`

### Row.failed_outputs

`Row.failed_outputs: tuple[str, ...]`

Measured outputs that differ from their expectations, including unknown or error
bits.

### Row.inputs

`Row.inputs: Mapping[str, int]`

### Row.sample

`Row.sample: Sample | None`

### Row.status

`Row.status: Literal['passed', 'failed', 'unavailable']`

Distinguish matching outputs, measured mismatches and missing samples.

### Row.to_dict

`Row.to_dict() -> dict`

Export inputs, expected integers, actual bits, status and any error code.

## vectors.Report

Independent power-on results from Vectors.check(). Rows remain in input order. Use
assert_passed() to reject both mismatches and missing measurements.

### vectors.Report.assert_passed

`vectors.Report.assert_passed() -> None`

Require an actual matching sample for every vector, including after edits.

### vectors.Report.circuit

`vectors.Report.circuit: str`

### vectors.Report.compare

`vectors.Report.compare(other: Report) -> Comparison[Change]`

Pair by named inputs across the two selected designs, never by row index.

### vectors.Report.completed

`vectors.Report.completed: bool`

True when every row was measured. Some measurements may still have failed.

### vectors.Report.dependencies

`vectors.Report.dependencies: str`

### vectors.Report.dirty

`vectors.Report.dirty: bool`

### vectors.Report.document

`vectors.Report.document: str`

### vectors.Report.engine

`vectors.Report.engine: str | None`

### vectors.Report.failed

`vectors.Report.failed: tuple[Row, ...]`

Measured rows with at least one mismatch. Check unavailable separately.

### vectors.Report.origin

`vectors.Report.origin: str`

### vectors.Report.passed

`vectors.Report.passed: int`

Count of rows with all expected outputs measured and matched.

### vectors.Report.revision

`vectors.Report.revision: str`

### vectors.Report.rows

`vectors.Report.rows: tuple[Row, ...]`

### vectors.Report.targets

`vectors.Report.targets: Mapping[str, tuple[str, int]]`

### vectors.Report.to_dict

`vectors.Report.to_dict() -> dict`

Serialize all rows with the measured design version, dependencies and actual
engine.

### vectors.Report.total

`vectors.Report.total: int`

Number of input vectors, including unavailable rows.

### vectors.Report.unavailable

`vectors.Report.unavailable: tuple[Row, ...]`

Rows lacking measurements, with a reason in each row’s error field.

### vectors.Report.widths

`vectors.Report.widths: Mapping[str, int]`

## Comparison

Paired checks grouped as fixed, regressed, kept passing, still failing or
incomparable. Inspect each incomparable change’s reason before drawing conclusions.

### Comparison.fixed

`Comparison.fixed: tuple[_Item, ...]`

### Comparison.incomparable

`Comparison.incomparable: tuple[_Item, ...]`

### Comparison.kept

`Comparison.kept: tuple[_Item, ...]`

### Comparison.regressed

`Comparison.regressed: tuple[_Item, ...]`

### Comparison.still_failed

`Comparison.still_failed: tuple[_Item, ...]`

### Comparison.to_dict

`Comparison.to_dict() -> dict[str, list[dict]]`

Export the five groups of changes as lists of paired results.
