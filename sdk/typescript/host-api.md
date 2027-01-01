# TypeScript · Workbench Host API

从 `@vibe-logisim/sdk` 导入。适合自有宿主与浏览器传输。用 [createClient](#createclient) 读取自己管理的工作区。操作独立文件或连接用户窗口见 [Node API](api.md)。

**对象**

[AssignmentReceipt](#assignmentreceipt) · [ConnectionBundle](#connectionbundle) · [ConnectionComponent](#connectioncomponent) · [ConnectionEnd](#connectionend) · [ConnectionFocus](#connectionfocus) · [ConnectionNet](#connectionnet) · [ConnectionPeer](#connectionpeer) · [ConnectionWire](#connectionwire) · [FolderEntry](#folderentry) · [HostError](#hosterror) · [LiveFrame](#liveframe) · [ProjectFolder](#projectfolder) · [Readings](#readings) · [RenderedCircuit](#renderedcircuit) · [SignalBit](#signalbit) · [SignalOrigin](#signalorigin) · [SignalTarget](#signaltarget) · [TraceResult](#traceresult) · [Transport](#transport) · [VectorResult](#vectorresult) · [WorkspaceStatus](#workspacestatus)

**函数与常量**

[DEFAULT_CLOCK_FREQUENCY](#default_clock_frequency) · [DISPLAY_DEFINITION_ATTRIBUTE](#display_definition_attribute) · [LEGACY_DISPLAY_DEFINITION_ATTRIBUTE](#legacy_display_definition_attribute) · [MAX_DISPLAY_DEFINITION_BYTES](#max_display_definition_bytes) · [MAX_DISPLAY_IMAGE_BYTES](#max_display_image_bytes) · [MIN_CLOCK_FREQUENCY](#min_clock_frequency) · [applyDocumentChange](#applydocumentchange) · [componentState](#componentstate) · [connectedPorts](#connectedports) · [connectionIndex](#connectionindex) · [createClient](#createclient) · [httpTransport](#httptransport) · [mergeFocus](#mergefocus) · [mergeReadings](#mergereadings) · [signalOf](#signalof) · [signalTrace](#signaltrace) · [traced](#traced)

**类型**

[AgentRequest](#agentrequest) · [AppRequest](#apprequest) · [Assertion](#assertion) · [AutoSaveMode](#autosavemode) · [BuiltinLibrary](#builtinlibrary) · [ButtonEvent](#buttonevent) · [ButtonValue](#buttonvalue) · [CaseResult](#caseresult) · [CheckEngine](#checkengine) · [Circuit](#circuit) · [ClockState](#clockstate) · [Code](#code) · [Command](#command) · [ComparedOutput](#comparedoutput) · [Component](#component) · [ComponentState](#componentstate) · [ConnectionIndex](#connectionindex) · [ConnectionPoint](#connectionpoint) · [Control](#control) · [DocumentChange](#documentchange) · [DocumentRequest](#documentrequest) · [DocumentResult](#documentresult) · [DocumentSummary](#documentsummary) · [DocumentView](#documentview) · [Edit](#edit) · [EditResult](#editresult) · [EndReason](#endreason) · [EndedInfo](#endedinfo) · [ErrorCode](#errorcode) · [FallbackTarget](#fallbacktarget) · [FolderDiscard](#folderdiscard) · [FolderRequest](#folderrequest) · [Frame](#frame) · [FrameEvent](#frameevent) · [HistoryEntry](#historyentry) · [HistoryList](#historylist) · [HistoryReview](#historyreview) · [HistoryTarget](#historytarget) · [HostErrorShape](#hosterrorshape) · [ImportAction](#importaction) · [ImportChoice](#importchoice) · [InputEvent](#inputevent) · [InstancePort](#instanceport) · [InterfaceImpact](#interfaceimpact) · [InterfacePreview](#interfacepreview) · [InterfaceRead](#interfaceread) · [JsonValue](#jsonvalue) · [Library](#library) · [Listener](#listener) · [LiveComponent](#livecomponent) · [LiveEngine](#liveengine) · [LogicArea](#logicarea) · [LogicCheck](#logiccheck) · [LogicComparison](#logiccomparison) · [LogicDraft](#logicdraft) · [LogicFunction](#logicfunction) · [LogicOutput](#logicoutput) · [LogicPreview](#logicpreview) · [LogicRead](#logicread) · [LogicSamples](#logicsamples) · [MemoryPage](#memorypage) · [MemoryStorage](#memorystorage) · [MirrorFrame](#mirrorframe) · [MovePreview](#movepreview) · [ObservationRecord](#observationrecord) · [ObservationSummary](#observationsummary) · [ObservedSignal](#observedsignal) · [PaintEvent](#paintevent) · [ParentCheck](#parentcheck) · [Peripheral](#peripheral) · [PeripheralPin](#peripheralpin) · [PeripheralPort](#peripheralport) · [Point](#point) · [PortState](#portstate) · [Reading](#reading) · [RecentProject](#recentproject) · [ReferenceRead](#referenceread) · [Reply](#reply) · [Request](#request) · [ResolvedWatch](#resolvedwatch) · [RunInfo](#runinfo) · [RuntimeKind](#runtimekind) · [ScreenPlacement](#screenplacement) · [Segment](#segment) · [Selection](#selection) · [Sequence](#sequence) · [Signal](#signal) · [SimError](#simerror) · [SimulationEvent](#simulationevent) · [SimulationRequest](#simulationrequest) · [SourceStatus](#sourcestatus) · [SymbolDraft](#symboldraft) · [SymbolKey](#symbolkey) · [SymbolPort](#symbolport) · [SymbolShape](#symbolshape) · [SymbolUse](#symboluse) · [TestVector](#testvector) · [Timing](#timing) · [TraceDelta](#tracedelta) · [TraceKey](#tracekey) · [TraceProgramInput](#traceprograminput) · [TraceSample](#tracesample) · [TraceSignal](#tracesignal) · [TraceWatch](#tracewatch) · [Values](#values) · [Vector](#vector) · [Wire](#wire) · [WorkbenchClient](#workbenchclient) · [WorkbenchEvent](#workbenchevent)

## AssignmentReceipt

Identity of a live command. Pass `commandSequence` to `readFrame()` to wait for its
effects.

`interface AssignmentReceipt`

### AssignmentReceipt.commandSequence

`commandSequence: number`

### AssignmentReceipt.runId

`runId: string`

### AssignmentReceipt.startedAt

`startedAt: number`

## ConnectionBundle

A group of wire segments carrying the same ordered bit nets. Check `valid` before
using the mapping.

`interface ConnectionBundle`

### ConnectionBundle.bitNets

`bitNets: SignalBit[]`

### ConnectionBundle.bundleId

`bundleId: string`

### ConnectionBundle.valid

`valid: boolean`

### ConnectionBundle.width

`width: number | null`

### ConnectionBundle.wireIds

`wireIds: string[]`

## ConnectionComponent

One whole component or the subset of its terminals reached through a connection
query.

`interface ConnectionComponent`

### ConnectionComponent.bounds

```ts
bounds: Point & {
    width: number;
    height: number;
};
```

### ConnectionComponent.componentId

`componentId: string`

### ConnectionComponent.displayName

`displayName?: string`

### ConnectionComponent.ends

`ends: ConnectionEnd[]`

### ConnectionComponent.factoryName

`factoryName: string`

### ConnectionComponent.groupId

Presentation only: native pins displayed as a single component.

`groupId?: string`

### ConnectionComponent.location

`location: Point`

### ConnectionComponent.partial

Read as the peer of another object: only its ends on the nets read.

`partial?: boolean`

### ConnectionComponent.selector

```ts
selector?: {
    label?: string | null;
};
```

## ConnectionEnd

One native component terminal. On partial components inspect the net contacts to
recover bit mappings.

`interface ConnectionEnd`

### ConnectionEnd.direction

`direction: string`

### ConnectionEnd.index

`index: number`

### ConnectionEnd.location

`location: Point`

### ConnectionEnd.netBits

Absent on a partial component's ends: the nets' contacts hold them.

`netBits?: SignalBit[]`

### ConnectionEnd.runtimeTooltip

`runtimeTooltip?: string | null`

### ConnectionEnd.semanticRole

`semanticRole?: string | null`

### ConnectionEnd.width

`width: number | null`

## ConnectionFocus

The bit nets read so far, with every component end on them (the
components read whole with all their ends) and the wire bundles and wires
they pass through.

`interface ConnectionFocus`

### ConnectionFocus.bitNets

`bitNets: ConnectionNet[]`

### ConnectionFocus.components

`components: ConnectionComponent[]`

### ConnectionFocus.wireBundles

`wireBundles: ConnectionBundle[]`

### ConnectionFocus.wires

`wires: ConnectionWire[]`

## ConnectionNet

Contacts on one electrical bit net, including paths across tunnels and splitters.

`interface ConnectionNet`

### ConnectionNet.contacts

```ts
contacts: {
    componentId: string;
    endIndex: number;
    bit: number;
}[];
```

### ConnectionNet.netId

`netId: string`

## ConnectionPeer

One connected terminal with bit mappings from the selected signal to this peer.

`interface ConnectionPeer`

### ConnectionPeer.component

`component: ConnectionComponent`

### ConnectionPeer.end

`end: ConnectionEnd`

### ConnectionPeer.pairs

```ts
pairs: {
    from: number;
    to: number;
}[];
```

## ConnectionWire

A drawn wire segment and its bundle ID when known.

`interface ConnectionWire`

### ConnectionWire.bundleId

`bundleId: string | null`

### ConnectionWire.from

`from: Point`

### ConnectionWire.to

`to: Point`

### ConnectionWire.wireId

`wireId: string`

## FolderEntry

A file or directory in a host folder listing.

`interface FolderEntry`

### FolderEntry.directory

`directory: boolean`

### FolderEntry.name

`name: string`

### FolderEntry.path

`path: string`

### FolderEntry.size

`size: number`

## HostError

A failed host request. `message` and `String(error)` are the user-facing text.

`class HostError extends Error`

### HostError.constructor

`constructor(shape: HostErrorShape)`

### HostError.code

Machine-readable cause of the host rejection.

`readonly code: ErrorCode`

### HostError.context

`readonly context?: JsonValue`

### HostError.from

Normalize a transport rejection while preserving structured host error details.

`static from(reason: unknown): HostError`

### HostError.hint

`readonly hint?: string`

### HostError.retryable

Whether retry may be appropriate. Verify the latest document before repeating an
edit.

`readonly retryable: boolean`

### HostError.toString

Return the host's user-facing message.

`toString(): string`

## LiveFrame

Merged state for one live instance. Use `runId`, `commandSequence` and
`clock.ticks` to identify the observation.

`interface LiveFrame extends Readings`

继承 [Readings](#readings) 的成员。

### LiveFrame.circuit

`circuit: string`

### LiveFrame.clock

`clock: ClockState`

### LiveFrame.commandSequence

`commandSequence: number`

### LiveFrame.instancePath

`instancePath: string[]`

### LiveFrame.rootCircuit

`rootCircuit?: string`

### LiveFrame.runId

`runId: string`

## ProjectFolder

Currently open host folder and any history or recent-project warnings.

`interface ProjectFolder`

### ProjectFolder.historyWarning

`historyWarning?: string`

### ProjectFolder.id

`id: string`

### ProjectFolder.name

`name: string`

### ProjectFolder.path

`path: string`

### ProjectFolder.recentWarning

`recentWarning?: string`

## Readings

Fully merged readings for a single displayed instance. Paint and the
secondary display follow their own transport-specific patch rules.

`interface Readings`

### Readings.components

`components: FrameEvent["components"]`

### Readings.page

`page: MemoryPage | null`

### Readings.trace

`trace: TraceDelta | null`

## RenderedCircuit

Circuit image and the viewport needed to relate it to circuit coordinates.

`interface RenderedCircuit`

### RenderedCircuit.image

`image: string`

### RenderedCircuit.viewport

```ts
viewport: {
    x: number;
    y: number;
    width: number;
    height: number;
    scale: number;
};
```

## SignalBit

A bit index and its electrical net ID, or null when unresolved.

`interface SignalBit`

### SignalBit.bit

`bit: number`

### SignalBit.netId

`netId: string | null`

## SignalOrigin

Component and terminal from which a signal query starts.

`interface SignalOrigin`

### SignalOrigin.componentId

`componentId: string`

### SignalOrigin.endIndex

`endIndex: number`

## SignalTarget

A labeled selection of bits with an optional originating terminal.

`interface SignalTarget`

### SignalTarget.bits

`bits: SignalBit[]`

### SignalTarget.label

`label: string`

### SignalTarget.origin

`origin: SignalOrigin | null`

## TraceResult

Isolated host trace. Compare `completed` and `requestedTicks` before consuming
samples.

`interface TraceResult extends Experiment`

### TraceResult.circuit

`circuit: string`

### TraceResult.completed

`completed: boolean`

### TraceResult.documentId

`documentId: string`

### TraceResult.engine

`engine?: "rust" | "compatibility"`

### TraceResult.fallbackReason

`fallbackReason?: string`

### TraceResult.isolated

`isolated: true`

### TraceResult.requestedTicks

`requestedTicks: number`

### TraceResult.revision

`revision: string`

### TraceResult.runtime

```ts
runtime: {
    runtimeVersion: string;
};
```

### TraceResult.samples

```ts
samples: {
    tick: number;
    oscillating: boolean;
    signals: Record<string, {
        bits: string;
        value: number | null;
    }>;
}[];
```

## Transport

Host adapter for typed requests and a live event stream. Supply one to
`createClient()`.

`interface Transport`

### Transport.request

Send one request and return the host payload. `createClient()` maps it to the
corresponding `Reply` type.

`request(request: Request): Promise<unknown>`

### Transport.subscribe

Start a stream, returning the function that releases it. First event is resync.

`subscribe(listener: Listener): () => void`

## VectorResult

Isolated host vector results. Rows lacking expectations count as `unchecked`.

`interface VectorResult extends Experiment`

### VectorResult.circuit

`circuit: string`

### VectorResult.documentId

`documentId: string`

### VectorResult.engine

`engine?: "rust" | "compatibility"`

### VectorResult.failed

`failed: number`

### VectorResult.fallbackReason

`fallbackReason?: string`

### VectorResult.isolated

`isolated: true`

### VectorResult.passed

`passed: number`

### VectorResult.revision

`revision: string`

### VectorResult.rows

```ts
rows: {
    index: number;
    inputs: Values;
    expected: Values;
    outputs: Record<string, {
        bits: string;
        value: number | null;
    }>;
    oscillating: boolean;
    status: "passed" | "failed" | "unchecked";
}[];
```

### VectorResult.runtime

```ts
runtime: {
    runtimeVersion: string;
};
```

### VectorResult.unchecked

`unchecked: number`

## WorkspaceStatus

Host workspace snapshot. The document entries may be summaries when the request
uses `summary: true`.

`interface WorkspaceStatus<D = DocumentView>`

### WorkspaceStatus.active

`active: string | null`

### WorkspaceStatus.autoSaveMode

`autoSaveMode: AutoSaveMode`

### WorkspaceStatus.documents

`documents: D[]`

### WorkspaceStatus.folder

`folder: ProjectFolder | null`

### WorkspaceStatus.recoveryError

`recoveryError: string | null`

### WorkspaceStatus.runtime

```ts
runtime: {
    available: boolean;
    builtinEditor: boolean;
    path?: string;
    message?: string;
    legacyAvailable?: boolean;
    compatibilityPack?: "installed" | "missing" | "incomplete";
};
```

## DEFAULT_CLOCK_FREQUENCY

```ts
DEFAULT_CLOCK_FREQUENCY = 2
```

## DISPLAY_DEFINITION_ATTRIBUTE

```ts
DISPLAY_DEFINITION_ATTRIBUTE = "displayDefinition"
```

## LEGACY_DISPLAY_DEFINITION_ATTRIBUTE

```ts
LEGACY_DISPLAY_DEFINITION_ATTRIBUTE = "vibeDisplay"
```

## MAX_DISPLAY_DEFINITION_BYTES

```ts
MAX_DISPLAY_DEFINITION_BYTES = 2097152
```

## MAX_DISPLAY_IMAGE_BYTES

```ts
MAX_DISPLAY_IMAGE_BYTES = 16777216
```

## MIN_CLOCK_FREQUENCY

```ts
MIN_CLOCK_FREQUENCY = 0.25
```

## applyDocumentChange

The view at `change.revision`, made from `view`; null when `view` is not
the view at `change.base` (read the document again then). A view already
at the new revision takes the change's fields (dirty, notes) and keeps its
circuits.

```ts
function applyDocumentChange(view: DocumentView | undefined, change: DocumentChange): DocumentView | null;
```

## componentState

Expand a compact frame component into inspector readings. For displays, `ports`
show current wires and `display` records the inputs accepted at refresh.

```ts
function componentState(id: string, component: LiveComponent): ComponentState;
```

## connectedPorts

List the known terminals connected to these bits, excluding the optional origin.
Each pair gives a selected bit and the corresponding peer bit.

```ts
function connectedPorts(index: ConnectionIndex, bits: SignalBit[], origin?: SignalOrigin | null): ConnectionPeer[];
```

## connectionIndex

Native bit nets account for tunnels and splitter mappings; intersections do not.

```ts
function connectionIndex(focus: ConnectionFocus): {
    components: Map<string, ConnectionComponent>;
    wires: Map<string, ConnectionWire>;
    nets: Map<string, ConnectionNet>;
    bundles: Map<string, ConnectionBundle>;
};
```

## createClient

Connect an application to its Workbench Host using a supplied transport.
Use explicit document IDs and revisions from `status()` or `read()`. Refresh
after changes. For Node scripts import `Project` or `Client` from
`@vibe-logisim/sdk/node`.

```ts
function createClient(transport: Transport): {
    /**
     * Send a typed host request, normalizing rejections to `HostError`. The reply
     * shape depends on the operation and options.
     */
    request: <const R extends Request>(body: R) => Promise<Reply<R>>;
    /**
     * Listen to workspace events. Refresh the workspace on `resync`.
     * The returned function releases this subscription.
     */
    subscribe: (listener: import("./events.ts").Listener) => () => void;
    /**
     * Wait for a live frame at or beyond a command sequence (default zero).
     * Timeout is in milliseconds and defaults to 30000. Later commands may
     * already be reflected in the returned frame.
     */
    readFrame: (run: Pick<RunInfo, "runId">, through?: number, timeout?: number) => Promise<import("./signals.ts").LiveFrame>;
    /**
     * Read the latest cached live frame while subscribed, or null if none
     * is available. Use `readFrame()` to wait for a specific command.
     */
    latestFrame: () => import("./signals.ts").LiveFrame | null;
    /** Send one live command, then read a frame that includes it. Other
     * participants may already have issued subsequent commands. */
    drive(run: Pick<RunInfo, "runId">, command: Command, timeout?: number): Promise<import("./signals.ts").LiveFrame>;
    /** Stop the shared live run by ID. Inspect `stopped` in the receipt. */
    stop: ({ runId }: Pick<RunInfo, "runId">) => Promise<{
        stopped: boolean;
    }>;
    /**
     * Read the workspace including open document snapshots, active ID, folder and
     * runtime capabilities.
     */
    status: () => Promise<import("./replies.ts").WorkspaceStatus<DocumentView>>;
    /** Open a project folder in the host workspace. */
    openFolder: (path: string) => Promise<import("./replies.ts").ProjectFolder>;
    /**
     * Open a file as a workbench document. For isolated Node work, use
     * `Project.open()` from the Node entry point.
     */
    open: (path: string) => Promise<import("./replies.ts").DocumentResult>;
    /** Create an unsaved document in the workbench. */
    create: (name: string) => Promise<import("./replies.ts").DocumentResult>;
    /** Import circuit XML as a named document in the workbench. */
    importXml: (name: string, xml: string) => Promise<import("./replies.ts").DocumentResult>;
    /**
     * Read a complete document by ID. Refresh this way when a change cannot be
     * merged.
     */
    read: (id: string) => Promise<DocumentView>;
    /**
     * Retrieve the current circuit XML and revision for the specified document
     * snapshot.
     */
    source: (doc: Revision) => Promise<{
        revision: string;
        xml: string;
    }>;
    /** Check the file backing an open document for external changes. */
    sourceStatus: (id: string) => Promise<import("./index.ts").SourceStatus>;
    /**
     * Undo on this document revision. Apply the returned change before issuing
     * another edit.
     */
    undo: (doc: Revision) => Promise<import("./index.ts").EditResult>;
    /**
     * Redo on this document revision. Apply the returned change before issuing
     * another edit.
     */
    redo: (doc: Revision) => Promise<import("./index.ts").EditResult>;
    /**
     * Save this revision through the workbench and return the resulting document with
     * any warnings.
     */
    save: (doc: Revision, options?: Options<"save">) => Promise<import("./replies.ts").DocumentResult>;
    /**
     * Close the host document. Explicitly setting `discard` permits losing unsaved
     * changes.
     */
    close: (doc: Revision, discard?: boolean) => Promise<{
        closed: boolean;
    }>;
    /**
     * Bind circuit operations to this explicit document ID, revision and definition
     * name. Rebind after an edit.
     */
    circuit: (doc: Revision, name: string) => {
        /**
         * Apply one host edit to this revision. Merge the returned change with
         * `applyDocumentChange()` before the next edit.
         */
        edit: (edit: Edit) => Promise<import("./index.ts").EditResult>;
        /** Render a circuit image and viewport for this revision. */
        render: (options?: Options<"render">) => Promise<import("./replies.ts").RenderedCircuit>;
        /**
         * Resolve electrical connections into a `ConnectionFocus`. Use
         * `connectionIndex()` and `signalTrace()` to follow individual bits.
         */
        connections: (options: Options<"connections">) => Promise<{
            focus: import("./connectivity.ts").ConnectionFocus;
        }>;
        /**
         * Measure vectors in isolation. Inspect `unchecked` separately from failures.
         * To control the live workbench use `start()`.
         */
        simulate: (vectors: TestVector[], options?: Omit<Options<"simulate">, "vectors">) => Promise<import("./replies.ts").VectorResult>;
        /**
         * Request an isolated timing trace. Check `completed` before relying on all
         * requested samples.
         */
        trace: (options: Options<"trace">) => Promise<import("./replies.ts").TraceResult>;
        /** Check serialized cases against this document revision in isolation. */
        check: (input: string) => Promise<import("./replies.ts").CaseResult>;
        /**
         * Start a live workbench simulation and return its run identity. Use `drive()`
         * and `readFrame()` with this identity. Call `stop()` to end the run.
         */
        start: (options?: Options<"simulationStart">) => Promise<RunInfo>;
    };
};
```

## httpTransport

Local development host, either behind the browser's Vite proxy (empty
origin) or on an explicit address. Desktop builds inject IPC instead.

```ts
function httpTransport(origin: string): Transport;
```

## mergeFocus

Two reads of one revision together: a component read whole replaces its
partial copies, and partial copies add up their ends.

```ts
function mergeFocus(into: ConnectionFocus | null, add: Partial<ConnectionFocus> | undefined): ConnectionFocus;
```

## mergeReadings

Merge a delta with readings from the same run and instance. A full frame replaces
all fields, including absent traces and memory.

```ts
function mergeReadings(previous: Readings | null, event: FrameEvent): Readings;
```

## signalOf

A frame value in Logisim's long form: digits grouped by four, the number
when every bit is defined. `-` is a port without width.

```ts
function signalOf(bits: string): Signal;
```

## signalTrace

Group connected terminals by driver, load, tunnel, splitter and unknown direction.
`singleSource` requires one source covering every selected bit. Inspect its `pairs`
to verify bit order.

```ts
function signalTrace(index: ConnectionIndex, bits: SignalBit[], origin?: SignalOrigin | null): {
    peers: ConnectionPeer[];
    sources: ConnectionPeer[];
    uses: ConnectionPeer[];
    unknown: ConnectionPeer[];
    aliases: ConnectionPeer[];
    taps: ConnectionPeer[];
    singleSource: ConnectionPeer | null;
};
```

## traced

A waveform delta applied to the kept samples: a new id starts over, a full
delta replaces them, and a delta with dropped samples trims what fell out.

```ts
function traced(previous: TraceDelta | null, delta: TraceDelta): TraceDelta;
```

## AgentRequest

```ts
type AgentRequest = {
    "op": "agent";
    method: string;
    args: JsonValue;
};
```

## AppRequest

```ts
type AppRequest = {
    "op": "prepareOpen";
    active: boolean;
} | {
    "op": "setAutoSave";
    mode: AutoSaveMode;
} | {
    "op": "feedbackStatus";
} | {
    "op": "feedbackCheck";
    manual: boolean;
} | {
    "op": "feedbackPreference";
    enabled: boolean;
} | {
    "op": "feedbackDismiss";
    version: string;
} | {
    "op": "diagnostics";
} | {
    "op": "conversationExport";
    workspace_key: string;
    ids: Array<string>;
    path?: string;
    expected_revision?: string;
} | {
    "op": "diagnosticsExport";
    path: string;
    report: JsonValue;
    expected_revision?: string;
};
```

## Assertion

A timed expectation with observed bits or an `unreached` status.

```ts
type Assertion = Reading & ResolvedWatch & {
    tick: number;
    expected: number;
    status: "passed" | "failed" | "unreached";
};
```

## AutoSaveMode

```ts
type AutoSaveMode = "off" | "project" | "all";
```

## BuiltinLibrary

Optional native libraries that the application can enable explicitly.
External descriptors and filesystem paths are never accepted here.

```ts
type BuiltinLibrary = "Wiring" | "Gates" | "Memory" | "Plexers" | "Arithmetic" | "Base" | "I/O" | "TTL";
```

## ButtonEvent

A button pressed or released at a tick.

```ts
type ButtonEvent = {
    component: string;
    tick: number;
    pressed: boolean;
};
```

## ButtonValue

```ts
type ButtonValue = "1" | "0";
```

## CaseResult

Isolated check on a desktop document revision. Narrow by `kind` to read vector rows
or timing assertions.

```ts
type CaseResult = {
    document: string;
    origin: "desktop";
    dirty: boolean;
    revision: string;
    dependencies: string;
    circuit: string;
    engine: "rust" | "compatibility";
    isolated: true;
    completed: boolean;
    targets: ResolvedWatch[];
    passed: number;
    failed: number;
} & ({
    kind: "vectors";
    rows: Vector[];
} | {
    kind: "timing";
    plan: Required<Sequence>;
    checks: Assertion[];
    requestedTicks: number;
    unreached: number;
    status: "passed" | "failed" | "incomplete";
    throughTick: number;
    oscillating: boolean;
});
```

## CheckEngine

Explicit selection for an isolated check. Without a compatible JAR an
omitted choice can use the built-in model. Explicit original stays strict.

```ts
type CheckEngine = "auto" | "compatibility";
```

## Circuit

```ts
type Circuit = {
    name: string;
    displayCarrier?: boolean;
    components: Array<Component>;
    wires: Array<Wire>;
};
```

## ClockState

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

## Code

The names equal the host's error codes, so a code passes through unchanged.

```ts
type Code = "PERIPHERAL_INTERFACE" | "PERIPHERAL_CHANGED" | "PERIPHERAL_NOT_READY" | "INPUT_NOT_OPERABLE" | "INPUT_OUTSIDE" | "INPUT_FORMAT" | "OSCILLATING" | "FREQUENCY_RANGE" | "NOT_RAM" | "RAM_NEEDS_RUN" | "MEMORY_ADDRESS" | "MEMORY_WIDTH" | "MEMORY_WORD_CHANGED" | "ROM_ISOLATE" | "TRACE_PORT" | "TRACE_LIMIT" | "TRACE_CHANGED" | "INSTANCE_NOT_READY" | "PATH_TOO_DEEP" | "NOT_SUBCIRCUIT" | "DUPLICATE_ID" | "COMPONENT_AMBIGUOUS" | "COMPONENT_MISSING" | "PARENT_INPUT" | "UNKNOWN_CIRCUIT" | "SESSION_ENDED" | "START_TIMEOUT" | "START_FAILED" | "RUNTIME_UNAVAILABLE" | "UNRESPONSIVE" | "CLOCK_FAILURE" | "INTERNAL";
```

## Command

Commands address the shown instance except explicit root panel operations.

```ts
type Command = {
    "kind": "toggle-clock";
} | {
    "kind": "play";
} | {
    "kind": "pause";
} | {
    "kind": "tick";
} | {
    "kind": "reset";
} | {
    "kind": "toggle-propagation";
} | {
    "kind": "step";
} | {
    "kind": "configure";
    frequency?: number;
    automatic?: boolean;
} | {
    "kind": "poke";
    componentId: string;
    x: number;
    y: number;
} | {
    "kind": "input";
    componentId: string;
    bits: string;
} | {
    "kind": "peripheral";
    generation: number;
    display: string;
    commit: string;
    pins: Array<string>;
} | {
    "kind": "next-frame";
    generation: number;
} | {
    "kind": "pin-pulse";
    generation: number;
    componentId: string;
} | {
    "kind": "drive";
    generation: number;
    values: {
        [key in string]: string;
    };
} | {
    "kind": "mouse";
    rootCircuit: string;
    instancePath: Array<string>;
    componentId: string;
    x: string;
    y: string;
    buttons: string;
    valid: string;
} | {
    "kind": "button";
    componentId: string;
    value: ButtonValue;
} | {
    "kind": "pulse";
    componentId: string;
} | {
    "kind": "trace";
    signals: Array<TraceKey>;
} | {
    "kind": "trace-stop";
} | {
    "kind": "memory";
    componentId: string;
    offset: number;
    count: number;
} | {
    "kind": "memory-write";
    componentId: string;
    offset: number;
    count: number;
    address: number;
    expected: number;
    value: number;
};
```

## ComparedOutput

```ts
type ComparedOutput = {
    name: string;
    component: string;
    expected: string;
    actual: string;
    checked: number;
    mismatches: number;
};
```

## Component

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

## ComponentState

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

## ConnectionIndex

ID lookups built by `connectionIndex()` for one connectivity result.

```ts
type ConnectionIndex = ReturnType<typeof connectionIndex>;
```

## ConnectionPoint

A traced click: every component with an end within `radius` of it.

```ts
type ConnectionPoint = {
    x: number;
    y: number;
    radius: number;
};
```

## Control

How the user can operate a component in this run.

```ts
type Control = "input" | "parent-input" | "pulse" | "clock";
```

## DocumentChange

What an edit, undo or redo did to a document's view: the view's fields at
the new revision, except that `circuits` holds only the circuits whose
content changed (added ones included) and `order` names every circuit in
file order, so a circuit missing from `order` was removed. Applied to the
view at `base` it gives the view at `revision`.

```ts
type DocumentChange = {
    id: string;
    name: string;
    path: string | null;
    base: string;
    revision: string;
    paletteIdentity: string;
    dirty: boolean;
    canUndo: boolean;
    canRedo: boolean;
    main: string;
    order: Array<string>;
    circuits: Array<Circuit>;
    libraries: Array<Library>;
    /**
     * The points of each of `circuits` whose wire bundle widths disagree,
     * as the native runtime reads the new revision (the canvas draws those
     * wires in the conflict color); absent when they were not read.
     */
    widthErrors?: {
        [key in string]: Array<[number, number]>;
    };
};
```

## DocumentRequest

```ts
type DocumentRequest = {
    "op": "status";
    summary?: boolean;
} | {
    "op": "open";
    path: string;
} | {
    "op": "new";
    name: string;
} | {
    "op": "import";
    name: string;
    xml: string;
} | {
    "op": "read";
    id: string;
    circuits?: Array<string>;
} | {
    "op": "activate";
    id: string;
} | {
    "op": "source";
    id: string;
    revision?: string;
} | {
    "op": "sourceStatus";
    id: string;
} | {
    "op": "reload";
    id: string;
    revision: string;
    source_revision: string;
    discard: boolean;
} | {
    "op": "close";
    id: string;
    revision: string;
    discard: boolean;
} | {
    "op": "save";
    id: string;
    revision: string;
    path?: string;
    target_revision?: string;
} | {
    "op": "saveTarget";
    path: string;
} | {
    "op": "edit";
    id: string;
    revision: string;
    circuit: string;
    edit: Edit;
} | {
    "op": "movePreview";
    id: string;
    revision: string;
    circuit: string;
    ids: Array<string>;
    delta: Point;
} | {
    "op": "undo";
    id: string;
    revision: string;
} | {
    "op": "redo";
    id: string;
    revision: string;
} | {
    "op": "observe";
    id: string;
    revision: string;
    circuit: string;
} | {
    "op": "observeXml";
    id: string;
    revision: string;
    circuit: string;
    xml: string;
} | {
    "op": "observeEdits";
    id: string;
    revision: string;
    circuit: string;
    edits: Array<Edit>;
} | {
    "op": "symbols";
    id: string;
    revision: string;
    circuit: string;
    symbols: Array<SymbolKey>;
} | {
    "op": "connections";
    id: string;
    revision: string;
    circuit: string;
    components: Array<string>;
    wires: Array<string>;
    point?: ConnectionPoint;
} | {
    "op": "jarInfo";
    id: string;
    revision: string;
    path: string;
} | {
    "op": "builtinCatalog";
    id: string;
    revision: string;
    circuit: string;
    library: BuiltinLibrary;
} | {
    "op": "builtinTemplate";
    id: string;
    revision: string;
    circuit: string;
    library: BuiltinLibrary;
    name: string;
    attributes: {
        [key in string]: string;
    };
} | {
    "op": "template";
    id: string;
    revision: string;
    circuit: string;
    library?: string;
    name: string;
    attributes?: {
        [key in string]: string;
    };
} | {
    "op": "properties";
    id: string;
    revision: string;
    circuit: string;
    component: string;
} | {
    "op": "catalog";
    id: string;
    revision: string;
    circuit: string;
} | {
    "op": "render";
    id: string;
    pin_names?: {
        [key in string]: string;
    };
    revision: string;
    circuit: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    scale?: number;
} | {
    "op": "checkCases";
    id: string;
    revision: string;
    circuit: string;
    input: string;
} | {
    "op": "simulate";
    id: string;
    pin_names?: {
        [key in string]: string;
    };
    revision: string;
    circuit: string;
    vectors: Array<TestVector>;
    engine?: CheckEngine;
} | {
    "op": "trace";
    id: string;
    pin_names?: {
        [key in string]: string;
    };
    revision: string;
    circuit: string;
    ticks: number;
    inputs: {
        [key in string]: number;
    };
    events: Array<InputEvent>;
    buttons: Array<ButtonEvent>;
    reset?: string;
    program?: TraceProgramInput;
    watches: Array<TraceWatch>;
    engine?: CheckEngine;
} | {
    "op": "logicRead";
    id: string;
    pin_names?: {
        [key in string]: string;
    };
    revision: string;
    circuit: string;
} | {
    "op": "logicCompare";
    id: string;
    pin_names?: {
        [key in string]: string;
    };
    revision: string;
    circuit: string;
    draft: LogicDraft;
} | {
    "op": "logicPreview";
    id: string;
    new_circuit?: string;
    pin_names?: {
        [key in string]: string;
    };
    revision: string;
    circuit: string;
    draft: LogicDraft;
} | {
    "op": "logicRender";
    id: string;
    revision: string;
    circuit: string;
    preview_id: string;
    row: number;
    before: boolean;
} | {
    "op": "logicApply";
    id: string;
    revision: string;
    circuit: string;
    preview_id: string;
} | {
    "op": "interfaceRead";
    id: string;
    revision: string;
    circuit: string;
} | {
    "op": "interfacePreview";
    id: string;
    revision: string;
    circuit: string;
    draft: SymbolDraft;
} | {
    "op": "interfaceApply";
    id: string;
    revision: string;
    circuit: string;
    preview_id: string;
    draft: SymbolDraft;
} | {
    "op": "interfaceRender";
    id: string;
    revision: string;
    preview_id: string;
    circuit: string;
} | {
    "op": "projectInfo";
    id: string;
    revision: string;
} | {
    "op": "importDisplayImage";
    id: string;
    revision: string;
    data: string;
} | {
    "op": "readDisplayImage";
    id: string;
    revision: string;
    path: string;
} | {
    "op": "writeArtwork";
    id: string;
    revision: string;
    stamp: string;
    expected: string | null;
    artwork: string;
} | {
    "op": "projectExportPreview";
    id: string;
    revision: string;
    panel?: string;
    artwork?: string;
} | {
    "op": "projectExport";
    id: string;
    revision: string;
    path?: string;
    expected_revision?: string;
    expected_libraries?: string;
    expected_package?: string;
    target?: "logisim" | "vibe";
    panel?: string;
    artwork?: string;
} | {
    "op": "projectExportTarget";
    path: string;
} | {
    "op": "historyList";
    id: string;
} | {
    "op": "historyReview";
    id: string;
    revision: string;
    entry: string;
    mode: string;
} | {
    "op": "historyPreview";
    id: string;
    revision: string;
    entry: string;
    mode: string;
    circuit: string;
    candidate: boolean;
} | {
    "op": "historyRestore";
    id: string;
    revision: string;
    entry: HistoryTarget;
};
```

## DocumentResult

Notes the host attaches to a document returned by a mutation.

```ts
type DocumentResult = DocumentView & {
    historyWarning?: string;
    referenceWarning?: string;
    saveError?: string;
};
```

## DocumentSummary

An open document without its circuits' content: what a client checks to
know whether the view it holds is still current.

```ts
type DocumentSummary = {
    id: string;
    name: string;
    path: string | null;
    revision: string;
    main: string;
    /**
     * Circuit names in file order.
     */
    circuits: Array<string>;
};
```

## DocumentView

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

## Edit

```ts
type Edit = {
    "kind": "wire";
    points: Array<Point>;
} | {
    "kind": "place";
    name: string;
    library: string | null;
    location: Point;
    attributes: {
        [key in string]: string;
    };
} | {
    "kind": "placeBuiltin";
    library: BuiltinLibrary;
    name: string;
    location: Point;
    attributes: {
        [key in string]: string;
    };
} | {
    "kind": "move";
    ids: Array<string>;
    delta: Point;
    detach?: boolean;
} | {
    "kind": "delete";
    ids: Array<string>;
} | {
    "kind": "attributes";
    id: string;
    values: {
        [key in string]: string;
    };
} | {
    "kind": "addCircuitLibrary";
    path: string;
    sha256?: string;
} | {
    "kind": "addJarLibrary";
    path: string;
    class: string;
    sha256: string;
} | {
    "kind": "addLibrary";
    library: BuiltinLibrary;
} | {
    "kind": "addCircuit";
    name: string;
} | {
    "kind": "renameCircuit";
    name: string;
} | {
    "kind": "deleteCircuit";
} | {
    "kind": "setMain";
} | {
    "kind": "replace";
    xml: string;
    title?: string;
} | {
    "kind": "batch";
    edits: Array<Edit>;
};
```

## EditResult

What an edit, undo or redo returns: the view change (only the circuits it
changed) plus what the canvas selects afterwards and the history title.

```ts
type EditResult = {
    change: DocumentChange;
    revision: string;
    noop: boolean;
    title: string;
    circuit: string;
    changedCircuits: Array<string>;
    selection: Selection;
    /**
     * Where a move left an end unconnected: the end touched something
     * there and Logisim's move gesture found no route back to it (the
     * end's place before the move). Empty for other edits.
     */
    unconnected: Array<Point>;
};
```

## EndReason

```ts
type EndReason = "revision-changed" | "dependencies-changed" | "document-closed" | "stopped" | "replaced" | "exited" | "failed" | "frame-error" | "unresponsive";
```

## EndedInfo

```ts
type EndedInfo = {
    runId: string;
    documentId: string;
    rootCircuit: string;
    reasonCode: EndReason;
    message?: string;
    /**
     * Milliseconds since the Unix epoch.
     */
    at: number;
};
```

## ErrorCode

Machine-readable failure classes. Every variant is produced somewhere in the
host; add one together with the code that raises it. The window and the AI
runtime receive them as `SCREAMING_SNAKE_CASE` strings.

```ts
type ErrorCode = "INVALID_DOCUMENT" | "INVALID_COMMAND" | "STALE_REVISION" | "EXTERNAL_CHANGE" | "IO" | "DOCUMENT_NOT_FOUND" | "PERIPHERAL_INTERFACE" | "PERIPHERAL_CHANGED" | "PERIPHERAL_NOT_READY" | "INPUT_NOT_OPERABLE" | "INPUT_OUTSIDE" | "INPUT_FORMAT" | "OSCILLATING" | "FREQUENCY_RANGE" | "NOT_RAM" | "RAM_NEEDS_RUN" | "MEMORY_ADDRESS" | "MEMORY_WIDTH" | "MEMORY_WORD_CHANGED" | "ROM_ISOLATE" | "TRACE_PORT" | "TRACE_LIMIT" | "TRACE_CHANGED" | "INSTANCE_NOT_READY" | "PATH_TOO_DEEP" | "NOT_SUBCIRCUIT" | "DUPLICATE_ID" | "COMPONENT_AMBIGUOUS" | "COMPONENT_MISSING" | "PARENT_INPUT" | "UNKNOWN_CIRCUIT" | "SESSION_ENDED" | "START_TIMEOUT" | "START_FAILED" | "UNRESPONSIVE" | "CLOCK_FAILURE" | "INVALID_INPUT" | "NOT_ALLOWED" | "RECOVERY_FAILED" | "RUNTIME_UNAVAILABLE" | "PROCESS_EXIT" | "TIMEOUT" | "DEPENDENCY_CHANGED" | "INTERNAL" | "UNKNOWN";
```

## FallbackTarget

A known component responsible for an engine fallback. The component
belongs to a definition. Resolve an instance only when the path from
rootCircuit is unique in this exact document revision.

```ts
type FallbackTarget = {
    documentId: string;
    revision: string;
    rootCircuit: string;
    circuit: string;
    componentId: string;
    reason: string;
};
```

## FolderDiscard

A boolean preserves the original all-or-none request. The desktop names
the drafts and disconnected copies actually shown in the confirmation.
A source lost while the dialog was open still blocks the entire close.

```ts
type FolderDiscard = boolean | Array<string>;
```

## FolderRequest

```ts
type FolderRequest = {
    "op": "folderRecent";
} | {
    "op": "folderForget";
    path: string;
} | {
    "op": "folderOpen";
    path: string;
} | {
    "op": "folderClose";
    folder_id: string;
    documents: {
        [key in string]: string;
    };
    discard: FolderDiscard;
} | {
    "op": "folderList";
    path: string;
} | {
    "op": "folderFilePath";
    folder_id: string;
    path: string;
} | {
    "op": "folderRead";
    path: string;
    folder_id?: string;
} | {
    "op": "folderPreview";
    path: string;
    folder_id?: string;
} | {
    "op": "folderResolve";
    folder_id: string;
    path: string;
    path_version?: number;
    read?: ReferenceRead;
} | {
    "op": "folderCreate";
    folder_id: string;
    path: string;
    directory: boolean;
    checkpoint?: boolean;
} | {
    "op": "folderRename";
    folder_id: string;
    from: string;
    to: string;
} | {
    "op": "folderTrash";
    folder_id: string;
    path: string;
} | {
    "op": "folderImportPrepare";
    folder_id: string;
    sources: Array<string>;
    destination: string;
} | {
    "op": "folderImportApply";
    folder_id: string;
    plan_id: string;
    choices: Array<ImportChoice>;
} | {
    "op": "folderImportCancel";
    folder_id: string;
    plan_id: string;
} | {
    "op": "folderCheckpoint";
    folder_id: string;
    title: string;
} | {
    "op": "folderHistory";
    folder_id: string;
    recorded_only?: boolean;
} | {
    "op": "folderHistoryDetail";
    folder_id: string;
    id: string;
    path: string;
} | {
    "op": "folderHistoryUndo";
    folder_id: string;
    id: string;
} | {
    "op": "folderValidateCirc";
    path: string;
    folder_id?: string;
};
```

## Frame

The run's newest state in Logisim's long form, as a kept observation stores it.

```ts
type Frame = {
    /**
     * The number of commands the runtime had taken.
     */
    commandSequence: number;
    circuit: string;
    /**
     * Subcircuit instance ids from the root circuit to the shown instance.
     */
    instancePath: Array<string>;
    clock: ClockState;
    components: Array<ComponentState>;
    memory?: MemoryPage;
    timing: Timing;
    /**
     * Milliseconds since the Unix epoch.
     */
    at: number;
    rootCircuit?: string;
};
```

## FrameEvent

One frame of the run. A `full` frame carries the whole state of the shown
instance (the first frame of the run and of every instance shown, and the
first frame a subscription gets); otherwise each part carries only what
changed since the previous frame: components, the memory page and the
waveform when they changed, and the picture's changes.

```ts
type FrameEvent = {
    runId: string;
    peripheral: Peripheral;
    full: boolean;
    circuit: string;
    /**
     * Subcircuit instance ids from the root circuit to the shown instance.
     */
    instancePath: Array<string>;
    /**
     * The number of commands the runtime had taken.
     */
    commandSequence: number;
    clock: ClockState;
    components: {
        [key in string]: LiveComponent;
    };
    memory?: MemoryPage;
    trace?: TraceDelta;
    paint: PaintEvent;
    timing: Timing;
    mirror?: MirrorFrame;
    rootCircuit?: string;
};
```

## HistoryEntry

```ts
type HistoryEntry = {
    id: string;
    kind: string;
    title: string;
    createdAt: number;
    beforeRevision: string | null;
    revision: string;
    baseline: boolean;
    saved: boolean;
    restoredFrom?: string;
};
```

## HistoryList

```ts
type HistoryList = {
    entries: Array<HistoryEntry>;
    currentRevision: string;
    savedRevision: string | null;
};
```

## HistoryReview

One history entry with the source before and after it.

```ts
type HistoryReview = {
    entry: HistoryEntry;
    originalCircuits: Array<string>;
    revisedCircuits: Array<string>;
    changedCircuits: Array<string>;
    mode: string;
    original: string;
    xml: string;
};
```

## HistoryTarget

A plain entry id restores its recorded result. The desktop uses the
reviewed form to bind the selected side and file write scope. Its object
shape prevents an older host from silently restoring the other side.

```ts
type HistoryTarget = string | {
    id: string;
    before: boolean;
    path: string | null;
    automatic: boolean;
};
```

## HostErrorShape

A failed request. `message` is the user-facing text; `hint` says how to
correct the request; `retryable` means repeating the unchanged request may
succeed; `context` carries machine data such as positions or object ids.

```ts
type HostErrorShape = {
    code: ErrorCode;
    message: string;
    hint?: string;
    retryable: boolean;
    context?: JsonValue;
};
```

## ImportAction

```ts
type ImportAction = "keepBoth" | "replace" | "skip";
```

## ImportChoice

```ts
type ImportChoice = {
    index: number;
    action: ImportAction;
};
```

## InputEvent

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

## InstancePort

```ts
type InstancePort = {
    index: number;
    x: number;
    y: number;
};
```

## InterfaceImpact

```ts
type InterfaceImpact = {
    circuit: string;
    instances: number;
    movedPorts: number;
    detachedPorts: number;
};
```

## InterfacePreview

```ts
type InterfacePreview = {
    previewId: string;
    id: string;
    revision: string;
    circuit: string;
    impacts: Array<InterfaceImpact>;
    ports: number;
    addedPorts: number;
    removedPorts: number;
    changed: boolean;
};
```

## InterfaceRead

```ts
type InterfaceRead = {
    id: string;
    revision: string;
    circuit: string;
    newPinLocation: Point;
    anchor: {
        [key in string]: string;
    };
    default: boolean;
    uses: Array<SymbolUse>;
    ports: Array<SymbolPort>;
    shapes: Array<SymbolShape>;
};
```

## JsonValue

```ts
type JsonValue = number | string | boolean | Array<JsonValue> | {
    [key in string]: JsonValue;
} | null;
```

## Library

```ts
type Library = {
    id: string;
    descriptor: string;
};
```

## Listener

Called for each workbench event until its subscription is released.

```ts
type Listener = (event: WorkbenchEvent) => void;
```

## LiveComponent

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

## LiveEngine

Propagation currently driving the interactive run. The runtime version
still identifies the original loader, drawing and compatibility target.

```ts
type LiveEngine = "rust" | "compatibility";
```

## LogicArea

```ts
type LogicArea = {
    x: number;
    y: number;
    width: number;
    height: number;
};
```

## LogicCheck

```ts
type LogicCheck = {
    rows: number;
    inputPins: Array<string>;
    preserved: Array<string>;
    reachableRows: number;
    unreached: {
        [key in string]: number;
    };
    unconstrained: {
        [key in string]: number;
    };
    parents: Array<ParentCheck>;
};
```

## LogicComparison

```ts
type LogicComparison = {
    inputPins: Array<string>;
    inputComponents: Array<string>;
    selectedRows: Array<number>;
    failures: Array<number>;
    reachableRows: number;
    unreached: {
        [key in string]: number;
    };
    unconstrained: {
        [key in string]: number;
    };
    feedback: boolean;
    outputs: Array<ComparedOutput>;
};
```

## LogicDraft

```ts
type LogicDraft = {
    inputs: Array<string>;
    outputs: Array<LogicOutput>;
    twoInputOnly: boolean;
    nandOnly: boolean;
};
```

## LogicFunction

```ts
type LogicFunction = {
    name: string;
    expression: string;
    column: string;
};
```

## LogicOutput

```ts
type LogicOutput = {
    name: string;
    expression?: string;
    column?: string;
};
```

## LogicPreview

```ts
type LogicPreview = {
    previewId: string;
    autoSave: boolean;
    functions: Array<LogicFunction>;
    sharedOutputs: Array<string>;
    gates: number;
    tunnels: number;
    components: number;
    wires: number;
    check: LogicCheck;
    samples: LogicSamples;
    image: string;
    previousImage: string | null;
    highlights: Array<LogicArea>;
    inputAreas: Array<LogicArea>;
};
```

## LogicRead

```ts
type LogicRead = {
    blank: boolean;
    feedback: boolean;
    inputs: Array<string>;
    signals: Array<string>;
    outputs: Array<string>;
    connected: Array<string>;
    comparable: Array<string>;
    parents: Array<string>;
};
```

## LogicSamples

In ascending external-pin order, the corresponding row of the supplied
truth table and the original output columns. The result at that row was
checked on the candidate. Interactive inspection needs no live stimulus.

```ts
type LogicSamples = {
    selectedRows: Array<number>;
    preservedColumns: Array<string>;
};
```

## MemoryPage

One page of a memory.

```ts
type MemoryPage = {
    componentId: string;
    offset: number;
    addressBits: number;
    dataBits: number;
    length: number;
    storage: MemoryStorage;
    words: Array<number>;
};
```

## MemoryStorage

Where a memory's contents live: the design's stored words, or the run's.

```ts
type MemoryStorage = "design" | "runtime";
```

## MirrorFrame

A read-only second instance sampled at the enclosing frame's clock.
Its picture and component deltas have independent baselines.

```ts
type MirrorFrame = {
    full: boolean;
    circuit: string;
    instancePath: Array<string>;
    components: {
        [key in string]: LiveComponent;
    };
    paint: PaintEvent;
    rootCircuit?: string;
};
```

## MovePreview

What Logisim's move gesture does when objects move by an offset, on the
revision the drag started from: the wires it takes out, the segments it
adds, and where it leaves an end unconnected (as in `EditResult`). What
the canvas draws while dragging.

```ts
type MovePreview = {
    removed: Array<string>;
    added: Array<Segment>;
    unconnected: Array<Point>;
};
```

## ObservationRecord

A frame the user kept, frozen from the run's newest state (never resampled).

```ts
type ObservationRecord = {
    id: string;
    documentId: string;
    documentName: string;
    documentPath: string | null;
    revision: string;
    circuit: string;
    rootCircuit: string;
    instancePath: Array<string>;
    /**
     * Milliseconds since the Unix epoch.
     */
    createdAt: number;
    title: string;
    signals: Array<ObservedSignal>;
    trace?: TraceDelta;
    frame: Frame;
};
```

## ObservationSummary

A row of the kept list; the frame and waveform are read on demand.

```ts
type ObservationSummary = {
    id: string;
    title: string;
    createdAt: number;
    documentPath: string | null;
    rootCircuit: string;
    instancePath: Array<string>;
    circuit: string;
    ticks: string;
    signalCount: number;
    /**
     * Why the file could not be read; such a row can only be deleted.
     */
    damaged?: string;
};
```

## ObservedSignal

A port value frozen with a kept frame.

```ts
type ObservedSignal = {
    /**
     * `componentId:port`.
     */
    key: string;
    label: string;
    bits: string;
};
```

## PaintEvent

A picture, or what changed in it, as Logisim draws the run's state: wires
stroked 3 wide with round ends, junctions 8 across, each component's ops
relative to its location (the editor's symbol ops). Ops and op lists are
numbered from 0 when the picture starts (a full frame) and onwards from
there: an event carries the ones numbered since the event before, which
continue the numbers the subscriber has. Components that look alike share
a list.

```ts
type PaintEvent = {
    /**
     * Wires by color, each as `x1, y1, x2, y2`.
     */
    wires: {
        [key in string]: Array<number>;
    };
    /**
     * Junctions by color, each as `x, y`.
     */
    dots: {
        [key in string]: Array<number>;
    };
    /**
     * The ops numbered since the event before.
     */
    ops: Array<Array<string | number | Array<number>>>;
    /**
     * The lists numbered since the event before, each as the numbers of its ops.
     */
    lists: Array<Array<number>>;
    /**
     * The number of the list each component paints, by id.
     */
    components: {
        [key in string]: number;
    };
};
```

## ParentCheck

```ts
type ParentCheck = {
    circuit: string;
    rows: number;
    resolved: Array<string>;
};
```

## Peripheral

A complete snapshot from the root instance. Never merged with the viewport or trace.

```ts
type Peripheral = {
    generation: number;
    display: string;
    commit: string;
    committed: boolean;
    limitReached: boolean;
    /**
     * Tick of the stable display sample. Absent during propagation or an undefined commit.
     */
    captured: number | null;
    ports: Array<PeripheralPort>;
    pins: {
        [key in string]: PeripheralPin;
    };
};
```

## PeripheralPin

```ts
type PeripheralPin = {
    input: boolean;
    bits: string | null;
};
```

## PeripheralPort

```ts
type PeripheralPort = {
    name: string;
    width: number;
    input: boolean;
    bits: string | null;
};
```

## Point

```ts
type Point = {
    x: number;
    y: number;
};
```

## PortState

```ts
type PortState = {
    index: number;
    width: number;
    bits: string;
    value?: number;
};
```

## Reading

Host reading with raw bits and a nullable unsigned interpretation.

```ts
type Reading = {
    value: number | null;
    bits: string | null;
};
```

## RecentProject

```ts
type RecentProject = {
    name: string;
    path: string;
    available: boolean;
};
```

## ReferenceRead

```ts
type ReferenceRead = "revision" | "content";
```

## Reply

Infer the result of a host request, distinguishing partial document reads and
workspace summaries from complete views.

```ts
type Reply<R extends Request> = R extends {
    op: "read";
} ? R extends {
    circuits: string[];
} ? DocumentChange : "circuits" extends keyof R ? DocumentChange | DocumentView : DocumentView : R extends {
    op: "status";
} ? R extends {
    summary: true;
} ? WorkspaceStatus<DocumentSummary> : R extends {
    summary: false;
} ? WorkspaceStatus : "summary" extends keyof R ? WorkspaceStatus<DocumentSummary> | WorkspaceStatus : WorkspaceStatus : R extends {
    op: keyof Replies;
} ? Replies[R["op"]] : unknown;
```

## Request

```ts
type Request = DocumentRequest | FolderRequest | SimulationRequest | AgentRequest | AppRequest;
```

## ResolvedWatch

A watch resolved to a component ID and zero-based port index.

```ts
type ResolvedWatch = {
    pin?: string;
    driver?: string;
    component: string;
    port: number;
};
```

## RunInfo

The run: one root circuit of one document revision. The run ID stays
stable across Save As and changes on every restart, even when two
processes start in the same millisecond. `startedAt` is the start
time in milliseconds since the Unix epoch. `fallbackReason` explains
an automatic fallback to the original engine when present.

```ts
type RunInfo = {
    documentId: string;
    documentName: string;
    documentPath: string | null;
    revision: string;
    rootCircuit: string;
    runtime: RuntimeKind;
    engine?: LiveEngine;
    fallbackReason?: string;
    fallbackTarget?: FallbackTarget;
    startedAt: number;
    runId: string;
};
```

## RuntimeKind

The runtime line that interprets a document.

```ts
type RuntimeKind = "current" | "2.15";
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

## Segment

```ts
type Segment = {
    from: Point;
    to: Point;
};
```

## Selection

The objects a gesture leaves selected.

```ts
type Selection = {
    components: Array<string>;
    wires: Array<string>;
};
```

## Sequence

Serializable host timing plan with expected readings. For the executable Node
`Sequence` class use the `/node` entry point.

```ts
type Sequence = {
    ticks: number;
    inputs?: Values;
    events?: InputEvent[];
    watches: (({
        pin: string;
    } | {
        driver: string;
    } | {
        component: string;
        port: number;
    }) & {
        expected: {
            tick: number;
            value: number;
        }[];
    })[];
};
```

## Signal

A value as Logisim displays it: binary digits grouped by four, `x` for
unknown bits. `value` is present when every bit is defined.

```ts
type Signal = {
    width: number;
    bits: string;
    value?: number;
};
```

## SimError

A simulation failure: a stable code, the text to show, and diagnostics
that never reach the user interface.

```ts
type SimError = {
    code: Code;
    message: string;
};
```

## SimulationEvent

A subscription starts with the current run and a full frame, or the
last ending. A repeated `run` with the same run ID
updates file metadata after a save or move, including the revision
when relative references changed. Keep frames and trace until `ended`.

```ts
type SimulationEvent = {
    "kind": "run";
    run: RunInfo;
} | ({
    "kind": "frame";
} & FrameEvent) | {
    "kind": "ended";
    ended: EndedInfo;
};
```

## SimulationRequest

The interactive run and the frames kept from it.

There is at most one run. The window drives it with `simulationStart`, `simulationRefresh`,
`simulationCommand`, `simulationNavigate`, `simulationMirror` and `simulationStop`, all
addressed to a specific `runId` (or the current run when omitted).
Follow the run through `simulation` events:
every subscription starts with the run's whole state (`run`, then a full
`frame`), then gets each frame with what changed, then `ended`. Replies
never carry run state. None of these requests changes a document:
stimulus never makes a revision and never saves. Only `memoryWrite`,
which edits a ROM's stored contents, does.

Optional `engine` on start or refresh chooses `auto` or `compatibility`.
Omission prefers the original runtime when installed. In automatic mode `RunInfo.engine`
identifies the active propagator. A further `run` event with the same id
reports a switch to compatibility. Keep the frame until the new one arrives.
The same command numbers continue across the switch.

The agent reads frames the user kept (`observationList`, `observationGet`,
`observationImage`); it never drives the run. Its vector and trace tools
are the `simulate` and `trace` review requests, which run in a separate
process and never touch the run.

```ts
type SimulationRequest = {
    "op": "peripheralSource";
    id: string;
    revision: string;
    summaryOnly?: boolean;
} | {
    "op": "simulationPrepare";
    documentId: string;
    revision: string;
    circuit: string;
    active: boolean;
    engine?: CheckEngine;
} | {
    "op": "simulationStart";
    documentId: string;
    replaceRunId?: string;
    revision: string;
    circuit: string;
    engine?: CheckEngine;
    frequency?: number;
} | {
    "op": "simulationRefresh";
    documentId: string;
    revision: string;
    circuit: string;
    engine?: CheckEngine;
    previousRunId: string;
    frequency: number;
    automatic: boolean;
    pins: {
        [key in string]: string;
    };
    independent?: Array<IndependentInputs>;
} | {
    "op": "simulationInputs";
    documentId: string;
    revision: string;
    circuit: string;
    engine?: CheckEngine;
    pins: {
        [key in string]: boolean;
    };
    frequency?: number;
} | {
    "op": "simulationCommand";
    runId?: string;
    command: Command;
} | {
    "op": "simulationNavigate";
    keepTrace?: boolean;
    runId?: string;
    rootCircuit?: string;
    instancePath: Array<string>;
} | {
    "op": "simulationMirror";
    runId: string;
    rootCircuit?: string;
    instancePath: Array<string> | null;
} | {
    "op": "simulationStop";
    runId?: string;
} | {
    "op": "memory";
    id: string;
    revision: string;
    circuit: string;
    component: string;
    offset: number;
    count: number;
} | {
    "op": "memoryWrite";
    id: string;
    revision: string;
    circuit: string;
    component: string;
    address: number;
    expected: string;
    value: string;
} | {
    "op": "observationList";
    id: string;
} | {
    "op": "observationGet";
    id: string;
    record: string;
    componentIds?: Array<string>;
    offset?: number;
    limit?: number;
} | {
    "op": "observationImage";
    record: string;
} | {
    "op": "observationPrepare";
    run: RunInfo;
    circuit: string;
    rootCircuit?: string;
    instancePath: Array<string>;
} | {
    "op": "observationCapture";
    token?: string;
    title: string;
    imageData?: string;
} | {
    "op": "observationRename";
    record: string;
    title: string;
} | {
    "op": "observationDelete";
    record: string;
};
```

## SourceStatus

Source state is separate from the draft revision: saving/reloading requires both.

```ts
type SourceStatus = {
    "state": "untitled";
} | {
    "state": "unchanged";
    revision: string;
} | {
    "state": "modified";
    revision: string;
} | {
    "state": "missing";
} | {
    "state": "unreadable";
    message: string;
};
```

## SymbolDraft

```ts
type SymbolDraft = {
    ports: Array<SymbolPort>;
    shapes: Array<SymbolShape>;
};
```

## SymbolKey

One kind of component the window draws: a component's library (none or
empty for the file's circuits), name and complete attributes, as the
document has them.

```ts
type SymbolKey = {
    library?: string;
    name: string;
    attributes: {
        [key in string]: string;
    };
};
```

## SymbolPort

```ts
type SymbolPort = {
    id: string;
    label: string;
    direction: string;
    width: number;
    internalX: number;
    internalY: number;
    x: number;
    y: number;
    disconnect: boolean;
};
```

## SymbolShape

```ts
type SymbolShape = {
    id: string;
    tag: string;
    attrs: {
        [key in string]: string;
    };
    text: string;
    editable: boolean;
};
```

## SymbolUse

```ts
type SymbolUse = {
    circuit: string;
    x: number;
    y: number;
    facing: string;
    ports: {
        [key in string]: InstancePort;
    };
};
```

## TestVector

One input assignment and the output pins it must produce.

```ts
type TestVector = {
    inputs: {
        [key in string]: number;
    };
    expected: {
        [key in string]: number;
    };
};
```

## Timing

Runtime cost of one frame, in milliseconds.

```ts
type Timing = {
    captureMs: number;
    encodeMs: number;
};
```

## TraceDelta

Waveform samples. A new `id` starts a new waveform. When `full`, `signals`
is set and `samples` holds every kept sample; otherwise `signals` is empty
and `samples` holds only those taken since the previous frame.

```ts
type TraceDelta = {
    id: string;
    recording: boolean;
    /**
     * Samples taken so far, kept or not.
     */
    total: number;
    /**
     * Samples no longer kept: every sample before this one.
     */
    dropped: number;
    full: boolean;
    signals: Array<TraceSignal>;
    samples: Array<TraceSample>;
};
```

## TraceKey

```ts
type TraceKey = {
    componentId: string;
    port: number;
};
```

## TraceProgramInput

ROM component id and the words loaded into it before a trace.

```ts
type TraceProgramInput = {
    component: string;
    words: Array<number>;
};
```

## TraceSample

```ts
type TraceSample = {
    /**
     * Position in this waveform, counting dropped samples.
     */
    sample: number;
    tick: number;
    /**
     * What produced the sample: `tick`, `input`, `poke`, `step`, `reset`, …
     */
    cause: string;
    /**
     * One value per signal, in signal order.
     */
    values: Array<string>;
};
```

## TraceSignal

```ts
type TraceSignal = {
    /**
     * `componentId:port`.
     */
    id: string;
    componentId: string;
    port: number;
    width: number;
};
```

## TraceWatch

```ts
type TraceWatch = {
    component: string;
    port: number;
    /**
     * Sample label; defaults to `component:port`.
     */
    name: string | null;
};
```

## Values

Host inputs or expected values by signal name.

```ts
type Values = Record<string, number>;
```

## Vector

One measured case in a host vector report, including oscillation status.

```ts
type Vector = {
    inputs: Values;
    expected: Values;
    outputs: Record<string, Reading>;
    oscillating: boolean;
    status: "passed" | "failed";
};
```

## Wire

```ts
type Wire = {
    id: string;
    from: Point;
    to: Point;
};
```

## WorkbenchClient

Host-facing application client returned by `createClient()`. For an external Node
program see `Client` in `@vibe-logisim/sdk/node`.

```ts
type WorkbenchClient = ReturnType<typeof createClient>;
```

## WorkbenchEvent

Host updates keyed by topic. Refresh workspace state on `resync`. Simulation
messages include both full frames and deltas.

```ts
type WorkbenchEvent = {
    topic: "resync";
    data: null;
} | {
    topic: "simulation";
    data: SimulationEvent;
} | {
    topic: "source";
    data: {
        id: string;
        status: SourceStatus;
    };
} | {
    topic: "change";
    data: DocumentChange;
} | {
    topic: "workspace";
    data: {
        documents: DocumentSummary[];
        active: string | null;
    };
} | {
    topic: "warning";
    data: {
        message: string;
    };
} | {
    topic: "connection";
    data: string;
} | {
    topic: "agent";
    data: {
        sequence: number;
        event: {
            type: string;
            [key: string]: JsonValue;
        };
    };
};
```

## 签名中用到的辅助类型

按声明所在模块区分同名类型。这些名称不从当前入口导出。

### generated/IndependentInputs.IndependentInputs

A separate root already visible in one of the two panes. The launch
circuit's pins are restored separately, even if the same ids occur here.

```ts
type IndependentInputs = {
    circuit: string;
    mirror: boolean;
    pins: {
        [key in string]: string;
    };
};
```
