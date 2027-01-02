# TypeScript · Node API

从 `@vibe-logisim/sdk/node` 导入。先读 [入门与示例](README.md)。打开文件用 [Project](#project)，接入窗口用 [Client](#client)，观察设备用 [Simulation](#simulation)。宿主传输另见 [Host API](host-api.md)。

**对象**

[AttachedProject](#attachedproject) · [BatchDrawing](#batchdrawing) · [Bit](#bit) · [BitReading](#bitreading) · [Capture](#capture) · [Change](#change) · [Circuit](#circuit) · [CircuitTest](#circuittest) · [Client](#client) · [Comparison](#comparison) · [Component](#component) · [Connection](#connection) · [Desktop](#desktop) · [DesktopCandidate](#desktopcandidate) · [DesktopPage](#desktoppage) · [DesktopSnapshot](#desktopsnapshot) · [Display](#display) · [Draft](#draft) · [Drawing](#drawing) · [Drive](#drive) · [EditableProject](#editableproject) · [Failure](#failure) · [Fragment](#fragment) · [Mouse](#mouse) · [Peripherals](#peripherals) · [Port](#port) · [Project](#project) · [Record](#record) · [Routes](#routes) · [SDKError](#sdkerror) · [Sample](#sample) · [Sequence](#sequence) · [SheetDiff](#sheetdiff) · [SheetSnapshot](#sheetsnapshot) · [Simulation](#simulation) · [Source](#source) · [Step](#step) · [StepResult](#stepresult) · [TimingCheck](#timingcheck) · [TimingRecord](#timingrecord) · [TimingReport](#timingreport) · [Transition](#transition) · [VectorReport](#vectorreport) · [VectorRow](#vectorrow) · [Vectors](#vectors) · [WaitTimeout](#waittimeout) · [Wire](#wire)

**类型**

[Assignments](#assignments) · [AttachOptions](#attachoptions) · [Attributes](#attributes) · [Batches](#batches) · [ButtonOptions](#buttonoptions) · [CanvasReference](#canvasreference) · [ChangeReference](#changereference) · [DesktopChange](#desktopchange) · [DesktopItem](#desktopitem) · [DesktopOutline](#desktopoutline) · [DesktopReceipt](#desktopreceipt) · [DesktopSignals](#desktopsignals) · [DisplayDefinition](#displaydefinition) · [DisplayOptions](#displayoptions) · [Engine](#engine) · [Link](#link) · [MeasureOptions](#measureoptions) · [PendingEdit](#pendingedit) · [PinSettings](#pinsettings) · [PlaceOptions](#placeoptions) · [Plan](#plan) · [Position](#position) · [Preservation](#preservation) · [Probe](#probe) · [Proposal](#proposal) · [Reference](#reference) · [ReferenceModel](#referencemodel) · [ReplayOptions](#replayoptions) · [RouteOptions](#routeoptions) · [RunOptions](#runoptions) · [SaveOptions](#saveoptions) · [ScreenPlacement](#screenplacement) · [Search](#search) · [SimulationOptions](#simulationoptions) · [StepPlan](#stepplan) · [SymbolOptions](#symboloptions) · [Target](#target) · [Targets](#targets) · [Values](#values) · [Vector](#vector) · [Vram](#vram) · [Watch](#watch) · [WatchAddress](#watchaddress) · [WatchTarget](#watchtarget) · [WindowInfo](#windowinfo)

## AttachedProject

Authorized access to an open workbench document including unsaved edits. Drafts and
simulations stay private. `apply()` and `replace()` change the workbench
immediately and may trigger auto-save.

`class AttachedProject extends EditableProject<DesktopReceipt>`

继承 [EditableProject](#editableproject) 的成员。

### AttachedProject.constructor

Use `Client.attach()` or `Project.attach()` to obtain a verified branch.

`constructor(pipe: Pipe, branch: Branch, window: string, ref: CanvasReference | undefined, release: () => void)`

### AttachedProject.close

Release the branch and its private resources without closing the workbench
window.

`close(): void`

### AttachedProject.origin

Identifies the workbench as the source of this drawing.

`get origin(): "desktop"`

### AttachedProject.outline

Get a structured project summary. Pass a circuit name to include component
details.
Request a text outline of the whole project or one named definition.

```ts
outline(circuit?: string, options?: {
    json?: true;
}): Promise<DesktopOutline>;
outline(circuit: string | undefined, options: {
    json: false;
}): Promise<string>;
```

### AttachedProject.referenced

Original reference when attached through `Client.reference()` or a copied
identifier.

`readonly referenced?: CanvasReference`

### AttachedProject.replace

Submit complete `.circ` XML as one workbench edit. Preserve library declarations.
Check the returned receipt for auto-save, warnings or detachment. Use `edit()`
and `apply()` for targeted changes.

```ts
replace(xml: string, { title }?: {
    title?: string | undefined;
}): Promise<DesktopReceipt>;
```

### AttachedProject.sample

Read up to 2048 live components in one workbench frame without advancing the
clock. Check `available`. Compare `ports` with `display` to distinguish present
wires from accepted data. For controlled stimuli, use `simulate()`.

`sample(ids?: readonly string[]): Promise<DesktopSignals>`

### AttachedProject.signals

Read up to 100 live components from the matching instance. Use `next` as the next
offset. The clock can advance between pages. Use `sample()` for a single-frame
comparison.

```ts
signals(ids?: readonly string[], { offset }?: {
    offset?: number | undefined;
}): Promise<DesktopSignals>;
```

### AttachedProject.view

View and auto-save setting at attachment or the last accepted edit. A copied
`Reference` describes the earlier copy operation.

```ts
get view(): View & {
    autoSave: boolean;
};
```

### AttachedProject.window

`readonly window: string`

## BatchDrawing

Commands available only inside `Circuit.draw()`. Look up placed objects after the
enclosing edit completes.

`interface BatchDrawing`

### BatchDrawing.connect

Queue a wire through all supplied points in order.

`connect(start: Position, end: Position, ...rest: Position[]): void`

### BatchDrawing.input

Queue a labeled input pin at the given point.

`input(name: string, at: Position, options?: PinSettings): void`

### BatchDrawing.output

Queue a labeled output pin at the given point.

`output(name: string, at: Position, options?: PinSettings): void`

### BatchDrawing.place

Queue a built-in, library part or local subcircuit at its placement anchor.

`place(kind: string | Circuit, at: Position, options?: PlaceOptions): void`

## Bit

One bit of a terminal. Use `contacts` to trace paths through passive connections.

`class Bit`

### Bit.contacts

Every contact on this bit net, including this bit and passive taps.

`get contacts(): Promise<readonly Bit[]>`

### Bit.index

`readonly index: number`

### Bit.netId

Electrical net identity valid within the current sheet revision.

`get netId(): Promise<string>`

### Bit.port

`readonly port: Port`

## BitReading

One observation from `Sample.bit()` or `Sample.selectBits()`. Compare
`.value` for the recorded characters. Reordering keeps the original
sample, signal alias and port bit index on each reading.

`class BitReading`

### BitReading.index

Physical bit index on the observed port, starting at 0 for the LSB.

`readonly index: number`

### BitReading.resolve

Resolve the original bit for tracing on the same document, revision
and dependencies. Use `await (await reading.resolve(doc)).contacts`.

`resolve(doc: Drawing): Promise<Bit>`

### BitReading.sample

`readonly sample: Sample`

### BitReading.signal

`readonly signal: string`

### BitReading.toJSON

Reject direct serialization. Save the sample with `Capture` and keep
the signal alias and bit index in your project.

`toJSON(): never`

### BitReading.value

`readonly value: "0" | "1" | "x" | "e"`

## Capture

Selected stable port readings with the input history needed to reproduce them.
Each run and reset epoch has its own history. A capture records observations,
leaving expectations and comparisons to the caller.

`class Capture`

### Capture.constructor

Keep all observed aliases or select a nonempty subset present in every sample.
All drive bindings, initial inputs and intervening input batches are retained.

```ts
constructor(samples: Iterable<Sample>, options?: {
    signals?: readonly string[];
});
```

### Capture.fromJSON

Validate and restore data without opening a drawing or running a simulation.

`static fromJSON(data: unknown): Capture`

### Capture.fromJson

Parse JSON text, rejecting duplicate keys.

`static fromJson(text: string): Capture`

### Capture.load

Load and validate a saved capture without starting a simulation.

`static load(path: string): Promise<Capture>`

### Capture.replay

Check every selected bit on the matching drawing. Each run and reset epoch
starts a fresh simulation. The tick and batch budgets cover their combined
cost. Temporary runs close automatically. The returned samples retain any
restrictions on forking after external responses.

`replay(doc: Drawing, { limit, maxBatches }: ReplayOptions): Promise<Capture>`

### Capture.samples

Readings in selection order, including duplicates.

`readonly samples: readonly Sample[]`

### Capture.save

Write JSON, creating a new file unless overwrite is explicitly requested.

`save(path: string, options?: SaveOptions): Promise<void>`

### Capture.toJSON

Return detached data for embedding in a JSON document.

```ts
toJSON(): {
    kind: "capture";
    version: 1;
    runs: {
        document: string;
        revision: string;
        dependencies: string;
        circuit: string;
        engine: import("./measurements.ts").Engine;
        run: string;
        epoch: number;
        drives: Readonly<Record<string, string | readonly string[]>>;
        initial: Readonly<Record<string, number>>;
        observe: Readonly<Record<string, Readonly<{
            path: readonly string[];
            component: string;
            port: number;
        }>>>;
        batches: readonly (readonly [tick: number, inputs: Readonly<Record<string, number>>])[];
    }[];
    samples: Row[];
};
```

### Capture.toJson

Serialize the shared histories and ordered readings as JSON text.

`toJson(): string`

## Change

A matched pair of measured rows, with null on the missing side and a reason when
comparison is unsafe.

`interface Change<T>`

### Change.after

`after: T | null`

### Change.before

`before: T | null`

### Change.reason

`reason: string | null`

## Circuit

A local circuit definition or the instance reached through `Component.inside`. Make
structural edits on a draft definition. For instance-specific measurements, start
the simulation at `root` and select devices down the placement path.

`class Circuit`

### Circuit.adjacent

Find other parts sharing this port's complete ordered bit nets. Optionally filter
by part kind and terminal index or semantic role.

```ts
adjacent(port: Port, { kind, end }?: {
    kind?: string;
    end?: string | number;
}): Promise<Component[]>;
```

### Circuit.component

Get the component at a current sheet ID. IDs can be reused after an edit.

`component(id: string): Component`

### Circuit.components

Components directly on this sheet, excluding children of nested placements.

`get components(): readonly Component[]`

### Circuit.connect

Route from source port to target port, automatically unless constrained. Use
`replaceInput(target, source)` to change a driven input.
Draw an explicit wire path through the given points. For automatic routing pass
two ports.

```ts
connect(source: Port, target: Port, options?: RouteOptions): Promise<void>;
connect(start: Position, end: Position, ...points: Position[]): Promise<void>;
```

### Circuit.draw

Collect parts and explicit wire paths as one draft edit. Commands in the callback
are synchronous. Parts are placed before wires. Use `route()` afterwards for
port-based routing.

`draw(plan: (drawing: BatchDrawing) => void | Promise<void>): Promise<void>`

### Circuit.find

Return all local matches by kind and exact criteria, or pass just a `Search`
object. Use `one()` to require a unique result.

`find(kind?: string | Search, where?: Search): Component[]`

### Circuit.fragment

Select a revision-bound fragment for inspection, isolated simulation or
extraction. Defaults to wires proven internal to the selection.

```ts
fragment(components: Component | readonly Component[], options?: {
    wires?: readonly Wire[];
}): Promise<Fragment>;
```

### Circuit.input

Place a uniquely labeled input pin and return its driving port. Defaults to one
bit facing east.

`input(name: string, at: Position, options?: PinSettings): Promise<Port>`

### Circuit.insertAfter

Insert an already placed component between a source and its existing branches
using its entry and output ports.

```ts
insertAfter(source: Port, { entry, output }: {
    entry: Port;
    output: Port;
}): Promise<void>;
```

### Circuit.insertBefore

Place a new component on one target's input path, returning the new part. Specify
distinct terminal indices for `entry` and `output`. Use `insertAfter()` to affect
every branch.

```ts
insertBefore(target: Port, kind: string | Circuit, at: Position, { entry, output, ...settings }: PlaceOptions & {
    entry: number;
    output: number;
}): Promise<Component>;
```

### Circuit.instance

Ordered placement IDs from `root`. Empty for a circuit definition.

`readonly instance: readonly string[]`

### Circuit.move

Translate a selection by an offset in one edit, preserving connections by
default. Set `detach` to leave connections behind. Reacquire moved objects
afterwards.

```ts
move(objects: Component | Wire | readonly (Wire | Component)[], delta: Position, { detach }?: {
    detach?: boolean | undefined;
}): Promise<void>;
```

### Circuit.name

`readonly name: string`

### Circuit.one

Require exactly one match, throwing `NOT_FOUND` or `AMBIGUOUS` otherwise.

`one(kind?: string | Search, where?: Search): Component`

### Circuit.output

Place a uniquely labeled output pin and return its receiving port. Defaults to
one bit facing west.

`output(name: string, at: Position, options?: PinSettings): Promise<Port>`

### Circuit.owner

`readonly owner: Drawing`

### Circuit.peripherals

Find controls and displays in this instance or add them to a draft definition.

`readonly peripherals: Peripherals`

### Circuit.picture

Write a new PNG of this circuit, optionally highlighting or marking objects from
this instance. Check `complete` and `focus` in the returned geometry.

```ts
picture(path: string, options?: Emphasis): Promise<{
    complete: boolean;
    x: number;
    y: number;
    scale: number;
    revision: string;
    circuit: string;
    focus?: Omit<Focus, "items"> & {
        circuit: string;
        items: (Item & Point & {
            width: number;
            height: number;
        })[];
    };
    width: number;
    height: number;
}>;
```

### Circuit.pin

Select the unique built-in Pin with this label. Use `signal()` to find an
existing connection point for it.

`pin(label: string): Component`

### Circuit.place

Place one part at its anchor and return the new component. Pass a library
descriptor for a built-in or external part, or a definition from the same draft
for a subcircuit.

`place(kind: string | Circuit, at: Position, options?: PlaceOptions): Promise<Component>`

### Circuit.remove

Delete the selected wires and components from this draft definition in one edit.

`remove(...objects: (Wire | Component)[]): Promise<void>`

### Circuit.render

Draw this definition as a new PNG or SVG. For a specific running
instance, use `run.render(path, { circuit: chip.inside })`.

```ts
render(path: string, { scale }?: {
    scale?: number;
}): Promise<Rendered>;
```

### Circuit.replaceInput

Replace only the target input's private branch with a route from the new source.
The target comes first.

`replaceInput(target: Port, source: Port, options?: RouteOptions): Promise<void>`

### Circuit.root

Name of the definition where the instance path starts.

`readonly root: string`

### Circuit.route

Queue port connections and replacements in one callback. All routes apply
together or none do. For explicit coordinate paths use `draw()`.

`route(plan: (batch: Routes) => void | Promise<void>): Promise<void>`

### Circuit.sameNet

Check equal width and matching net IDs bit for bit within this instance.
Unresolved connections throw.

`sameNet(a: Port, b: Port): Promise<boolean>`

### Circuit.setSymbol

Set the shared symbol in a draft. The runtime checks connections and overlap in
parent circuits. Reacquire instance ports after a successful change.

`setSymbol(options: SymbolOptions): Promise<void>`

### Circuit.signal

Find a connection point for a labeled pin or a single bit. Can return a splitter
tap. To identify a unique whole-port driver use `Port.source`.

```ts
signal(label: string, { bit }?: {
    bit?: number;
}): Promise<Port>;
```

### Circuit.simulate

Start a private `Simulation` at this definition. Bind nested ports through
`Component.inside`. Await `close()` when finished. The workbench clock and
project revision stay unchanged.

`simulate(options?: SimulationOptions): Promise<Simulation>`

### Circuit.snapshot

Capture structural and electrical facts before editing. Include
`otherDefinitions` to detect edits outside this sheet. Use the snapshot's
`diff()` or `assertPreserved()` afterwards.

```ts
snapshot(options?: {
    otherDefinitions?: boolean;
}): Promise<SheetSnapshot>;
```

### Circuit.symbol

Read the subcircuit symbol, including the placement anchor, shapes and actual
pin-to-position pairs.

```ts
get symbol(): Promise<{
    default: boolean;
    anchor: {
        x: number;
        y: number;
    };
    facing: string;
    ports: (readonly [Component, {
        readonly x: number;
        readonly y: number;
    }])[];
    shapes: {
        tag: string;
        text?: string | undefined;
    }[];
}>;
```

### Circuit.widthErrors

Get groups of incompatible widths and their locations from the native
connectivity analysis.

```ts
get widthErrors(): Promise<{
    points: {
        location: Point;
        width: number;
    }[];
}[]>;
```

### Circuit.wire

Look up a wire segment by ID in the current revision.
Draw a wire through these explicit points in the draft. Use `connect(source,
target)` to route between ports.

```ts
wire(id: string): Wire;
wire(start: Position, end: Position, ...rest: Position[]): Promise<void>;
```

### Circuit.wires

Wire segments in the current revision. Acquire fresh handles after every edit.

`get wires(): readonly Wire[]`

## CircuitTest

A named, portable requirement, independent of the original circuit version.

`class CircuitTest`

### CircuitTest.constructor

Bind cases to a circuit name. Timing cases must have at least one expectation per
observed target.

`constructor(circuit: string, cases: Sequence | Vectors)`

### CircuitTest.cases

`readonly cases: Sequence | Vectors`

### CircuitTest.check

Resolve the circuit in this drawing and rerun the saved checks on its current
revision.

`check(doc: Drawing, options?: RunOptions): Promise<TimingReport | VectorReport>`

### CircuitTest.circuit

`readonly circuit: string`

### CircuitTest.fromFailure

Extract the first measured failure as a reusable test. A timing case keeps the
input prefix through the failing step. Use `TimingCheck.failure()` to capture the
exact original reading for replay.

`static fromFailure(report: TimingReport | VectorReport): CircuitTest`

### CircuitTest.load

Read the named test and its sequence or vector data from JSON.

`static load(path: string): Promise<CircuitTest>`

### CircuitTest.save

Write a named JSON test, refusing to overwrite by default.

`save(path: string, options?: SaveOptions): Promise<void>`

### CircuitTest.toDict

Return the same portable test data as `toJSON()`.

```ts
toDict(): {
    circuit: string;
    cases: {
        inputs: {
            [x: string]: number;
        };
        expected: {
            [x: string]: number;
        };
    }[] | Plan;
};
```

### CircuitTest.toJSON

Copy the circuit name and requested checks without measured values.

```ts
toJSON(): {
    circuit: string;
    cases: {
        inputs: {
            [x: string]: number;
        };
        expected: {
            [x: string]: number;
        };
    }[] | Plan;
};
```

## Client

Discover and edit documents shared by a local workbench. Keep one Client for
attachment and location links. For an invitation requiring review use
`Desktop.connect()`.

`class Client`

### Client.attach

Attach to exactly one authorized, currently open document. With no selector the
window must be unambiguous. `path` filters open windows. Use `Project.open()` for
disk contents. Reattach after `STALE_WORKSPACE` and check the latest edit before
retrying.

`attach({ path, window, reference, change }?: AttachOptions): Promise<AttachedProject>`

### Client.change

Review an edit using a receipt's `change` or one copied VL# reference.
Pass `circuit` to include that definition's XML before, after and currently.
Use `attach({ change: result })` to work on the current version.

```ts
change(text: string, { circuit }?: {
    circuit?: string;
}): Promise<DesktopChange>;
```

### Client.close

Close this client and all its branches. The workbench and its sharing settings
stay open.

`close(): void`

### Client.location

Return a local link to current targets without moving the workbench view. Select
targets in one instance attached through this client. Links can expire when the
document or connection changes.

```ts
location(highlight?: Targets, { mark }?: {
    mark?: Targets;
}): Promise<string>;
```

### Client.reference

Resolve exactly one copied `VL#` reference or bare ID. Optionally write its
original image to a new path. For `kind === "change"` use `change(text)`.
Check a canvas reference's `status` before attachment.

```ts
reference(text: string, { image }?: {
    image?: string;
}): Promise<Reference>;
```

### Client.show

Immediately show the specified objects in their workbench window and return a
location link. For a link without changing the view use `location()`.

```ts
show(highlight?: Targets, { mark }?: {
    mark?: Targets;
}): Promise<string>;
```

### Client.windows

List authorized windows and their current document, revision, selection and
unsaved status.

`windows(): Promise<WindowInfo[]>`

## Comparison

Results of `before.compare(after)`. Check `incomparable` before interpreting fixes
or regressions.

`class Comparison<T>`

### Comparison.fixed

Previously failing checks that now pass.

`readonly fixed: T[]`

### Comparison.incomparable

Rows with missing evidence, changes in expectations or incompatible measurement
conditions.

`readonly incomparable: T[]`

### Comparison.kept

Checks that passed in both reports.

`readonly kept: T[]`

### Comparison.regressed

Previously passing checks that now fail.

`readonly regressed: T[]`

### Comparison.stillFailed

Checks that failed in both reports.

`readonly stillFailed: T[]`

### Comparison.toDict

Return a detached JSON copy of the grouped changes.

`toDict(): any`

### Comparison.toJSON

Group changes for JSON serialization, using `still_failed` for persistent
failures.

```ts
toJSON(): {
    fixed: T[];
    regressed: T[];
    kept: T[];
    still_failed: T[];
    incomparable: T[];
};
```

## Component

One placed component in a particular circuit context. Use `ports` for connectivity
and `properties()` for available settings.

`class Component`

### Component.address

Resolve the address port of a built-in RAM or ROM.

`readonly address: Promise<Port>`

### Component.appearance

Decode the button's stored appearance and key binding.

`readonly appearance: Json`

### Component.attributes

Stored attributes, including unrecognized fields. Use `properties()` to query
resolved defaults.

`get attributes(): Readonly<Record<string, string>>`

### Component.bounds

Measure the native bounding rectangle in circuit units for layout planning.

```ts
get bounds(): Promise<{
    x: number;
    y: number;
    width: number;
    height: number;
}>;
```

### Component.branch

Resolve a zero-based splitter branch. Use `port("trunk")` for the combined bus.

`branch(index: number): Promise<Port>`

### Component.circuit

`readonly circuit: Circuit`

### Component.definition

Shared local definition. Editing it in a draft affects every placement. Call
`specialize()` first to isolate one placement.

`get definition(): Circuit`

### Component.id

Identifier within this sheet revision. Reselect after moves or document changes.

`get id(): string`

### Component.inputs

Resolve the input terminals from this component's perspective.

`get inputs(): Promise<Port[]>`

### Component.inside

Enter this specific local placement for probes, device queries and pictures.
Repeated instances of one `definition` can hold different state.

`get inside(): Circuit`

### Component.key

Configured button key when available.

`get key(): string | undefined`

### Component.kind

Factory name or subcircuit definition name used by `Circuit.find()`.

`get kind(): string`

### Component.label

Visible label, or the empty string if absent.

`get label(): string`

### Component.library

Library ID for lookup in `Drawing.libraries`, or null for a local definition.

`get library(): string | null`

### Component.load

Replace ROM contents in a draft. Supply `at` to patch words from a zero-based
word address while retaining the rest.

```ts
load(words: Iterable<number>, options?: {
        at?: number;
    }): Promise<void>;
```

### Component.location

Placement anchor in circuit units. Await `bounds` for the full outline.

```ts
get location(): {
    x: number;
    y: number;
};
```

### Component.move

Move by an offset and return the component at the new location. Existing
connections are retained unless `detach` is true.

```ts
move(delta: Position, { detach }?: {
    detach?: boolean | undefined;
}): Promise<Component>;
```

### Component.origin

Source category used to distinguish local definitions, built-ins and library
parts.

`get origin(): string`

### Component.out

Resolve the single output terminal. For multiple outputs select one with
`port()`.

`get out(): Promise<Port>`

### Component.port

Resolve one terminal by numeric index, semantic role or runtime tooltip. For
example, `await ram.port("clock")` selects a synchronous RAM's clock.

`port(key: number | string): Promise<Port>`

### Component.ports

Resolve all terminals for this part's current configuration.

`get ports(): Promise<Port[]>`

### Component.properties

Query effective fields including defaults, editability and enumerated choices.
Empty choices still require validation on `update()`.

```ts
properties(): Promise<Record<string, {
    value: string;
    editable: boolean;
    choices: string[];
}>>;
```

### Component.specialize

Isolate this draft placement along its instance path. Returns the replacement
component. Edit its `definition` to change just this instance.

`specialize(name: string): Promise<Component>`

### Component.update

Apply checked attribute changes in a draft. Reacquire ports after changing the
configuration.

`update(attributes: Attributes): Promise<void>`

### Component.updateButton

Update a draft button's appearance or key. Null clears the key or icon.

`updateButton(changes: ButtonOptions): Promise<void>`

### Component.words

Read the configured ROM contents in address order. Use `Simulation.memory()`
for current device state during an experiment.

`words(): Promise<readonly number[]>`

## Connection

A bit net of an isolated fragment, with corresponding contacts and drivers in the
original circuit.

`interface Connection`

### Connection.direction

Electrical role after cutting the selection. Shared, bidirectional or unresolved
nets block extraction.

`readonly direction: "input" | "output" | "passive" | "internal" | "inout" | "shared" | "unresolved"`

### Connection.drivers

Potential drivers that remain in this fragment.

`readonly drivers: readonly Bit[]`

### Connection.inside

Terminals retained by the fragment.

`readonly inside: readonly Bit[]`

### Connection.landings

Places where this net meets external wiring or shared tunnels.

`readonly landings: readonly Point[]`

### Connection.original

Original net ID when the mapping can be verified, otherwise null.

`readonly original: string | null`

### Connection.outside

Unselected terminals on the corresponding original net.

`readonly outside: readonly Bit[]`

### Connection.outsideDrivers

Potential drivers on the unselected side of the boundary.

`readonly outsideDrivers: readonly Bit[]`

## Desktop

Single-use invitation to an approved workbench. Edits require a separate review.
For direct editing in an authorized workspace use `Client.attach()`.

`class Desktop`

### Desktop.close

End this invitation. Keep the connection open until any pending proposal has been
reviewed.

`close(): void`

### Desktop.connect

Start a trusted workbench executable with a private invitation and wait for read
approval, up to five minutes by default. Keep the invitation secret and close the
resulting session when done.

```ts
static connect(executable: string, invitation: string, { approvalTimeoutMs }?: {
    approvalTimeoutMs?: number | undefined;
}): Promise<Desktop>;
```

### Desktop.inspect

Read the visible or named circuit, initially up to 40 items by default. Use
`DesktopPage.allItems()` to fetch the remaining pages.

```ts
inspect(circuit?: string, { limit }?: {
    limit?: number | undefined;
}): Promise<DesktopPage>;
```

### Desktop.snapshot

Collect a read-only drawing for inspection and independent experiments. Source
paths, XML, component bounds and PNGs are unavailable.

`snapshot(): Promise<DesktopSnapshot>`

## DesktopCandidate

Private result of `DesktopPage.preview()` or `previewInput()`. Simulate it before
requesting review. Closing without submission discards the change.

`class DesktopCandidate extends DesktopSnapshot`

继承 [DesktopSnapshot](#desktopsnapshot) 的成员。

### DesktopCandidate.origin

A candidate identifies itself as a draft while remaining read-only.

`get origin(): "draft"`

### DesktopCandidate.propose

End this private preview and queue it for user review. Keep the invitation open
until the user decides.

`propose(): Promise<PendingEdit>`

## DesktopPage

One circuit page from `Desktop.inspect()`. Reinspect after a change to the
workbench view, document or review permissions.

`class DesktopPage`

### DesktopPage.allItems

Read all items across pages while checking snapshot identity.

`allItems(): Promise<import("./desktop-snapshot.ts").DesktopItem[]>`

### DesktopPage.checkTiming

Run a timing plan and return the adapter result. Use `Sequence.check()` on a
snapshot for a typed report.

`checkTiming(sequence: Plan | Sequence): Promise<Record<string, unknown>>`

### DesktopPage.checkVectors

Run isolated vector checks and return the adapter result. Use `Vectors.check()`
on a snapshot for a typed report.

`checkVectors(vectors: Vectors): Promise<Record<string, unknown>>`

### DesktopPage.circuit

Name of the inspected definition. `view.circuit` identifies the visible
definition.

`get circuit(): string`

### DesktopPage.circuits

Names of definitions in the inspected document.

`get circuits(): string[]`

### DesktopPage.connections

Request a page of native connection data for the specified IDs. For typed
terminal queries use `Desktop.snapshot()`.

`connections(ids?: readonly string[], { offset, limit }?: PageOptions): Promise<Record<string, unknown>>`

### DesktopPage.dirty

Whether the inspected workbench document has unsaved changes.

`get dirty(): boolean`

### DesktopPage.items

Items on this page. Use `allItems()` to read the entire definition.

`get items(): import("./desktop-snapshot.ts").DesktopItem[]`

### DesktopPage.next

Next item offset or null when the page is complete.

`get next(): number | null`

### DesktopPage.preview

Create a private candidate for testing when proposals and previews are enabled.
Call `candidate.propose()` to request review or close it to discard.

`preview(reason: string, change?: Proposal): Promise<DesktopCandidate>`

### DesktopPage.previewInput

Privately test the same input replacement as `replaceInput()` before deciding
whether to propose it.

```ts
previewInput(target: Endpoint, source: Endpoint, { reason, ...checks }: Checks & {
    reason: string;
}): Promise<DesktopCandidate>;
```

### DesktopPage.proposals

Review permissions and pending proposal at inspection. Only one proposal may be
pending.

```ts
get proposals(): {
    enabled: boolean;
    previewOnly?: boolean;
    pending: string | null;
    last: unknown;
};
```

### DesktopPage.propose

Send an enabled change on the visible circuit for user review. `pending` means
the decision is outstanding. Keep the session open.

`propose(reason: string, change?: Proposal): Promise<PendingEdit>`

### DesktopPage.replaceInput

Submit a replacement for one input branch for review. Pass the target first, then
the new source, using snapshot ports or `[componentId, index]` pairs.

```ts
replaceInput(target: Endpoint, source: Endpoint, { reason, ...checks }: Checks & {
    reason: string;
}): Promise<PendingEdit>;
```

### DesktopPage.revision

Document revision at inspection.

`get revision(): string`

### DesktopPage.signals

Read live signals without advancing time. Check `available` for a matching frame.
Successive pages can reflect different clock ticks.

`signals(ids?: readonly string[], { offset, limit }?: PageOptions): Promise<DesktopSignals>`

### DesktopPage.snapshot

Token binding further reads and proposals to the inspected state.

`get snapshot(): string`

### DesktopPage.view

Visible circuit, instance path and selection at inspection.

```ts
get view(): {
    circuit: string;
    selection: string[];
    instance: string[];
    selectionCount: number;
};
```

## DesktopSnapshot

Restricted drawing returned by `Desktop.snapshot()`. Experiments run in isolation.
File paths, rendering and direct edits are unavailable.

`class DesktopSnapshot extends Drawing`

继承 [Drawing](#drawing) 的成员。

### DesktopSnapshot.close

Finish private experiments and discard any unsubmitted candidate. The invitation
stays open.

`close(): Promise<void>`

### DesktopSnapshot.show

Offer a location the user can choose to visit. A failed report includes its first
counterexample. A private candidate cannot offer locations.

```ts
show(target: Component | Port | Failure | TimingReport | VectorReport, { message, cases, }?: {
    message?: string;
    cases?: CircuitTest | Vectors | Sequence;
}): Promise<void>;
```

## Display

A display on one circuit or instance. Obtain it through `Circuit.peripherals`. Use
`signals` for port bindings, `Simulation.vram()` for stored words and
`Simulation.received()` for accepted panel inputs.

`class Display`

### Display.constructor

Wrap the display component selected on the intended instance.

`constructor(component: Component)`

### Display.component

`readonly component: Component`

### Display.drawing

Decode the stored configuration. To persist changes in a draft, use `edit()`.

`get drawing(): DisplayDefinition`

### Display.edit

Mutate a copy of the display definition and validate it before updating the
draft. Preserve the input names, order and widths. Use `d.screen` to move
or scale a memory screen. For live refresh on a layer panel use
`await display.edit(d => { d.update = "live"; })`. With
`d.update = { onChange: "Mark" }`, both edges of Mark trigger refresh.
Check `await sim.received(display)` with Mark held to distinguish them.

`edit(change: (drawing: DisplayDefinition) => void | Promise<void>): Promise<void>`

### Display.signals

Resolve named input ports for wiring or `simulate({ observe: await
display.signals })`. These ports report current wires. Compare with `await
sim.vram(display)` for stored words or `await sim.received(display)` for the
latest inputs accepted by a layer panel.

`get signals(): Promise<Record<string, Port>>`

### Display.updateLayer

Patch one uniquely identified layer in a draft. Null removes a field. The updated
display must pass validation.

`updateLayer(id: string, changes: Json): Promise<void>`

### Display.vram

Pixel or character format, or undefined for a layer panel. Width and height
count addressable cells. `drawing.size` is the canvas in pixels.

`get vram(): Vram | undefined`

## Draft

A private branch from `edit()`. Test or render it before calling the parent
project's `apply()`. Close an unused draft to discard its edits.

`class Draft extends Drawing`

继承 [Drawing](#drawing) 的成员。

### Draft.addCircuit

Create an empty local definition with a new name and return it for editing.

`addCircuit(name: string): Promise<Circuit>`

### Draft.addJarLibrary

Load a trusted Logisim JAR in a saved standalone project. This can execute
Java code. Set className if the manifest lacks Library-Class. Pass the
returned descriptor to place().

```ts
addJarLibrary(path: string, { className, trustLibrary, }?: {
    className?: string;
    trustLibrary?: boolean;
}): Promise<string>;
```

### Draft.addLibrary

Add a built-in library by descriptor, such as `#Memory`. `Circuit.place()` also
adds required built-ins.

`addLibrary(descriptor: string): Promise<string>`

### Draft.close

Start discarding this draft. Await `discard()` for confirmation.

`close(): void`

### Draft.deleteCircuit

Remove an unused definition. At least one definition must remain.

`deleteCircuit(target: Circuit | string): Promise<void>`

### Draft.discard

Release the draft without changing the parent and wait for cleanup. Safe after a
successful apply.

`discard(): Promise<void>`

### Draft.importCircuit

Copy a saved definition and its dependencies into a standalone draft. Choose a
source by file path and circuit name, or provide a clean saved definition. Use
`name` and `rename` to resolve collisions. Returns the imported definition.

```ts
importCircuit(path: string | Circuit, { circuit, name, rename, }?: {
    circuit?: string;
    name?: string;
    rename?: Record<string, string>;
}): Promise<Circuit>;
```

### Draft.linkLibrary

Link a trusted external `.circ` relative to a saved standalone project. Verify
the library and its dependencies before enabling `trustLibraries`. Pass the
returned descriptor to `place()`. For a copy, use `importCircuit()`.

```ts
linkLibrary(path: string, { trustLibraries }?: {
    trustLibraries?: boolean | undefined;
}): Promise<string>;
```

### Draft.renameCircuit

Rename a definition and update local references. Continue with the returned
definition and reselect its components.

`renameCircuit(target: Circuit | string, name: string): Promise<Circuit>`

### Draft.render

Write a new PNG or SVG of one definition without Java. Defaults to the
main circuit at scale 2. Choose a scale from 1 to 4.

`render(path: string, options?: RenderOptions): Promise<Rendered>`

### Draft.setMain

Choose a local definition as the new simulation entry point.

`setMain(target: Circuit | string): Promise<void>`

### Draft.source

Read this draft's circuit XML without applying or saving it.

`source(): Promise<string>`

## Drawing

A project, draft or read-only view. Use `main` or `circuit(name)` for a definition
and `Component.inside` for an instance. Only definitions belonging to a `Draft`
accept structural edits.

`abstract class Drawing`

### Drawing.circuit

Look up a local definition by exact name. For a specific placement, enter through
`component.inside`.

`circuit(name: string): Circuit`

### Drawing.circuits

All local circuit definitions in document order, each listed once.

`get circuits(): readonly Circuit[]`

### Drawing.close

Release the drawing and invalidate its handles. Closing alone never applies or
saves edits.

`close(): void`

### Drawing.closed

Whether this drawing has been released or disconnected.

`get closed(): boolean`

### Drawing.dependencies

Dependency fingerprint used together with document and revision to validate
observations.

`get dependencies(): string`

### Drawing.dirty

Whether the project snapshot contains unsaved changes.

`get dirty(): boolean`

### Drawing.document

Opaque document identity. A draft and its parent have different identities even
before the first edit.

`get document(): string`

### Drawing.draft

Private draft handle, or null on a project. Use `edit()` to create a draft.

`get draft(): string | null`

### Drawing.libraries

Library IDs mapped to descriptors. Restricted desktop snapshots withhold these
paths.

`get libraries(): Readonly<Record<string, string>>`

### Drawing.main

Main circuit definition used by default for simulation. A workbench can be
displaying another sheet.

`get main(): Circuit`

### Drawing.origin

Origin of this view, such as `file`, `memory`, `draft` or `desktop`.

`get origin(): string`

### Drawing.path

Path associated with the drawing, or null when unsaved or withheld.

`get path(): string | null`

### Drawing.picture

Write a new PNG and return dimensions, revision and coverage. Defaults to the
main definition or the attached desktop view. Pass a measured `VectorRow` from
this exact drawing revision to show its readings. Use `Circuit.picture()` for
highlights.

```ts
picture(path: string, { circuit, row }?: {
    circuit?: string | Circuit;
    row?: VectorRow;
}): Promise<{
    complete: boolean;
    x: number;
    y: number;
    scale: number;
    revision: string;
    circuit: string;
    focus?: Omit<Focus, "items"> & {
        circuit: string;
        items: ({
            kind: "port" | "component" | "wire";
            id: string;
            port?: number;
            mark?: boolean;
        } & import("../index.ts").Point & {
            width: number;
            height: number;
        })[];
    };
    width: number;
    height: number;
}>;
```

### Drawing.revision

Revision of the circuit structure. Driving an isolated simulation leaves it
unchanged.

`get revision(): string`

### Drawing.simulate

Start an isolated `Simulation` on `main` or a chosen circuit definition. Use
`initial` to drive input pins before propagation. To read a running workbench
instead, use `AttachedProject.sample()`.

```ts
simulate(options?: SimulationOptions & {
        circuit?: Circuit | string;
    }): Promise<Simulation>;
```

## Drive

One scheduled action. `before` and `after` describe external inputs.
`TimingRecord.actions()` adds the measured signals around the same action.

`class Drive`

### Drive.after

`readonly after: Values`

### Drive.before

`readonly before: Values`

### Drive.falling

Test for a 1 to 0 transition on a driven input in this batch.

`falling(name: string): boolean`

### Drive.index

One-based batch number within this step. Zero identifies the built-in clock
advance.

`readonly index: number`

### Drive.rising

Test for a 0 to 1 transition on a driven input in this batch.

`rising(name: string): boolean`

### Drive.tick

Plan step number, independent of built-in clock ticks.

`readonly tick: number`

### Drive.values

Assignments in this batch or null for a built-in tick.

`readonly values: Values | null`

## EditableProject

Common editing workflow for a standalone `Project` and an `AttachedProject`. Build
changes in an isolated `Draft` and apply them once.

`abstract class EditableProject<T = void> extends Drawing`

继承 [Drawing](#drawing) 的成员。

### EditableProject.apply

Apply this project's draft as one undoable change and release it on success. A
standalone project stays in memory until `save()`. An attached workbench applies
immediately and may auto-save earlier edits too. Check its `DesktopReceipt`
before continuing.

```ts
apply(draft: Draft, { title }?: {
    title?: string | undefined;
}): Promise<T>;
```

### EditableProject.edit

Create an independent editable `Draft` at this revision. Select targets from that
draft. Call `apply(draft)` to accept or `draft.discard()` to abandon changes.

`edit(): Promise<Draft>`

### EditableProject.source

Read the project's current circuit XML, including unsaved edits but excluding
unapplied drafts.

`source(): Promise<string>`

## Failure

A mismatch tied to a specific document, revision, dependency set and engine. Use
`CircuitTest.fromFailure()` on a report to test another revision.

`class Failure`

### Failure.actual

`readonly actual: string`

### Failure.expected

`readonly expected: number`

### Failure.fromJson

Validate a recorded JSON mismatch without replaying it. Call `replay()` with the
original drawing to reproduce the observation.

`static fromJson(text: string): Failure`

### Failure.port

Resolve the failing port on the matching drawing.

`port(doc: Drawing): Promise<import("./drawing.ts").Port>`

### Failure.replay

Replay the recorded batches, verify the original mismatch and return the
resulting single-signal sample. The temporary simulation closes automatically.

`replay(doc: Drawing, options: ReplayOptions): Promise<Sample>`

### Failure.signal

`readonly signal: string`

### Failure.source

`readonly source: Source`

### Failure.ticks

`readonly ticks: number`

### Failure.toJSON

Produce the versioned replay data used by `JSON.stringify()`.

```ts
toJSON(): {
    path: readonly string[];
    component: string;
    port: number;
    version: number;
    initial: Readonly<Record<string, number>>;
    document: string;
    revision: string;
    dependencies: string;
    circuit: string;
    engine: Engine;
    run: string;
    epoch: number;
    ticks: number;
    signal: string;
    actual: string;
    expected: number;
    drives: Readonly<Record<string, string | readonly string[]>>;
    batches: readonly Assignment[];
    responders?: readonly string[] | undefined;
} | {
    path: readonly string[];
    component: string;
    port: number;
    version: number;
    document: string;
    revision: string;
    dependencies: string;
    circuit: string;
    engine: Engine;
    run: string;
    epoch: number;
    ticks: number;
    signal: string;
    actual: string;
    expected: number;
    drives: Readonly<Record<string, string | readonly string[]>>;
    batches: readonly Assignment[];
    responders?: readonly string[] | undefined;
};
```

### Failure.toJson

Serialize this mismatch to JSON text for `Failure.fromJson()`.

`toJson(): string`

## Fragment

A selection from `Circuit.fragment()` with its own connectivity. Recreate it after
editing the sheet.

`class Fragment`

### Fragment.circuit

`readonly circuit: Circuit`

### Fragment.components

`readonly components: readonly Component[]`

### Fragment.connections

Every fragment bit net, including internal and ambiguous connections.

`readonly connections: readonly Connection[]`

### Fragment.extract

Copy the selection into a new draft definition. Each pin route starts with a
selected port and ends at the desired pin position. `replaceAt` also replaces the
original part of the circuit, requiring all internal wires and explicit pins for
each boundary connection.

`extract(name: string, { inputs, outputs, replaceAt }?: Extraction): Promise<Circuit>`

### Fragment.inputs

Connections with internal receivers and no internal driver.

`readonly inputs: readonly Connection[]`

### Fragment.net

Look up the fragment connection containing a selected terminal bit.

`net(bit: Bit): Connection`

### Fragment.outputs

Connections driven inside and classified as outputs.

`readonly outputs: readonly Connection[]`

### Fragment.revision

`readonly revision: string`

### Fragment.simulate

Run just this fragment with alias-to-port maps for drives and probes. Undriven
terminals can receive temporary input pins. The original sheet stays unchanged.
Close the returned run after use.

```ts
simulate({ drives, observe, engine, }: RunOptions & {
    drives: Bindings;
    observe: Bindings;
}): Promise<Simulation>;
```

### Fragment.through

Selected wires passing through the fragment without serving selected contacts.

`readonly through: readonly Wire[]`

### Fragment.wires

`readonly wires: readonly Wire[]`

## Mouse

A grouped mouse controller with four driving ports. Select it through
`Circuit.peripherals.mice`.

`class Mouse`

### Mouse.attach

Attach the mouse to a display in the same draft definition. `region` is `[x, y,
width, height]` in screen pixels and defaults to the full display. Pass null to
detach.

```ts
attach(display: Display | null, { region, }?: {
    region?: readonly [x: number, y: number, width: number, height: number];
}): Promise<void>;
```

### Mouse.axes

X and Y axis triples in `[minimum, maximum, bitWidth]` order.

`get axes(): Axis[]`

### Mouse.buttons

Driving port for the five-bit button state.

`get buttons(): Promise<Port>`

### Mouse.location

Placement point of the X pin at the top of the group.

```ts
get location(): {
    x: number;
    y: number;
};
```

### Mouse.mapping

Read the stored mouse configuration, including any attachment to a display.

`get mapping(): Json`

### Mouse.update

Update calibration and optional pad or label fields in a draft. Reacquire
affected ports after width changes.

`update({ x, y, pad, label }: MouseOptions): Promise<void>`

### Mouse.valid

Driving port for the one-bit validity flag.

`get valid(): Promise<Port>`

### Mouse.x

Driving port for the horizontal coordinate.

`get x(): Promise<Port>`

### Mouse.y

Driving port for the vertical coordinate.

`get y(): Promise<Port>`

## Peripherals

Discover peripherals on one sheet or instance. Creation methods require a draft
definition.

`class Peripherals`

### Peripherals.constructor

Access through `circuit.peripherals` on the sheet of interest.

`constructor(circuit: Circuit)`

### Peripherals.button

Place a button in the draft and return its component for wiring or simulation
drives.

`button(at: Position, { label, key, icon, width, height, radius, color, }?: ButtonOptions): Promise<Component>`

### Peripherals.buttons

Built-in button components with peripheral definitions on this sheet.

`get buttons(): Component[]`

### Peripherals.circuit

`readonly circuit: Circuit`

### Peripherals.display

Validate and place a display in a draft. Use the result's `signals` for wiring
and `Simulation.received()` to test refresh.

`display(at: Position, { inputs, size, update, layers, assets, screen, }?: DisplayOptions): Promise<Display>`

### Peripherals.displays

Displays on this sheet or instance. Inspect `display.vram` to distinguish
video memory from a layer panel.

`get displays(): Display[]`

### Peripherals.importImage

Read a local image in a draft and return the imported asset reference for a
display.

`importImage(path: string): Promise<string>`

### Peripherals.mice

Complete local and legacy mouse inputs on this sheet or instance.

`get mice(): Mouse[]`

### Peripherals.mouse

Create a local mouse input in a draft, starting at the X output. Each axis
defaults to `[0, 255, 8]`.

`mouse(at: Position, { x, y, pad, label }?: MouseOptions): Promise<Mouse>`

### Peripherals.pixelScreen

Place Addr at the given position. Choose 32×32, 64×64, 128×64 or 128×96
cells and 1-bit black/white, 4-bit VGA, 8-bit RGB332 or 16-bit RGB565.
Defaults to 64×64 RGB332. Set `screen` to move or scale the canvas.

Wire `await display.signals` in order Addr, Data, WE, Clk, Clr. A rising Clk
with WE high writes Data at Addr. Clr high clears immediately. Read a stored
pixel at (x, y) with `(await sim.vram(display))[y * width + x]`.

`pixelScreen(at: Position, { width, height, bits, screen, }?: ScreenOptions<1 | 4 | 8 | 16>): Promise<Display>`

### Peripherals.textScreen

Place a 32×16, 40×25 or 80×25 character screen with Addr at the given
position. Each cell covers 8×16 pixels. The default is 40×25 ASCII.
For 16-bit words use ASCII in bits 0–7, VGA foreground in bits 8–11
and background in bits 12–15. Nonprinting codes leave the cell blank.

With WE high, a rising Clk stores Data at Addr. Clr high clears immediately.
Address zero is the top left. `await sim.vram(display)` returns words in row order.

`textScreen(at: Position, { width, height, bits, screen }?: ScreenOptions<8 | 16>): Promise<Display>`

## Port

A component terminal in one definition or instance. Reacquire it after
configuration or symbol changes. Use `SimulationOptions.observe` to measure its
signal.

`class Port`

### Port.address

Component ID and port index for this sheet. Keep the instance path separately.

```ts
address(): {
    component: string;
    port: number;
};
```

### Port.bit

Select a zero-based bit of a resolved-width terminal.

`bit(index: number): Bit`

### Port.circuit

Definition or instance containing this terminal.

`get circuit(): Circuit`

### Port.component

`readonly component: Component`

### Port.direction

Direction relative to the part. An input Pin drives the circuit from an output
terminal.

`get direction(): string`

### Port.drivers

Active driving ports with bit mappings. Check `source` for a single full-width
driver.

`get drivers(): Promise<readonly Link[]>`

### Port.index

Zero-based native terminal index.

`get index(): number`

### Port.loads

Receiving ports with bit mappings. This describes connectivity. Use
`Simulation.received()` for actual display acceptance.

`get loads(): Promise<readonly Link[]>`

### Port.location

Terminal coordinates in circuit units.

```ts
get location(): {
    x: number;
    y: number;
};
```

### Port.netIds

Net IDs in bit order for this revision. Throws `UNRESOLVED` for uncertain
membership.

`get netIds(): Promise<readonly string[]>`

### Port.role

Semantic role such as `clock`, `dataIn`, `trunk` or `branch`, when recognized for
this configuration.

`get role(): string | undefined`

### Port.source

Resolve the unique equal-width driver with the same bit order. For partial or
split buses inspect `drivers`.

`get source(): Promise<Port>`

### Port.tooltip

Runtime-provided tooltip, when available.

`get tooltip(): string | undefined`

### Port.width

Resolved bit width, or null when unknown.

`get width(): number | null`

### Port.wires

Physical wires reachable along conductors, stopping at tunnels and splitters. Use
`netIds` for electrical connectivity.

`get wires(): Promise<Wire[]>`

## Project

Standalone circuit project with its own edits and history. Start with
`Project.open()` or `Project.new()`. Use `Project.attach()` for unsaved work in an
authorized desktop window. Close the project when done.

`class Project extends EditableProject`

继承 [EditableProject](#editableproject) 的成员。

### Project.attach

Attach to one authorized open document, including unsaved edits. Use a persistent
`Client` for location links or immediate demonstrations.

`static attach(options?: AttachOptions): Promise<AttachedProject>`

### Project.export

Write a new ZIP of the current design and its dependencies without switching the
project path. Returns the entry name, byte count, source revision and artifact
digest, unpacked file count and startup trial status. A completed startup trial
exercises only the editable main circuit, without external libraries.
The logisim field identifies a separate ITA 2.16 copy for supported
interactive components, describes why it was omitted, or is null when
those components are absent. Keep the entire folder with the copy.

```ts
export(path: string): Promise<{
    entry: string;
    bytes: number;
    sourceRevision: string;
    artifactSha256: string;
    logisim: {
        status: "included";
        entry: string;
    } | {
        status: "unavailable";
        reason: string;
    } | null;
    verification: {
        files: number;
        trial: "completed" | "externalLibraries" | "unavailable";
    };
}>;
```

### Project.inspect

Read file structure without loading the circuit runtime. Component records and
wires remain accessible with missing libraries. Electrical queries, rendering and
simulation require `open()`.

`static inspect(path: string): Promise<Drawing>`

### Project.new

Create an unsaved blank project. Call `edit()` to populate it, then `apply()` and
`save(path)`.

`static new(): Promise<Project>`

### Project.newFromCircuit

Create an independent unsaved project from a file's selected definition and its
dependencies. Use `Draft.importCircuit()` to add a copy to an existing project.

```ts
static newFromCircuit(path: string, { circuit, name, main, trustLibraries, }?: {
    circuit?: string;
    name?: string;
    main?: string;
    trustLibraries?: boolean;
}): Promise<Project>;
```

### Project.open

Open a `.circ` from disk for simulation and editing. External libraries may
execute code. Verify their origin before setting `trustLibraries`. For structure
alone use `inspect()`.

```ts
static open(path: string, { trustLibraries }?: {
    trustLibraries?: boolean | undefined;
}): Promise<Project>;
```

### Project.redo

Redo an undone edit in memory, checking required dependencies.

`redo(): Promise<void>`

### Project.reference

Resolve a copied selection or change reference. For `kind === "change"`
use `Client.change()`. Optionally save a selection's image to a new file.

```ts
static reference(text: string, options?: {
    image?: string;
}): Promise<Reference>;
```

### Project.render

Write a new PNG or SVG of one definition without Java. Defaults to the
main circuit at scale 2. Choose a scale from 1 to 4.

`render(path: string, options?: RenderOptions): Promise<Rendered>`

### Project.save

Write the applied project and update `path` and `dirty`. Omit the path to save
back to the source. Save As needs a new file in the same directory for an
existing project. Reopen to verify the saved result.

`save(path?: string): Promise<void>`

### Project.undo

Undo an applied change in memory. Reacquire components and ports on the resulting
revision.

`undo(): Promise<void>`

### Project.windows

List authorized workbench windows without opening or attaching to a file.

`static windows(): Promise<WindowInfo[]>`

## Record

[TimingRecord](#timingrecord) 的导出别名。

## Routes

Synchronous commands for the duration of `Circuit.route()`.

`interface Routes`

### Routes.connect

Queue a new route from source to target.

`connect(source: Port, target: Port, options?: RouteOptions): void`

### Routes.replaceInput

Queue replacement of a target's existing input branch. The target comes first.

`replaceInput(target: Port, source: Port, options?: RouteOptions): void`

## SDKError

Node SDK failure with a machine-readable `code`. Inspect the code before retrying
an operation, especially after a workbench edit.

`class SDKError extends Error`

### SDKError.constructor

`constructor(code: string, message: string)`

### SDKError.code

Reason such as `NOT_FOUND`, `AMBIGUOUS`, `STALE_REVISION` or `STALE_WORKSPACE`.

`readonly code: string`

## Sample

Immutable stable readings from `Simulation` or a test. Only observed ports are
captured. Query `Simulation.received()` and other device methods during the run for
internal state.

`class Sample`

### Sample.bit

Read one original port bit offline. `sample.bit("W", 0).value` is the
rightmost character of `sample.bits("W")`, including `x` or `e`.

`bit(name: string, index: number): BitReading`

### Sample.bits

Return the observed bit string, preserving unknown `x` and error `e`. Missing
aliases raise `NOT_FOUND`.

`bits(name: string): string`

### Sample.equals

Stable values and ticks only. Use source for provenance.

`equals(other: Sample): boolean`

### Sample.failure

Capture one mismatched signal as a replayable `Failure`. Throws if the expected
value matches or cannot fit.

`failure(name: string, expected: number): Failure`

### Sample.fork

Replay the input history on the same revision and return a live, independent
`Simulation` after verifying all observed values. Close the new run when done.
External responders prevent forking.

`fork(doc: Drawing, options: ReplayOptions): Promise<Simulation>`

### Sample.port

Recover the original observed port in a matching drawing, including its instance
path.

`port(doc: Drawing, name: string): Promise<import("./drawing.ts").Port>`

### Sample.read

Convert observed port bits to an unsigned number. An `x` or `e` raises `UNKNOWN`.
Query `Simulation.received()` while running to check which inputs a display
accepted.

`read(name: string): number`

### Sample.selectBits

Select bits offline, least significant bit (index 0) first by default.
`sample.selectBits("W", [2, 0, 2])` keeps that order and both copies
of bit 2. An empty selection still checks the signal name.

`selectBits(name: string, indices?: Iterable<number>): readonly BitReading[]`

### Sample.signals

`readonly signals: Readonly<Record<string, string>>`

### Sample.source

`readonly source: Source`

### Sample.ticks

Built-in clock count. Use the sample's array index for a sequence step number.

`readonly ticks: number`

## Sequence

A reusable, data-only stimulus and optional checks. Every run starts fresh.

`class Sequence`

### Sequence.constructor

Copy and validate a plan of 0–2048 steps and 1–128 targets, with up to 8192
readings including step zero.

`constructor(plan: Plan)`

### Sequence.actions

Yield planned input batches only. Use `TimingRecord.actions()` for observations
around each batch or built-in tick.

`actions(): Generator<Drive, void, unknown>`

### Sequence.append

Return a copy with one additional step and optional checks on existing targets.
Defaults to an idle step.

`append(step?: Batches, expected?: Expectations<number>): Sequence`

### Sequence.check

Measure and check in a new experiment. Inspect `status` for `incomplete` or
`unchecked` alongside pass and fail. Use `report.withExpected()` to revise individual
checks or `report.record?.check(plan)` for another plan. Both reuse existing
samples after the project closes.

`check(circuit: Circuit, options?: MeasureOptions): Promise<TimingReport>`

### Sequence.fromRows

Read 1–2049 rows once, each a complete input object or `[inputs, expected]`.
Supply expectations by output label or use a Map for other targets. Omit
unchecked values. `observe` adds readings even without expectations.

Row zero initializes the circuit. Each later row advances the built-in
clock if present, then applies all changed inputs together. Repeated rows
still take one step. Use `fromSteps()` for ordered batches within a step.
Compare [both clock orders](simulation.md) on the same register.

```ts
static fromRows(rows: Iterable<Values | readonly [inputs: Values, expected: Expectations<number>]>, { observe }?: {
    observe?: Iterable<WatchTarget>;
}): Sequence;
```

### Sequence.fromSteps

Build an immutable sequence from ordered input batches. Step zero applies
`atZero`. Each later step ticks once if clocked, then applies its batches. Assign
each input at most once per step. Expectations check the final stable state of
each step.

`static fromSteps({ inputs, steps, observe, expected, atZero, }: StepPlan): Sequence`

### Sequence.initial

`readonly initial: Values`

### Sequence.load

Read and validate a JSON plan previously written by `save()`.

`static load(path: string): Promise<Sequence>`

### Sequence.prefix

Copy the sequence through the given step inclusive. Use zero for the initial
sample alone, including any batches at zero.

`prefix(tick: number): Sequence`

### Sequence.replaceAfter

Keep checks and inputs through `tick`, then append the supplied steps. An
optional reference model runs from zero to rebuild state and supplies checks only
for the new suffix.

```ts
replaceAfter(tick: number, { steps, reference, }: {
    steps: Iterable<Batches>;
    reference?: ReferenceModel;
}): Sequence;
```

### Sequence.run

Run a fresh experiment ignoring expectations. The returned `TimingRecord`
supports multiple offline checks. Enable `actions` to keep observations between
step boundaries. Binding failures throw.

`run(circuit: Circuit, options?: MeasureOptions): Promise<TimingRecord>`

### Sequence.save

Write the stimulus and expectations as JSON. Existing files require explicit
`overwrite`.

`save(path: string, options?: SaveOptions): Promise<void>`

### Sequence.steps

Iterate from step zero through the final step without running a simulation.

`steps(): IterableIterator<Step>`

### Sequence.ticks

Number of planned steps after step zero. The record includes the initial sample
too.

`readonly ticks: number`

### Sequence.toDict

Return the same detached plan as `toJSON()`.

`toDict(): Plan`

### Sequence.toJSON

Copy the portable plan including event order and expectations.

`toJSON(): Plan`

### Sequence.withExpected

Return a copy replacing expectations at selected steps for an already observed
target.

`withExpected(target: WatchTarget, changes: TickValues): Sequence`

### Sequence.withInitial

Return a copy with updated initial inputs. Existing expectations stay in place.

`withInitial(updates: Values): Sequence`

### Sequence.withObserved

Return a copy that also observes these targets, keeping existing checks.

`withObserved(...targets: WatchTarget[]): Sequence`

### Sequence.withReference

Recompute all expectations from a model given steps without previous answers.
Only its data is saved. Use `replaceAfter()` to preserve earlier checks.

`withReference(model: ReferenceModel): Sequence`

## SheetDiff

Changes between two sheet snapshots. Wire coverage ignores subdivisions. Terminals
are `[componentId, portIndex, bitIndex]`.

`class SheetDiff`

### SheetDiff.added

`readonly added: Part[]`

### SheetDiff.addedWires

`readonly addedWires: Segment[]`

### SheetDiff.after

`readonly after: SheetSnapshot`

### SheetDiff.assertPreserved

Throw `NOT_PRESERVED` when existing parts, protected branches, connectivity,
drivers or dependencies change. Extra loads are allowed. Pass original ports in
`reroute` or `rewire` for intentional changes.

`assertPreserved({ rewire, reroute }?: Preservation): void`

### SheetDiff.before

`readonly before: SheetSnapshot`

### SheetDiff.dependenciesChanged

`readonly dependenciesChanged: boolean`

### SheetDiff.driverChanges

Original and new drivers for each affected receiving terminal, grouped by bit.

`readonly driverChanges: DriverChange[]`

### SheetDiff.interfaces

Component IDs whose terminal signatures changed.

`readonly interfaces: string[]`

### SheetDiff.joins

Groups of previously separate bits joined by the edit.

`readonly joins: Terminal[][][]`

### SheetDiff.modified

Pairs of original and updated records for a component ID.

`readonly modified: [Part, Part][]`

### SheetDiff.otherDefinitions

Changed sibling definitions when the snapshot included them.

`readonly otherDefinitions?: string[]`

### SheetDiff.removed

`readonly removed: Part[]`

### SheetDiff.removedWires

`readonly removedWires: Segment[]`

### SheetDiff.splits

Groups of previously connected bits separated by the edit.

`readonly splits: Terminal[][][]`

## SheetSnapshot

A frozen reading of the electrical terminals and physical branches,
comparable after closing the source file or reopening another copy.

`class SheetSnapshot`

### SheetSnapshot.assertPreserved

Compare the target against this baseline and throw on unexpected structural or
electrical changes. Use independent simulations to check behavior.

`assertPreserved(target: Circuit | SheetSnapshot, options?: Preservation): Promise<void>`

### SheetSnapshot.branch

Trace the original private wire path from a captured terminal up to a branch or
another terminal. Ambiguous starts throw.

`branch(port: Port): readonly Segment[]`

### SheetSnapshot.dependencies

`readonly dependencies: string`

### SheetSnapshot.diff

Compare a same-named circuit or equally scoped snapshot against this baseline and
return a `SheetDiff`.

`diff(target: Circuit | SheetSnapshot): Promise<SheetDiff>`

### SheetSnapshot.document

`readonly document: string`

### SheetSnapshot.name

`readonly name: string`

### SheetSnapshot.revision

`readonly revision: string`

## Simulation

An isolated run from `Drawing.simulate()` or `Circuit.simulate()`. Await each
command before reading synchronous values. Device queries read the current stable
state and never advance the clock. Use `await using` or call `await close()`.

`class Simulation`

### Simulation.bits

Return the observed signal's raw bits, including unknown `x` and error `e`. For
display refresh behavior, compare with `received()`.

`bits(name: string): string`

### Simulation.clocked

Whether this run has a built-in clock. Drive external clock pins with `set()`.

`readonly clocked: boolean`

### Simulation.close

Stop the private run after queued work. Previously captured `Sample` objects
remain usable.

`close(): Promise<void>`

### Simulation.engine

Engine actually selected for this run, including when `engine` was `auto`.

`readonly engine: Engine`

### Simulation.matrix

Read LED matrix rows top to bottom with the left column first. Requires a
supported column-input matrix without persistence.

`matrix(component: Component): Promise<string[]>`

### Simulation.memory

Read 1–128 unsigned RAM or ROM words from a zero-based word offset. Pick the
exact instance through `Component.inside`. An out-of-range request fails as a
whole.

`memory(component: Component, offset?: number, count?: number): Promise<number[]>`

### Simulation.nextEdge

Advance up to `limit` ticks to the next one-bit edge (rising by default).
`matches` lists every matching name. Use `nextEvent()` with `steps` to drive an
external clock.

```ts
nextEdge(signals: string | readonly string[], { limit, edge }: Wait & {
    edge?: "rising" | "falling";
}): Promise<Transition<Sample>>;
```

### Simulation.nextEvent

Return the first transition matching any named condition after responses. `limit`
counts actions. Supply `steps` for input batches or null ticks, otherwise each
action ticks once. An exhausted iterable raises `NO_STIMULUS`, an exhausted
budget raises `WaitTimeout`.

`nextEvent({ limit, steps, conditions }: EventWait): Promise<Transition<Sample>>`

### Simulation.read

Read the unsigned value on a bound port in the latest sample. Use `bits()` if the
value may contain unknown or error bits. A display input wire can change while
`await sim.received(display)` still holds the previous frame.

`read(name: string): number`

### Simulation.received

Read the input bits last accepted by this display, keyed by input name. A held
refresh trigger can leave these values behind the wires read by `read()`. The
whole result is null without a frame. A disconnected input has a null entry. Zero
bits mean an accepted zero. Check rendered pixels separately.
Select the display from the simulated instance's `peripherals.displays` and await
the result before driving the next action. For a pixel or character screen use
`await sim.vram(display)`.

```ts
received(display: Display): Promise<{
    [k: string]: string | null;
} | null>;
```

### Simulation.refresh

Fetch another stable port sample without driving inputs or advancing time. This
does not trigger display refresh.

`refresh(): Promise<Sample>`

### Simulation.registers

Read bit strings in register index order from a supported Rust register bank.
Unsupported devices raise `UNSUPPORTED_DEVICE`.

`registers(component: Component): Promise<string[]>`

### Simulation.render

Write the current settled Rust frame to a new PNG or SVG without
advancing time. Defaults to the simulation root at scale 2.
Select a running subcircuit with `{ circuit: chip.inside }`.

```ts
render(path: string, { circuit, scale }?: {
    circuit?: Circuit;
    scale?: number;
}): Promise<RenderedFrame>;
```

### Simulation.reset

Restart this run at tick zero. `initial` overrides the startup inputs for this
reset only. Responders and watchers remain registered.

```ts
reset({ initial }?: {
    initial?: Values;
}): Promise<Sample>;
```

### Simulation.respond

Reserve input aliases and return assignments in response to each action.
Responders see the same `before` and `after`, with `settled` null. Their replies
form one batch before conditions and watchers run. Return `{}` to hold all
reserved inputs. A failed response requires a new run.

```ts
respond(callback: Responder, { drives }: {
    drives: string | readonly string[];
}): void;
```

### Simulation.revision

`readonly revision: string`

### Simulation.sample

Last stable port readings. Await any outstanding command first. Capture device
state separately with `vram()`, `received()`, `memory()`, `matrix()` or `registers()`
before the next action.

`get sample(): Sample`

### Simulation.set

Apply one simultaneous input batch and return the settled sample after any
responses. To establish data before a clock edge, await two separate calls. This
leaves the built-in tick count unchanged.

`set(inputs: Values): Promise<Sample>`

### Simulation.tick

Advance the built-in clock by `count` ticks (default one) and return the last
settled sample. Responders and watchers run on each tick.
See [setting inputs before a tick](simulation.md#先设置再推进).

`tick(count?: number): Promise<Sample>`

### Simulation.ticks

Built-in clock ticks since start or reset. Several input batches can share a
tick.

`get ticks(): number`

### Simulation.until

Check the current value, then advance up to `limit` ticks until the settled
signal equals `value`. Throws `WaitTimeout` on exhaustion.

`until(signal: string, value: number, { limit }: Wait): Promise<Sample>`

### Simulation.untilChange

Advance until the settled bits first differ from their starting value, or throw
`WaitTimeout` after `limit` ticks.

`untilChange(signal: string, { limit }: Wait): Promise<Sample>`

### Simulation.vram

Read all unsigned pixel or character words from this instance without
advancing time. Address zero is the top left. Cell (x, y) is at index
`y * width + x`. The initial image and cleared cells contain zero.
Use `await display.signals` to observe the bus.

`vram(display: Display): Promise<number[]>`

### Simulation.watch

Observe every set, reset and individual clock tick. The callback runs after
responses and stop conditions, with `event.settled` available. Callbacks cannot
issue commands on this run.

`watch(callback: Observer): void`

## Source

Provenance and ordered drive history for a stable `Sample`. Retained after the
simulation closes.

`class Source`

### Source.batch

Number of input batches through this sample, including merged responses.

`readonly batch: number`

### Source.batches

Ordered `[tick, inputs]` pairs since startup or the last reset. Equal ticks can
contain distinct actions.

`get batches(): readonly Assignment[]`

### Source.circuit

`readonly circuit: string`

### Source.dependencies

`readonly dependencies: string`

### Source.document

`readonly document: string`

### Source.drives

`readonly drives: Origin["drives"]`

### Source.engine

`readonly engine: Engine`

### Source.epoch

Reset count. Only the current epoch's input history is retained.

`readonly epoch: number`

### Source.initial

`readonly initial: Values`

### Source.observe

`readonly observe: Origin["observe"]`

### Source.port

Resolve a bound observation on the same document, revision and dependency set,
following its original instance path.

`port(doc: Drawing, name: string): Promise<import("./drawing.ts").Port>`

### Source.responders

Aliases controlled by external responders. Their internal state cannot be
reconstructed.

`readonly responders: readonly string[]`

### Source.revision

`readonly revision: string`

### Source.run

`readonly run: string`

## Step

One planned step, including step zero. Use `actions()` to reason about data at an
edge when later batches change inputs.

`class Step`

### Step.actions

Yield each explicit input batch in order. For measured clock and input actions,
enable `actions` when running the sequence.

`actions(): Generator<Drive, void, unknown>`

### Step.batches

Ordered simultaneous assignments after the optional built-in tick.

`readonly batches: readonly Values[]`

### Step.before

`readonly before: Values`

### Step.beforeChange

Return all input levels immediately before this input's assignment. Throws if the
step never assigns it.

`beforeChange(name: string): Readonly<Record<string, number>>`

### Step.expected

Required end-of-step values by target. Lookups accept equivalent tuples and
objects.

`readonly expected: ReadonlyMap<WatchTarget, number>`

### Step.falling

Test whether an external input goes from one at step start to zero at step end.

`falling(name: string): boolean`

### Step.inputs

Input state after all batches in this step.

`readonly inputs: Values`

### Step.rising

Test whether an external input goes from zero at step start to one at step end.

`rising(name: string): boolean`

### Step.tick

`readonly tick: number`

## StepResult

Planned inputs, end-of-step readings and checks at one position in `byStep()`.

`class StepResult`

### StepResult.bits

Get raw bits including x and e. Unobserved targets throw NOT_FOUND and
missing samples throw UNAVAILABLE.

`bits(target: WatchTarget): string`

### StepResult.check

Get the check for this target or throw NOT_FOUND if no value was required.

`check(target: WatchTarget): TimingCheck`

### StepResult.checks

The original checks from this report at this step. Empty on a record.

`readonly checks: readonly TimingCheck[]`

### StepResult.inputs

Planned input levels after the last batch, even for an unreached step.

`readonly inputs: Values`

### StepResult.read

Like `bits()`, converted to an unsigned number. An x or e throws UNKNOWN.

`read(target: WatchTarget): number`

### StepResult.sample

Original measurement, or null if unreached. Use `read()` for this plan's targets.

`readonly sample: Sample | null`

### StepResult.tick

Zero-based step in this plan, independent of built-in clock ticks.

`readonly tick: number`

## TimingCheck

One required value and its measured result at the end of a step.

`class TimingCheck`

### TimingCheck.bits

Raw signal bits, or null if the step was never measured.

`get bits(): string | null`

### TimingCheck.component

`readonly component: string | null`

### TimingCheck.driver

`readonly driver?: string`

### TimingCheck.error

`readonly error: string | null`

### TimingCheck.expected

`readonly expected: number`

### TimingCheck.failure

Capture this measured mismatch as a replayable `Failure` on the original
revision.

`failure(): import("./evidence.ts").Failure`

### TimingCheck.pin

`readonly pin?: string`

### TimingCheck.port

`readonly port: number`

### TimingCheck.sample

`readonly sample: Sample | null`

### TimingCheck.signal

Resolved alias for reading this target on `sample`.

`readonly signal: string`

### TimingCheck.status

Unknown and error bits fail an expectation. Missing samples are `unreached`.

`get status(): "failed" | "passed" | "unreached"`

### TimingCheck.target

`readonly target: WatchAddress`

### TimingCheck.tick

Zero-based plan step, independent of built-in clock ticks.

`readonly tick: number`

### TimingCheck.toDict

Return a plain object with the same fields as `toJSON()`.

```ts
toDict(): {
    component: string | null;
    port: number;
    tick: number;
    expected: number;
    bits: string | null;
    value: number | null;
    status: string;
    error?: string | undefined;
    pin: string;
} | {
    component: string | null;
    port: number;
    tick: number;
    expected: number;
    bits: string | null;
    value: number | null;
    status: string;
    error?: string | undefined;
    driver: string;
} | {
    tick: number;
    expected: number;
    bits: string | null;
    value: number | null;
    status: string;
    error?: string | undefined;
    component: string;
    port: number;
};
```

### TimingCheck.toJSON

Format one result for serialization, including the requested target.

```ts
toJSON(): {
    component: string | null;
    port: number;
    tick: number;
    expected: number;
    bits: string | null;
    value: number | null;
    status: string;
    error?: string | undefined;
    pin: string;
} | {
    component: string | null;
    port: number;
    tick: number;
    expected: number;
    bits: string | null;
    value: number | null;
    status: string;
    error?: string | undefined;
    driver: string;
} | {
    tick: number;
    expected: number;
    bits: string | null;
    value: number | null;
    status: string;
    error?: string | undefined;
    component: string;
    port: number;
};
```

### TimingCheck.value

Unsigned reading, or null for missing samples, unknown bits or errors.

`get value(): number | null`

## TimingRecord

Reusable observations from `Sequence.run()` or a completed `TimingReport`. Remains
usable after the project closes.

`class TimingRecord extends Trace`

### TimingRecord.actions

Iterate measured actions including built-in ticks at index zero and input batches
starting at one. Compare `before.read(target)` and `after.read(target)` to check
a transfer hidden by later batches. Requires `{ actions: true }` at measurement
time.

```ts
actions(): Generator<Readonly<{
    drive: Drive;
    before: Readonly<{
        sample: Sample;
        read: (t: WatchTarget) => number;
        bits: (t: WatchTarget) => string;
    }>;
    after: Readonly<{
        sample: Sample;
        read: (t: WatchTarget) => number;
        bits: (t: WatchTarget) => string;
    }>;
}>, void, unknown>;
```

### TimingRecord.byStep

Return one result per planned step from zero, including repeated inputs
and unreached steps. A record has readings only. A report groups its
own checks beside the same samples, restricted to its plan.

`byStep(): readonly StepResult[]`

### TimingRecord.check

Check new expectations offline against the recorded stimulus or a matching
prefix. Initial values, batch boundaries and ordering must match. Targets must
have been observed. An out-of-range expectation throws `WIDTH`.

`check(plan: Sequence): TimingReport`

### TimingRecord.circuit

`readonly circuit: string`

### TimingRecord.clocked

`readonly clocked: boolean | null`

### TimingRecord.completed

True when all steps were measured. Check the report status separately for
mismatches.

`get completed(): boolean`

### TimingRecord.dependencies

`readonly dependencies: string`

### TimingRecord.dirty

`readonly dirty: boolean`

### TimingRecord.document

`readonly document: string`

### TimingRecord.engine

`readonly engine: Engine | null`

### TimingRecord.error

Reason measurement could not complete, or null after successful measurement.

`readonly error: string | null`

### TimingRecord.origin

`readonly origin: string`

### TimingRecord.revision

`readonly revision: string`

### TimingRecord.samples

Stable readings indexed by plan step, starting at zero. An external input batch
can change readings without increasing `Sample.ticks`.

`readonly samples: readonly Sample[]`

### TimingRecord.sequence

Full stimulus and targets with all expectations removed. To retain checks
from a particular verdict, start from `report.sequence`.

`get sequence(): Sequence`

### TimingRecord.targets

Requested targets, with addresses where resolution succeeded.

`readonly targets: readonly WatchAddress[]`

### TimingRecord.ticks

Requested step count excluding step zero.

`readonly ticks: number`

### TimingRecord.trace

Return one unsigned reading per step including zero. Unknown or erroneous
readings appear as null. Requires a complete measurement.
Get raw end-of-step bit strings including `x` and `e`. Use
`TimingRecord.actions()` for changes within a step.

```ts
trace(target: WatchTarget, options?: {
    bits?: false;
}): readonly (number | null)[];
trace(target: WatchTarget, options: {
    bits: true;
}): readonly string[];
```

## TimingReport

Timing verdict from `Sequence.check()` or `TimingRecord.check()`. A complete trace
with no expectations is `unchecked`.

`class TimingReport extends Trace`

### TimingReport.byStep

Return one result per planned step from zero, including repeated inputs
and unreached steps. A record has readings only. A report groups its
own checks beside the same samples, restricted to its plan.

`byStep(): readonly StepResult[]`

### TimingReport.circuit

`readonly circuit: string`

### TimingReport.clocked

`readonly clocked: boolean | null`

### TimingReport.compare

Compare this baseline with a later report by target and step. Changes in
stimulus, engine or libraries may prevent comparison. `byAddress` relaxes the
named-net safeguard for raw addresses across revisions.

```ts
compare(other: TimingReport, { byAddress }?: {
    byAddress?: boolean | undefined;
}): Readonly<import("./measurements.ts").Comparison<import("./measurements.ts").Change<TimingCheck>>>;
```

### TimingReport.completed

True when all steps were measured. Check the report status separately for
mismatches.

`get completed(): boolean`

### TimingReport.dependencies

`readonly dependencies: string`

### TimingReport.dirty

`readonly dirty: boolean`

### TimingReport.document

`readonly document: string`

### TimingReport.engine

`readonly engine: Engine | null`

### TimingReport.error

Reason measurement could not complete, or null after successful measurement.

`readonly error: string | null`

### TimingReport.failed

Measured mismatches. See `unavailable` for missing readings.

`get failed(): TimingCheck[]`

### TimingReport.origin

`readonly origin: string`

### TimingReport.passed

Count of expectations that matched measured values.

`get passed(): number`

### TimingReport.record

Measurement available for offline checks, or null if measurement was incomplete.

`readonly record: TimingRecord | null`

### TimingReport.revision

`readonly revision: string`

### TimingReport.rows

All requested checks ordered by step, including any that were never reached.

`readonly rows: readonly TimingCheck[]`

### TimingReport.samples

Stable readings indexed by plan step, starting at zero. An external input batch
can change readings without increasing `Sample.ticks`.

`readonly samples: readonly Sample[]`

### TimingReport.sequence

The input steps, observations and expectations of this verdict. A prefix
stays a prefix. Use `sequence.save(path)` to share the plan including inputs.
An incomplete report still describes the requested plan, not proof it ran.

`get sequence(): Sequence`

### TimingReport.status

Incomplete measurements take precedence. A completed run with no assertions is
`unchecked`.

`get status(): "failed" | "incomplete" | "passed" | "unchecked"`

### TimingReport.targets

Requested targets, with addresses where resolution succeeded.

`readonly targets: readonly WatchAddress[]`

### TimingReport.ticks

Requested step count excluding step zero.

`readonly ticks: number`

### TimingReport.toDict

Return the same plain report data as `toJSON()`.

```ts
toDict(): {
    document: string;
    revision: string;
    dependencies: string;
    circuit: string;
    engine: Engine | null;
    clocked: boolean | null;
    error: string | null;
    origin: string;
    dirty: boolean;
    targets: readonly WatchAddress[];
    isolated: boolean;
    completed: boolean;
    oscillating: boolean;
    status: string;
    requestedTicks: number;
    throughTick: number | null;
    passed: number;
    failed: number;
    unreached: number;
    checks: ({
        component: string | null;
        port: number;
        tick: number;
        expected: number;
        bits: string | null;
        value: number | null;
        status: string;
        error?: string | undefined;
        pin: string;
    } | {
        component: string | null;
        port: number;
        tick: number;
        expected: number;
        bits: string | null;
        value: number | null;
        status: string;
        error?: string | undefined;
        driver: string;
    } | {
        tick: number;
        expected: number;
        bits: string | null;
        value: number | null;
        status: string;
        error?: string | undefined;
        component: string;
        port: number;
    })[];
    samples: {
        tick: number;
        oscillating: boolean;
        signals: {
            [k: string]: {
                bits: string;
                value: number | null;
            };
        };
    }[];
};
```

### TimingReport.toJSON

Serialize verdict and step samples without the input history. Export
`report.sequence` separately for the input batches and requirements.
Intermediate samples are available through `record.actions()`.

```ts
toJSON(): {
    document: string;
    revision: string;
    dependencies: string;
    circuit: string;
    engine: Engine | null;
    clocked: boolean | null;
    error: string | null;
    origin: string;
    dirty: boolean;
    targets: readonly WatchAddress[];
    isolated: boolean;
    completed: boolean;
    oscillating: boolean;
    status: string;
    requestedTicks: number;
    throughTick: number | null;
    passed: number;
    failed: number;
    unreached: number;
    checks: ({
        component: string | null;
        port: number;
        tick: number;
        expected: number;
        bits: string | null;
        value: number | null;
        status: string;
        error?: string | undefined;
        pin: string;
    } | {
        component: string | null;
        port: number;
        tick: number;
        expected: number;
        bits: string | null;
        value: number | null;
        status: string;
        error?: string | undefined;
        driver: string;
    } | {
        tick: number;
        expected: number;
        bits: string | null;
        value: number | null;
        status: string;
        error?: string | undefined;
        component: string;
        port: number;
    })[];
    samples: {
        tick: number;
        oscillating: boolean;
        signals: {
            [k: string]: {
                bits: string;
                value: number | null;
            };
        };
    }[];
};
```

### TimingReport.total

Count of expectations across all targets and steps.

`get total(): number`

### TimingReport.trace

Return one unsigned reading per step including zero. Unknown or erroneous
readings appear as null. Requires a complete measurement.
Get raw end-of-step bit strings including `x` and `e`. Use
`TimingRecord.actions()` for changes within a step.

```ts
trace(target: WatchTarget, options?: {
    bits?: false;
}): readonly (number | null)[];
trace(target: WatchTarget, options: {
    bits: true;
}): readonly string[];
```

### TimingReport.unavailable

Expectations with no sample to compare.

`get unavailable(): TimingCheck[]`

### TimingReport.withExpected

Return a new verdict on the same samples, setting just these expectations.
All other checks stay in place. For example, `report.withExpected("Q", {2: 5})`.
An incomplete measurement throws UNAVAILABLE. To check a changed circuit,
run the revised `report.sequence` on it.

`withExpected(target: WatchTarget, changes: TickValues): TimingReport`

## Transition

One command and any merged response. Compare stable points to detect edges.
Propagation glitches between those points are invisible.

`class Transition<Settled extends Sample | null = Sample>`

继承 [Sample](#sample) 的成员。

### Transition.accepted

Test a rising clock edge with every named enable high immediately before that
edge. To confirm what was stored, inspect the receiving device with `memory()`,
`registers()` or `received()` on the run.

`accepted(clock: string, ...signals: string[]): boolean`

### Transition.after

Stable result of the action, before any responder writes.

`readonly after: Sample`

### Transition.before

Stable sample immediately before the triggering action.

`readonly before: Sample`

### Transition.falling

Detect a one-bit 1 to 0 change, including a change caused by a merged response.

`falling(name: string): boolean`

### Transition.inputs

Explicit input batch for a set action, or null on ticks and resets.

`readonly inputs: Values | null`

### Transition.matches

All matching condition names, populated for watchers and the result of
`nextEvent()`.

`readonly matches: readonly string[]`

### Transition.restarted

True across a reset. Edge tests ignore this transition.

`get restarted(): boolean`

### Transition.rising

Detect a one-bit 0 to 1 change in before → after or, when available, after →
settled.

`rising(name: string): boolean`

### Transition.settled

Null in respond(), final sample in watch() and stop conditions.

`readonly settled: Settled`

## VectorReport

Independent input checks in request order. A report may contain both measured
failures and unavailable rows.

`class VectorReport`

### VectorReport.assertPassed

Throw `UNAVAILABLE` or `MISMATCH` on the first row that did not pass.

`assertPassed(): void`

### VectorReport.circuit

`readonly circuit: string`

### VectorReport.compare

Compare this baseline to a later report by input combination. Check output-level
fixes and regressions even on rows that still fail.

```ts
compare(other: VectorReport): Readonly<import("./measurements.ts").Comparison<{
    before: VectorRow | null;
    after: VectorRow | null;
    reason: string | null;
    inputs: Readonly<Record<string, number>>;
    fixedOutputs: string[];
    regressedOutputs: string[];
}>>;
```

### VectorReport.completed

True if every row was measured, regardless of mismatches.

`get completed(): boolean`

### VectorReport.dependencies

`readonly dependencies: string`

### VectorReport.dirty

`readonly dirty: boolean`

### VectorReport.document

`readonly document: string`

### VectorReport.engine

`readonly engine: Engine | null`

### VectorReport.failed

Measured rows with one or more incorrect outputs.

`get failed(): VectorRow[]`

### VectorReport.origin

`readonly origin: string`

### VectorReport.passed

Number of measured rows satisfying every expectation.

`get passed(): number`

### VectorReport.revision

`readonly revision: string`

### VectorReport.rows

`readonly rows: readonly VectorRow[]`

### VectorReport.status

Any unavailable row makes the report `incomplete`, even when measured failures
exist too.

`get status(): "failed" | "incomplete" | "passed"`

### VectorReport.targets

```ts
readonly targets: readonly Readonly<{
    pin: string;
    component: string;
    port: number;
}>[];
```

### VectorReport.toDict

Return the same plain report data as `toJSON()`.

```ts
toDict(): {
    document: string;
    revision: string;
    dependencies: string;
    circuit: string;
    engine: Engine | null;
    widths: Readonly<Record<string, number>>;
    origin: string;
    dirty: boolean;
    completed: boolean;
    targets: readonly Readonly<{
        pin: string;
        component: string;
        port: number;
    }>[];
    passed: number;
    total: number;
    rows: {
        inputs: Readonly<Record<string, number>>;
        expected: Readonly<Record<string, number>>;
        actual: Readonly<Record<string, string>>;
        status: string;
        error: string | null;
    }[];
};
```

### VectorReport.toJSON

Format run provenance, widths, targets and row results for serialization.

```ts
toJSON(): {
    document: string;
    revision: string;
    dependencies: string;
    circuit: string;
    engine: Engine | null;
    widths: Readonly<Record<string, number>>;
    origin: string;
    dirty: boolean;
    completed: boolean;
    targets: readonly Readonly<{
        pin: string;
        component: string;
        port: number;
    }>[];
    passed: number;
    total: number;
    rows: {
        inputs: Readonly<Record<string, number>>;
        expected: Readonly<Record<string, number>>;
        actual: Readonly<Record<string, string>>;
        status: string;
        error: string | null;
    }[];
};
```

### VectorReport.total

Number of input combinations requested.

`get total(): number`

### VectorReport.unavailable

Rows that could not be measured. Inspect each row's error.

`get unavailable(): VectorRow[]`

### VectorReport.widths

`readonly widths: Values`

## VectorRow

One independent power-on check. If no measurement was possible, `sample` is null
and `error` explains why.

`class VectorRow`

### VectorRow.actual

Raw bits for the expected outputs, or an empty object when unmeasured.

`get actual(): Readonly<Record<string, string>>`

### VectorRow.error

`readonly error: string | null`

### VectorRow.expected

`readonly expected: Values`

### VectorRow.failedOutputs

Output names whose measured bits disagree with the expectation, including unknown
or error bits.

`get failedOutputs(): string[]`

### VectorRow.inputs

`readonly inputs: Values`

### VectorRow.sample

`readonly sample: Sample | null`

### VectorRow.status

Distinguish measured mismatches from unavailable rows.

`get status(): "failed" | "passed" | "unavailable"`

### VectorRow.toDict

Return a detached copy of the serialized row.

```ts
toDict(): {
    inputs: Readonly<Record<string, number>>;
    expected: Readonly<Record<string, number>>;
    actual: Readonly<Record<string, string>>;
    status: string;
    error: string | null;
};
```

### VectorRow.toJSON

Format the row with raw bits and verdict, omitting the live sample's provenance.

```ts
toJSON(): {
    inputs: Readonly<Record<string, number>>;
    expected: Readonly<Record<string, number>>;
    actual: Readonly<Record<string, string>>;
    status: string;
    error: string | null;
};
```

## Vectors

Check independent input combinations from power-on, keeping unavailable rows.

`class Vectors`

### Vectors.constructor

Copy unique input combinations with matching input names. Each row needs at least
one distinct expected output.

`constructor(rows: Iterable<Vector>)`

### Vectors.check

Check each valid row from its own initial state. Supply every input pin by label.
Missing targets and invalid widths can leave individual rows unavailable. For a
continuous run, use `Sequence`.

`check(c: Circuit, { engine }?: RunOptions): Promise<VectorReport>`

### Vectors.load

Read a JSON array of input and expectation pairs.

`static load(path: string): Promise<Vectors>`

### Vectors.save

Save the vectors as JSON, refusing to overwrite by default.

`save(path: string, options?: SaveOptions): Promise<void>`

### Vectors.toJSON

Copy the requested input and expectation pairs in order.

```ts
toJSON(): {
    inputs: {
        [x: string]: number;
    };
    expected: {
        [x: string]: number;
    };
}[];
```

### Vectors.toList

Return the same detached array as `toJSON()`.

```ts
toList(): {
    inputs: {
        [x: string]: number;
    };
    expected: {
        [x: string]: number;
    };
}[];
```

## WaitTimeout

The action or tick budget ran out. The last stable `Simulation.sample` remains
available.

`class WaitTimeout extends SDKError`

继承 [SDKError](#sdkerror) 的成员。

### WaitTimeout.constructor

`constructor(message: string)`

## Wire

A single drawn segment in a specific revision. Reacquire from `Circuit.wires` after
editing.

`class Wire`

### Wire.circuit

`readonly circuit: Circuit`

### Wire.end

`readonly end: Readonly<Point>`

### Wire.id

`readonly id: string`

### Wire.start

`readonly start: Readonly<Point>`

## Assignments

A partial batch of unsigned values. Omit unchanged names. Explicit `undefined` is
invalid.

```ts
type Assignments = Readonly<Partial<Record<string, number>>>;
```

## AttachOptions

Specify a canvas reference, a `Client.change()` result, or a window and/or
path. Exactly one current document must match.

```ts
type AttachOptions = {
    reference?: string | Reference;
    change?: DesktopChange;
    window?: string;
    path?: string;
};
```

## Attributes

Native attribute keys and values. Use `Component.properties()` for available fields
and choices.

```ts
type Attributes = Record<string, string | number | boolean>;
```

## Batches

One simultaneous assignment or an ordered list of batches for a single step. Use
`[]` for an idle step.

```ts
type Batches = Assignments | readonly Assignments[];
```

## ButtonOptions

Button label, control key, icon and visual style. Use null to remove a key or icon
when updating.

```ts
type ButtonOptions = {
    label?: string;
    key?: string | null;
    icon?: string | null;
    width?: number;
    height?: number;
    color?: string;
    radius?: number;
};
```

## CanvasReference

Canvas selection captured at copy time. Use `root` then follow `instance` via
`Component.inside` to find the selected objects.

```ts
type CanvasReference = Source & View & {
    kind?: "canvas";
    id: string;
    label: string;
    root: string;
    /**
     * Whether the original document and revision are still current. Only `current`
     * references can attach.
     */
    status: "current" | "inactive" | "changed";
    bounds: Point & {
        width: number;
        height: number;
    };
    /**
     * Optional readings from the copy operation. Query `AttachedProject.sample()` for
     * a fresh frame.
     */
    sample?: {
        runId: string;
        ticks: number;
        commandSequence: number;
        values: ({
            id: string;
        } & (Pick<LiveComponent, "input" | "ports" | "display"> | {
            bits: string;
        }))[];
    };
    items: ({
        kind: "component";
        id: string;
        name: string;
        location: Point;
        label?: string;
    } | {
        kind: "wire";
        id: string;
        from: Point;
        to: Point;
    })[];
    /**
     * Requested image path, null when no image was captured, or absent when no path
     * was requested.
     */
    image?: string | null;
};
```

## ChangeReference

A copied history entry. Its revision is the result of that edit.

```ts
type ChangeReference = Source & {
    kind: "change";
    id: string;
    label: string;
    entry: string;
    status: "current" | "inactive" | "changed";
    image?: null;
};
```

## DesktopChange

One workbench edit and the document as of the time of this read.

```ts
type DesktopChange = {
    kind: "change";
    id: string;
    window: string;
    document: string;
    entry: string;
    label: string;
    /** Definitions differing between before and after. */
    changedCircuits: string[];
    /** Definitions differing between after and current. */
    currentChangedCircuits: string[];
    /** Present when the caller requested a particular definition's XML. */
    circuit?: string;
    before: ChangeVersion;
    after: ChangeVersion;
    current: ChangeVersion;
};
```

## DesktopItem

A wire or component record visible through an invitation.

```ts
type DesktopItem = ({
    kind: "wire";
} & Wire) | {
    kind: "component";
    id: string;
    part: string;
    location: Point;
    attributes: Record<string, string>;
    origin: string;
    subcircuit: boolean;
};
```

## DesktopOutline

Workbench document summary with per-definition counts, pin descriptions and
optional component details.

```ts
type DesktopOutline = {
    name: string;
    sourceVersion: string | null;
    main: string;
    revision: string;
    libraries: Record<string, string>;
    circuits: {
        name: string;
        components: number;
        wires: number;
        subcircuits: Record<string, number>;
        pins: {
            name: string;
            id: string;
            width: string;
            direction: "in" | "out";
        }[];
        parts?: {
            id: string;
            kind: string;
            library: string | null;
            origin: string;
            label: string;
            x: number;
            y: number;
        }[];
    }[];
};
```

## DesktopReceipt

Result of `AttachedProject.apply()` or `replace()`. `applied` confirms the
workbench change. Check `saved`, `dirty` and any warning separately.

```ts
type DesktopReceipt = {
    /** Whether the workbench saved during this operation. */
    saved: boolean;
    /** Whether the document still contains unsaved edits. */
    dirty: boolean;
    warning?: string;
    /** Optional VL# reference for Client.change(). Its absence never implies failure. */
    change?: string;
    /** The edit succeeded but the branch can no longer be used. Do not retry. */
    detached?: true;
} & ({
    state: "applied";
    revision: string;
} | {
    state: "unchanged";
});
```

## DesktopSignals

Live workbench readings for one instance and frame. Check `available` before
reading `components`. A display's `ports` are its current wires and `display` holds
accepted input bits in port order.

```ts
type DesktopSignals = {
    snapshot: string;
} & ({
    available: false;
} | {
    available: true;
    root: string;
    circuit: string;
    instance: string[];
    startedAt: number;
    at: number;
    commandSequence: number;
    clock: Omit<ClockState, "failure" | "actualFrequency"> & {
        failed: boolean;
    };
    components: ComponentState[];
    total: number;
    offset: number;
    next: number | null;
});
```

## DisplayDefinition

Stored display configuration. `size` is the pixel canvas, while `screen` describes
placement in circuit units.

```ts
type DisplayDefinition = Json & {
    /**
     * Display input names and widths in native port order. Preserve these when editing
     * an existing screen.
     */
    inputs: {
        name: string;
        width: number;
    }[];
    size: [number, number];
    layers: Layer[];
    /** Switch to "live" for immediate refresh or accept a frame on any change of a named input. */
    update: "live" | {
        onChange: string;
    };
    /** Stable identifier used to attach mouse regions to this display. */
    screenId?: string;
    screen?: ScreenPlacement;
    /** Present only for pixel or character memory screens. */
    vram?: Vram;
};
```

## DisplayOptions

Display creation settings. The default display is 320 by 180 pixels with a four-bit
`Q` input and live refresh.

```ts
type DisplayOptions = {
    /**
     * Input name to bit width. The resulting ports are available through
     * `Display.signals`.
     */
    inputs?: Record<string, number>;
    /** Logical canvas dimensions `[width, height]` in pixels. */
    size?: [number, number];
    /** Layer definitions with unique IDs for later `Display.updateLayer()` calls. */
    layers?: Layer[];
    /** Image assets keyed by the names used in layer definitions. */
    assets?: Record<string, string>;
    /**
     * Refresh policy. Defaults to `live`. With triggered refresh, check
     * `Simulation.received()` to see which data was accepted.
     */
    update?: DisplayDefinition["update"];
    /** Optional circuit placement, independent of pixel size. */
    screen?: ScreenPlacement;
};
```

## Engine

Actual simulation engine reported by a run.

```ts
type Engine = "rust" | "compatibility";
```

## Link

A connected port and its `[localBit, remoteBit]` pairs. Inspect these mappings for
reordered or split buses.

```ts
type Link = {
    port: Port;
    bits: readonly (readonly [localBit: number, remoteBit: number])[];
};
```

## MeasureOptions

Set `actions` to retain readings around each tick and input batch in
`TimingRecord.actions()`.

```ts
type MeasureOptions = RunOptions & {
    actions?: boolean;
};
```

## PendingEdit

A submitted proposal awaiting the workbench user's decision. Check the page again
after review.

```ts
type PendingEdit = {
    id: string;
    state: "pending";
    circuit: string;
};
```

## PinSettings

Pin width (1–32, default 1), facing and label side. Directions are east, west,
north or south.

```ts
type PinSettings = {
    width?: number;
    facing?: string;
    labelloc?: string;
};
```

## PlaceOptions

Select a library by descriptor such as `#Gates` and set initial attributes. Omit
the library for a local definition.

```ts
type PlaceOptions = {
    library?: string;
    attributes?: Attributes;
};
```

## Plan

Portable sequence data. Use `Sequence.fromSteps()` to build a plan from ordered
batches.

```ts
type Plan = {
    ticks: number;
    inputs?: Values;
    events?: InputEvent[];
    watches: Watch[];
};
```

## Position

Integer circuit coordinates `[x, y]` or `{ x, y }`. The origin for a part is its
placement point.

```ts
type Position = Readonly<Point> | readonly [x: number, y: number];
```

## Preservation

Select original ports captured before the edit. `reroute` allows changes to a
private branch path. `rewire` also permits a new, unique driver for a receiving
port.

```ts
type Preservation = {
    rewire?: Selection;
    reroute?: Selection;
};
```

## Probe

Observed port address with the ordered placement IDs from the simulation root.

```ts
type Probe = Readonly<{
    path: readonly string[];
    component: string;
    port: number;
}>;
```

## Proposal

Changes and optional checks for review in the visible circuit. Use
`DesktopPage.preview()` to try a proposal privately before submission.

```ts
type Proposal = Checks & {
    removeWires?: readonly string[];
    wires?: readonly (readonly (readonly [number, number])[])[];
    attributes?: ReadonlyMap<Component, Record<string, string>> | readonly {
        component: string;
        values: Record<string, string>;
    }[];
};
```

## Reference

Check for `kind === "change"` before using canvas selection fields.

```ts
type Reference = CanvasReference | ChangeReference;
```

## ReferenceModel

Compute expectations from stimulus alone. Yield one mapping per step starting at
zero, including empty mappings for unchecked steps.

```ts
type ReferenceModel = (steps: IterableIterator<Step>) => Iterable<Expectations<number>>;
```

## ReplayOptions

Bound replay cost separately for built-in ticks and input batches (default 4096
batches).

```ts
type ReplayOptions = {
    limit: number;
    maxBatches?: number;
};
```

## RouteOptions

Optional port-routing constraints. Choose at most one of `tap`, `tapX` and `tapY`.
Supply explicit bends with `via` or constrain rows and columns with `x` and `y`.

```ts
type RouteOptions = {
    /** Exact branch point on an existing wire. */
    tap?: Position;
    /** Ordered intermediate bend points, excluding the two endpoints. */
    via?: readonly Position[];
    /** Column to route through. */
    x?: number;
    /** Row to route through. */
    y?: number;
    /** Branch from an existing horizontal wire at this column. */
    tapX?: number;
    /** Branch from an existing vertical wire at this row. */
    tapY?: number;
    /** Initial segment direction when specifying both `x` and `y`. */
    first?: "horizontal" | "vertical";
};
```

## RunOptions

Select a specific engine or allow automatic selection (default).

```ts
type RunOptions = {
    engine?: Engine | "auto";
};
```

## SaveOptions

Case files use exclusive creation unless `overwrite` is true.

```ts
type SaveOptions = {
    overwrite?: boolean;
};
```

## ScreenPlacement

Circuit units. x and y offset the top left from pin 0. extent sets the long edge.

```ts
type ScreenPlacement = {
    x: number;
    y: number;
    extent: number;
};
```

## Search

Exact component filters on the current sheet. Every supplied filter must match.

```ts
type Search = {
    /** Placement point, distinct from the bounding box. */
    at?: Position;
    /** Button key from its definition. */
    key?: string;
    label?: string;
    attributes?: Attributes;
};
```

## SimulationOptions

Bindings for an isolated run. Supplying a map replaces that side's defaults. Use
`{}` to disable auto-binding.

```ts
type SimulationOptions = RunOptions & {
    /**
     * Input aliases for root input pins, buttons or mouse outputs. Select nested devices through
     * `Component.inside`. Defaults to labeled input pins and buttons by key or label.
     */
    drives?: Bindings;
    /**
     * Read aliases for pins, buttons or specific ports chosen from the root instance
     * tree. Defaults to labeled output pins. Display ports show current wires. Use
     * `Simulation.vram()` for stored screen words or `Simulation.received()` for
     * accepted panel inputs.
     */
    observe?: Bindings;
    /**
     * Unsigned values for bound root input pins, applied together before the first
     * propagation. Use `Simulation.set()` for buttons.
     */
    initial?: Values;
};
```

## StepPlan

Step-based stimulus with at least one target in `observe` or `expected`.

```ts
type StepPlan = {
    /** Initial values for every input pin, keyed by label. */
    inputs: Values;
    /**
     * Steps after step zero. On clocked circuits each begins with one built-in tick,
     * followed by the listed batches.
     */
    steps: Iterable<Batches>;
    observe?: Iterable<WatchTarget>;
    /**
     * End-of-step values grouped by target and step number. Use a Map for non-string
     * targets.
     */
    expected?: Expectations<TickValues>;
    /** Optional batches after initial propagation and before sample zero. */
    atZero?: Batches;
};
```

## SymbolOptions

Geometry of a shared subcircuit symbol as seen by parent circuits.

```ts
type SymbolOptions = {
    /**
     * Map each pin label to a symbol position or supply pairs of pin objects and
     * positions.
     */
    ports: Readonly<Record<string, Position>> | Iterable<Placement>;
    /** Native shape attributes. Use `tag: "text"` for text labels. */
    shapes: readonly Shape[];
    /**
     * Symbol attachment point in the same coordinate space as its ports, default `[0,
     * 0]`.
     */
    anchor?: Position;
};
```

## Target

An object on one circuit definition or one particular instance.

```ts
type Target = Port | Wire | Component;
```

## Targets

One or more objects on the same circuit for a picture or desktop location.

```ts
type Targets = Target | readonly Target[];
```

## Values

Unsigned input or expected values by alias or pin label. Each value must fit the
corresponding width.

```ts
type Values = Readonly<Record<string, number>>;
```

## Vector

One complete input combination and at least one expected output, keyed by pin
label.

```ts
type Vector = {
    inputs: Values;
    expected: Values;
};
```

## Vram

Screen format in addressable cells. Each word is one pixel or character.

```ts
type Vram = {
    width: number;
    height: number;
} & ({
    kind: "pixel";
    bits: 1 | 4 | 8 | 16;
} | {
    kind: "text";
    bits: 8 | 16;
});
```

## Watch

A recorded target with optional checks at the end of numbered steps.

```ts
type Watch = WatchAddress & {
    expected?: {
        tick: number;
        value: number;
    }[];
};
```

## WatchAddress

Observe an output pin by label, its unique driver by output label, or a specific
component ID and port index.

```ts
type WatchAddress = {
    pin: string;
} | {
    driver: string;
} | {
    component: string;
    port: number;
};
```

## WatchTarget

A string names an output pin. Tuples `[componentId, index]` and `["driver",
pinLabel]` select a port and an output's driver respectively.

```ts
type WatchTarget = string | WatchAddress | readonly [component: string, port: number] | readonly ["driver", string];
```

## WindowInfo

Current document and view in an authorized workbench window. The path can be null
for unsaved work.

```ts
type WindowInfo = Source & View & {
    name: string;
    path: string | null;
    dirty: boolean;
};
```

## 签名中用到的辅助类型

按声明所在模块区分同名类型。这些名称不从当前入口导出。

### generated/Circuit.Circuit

```ts
type Circuit = {
    name: string;
    displayCarrier?: boolean;
    components: Array<Component>;
    wires: Array<Wire>;
};
```

### generated/ClockState.ClockState

The clock and propagation as of one frame.

```ts
type ClockState = {
    ticks: number;
    running: boolean;
    automatic: boolean;
    pending: boolean;
    frequency: number;
    actualFrequency: number;
    oscillating: boolean;
    /**
     * Set when the clock stopped on a runtime failure; reset clears it.
     */
    failure?: SimError;
};
```

### generated/Code.Code

The names equal the host's error codes, so a code passes through unchanged.

```ts
type Code = "PERIPHERAL_INTERFACE" | "PERIPHERAL_CHANGED" | "PERIPHERAL_NOT_READY" | "INPUT_NOT_OPERABLE" | "INPUT_OUTSIDE" | "INPUT_FORMAT" | "OSCILLATING" | "FREQUENCY_RANGE" | "NOT_RAM" | "RAM_NEEDS_RUN" | "MEMORY_ADDRESS" | "MEMORY_WIDTH" | "MEMORY_WORD_CHANGED" | "ROM_ISOLATE" | "TRACE_PORT" | "TRACE_LIMIT" | "TRACE_CHANGED" | "INSTANCE_NOT_READY" | "PATH_TOO_DEEP" | "NOT_SUBCIRCUIT" | "DUPLICATE_ID" | "COMPONENT_AMBIGUOUS" | "COMPONENT_MISSING" | "PARENT_INPUT" | "UNKNOWN_CIRCUIT" | "SESSION_ENDED" | "START_TIMEOUT" | "START_FAILED" | "RUNTIME_UNAVAILABLE" | "UNRESPONSIVE" | "CLOCK_FAILURE" | "INTERNAL";
```

### generated/Component.Component

```ts
type Component = {
    id: string;
    name: string;
    library: string | null;
    location: Point;
    attributes: {
        [key in string]: string;
    };
};
```

### generated/ComponentState.ComponentState

A component in Logisim's long form, as a kept observation stores it.

```ts
type ComponentState = {
    id: string;
    control?: Control;
    /**
     * The value an input pin drives, as set by the user.
     */
    input?: Signal;
    display?: Array<string | null>;
    vram?: string;
    ports: Array<PortState>;
};
```

### generated/Control.Control

How the user can operate a component in this run.

```ts
type Control = "input" | "parent-input" | "pulse" | "clock";
```

### generated/DocumentView.DocumentView

```ts
type DocumentView = {
    id: string;
    name: string;
    path: string | null;
    revision: string;
    /**
     * The component palette this document produces; see `Document::palette_identity`.
     */
    paletteIdentity: string;
    dirty: boolean;
    canUndo: boolean;
    canRedo: boolean;
    main: string;
    circuits: Array<Circuit>;
    libraries: Array<Library>;
};
```

### generated/InputEvent.InputEvent

One propagation. Events sharing a tick run in list order. Use a
nonempty values map to set several inputs together before settling.

```ts
type InputEvent = {
    tick: number;
    input: string;
    value: number;
} | {
    tick: number;
    values: {
        [key in string]: number;
    };
};
```

### generated/Library.Library

```ts
type Library = {
    id: string;
    descriptor: string;
};
```

### generated/LiveComponent.LiveComponent

A component as frames carry it. Values are Logisim's binary text without
spaces, most significant bit first: `0`, `1`, `x` unknown, `E` error, and
`-` for a port without width.

```ts
type LiveComponent = {
    control?: Control;
    /**
     * The value an input pin drives, as set by the user.
     */
    input?: string;
    /**
     * One value per port, in port order.
     */
    ports: Array<string>;
    display?: Array<string | null>;
    vram?: string;
};
```

### generated/Point.Point

```ts
type Point = {
    x: number;
    y: number;
};
```

### generated/PortState.PortState

```ts
type PortState = {
    index: number;
    width: number;
    bits: string;
    value?: number;
};
```

### generated/Signal.Signal

A value as Logisim displays it: binary digits grouped by four, `x` for
unknown bits. `value` is present when every bit is defined.

```ts
type Signal = {
    width: number;
    bits: string;
    value?: number;
};
```

### generated/SimError.SimError

A simulation failure: a stable code, the text to show, and diagnostics
that never reach the user interface.

```ts
type SimError = {
    code: Code;
    message: string;
};
```

### generated/Wire.Wire

```ts
type Wire = {
    id: string;
    from: Point;
    to: Point;
};
```

### node.Branch

```ts
type Branch = Snapshot & {
    document: string;
    desktop: View & {
        autoSave: boolean;
    };
};
```

### node.ChangeVersion

```ts
type ChangeVersion = {
    revision: string;
    /** Absent for summaries, null if this definition did not exist. */
    xml?: string | null;
};
```

### node.Source

```ts
type Source = {
    window: string;
    document: string;
    revision: string;
};
```

### node.View

```ts
type View = {
    circuit: string;
    instance: string[];
    selection: string[];
};
```

### node/capture.Row

```ts
type Row = [
    runIndex: number,
    ticks: number,
    batch: number,
    signals: Record<string, string>,
    responders?: string[]
];
```

### node/desktop.Checks

```ts
type Checks = {
    vectors?: Vectors;
    sequence?: Plan | Sequence;
};
```

### node/desktop.Endpoint

```ts
type Endpoint = Port | readonly [component: string, port: number];
```

### node/desktop.PageOptions

```ts
type PageOptions = {
    offset?: number;
    limit?: number;
};
```

### node/desktop.VectorRows

```ts
type VectorRows = readonly {
    inputs: Values;
    expected?: Values;
}[];
```

### node/desktop.Vectors

```ts
type Vectors = VectorRows | {
    toList(): VectorRows;
};
```

### node/documents.Snapshot

```ts
type Snapshot = Pick<DocumentView, "id" | "main" | "revision" | "circuits" | "path" | "dirty"> & Partial<Pick<DocumentView, "libraries">> & {
    document?: string;
    dependencies?: string | null;
};
```

### node/drawing.Emphasis

```ts
type Emphasis = {
    highlight?: Targets;
    mark?: Targets;
};
```

### node/drawing.Focus

```ts
type Focus = {
    root: string;
    instance: readonly string[];
    items: Item[];
};
```

### node/drawing.Item

```ts
type Item = {
    kind: "port" | "component" | "wire";
    id: string;
    port?: number;
    mark?: boolean;
};
```

### node/evidence.Assignment

```ts
type Assignment = readonly [tick: number, inputs: Values];
```

### node/evidence.Origin

```ts
interface Origin {
    document: string;
    revision: string;
    dependencies: string;
    circuit: string;
    engine: Engine;
    run: string;
    drives: Readonly<Record<string, string | readonly string[]>>;
    observe: Readonly<Record<string, Probe>>;
    initial: Values;
    responders: readonly string[];
    epoch: number;
}
```

### node/fragment.Bindings

```ts
type Bindings = Readonly<Record<string, Port>>;
```

### node/fragment.Extraction

Pin routes for a new definition and an optional placement to replace the selected
area.

```ts
type Extraction = {
    inputs?: PinRoutes;
    outputs?: PinRoutes;
    replaceAt?: Position;
};
```

### node/fragment.PinRoutes

Map each new pin label to a selected port followed by optional bends and the final
pin location.

```ts
type PinRoutes = Record<string, readonly [Port, Position, ...Position[]]>;
```

### node/peripherals.Axis

Axis calibration `[minimum, maximum, bitWidth]`.

```ts
type Axis = readonly [minimum: number, maximum: number, bitWidth: number];
```

### node/peripherals.Json

```ts
type Json = Record<string, unknown>;
```

### node/peripherals.Layer

```ts
type Layer = Json & {
    id: string;
    kind: string;
    children?: Layer[];
};
```

### node/peripherals.MouseOptions

Mouse axis calibration, optional pad configuration and label.

```ts
type MouseOptions = {
    x?: Axis;
    y?: Axis;
    pad?: Json | null;
    label?: string | null;
};
```

### node/peripherals.ScreenOptions

Cell dimensions, word width and optional placement in circuit units.

```ts
type ScreenOptions<Bits extends number> = {
    width?: number;
    height?: number;
    bits?: Bits;
    screen?: ScreenPlacement;
};
```

### node/preserve.Address

```ts
type Address = readonly [component: string, port: number];
```

### node/preserve.DriverChange

```ts
type DriverChange = {
    receiver: Address;
    before: Terminal[][];
    after: Terminal[][];
};
```

### node/preserve.Part

```ts
type Part = {
    id: string;
    location: Point;
    library: string | null;
    kind: string;
    attributes: Readonly<Record<string, string>>;
};
```

### node/preserve.Segment

```ts
type Segment = readonly [Point, Point];
```

### node/preserve.Selection

```ts
type Selection = Port | readonly Port[];
```

### node/preserve.Terminal

```ts
type Terminal = readonly [component: string, port: number, bit: number];
```

### node/render.RenderOptions

```ts
type RenderOptions = {
    circuit?: string | Circuit;
    scale?: number;
};
```

### node/render.Rendered

File dimensions in pixels and the exact circuit revision used to draw it.

```ts
type Rendered = {
    circuit: string;
    revision: string;
    format: "png" | "svg";
    width: number;
    height: number;
    notes: string[];
};
```

### node/render.RenderedFrame

```ts
type RenderedFrame = Rendered & {
    run: string;
    engine: "rust";
    ticks: number;
    instance: readonly string[];
};
```

### node/sequence.Expectations

```ts
type Expectations<T> = Readonly<Partial<Record<string, T>>> | ReadonlyMap<WatchTarget, T>;
```

### node/sequence.TickValues

```ts
type TickValues = Readonly<Record<number, number>>;
```

### node/simulation.Bindings

Map each local alias to a component or port chosen from the simulated root and its
instances.

```ts
type Bindings = Readonly<Record<string, Component | Port>>;
```

### node/simulation.Conditions

Predicates keyed by event name, evaluated on the final transition before watchers.

```ts
type Conditions = Readonly<Record<string, (event: Transition) => unknown>>;
```

### node/simulation.EventWait

Choose an action budget, optional external stimuli and at least one named stopping
test.

```ts
type EventWait = Wait & {
    /**
     * Each assignment is one simultaneous input batch. Each `null` advances one
     * built-in clock tick. Omit to advance on every action.
     */
    steps?: Iterable<Assignments | null>;
    /**
     * Named tests run on each transition after any responses. Truthy results populate
     * `Transition.matches`.
     */
    conditions: Conditions;
};
```

### node/simulation.Observer

Read the transition after merged responses. Async observers finish before the next
action.

```ts
type Observer = (event: Transition) => unknown;
```

### node/simulation.Responder

Compute the next assignments from `before` and `after`. Every responder sees
`settled` as null and may return only its reserved inputs.

```ts
type Responder = (event: Transition<null>) => Assignments | Promise<Assignments>;
```

### node/simulation.Wait

Maximum additional clock ticks, or actions for `nextEvent()`.

```ts
type Wait = {
    limit: number;
};
```

### node/symbols.Placement

```ts
type Placement = readonly [string | Component | Port, Position];
```

### node/symbols.Shape

```ts
type Shape = {
    tag: string;
    text?: string;
    [key: string]: string | number | undefined;
};
```
