# Workbench development reference

The workbench uses React for the editor, Tauri for the desktop shell, and Rust for documents and simulation sessions.

## Start here

Install Node.js 24, rustup, and JDK 17 or newer. Rust uses the version in `rust-toolchain.toml`. Tauri additionally needs the platform prerequisites in [its development guide](https://v2.tauri.app/start/prerequisites/): WebView2 and MSVC on Windows; GTK3 and WebKit2GTK 4.1 on Linux; Xcode Command Line Tools on macOS.

From the repository root:

```sh
npm ci
npm run setup
npm run desktop
```

`setup` downloads only the checksum-pinned Logisim-ITA 2.16 runtime into `.workbench-cache`. Set `VIBE_LOGISIM_JAR` to an absolute path to use another supported runtime. The Java bridge cache is keyed by the runtime and source digests.

For original-engine support on files saved by 2.15, set `VIBE_LOGISIM_LEGACY_JAR` to the absolute path of a trusted Logisim 2.15 runtime before starting the application or SDK. Keep the original filename and extension. The general `VIBE_LOGISIM_JAR` setting also recognizes the 2.15.0.2 Chinese build by its checksum and reserves it for 2.15 files. Existing development caches keep working. The bundled compiler builds the bridge locally on first use. No package downloads or redistributes the legacy runtime. Run `npm run test:native` and `npm run test:compatibility` with the optional reader for both versions, or without it to test the missing-reader path.

For browser development, run `npm run dev` and open `http://127.0.0.1:5173`. This starts Vite and the Rust HTTP development host. Desktop uses Tauri IPC directly; the HTTP host is a development tool and binds only to loopback. File pickers require the desktop.

Desktop state is stored in Tauri's application data directory. Browser development uses `.workbench-state`; `VIBE_WORKBENCH_STATE` selects another directory and `VIBE_WORKBENCH_PORT` sets the host port.

## Ownership and contracts

| Area                  | Entry                                   | Responsibility                                                                    |
| --------------------- | --------------------------------------- | --------------------------------------------------------------------------------- |
| Document core         | `crates/circuit-document`               | Source XML, revision checks, atomic saving, undo, recovery, folder identity       |
| Compatibility adapter | `crates/logisim-runtime`                | Java process lifecycle, native catalog/properties/geometry, rendering, simulation |
| Application host      | `crates/workbench-host`                 | Typed commands, document/simulation binding, sidecar callbacks                    |
| Desktop               | `apps/workbench/src-tauri`              | Window, native dialogs, IPC and application lifecycle                             |
| Editor UI             | `apps/workbench/src/editor/`            | Editor picture, selection, placement, wiring, navigation, input feedback          |
| Conversation UI       | `apps/workbench/src/conversation/`      | Model service settings, history, actual streamed events and folder checkpoints    |
| Runtime adapter       | `packages/agent-runtime`                | Node sidecar, model service access and the tool contract                          |
| Simulation evidence   | `crates/workbench-host/src/simulation/` | Revision-bound captures, exact watches and persistent observation records         |

AI modules are implemented in TypeScript under `packages/agent-runtime/src`; Java bridge sources live in `crates/logisim-runtime/java`. Each module directory has a README describing its interface, invariants and open tasks; [architecture](architecture.md) is the map.

The document core has no UI, Java, Node or network dependency. Both desktop and browser transports call the same Rust application host. `Request`, document types and model edit schemas are generated from Rust:

```sh
npm run contracts
npm run check:contracts
```

Edit the Rust definitions, then regenerate. Do not edit generated TypeScript or JSON schema by hand. Invalid revisions reject the entire edit. Component and wire selectors are revision-local; obtain new selectors after structural changes.

The host pushes agent events and simulation frames through Tauri events or the browser development SSE connection. Agent snapshots carry an event cursor so reconnecting does not append streamed text twice. Simulation frames use a latest-value channel; slow consumers do not accumulate a frame queue. Each frame carries what changed in the run's picture since the frame that consumer last received (wire and junction colors, the drawing ops of changed components), so a skipped frame loses nothing and the window draws the running circuit without asking for images. Host shutdown closes live streams before terminating child processes.

Click a circuit in the list to change the sheet in the focused pane. Drag a circuit onto a highlighted destination to keep another view open or to split the canvas. Different files open in separate tabs. Each view remembers its own pan and zoom. Views of the same file share one document, save operation and undo history.

A split can show two instances from the same running circuit alongside the peripheral panel. When a sheet has several instances, choose a specific one in its tab strip or open the part directly from the parent circuit's context menu. The focused view accepts commands. The second view receives its own incremental picture and port values through `simulationMirror`, sampled with the main frame. Hidden tabs do not subscribe.

Simulation belongs to a document revision. Entering a subcircuit shows the state of that particular instance. Independent sheets in the same file join the running session with their own inputs and state. Clock controls advance all participating roots together. The launch root remains the source for the peripheral panel. Stimuli do not change source revisions, write source files or enter undo history. RAM edits apply to the selected running instance. ROM edits are structural document changes and remain undoable. They follow the document saving policy. Both reject stale values. Button release only applies to its original live session.

Use the speed control next to playback or **仿真 → 时钟调速** to set the automatic clock limit in ticks per second. Drag the scale to preview powers of two (or snap into the right-end uncapped bay), click an anchor label, or click the cap pill to enter any finite value of at least 0.25. A clock with one tick high and one tick low completes one cycle every two ticks. Automatic playback enforces the configured limit over monotonic time: slow clocks space individual edges, faster clocks batch elapsed work, and overload discards excess debt instead of racing to catch up. Measured clock rate is computed from completed ticks over elapsed time without clipping. Switching the interactive engine remains under **仿真 → 仿真引擎** and takes effect on the next start or edit refresh.

Rust can sample a second instance under the launch root without restarting the simulation. For circuits without storage, automatic mode can switch to the compatibility runtime to show an independent root or bind the peripheral panel. The workbench transfers settled inputs, elapsed ticks, views and captured signals before forwarding the command. If the runtime is absent, the command is declined and the simulation continues.

For a supported clocked design with storage, both canvases and the peripheral panel read the same live machine. The panel observes the launch root even while a child is selected. Every settled tick can update the waveform and latch a display commit, including ticks between screen refreshes. With a commit signal selected, pause and choose Next Frame to advance to the first change or stop after 1,024 ticks. RAM changes and button presses belong to the current run.

Opening the simulation menu while idle can send `simulationPrepare {documentId, revision, circuit, engine, active: true}`. The optional hint returns `null`. An installed host can start one empty process for the matching runtime while the user chooses a command. It sends no circuit, library paths or stimuli until a real start. In automatic mode the host skips this work when the circuit looks suitable for Rust. Dismissing the menu sends the same hint with `active: false`. A changed or closed document or four seconds without a claim also discards the process. A start never waits for preparation. An unavailable, unready or mismatched process leaves the ordinary launch path in place.

Editing the drawing of an existing display can keep the same run through edits, undo and redo. The host checks that only the drawing size, layers or assets changed and that the inputs, sampling rule, rest of the circuit and library targets are unchanged. It updates the revision in place, preserving the clock, live inputs, latched display values, memory and waveform history.

After an edit, undo or redo ends a visible run, the editor waits for a pause in editing and refreshes the same root at the latest revision. The usual pause is 250 ms. With automatic selection and propagation enabled, a Rust run that started in this window in under 250 ms and remained active for at least 250 ms can refresh after a 100 ms pause. If another edit overtakes that attempt the next wait returns to 250 ms. Stop cancels the refresh. Switching files or roots cancels it too. The new run retains the clock frequency and automatic propagation setting. Continuous playback resumes automatically if it was active before the edit and the new circuit settles with automatic propagation enabled. A paused clock stays paused. Single steps and Next Frame never request continuous playback. RAM, registers, tick count, held buttons and waveform history reset. Saved observations remain available.

`simulationRefresh {documentId, revision, circuit, previousRunId, frequency, automatic, pins}` returns the new `RunInfo`. The host requires the previous run to have ended on a revision change in the same open document and root. A refresh cannot replace a newer run. The editor carries forward confirmed root input pins whose component ID, direction, width, label and input settings survived each observed edit. The runtime applies their bit strings (`0`, `1`, `x`) together before the first propagation. If the editor is viewing a child, the new run follows the current instance path after the root frame arrives.

The workbench defaults to automatic selection. With the compatibility runtime installed, users can choose the original engine for subsequent runs in simulation settings. A standalone installation uses the built-in engine without discarding a previously saved preference. `simulationStart` and `simulationRefresh` accept an optional `engine` of `"compatibility"` or `"auto"`. In automatic mode, `RunInfo.engine` reports `"rust"` or `"compatibility"`. An engine change can emit a new run event with the same `runId`. Keep the existing session, command sequence and frame history in that case.

In a desktop product with `runtime.builtinEditor` set in the status response, supported logic circuits use Rust for editing, drawing, connection queries and automatic simulation. Built-in gates, pins, root clocks, constants, power, ground and tunnels can run without a JVM. Supported buses carry 1 to 32 bits. On a multi-row input pin, the bottom right cell is bit zero. The editor marks conflicting widths along the connected wires. Local subcircuits with a default symbol use the pin positions of the current revision. A rotated instance keeps its pin bindings, and each occurrence has private internal signals. The palette disables the current definition and any circuit that refers back to it. A clock inside an instance or a custom symbol needs the compatibility runtime. The reader repairs straight runs before splitting at junctions. The original wire records and IDs stay available for editing. A single input change redraws the affected region at the current clock phase. The editor can still offer the complete palette from a packaged catalog for each supported original runtime. External libraries, custom tools and unknown file versions need the compatibility runtime. Isolated calculations using only the built-in reader report `runtimeVersion: "logisim-rs"` without a JAR digest.

A standalone portable product with `compatibilityPack: 1` looks only under its own `workbench/compatibility` resource directory at startup. The `status` response can include `runtime.compatibilityPack` with value `"missing"`, `"incomplete"` or `"installed"`. The desktop retains the saved engine preference when the runtime is absent. A circuit with missing pictures lists the affected parts and how to open it with original Logisim.

For additional circuits without storage automatic mode can ask an idle editor worker to load a private copy. It checks the repaired bit connections and pin hit regions. A local subcircuit can occur more than once. The planner maps each instance to its own internal nets. It checks both the parent terminals and all child ports before enabling navigation in Rust. Every occurrence counts towards the work limit. Child input pins are driven by the parent. Large circuits can be split into electrically independent regions. If the original engine confirms a wire bundle touches no component, the workbench keeps its drawing separately. The wire and junction colors and geometry must stay identical in all sampled frames. Each region supports up to four one-bit inputs with two levels or three (`0`, `1`, `x`) according to their effective settings. Before starting, Rust checks every displayed port for every local combination against the original runtime. It recomputes the affected regions together on each input change and uses the matching original drawings. The size and total number of drawings are bounded.

Automatic mode can also step or play circuits with built-in clocks and no storage. The common period must be at most 32 ticks. When using pictures supplied by the original runtime, the workbench checks every local input at every phase and observes at least two complete cycles. During playback, Rust computes the final phase before showing each picture or handling a command. Waveform recording still includes each intervening clock edge. A pin change preserves the phase. A manual tick pauses playback and advances one more tick.

For a shared wire the input field shows what a pin drives. Inside an instance this is the value delivered at the corresponding parent port. The local port and its waveform show the resolved value on the wire inside that instance. A disabled controlled buffer or inverter releases the wire. If all drives release it reads `x`. Opposing binary drives produce `E`. When using original pictures, automatic selection requires the original and Rust engines to agree on all these readings, including logic downstream. Isolated vector and trace checks still restrict shared drives to terminal nets.

With the matching original runtime installed, automatic mode also recognizes a subset of 2.15 designs with a clock and a supported register file. The host checks the runtime digest, the external library descriptor and content digest, the component layouts and the reachable hierarchy before starting. All sheets must be reachable from the launch root. The supported subset includes binary root inputs, registers, separate-port RAM, ROM, non-persistent column displays and custom subcircuit symbols. Storage clocks must come from dedicated clock nets. The clock can pass through instance pins. Routing it through gates or using it as data or an enable requires the original runtime. If the checks fail or an active register-file write is indeterminate at startup, the original runtime handles the design from the start. An indeterminate write detected later ends the built-in run. Select the original engine and restart to inspect the signals.

A running machine with storage cannot be reconstructed from just its inputs and clock phase. Requests for manual propagation are declined without discarding the current state. Select the original engine in simulation settings and restart to inspect intermediate propagation events. The clock step button still advances one settled tick.

For the storage-free paths, missing drivers, uncertain enables, oversized circuits, unsupported operations and any disagreement fall back to the original runtime when installed. Otherwise the workbench reports the limitation. Within the same run the original engine restores settled root inputs, frequency, playback state, elapsed ticks, clock phases, the selected instance and its retained waveform before executing the pending command. Playback resumes after that command if still enabled. Time spent loading the original runtime does not count towards playback. This can add a startup delay on the first unsupported operation, such as switching to manual propagation.

Reset keeps the current instance, clock frequency and playback setting. It returns all root inputs to their original defaults, restarts the circuit at tick zero and clears the waveform history. A running clock keeps its next scheduled edge. The selected signals remain selected. An active recording starts with one sample at tick zero. A stopped recording remains empty. After an edit restores explicit inputs, the worker samples the original reset state separately and checks the entire hierarchy against the verified drawings. Older bridges and refreshed circuits without room for the extra sample handle reset in the original runtime. Other verified actions can still run in Rust.

Built-in simulation records the selected port values at each settled input, poke, input vector and tick. When switching engines, the compatibility runtime checks each port width before restoring the samples. The optional path using pictures from the original reader supports single-bit traces. Changing the selection starts a new waveform. Stopping keeps the samples. Switching focus between panes or reading a document beside the circuit keeps the recording on its original instance. Switch back to see its samples. A running recording follows that instance while its root advances. Selecting a signal in the other pane replaces the previous selection. Navigating away from the watched instance within its pane clears the selection and samples. Switching engines within the same run preserves the waveform ID, selected port order, recording status and sample numbering.

Signal traces capture logical steps independently of rendering. A trace retains at most 512 samples and reports the number removed from its window. Sample spacing follows simulation events. Retained observations freeze source revision, root circuit, instance path, sampled ports, trace and image. Their summary uses the explicit watched set, or up to 24 named signal components when no watches are selected. Capturing an observation does not pause simulation. Comparisons require matching circuit identity and compare only explicitly shared watched ports.

By default, structural edits and undo automatically save to existing files inside the open project folder. Settings (Ctrl+, or Command+,) groups file saving and canvas options under General, alongside tabs for shortcuts and app information. Turning automatic saving on starts with project files. Extending it to standalone circuits with a source path requires changing the scope. A change to this preference applies to future edits and leaves current drafts untouched. Untitled documents still require an explicit first save. Both save paths reject external source changes. A failed automatic save preserves the edit and exposes a retry. Reload checks both draft and disk versions and retains the previous draft in undo history. Close checks the draft revision before discarding changes and stops the document's simulation. Save As transfers the document identity to the new path; reopening the old file creates a separate document. Replacing an existing target checks its observed digest and rejects targets already open as another document.

Each open document has a recovery journal, separate from its source file: a snapshot of the document with its undo and redo steps, then one record per change holding only that change. A change is written before the host responds and synced to disk in the background; a record cut short by a crash is dropped on restart. Recovery restores these drafts with their undo and redo steps. An OS file lock restricts each recovery directory to one host process. The host derives the conversation workspace from document membership in the open folder; files outside that folder keep separate conversations.

The runtime edits the files in the open folder directly. Each AI turn records a folder checkpoint; the conversation lists the changed files, and the user can review and undo them from there.

Document history stores immutable content-addressed versions separately from undo and redo. Each document's history is one append-only file; a version is stored as a patch against its predecessor when that is much smaller than the whole file. Open and explicit save operations establish baselines. Each structural change records its exact predecessor; review can compare that step or compare a selected version with the current document. Restoring a version appends a new history entry and remains one undo step. Historical library paths and digests are retained; if an external library changes, exact historical rendering is unavailable rather than silently using the new library. Source comparison remains available.

`node scripts/workbench/history-check.mts` exercises document history with independent synthetic circuits: baselines, before/after and current comparison, restore and undo, source conflicts, restart and changed external libraries.

Project folders contain text, image and PDF previews. PDF character maps, fonts and decoding resources are bundled for offline viewing. Quoting selected text, an image, a PDF page or a retained observation adds an immutable reference to the conversation draft without sending it. PDF references include the rendered page, including scanned pages without extracted text. Sent messages retain those snapshots and page numbers. References belong to their conversation workspace, and sending failures preserve the draft. The runtime can list and read text files in the bound project and inspect retained observations; binary documents are referenced through the preview. File operations reject paths escaping the open folder, including through symlinks.

File-tree menus provide path copying, revealing files in the system file manager, renaming, moving, and moving to the system trash. External imports preview conflicts before applying keep-both, replace or skip choices. File-operation history stores bounded content snapshots; undo checks for later edits before restoring anything. Issued file references retain a logical identity across app-controlled moves, saves and restores, and reject unconfirmed external replacements. Dragging within the tree moves an entry into a folder. Mutations carry the project identity, reject existing destinations and self-descendant moves, and retain open document identity when paths change. Trashing a directory with an unsaved open draft is rejected; clean open documents close only after the OS trash operation succeeds. A symlink is moved or trashed as an entry without moving its target. Windows recycling explicitly requests `FOFX_RECYCLEONDELETE`; it does not fall back to permanent deletion.

With no document or project open, a full-width welcome page offers new circuit, open circuit and open project actions. The first standalone circuit opens the component palette. The welcome page and file menu share a host-owned recent-project list: at most ten canonical folder paths, ordered by successful opens, persisted atomically in `recent-projects.json` beside the session data. The previous `folder.json` pointer is retained on migration; closing a workspace does not erase recent projects. Missing folders remain visible, and forgetting a shortcut never deletes project content. These app-level commands are not available to the AI.

The editor keeps file and component resources, the circuit list and properties on the left, alongside the conversation on the right. Drag a component from the palette or toolbar to place it once, or click to enter placement mode. The canvas context menu opens a searchable picker at the target point. Drag a resource tab left or right to change its position or into the lower half of the resource area to split the pane. Drag its heading back to rejoin. Alt+arrow keys offer the same moves. The layout and grid visibility persist across launches. Grid points mark placement targets. At low zoom the canvas shows a subset of the ten-unit snap points. The right pane shows the selected task (conversation, change history or signal tracing). Narrow windows use drawers. The welcome page hides both side regions without overwriting the user's pane preferences. Tool shortcuts 1–4, A for the palette, the document dirty indicator, nearby undo controls and current-circuit simulation commands remain available. Memory, trace and observation controls remain adjacent to the editing and simulation tasks they serve.

Components and wires can extend in all four directions. The dashed guides through the origin stay visible with the grid off. Saving preserves signed coordinates without shifting the circuit. Stock Logisim 2.15 can clip objects above or to the left of the origin. The editor gives a one-time compatibility notice when drawing in that area.

The right-hand history panel lists the immutable document history. Historical restoration appends a change and remains undoable; unavailable dependencies remain visible.

The document title opens file information and a ZIP export containing the current circuit, its external library closure, and observations and verification records from that source revision. Export rewrites packaged library references to relative paths and reports missing dependencies before writing. Metadata distinguishes the original source revision from the rewritten archive entry; retained evidence does not claim to verify those rewritten bytes. The archive excludes unrelated project materials and earlier versions.

`simulate_circuit` evaluates independent input vectors against labeled output pins. `trace_circuit` starts a fresh sequential run with exact watched ports and tick-indexed input events. Both use a separate Java worker and request queue, leaving the visible simulation, source file and undo history untouched. Native errors discard that verification worker. Results carry their source revision; missing expectations remain unchecked, and unknown outputs do not pass numerical assertions.

Selection moves are Logisim's: on release its move gesture (`MoveGesture.forceRequest`, as the select tool runs it) decides which wires stretch, appear or go, and the translation with those wire edits is one undo step. A part dropped onto a wire or another port connects there; Shift while dragging moves without keeping connections. Dragging itself waits for no request. If the move gesture cannot reconnect a previous contact, the red markers during the drag are followed by a notice with the original location and the configured undo shortcut. This reports the committed move, so a quick drag does not hide a missing route. The hint expires on a change of circuit or revision.

The canvas treats a straight wire drawn as several collinear elements as a single run up to a branch, bend or component port. An intact wire crossing an internal break stays independent. Moving a run keeps these breaks unless one would land on another straight run's internal break and create a four-way junction. In that case only the moved pair is joined. The runtime reports component ports at coincident endpoints after translation, including pins away from a component’s anchor. Both port contacts and endpoints of new return routes keep their junctions. The move is refused before writing if joining would discard extra wire data. An explicit four-way junction still connects.

### Opening a circuit

The file picker sends the optional host hint `prepareOpen {active: true}` when opened and `{active: false}` on cancellation. It returns `null`, changes no document or history and never replaces an active editor or simulation. The editor can start its packaged default worker and load built-in tools and font metrics via `<request><prepare/></request>` while the user chooses a file.

The selected file still determines the runtime. Only a matching path and runtime digest can claim the prepared worker. Cancellation, shutdown, a different runtime or 30 seconds without a claim discards it. Source builds, overrides and installations missing the prebuilt bridge still launch on demand.

On the first catalog or symbol request to an empty editor, a visible component label with an omitted font or the course default `Sans Serif` can trigger a system font lookup. In that case the host sends `prepareFonts="true"` on the load request. The editor enumerates font families alongside the load and waits for it to finish before measuring symbols. The hint does not change the chosen font or the document.

### Isolated calculations

Choose **仿真 → 真值表与时序测试** to inspect actual outputs or run a continuous sequence on the selected sheet. For a small single-bit circuit, **核对预期输出** checks the full truth table against an expression or expected column. Each `?` in a combinational input varies independently. Up to ten varying bits give 1,024 assignments. The sequence view carries state between events. Both views use the selected revision, leave the live run alone and make no document edits.

The `simulate` and `trace` commands accept an optional `engine`. With `"auto"` the host tries the Rust evaluator. With `"compatibility"` it uses the document's original runtime. When requested, the result reports the engine actually used (`"rust"` or `"compatibility"`) and, on fallback, a `fallbackReason`. Omitting the option keeps the original engine and response format when available. Without the original runtime, omitted and automatic requests use the built-in evaluator for supported circuits. Those results report `runtimeVersion: "logisim-rs"` and omit the JAR digest. Explicit compatibility requests still require the matching original runtime. A failed acceleration attempt discards the entire attempt before the original runtime starts.

The native loader supplies effective factory settings, ordered terminals and bit connections. The Rust path checks these against the document, distinguishes each subcircuit instance and builds a private calculation with logisim-rs. It caches the compiled circuit for a matching revision, dependencies and runtime identity. Each calculation starts with fresh input and state. A first request includes loading and compilation. Native compatibility checks use the installed original runtime. Interactive runs select their engine separately.

The evaluator supports odd and even parity with up to 32 inputs, and controlled buffers and inverters with either enable polarity. Supported TTL parts include independent gates, the 74283 four-bit adder with carry and the 7485 unsigned comparator with cascade inputs. The evaluator checks terminal roles and handles exposed supply pins. With invalid supply levels an otherwise driven terminal output reads `x` with a null numeric value. For a shared wire observed directly, only active drivers contribute. Matching bits keep their value, a disagreement reads `E`, and releasing all drivers gives `x`. An output containing either `E` or `x` has a null numeric value. A signal with multiple drivers or a potentially floating output that feeds further logic, a subcircuit boundary or a storage input sends the whole check to the original runtime. Other reasons for fallback include external libraries, unsupported parts, ambiguous timing and the differing 7402 pinouts. The [calculation scenarios](../scripts/workbench/evaluation-scenarios.mts) run with `npm run test:compatibility`.

A ROM uses the words from the loaded revision, including unsaved edits. The evaluator accepts 2–16 address bits, 1–32 data bits and up to 262,144 words across distinct ROM definitions. Instances of the same subcircuit share their read-only image. An unconnected select or an active constant can feed further logic. A switchable select is supported on terminal buses. Unresolved addresses, mismatched image dimensions and larger memories use the original runtime. With an unknown address that runtime can retain a previously driven word.

For a `trace`, the optional `program` selects a ROM on the requested sheet by component ID. Words begin at address zero. Remaining words become zero for that trace only. This works with up to 4,096 words of ROM capacity. Program words and input or button events together count toward the 6,000-event limit. The document, the interactive run and concurrent checks keep their own contents.

In a continuous sequence, a register or flip-flop can retain a brief pulse even after both asynchronous controls settle. If one input drives preset and clear through different paths, the original runtime handles the entire sequence. Wiring both controls to the same net is supported.

The waveform marks stimulus rows with `设定`. These show the requested input, while output rows show the wire reading. In hexadecimal displays `E` means 14, `!` marks a group with an electrical error, `x` means all bits are undefined and `?` means only some bits are defined. Focus or hover on an error to read the individual bits. Binary tables and API results retain the original per-bit `E` markers.

### Optional built-in libraries

The component palette offers missing TTL, Wiring and Gates libraries. Searching for `74` or `TTL` also finds the TTL option. Confirming it runs an `edit` with `{kind: "addLibrary", library: "TTL"}`. The host checks that the selected runtime exposes usable tools before committing one declaration. Existing library numbers, component references and toolbar entries are preserved. A search alone leaves the file unchanged. The same choices are available to `define_circuit` through `addLibrary`. Loading TTL uses the file's native `#TTL` library. A receiving runtime needs to support that library.

The inspector flags the built-in 7402 when placing or selecting it. Its output pin positions differ in the 2.15 and 2.16 runtimes. Use the receiving runtime for wiring and verification. For portable circuits consider ordinary NOR gates. Adding TTL via `define_circuit` also returns this warning.

For labeled pins the native observation includes `labelBounds`, measured with the pin font. Default render and history viewports include these rectangles within the existing size limit. The live editor fits to the recorded ink, with unchanged component selection bounds and electrical endpoints.

### Local combinational synthesis

`logicRead {id, revision, circuit}` lists single-bit inputs, reusable signals, open output pins and connected outputs. Signals include single-driver tunnels and single-driver connected outputs. A later generation can use an existing output as an operand. If needed the planner attaches a matching tunnel at a clear endpoint of the same native bit net. It keeps existing segments intact and avoids measured pin labels. A blank, unused circuit can create its own pins. On an existing sheet only isolated output pins can be targets. Pin names must be unique. Selectable pin names must start with a letter and contain up to 32 letters, numbers or underscores. Rename ambiguous labels before synthesis so a single pin cannot turn into several operands. A pin and a tunnel sharing a name must share a native net.

Existing native TTL packages 7400, 7404, 7408, 7432, 7486 and 747266 can participate in synthesis and comparison. This requires the built-in library, native factory and expected pinout. Gates within a package have separate signal dependencies, with supply inputs shared by all gates. Missing power can produce unknown outputs. The host checks all binary assignments, including assignments to exposed supply pins. Generation requires stable original outputs on every row. Other TTL models, including the version-dependent 7402, are excluded from these checks. The planner generates ordinary logic gates, keeping existing packages in place. Comparison can also run in a file without a Gates library. Add Gates explicitly before generating a missing gate.

`logicCompare {id, revision, circuit, draft}` checks a requirement against the current sheet without producing a candidate or changing the live run. Use output names in `logicRead.comparable`. The draft takes the same inputs and expressions or truth columns as a preview. Each output's expected and actual strings are in increasing binary order of `inputPins`. A requested x is unconstrained, while an actual x or E fails a specified bit. `checked` excludes unconstrained cells. Zero checked assignments for a column means no evidence for that requirement. `failures` lists external row indices with at least one discrepancy. Internal selected signals come from the unmodified circuit. The editor can locate an output using its component id in this revision. This operation does not check parent pages. Each assignment starts fresh. If `feedback` is true the native dependency graph has a possible cycle. Live values may then depend on earlier inputs. The host allows a diagnostic check but refuses synthesis on these sheets or on sheets with cyclic parents.

Both comparison results and preview checks report `unreached`, a map from output names to counts of specified truth cells that no external input assignment can exercise. The companion map `unconstrained` counts the original x cells per output. These can take either value, even though the generated function supplies a concrete bit for each. Both maps omit zero counts and refer to the selected signals. The `checked` count refers to external input assignments that exercise a specified value. Generation requires at least one reachable specified cell per output.

`simulationInputs {documentId, revision, circuit, pins, frequency?}` applies a complete set of one to ten single-bit root inputs as a single simulation step. `pins` maps component ids to booleans. For a comparison failure, `inputComponents` parallels `inputPins`, most significant bit first. Replaying a row is an explicit user action, separate from comparison. It starts the simulation if idle, or uses the same root, document, path and revision with automatic propagation and a paused clock. It refuses to replace another run or drive an instance. The command returns the run’s `startedAt` and `commandSequence`. The editor matches both to the frame and verifies the actual inputs and compared outputs. A different output leaves the diagnostic open. This operation does not edit or save the document.

When the host can identify a field in a failing `logicPreview` or `logicCompare` request, the error includes optional `context.logic` data. An `input` or `output` value names the invalid signal. For an expression, `output` can be accompanied by an `operand` name or by a one-based `character` and a `length` in Unicode scalar values within the submitted expression. Zero length denotes an insertion. The editor maps these offsets to the current draft only. Unrelated failures such as stale revisions carry no field selection.

`logicPreview {id, revision, circuit, draft, new_circuit?}` takes ordered `inputs`, up to eight `outputs` (each a name and either an `expression` or a `column` of 0/1/x, first input most significant), and optional `twoInputOnly` and `nandOnly` constraints (both default to false). It invokes [logisim-rs](https://github.com/Zebraine/logisim-rs) on the specification alone. The host maps its gates to the document's libraries and resolves insertions through the native runtime. NAND synthesis preserves shared gates and tied inputs. For fixed pins the host tries to place each tree at the existing output, using named tunnels for its operands. A tree that cannot fit there uses a separate row below the circuit. NAND synthesis uses a shared block below the existing sheet. The response includes the folder write policy (`autoSave`), the generated functions, a before/after picture, added object counts, and checks on every binary input assignment of the sheet (up to ten input pins). Existing driven outputs must retain their defined values. Internal signals are sampled on the original circuit with the same stimuli. Reachable signal combinations may be a subset of the specification. The check establishes agreement with the supplied specification in settled binary operation. It cannot decide whether the specification itself is correct.

Set `new_circuit` to an unused page name to synthesize a self-contained circuit in the same file. The host creates the input and output pins from the draft. Leave `pin_names` empty. The source wiring and labels stay unchanged even when the open page has no free outputs. Use the original `circuit` and revision with the token for `logicRender` and `logicApply`. This preview has no before image. Applying adds and populates the new page in one undo step and returns its name as `circuit`. The editor uses this destination by default on a nonempty page, unless free outputs were selected. When free outputs are available you can choose to connect the existing pins instead.

Enter one assignment per line. Use `&`, `|`, `^` and `!` for AND, OR, XOR and NOT. The expression grammar allows implicit conjunction. Operator words between operands are rejected to prevent unintended additional inputs on a blank sheet. To use a pin named OR, for example, write `Y = A & OR & B`. Constants are single digits 0 or 1.

The expression and truth table editors keep separate drafts in memory. Changing the active editor does not convert a specification. From a checked expression preview, open the values panel to explicitly copy the computed columns to the table. Each table output is synthesized independently, so this conversion discards shared references. Replacing a previous table is labeled and undoable.

In **真值表**, edit one draft as text on the left or as a grid on the right. On a blank sheet you can start in the sample grid or type your own signal names. To bring in a complete table, paste a spreadsheet range or CSV into **粘贴真值表**. Select all in that field to replace its contents. As soon as the text is valid the grid updates. If a row is incomplete or duplicated, the previous grid stays visible and read-only. Choose **定位原文** to select the offending line where available, or **恢复文本** to discard unfinished text. Preview stays disabled until the problem is resolved.

Put 1–10 single-bit inputs on the left and 1–8 outputs on the right. Include each binary input combination exactly once. Check the header, the suggested input count and the column order before previewing. The editor prefers a matching draft layout, otherwise it suggests a split based on row count. The split stays fixed while you correct a recognized table. The editor never tries other input columns to resolve duplicates. Without a header it reuses matching draft names or suggests names on a blank sheet. Existing wiring requires actual signal names and available output pins. Draft outputs accept 0, 1 and x (either case). Preview requires at least one specified bit per output.

Cell edits preserve the pasted row order, delimiters and quoting. Select an output heading to paste one complete column, or the first output to paste all outputs in display order or a complete table. An optional header on a grid paste must match the displayed names in order. Output-only rows follow binary order. Cell edits, complete text replacements, column pastes and filling x cells with zero share table undo history. Hand-built grids produce tab-separated text ready to copy to a spreadsheet. Preview and application remain separate steps.

The text field accepts tab-separated, comma-separated or space-aligned data up to 65,536 UTF-16 code units. Runs of spaces separate fields in plain text. Empty tab or comma fields and blank data rows are errors. Simple quoted cells are accepted. Embedded delimiters, multiline cells and formulas are unsupported.

Drop one `.csv`, `.xlsx` or `.xls` file onto **粘贴真值表** to replace the draft in one undoable step. The source file stays unchanged. An unreadable file leaves the draft intact. If the file contains a table with invalid rows, correct them in the text field or choose **恢复文本**.

- CSV files can be up to 256 KiB. The editor reads UTF-8, UTF-16 with a byte order mark and legacy GB18030 text.
- Excel files can be up to 8 MiB. A single nonempty visible sheet opens automatically. For multiple sheets, use **选择工作表**. The editor converts values to tab-separated text, trimming empty outer rows and columns while preserving gaps within the data. Use plain cells without hidden rows or columns, merged cells or formulas. For a sheet with notes or calculated values, copy just the result range and paste it into the field.

A named, driven output can supply another branch even when the original gate is wired straight to the pin. The router tries existing terminals on the same bit net. Between closely spaced rows it can turn at a pin and lead a wire below or above its body into a free side lane. The wire must clear the measured font box. The whole tunnel must clear the padded label bounds. If the lead would cut a retained segment or obstruct text, clear space or connect a matching tunnel before previewing again.

When a new tunnel would look like an existing pin or tunnel with surrounding whitespace or invisible formatting, the preview reports the old location. The user can then inspect or rename it. The comparison never rewrites names or joins nets by display text. The host lengthens pin leads to keep wide labels clear of generated gates and vertical wires on a blank sheet.

In an all-expression draft, a later output may refer to any earlier output. List only external operands in `inputs`. For example, with inputs `A` and `B`, specify `Sum = A ^ B` then `Carry = A & !Sum`. The second gate uses the first output's actual net. Editing its source later affects both outputs. The preview lists these nets in `sharedOutputs`. Comparison computes the second expectation from the first *expected* value, independently of what the circuit drives. Self references, forward references and mixed expressions and columns with references are rejected. Editing the generated truth table and synthesizing it again defines separate columns and drops explicit output references. To reuse a column as a signal, apply it first and use its connected output in another request.

When editing a definition used in the same file, `logicRead.parents` lists direct and transitive callers. For up to eight parent pages the preview checks the file against the native instance graph, preserves every terminal and net, requires a single driver at instance outputs, and checks all binary inputs on each page. The same combinational and pin limits apply. A parent containing state or an unrelated subcircuit is outside this check. Defined output bits must remain equal, an unknown bit may become defined, and error values block the preview. Each entry in `check.parents` reports the circuit, input count in rows and names of newly resolved outputs. References from other files are outside this analysis.

The preview includes `samples.selectedRows`, indexed by the binary value of `check.inputPins` (first pin most significant). Each entry indexes the generated truth columns in draft input order. `samples.preservedColumns` has one bit string per name in `check.preserved`, in the same external-pin order. The editor uses these checked rows to try inputs, find nearby assignments and identify unreachable table rows. These controls do not operate the current simulation.

Both preview pictures show the all-zero input row. `inputAreas` gives normalized pin bounds in `check.inputPins` order. The editor can call `logicRender {id, revision, circuit, preview_id, row, before}` to redraw the same candidate or original at the chosen row. This read does not consume the token. It validates the checked document and dependencies again, drives every pin in a separate native state, and rejects a drawing if the verified outputs differ. Original drawings are unavailable on a blank sheet. A normal `render` only shows static geometry.

`logicApply {id, revision, circuit, preview_id}` commits the verified byte patch identified by `previewId` after rechecking the source, open document, path, folder and transitive libraries. Relative dependencies resolve beside the name opened by the native loader, including when that name is a symlink. Dependency fingerprints track the opened path, target and contents. The host re-reads all library bytes for the conditional write. It returns an `EditResult` and uses the same history, save and undo paths as other edits. The last eight previews are available in process. An application invalidates the document's other pending logic previews. No source file is written by reading or previewing.

The Circuit menu starts synthesis. The Simulation menu opens the truth table and timing tests. A single-bit truth table can also be compared against a requirement. The configurable **L** shortcut chooses synthesis or comparison based on the selected output. Use **Ctrl+Enter** (Command+Enter on macOS) to preview. Applying is a separate action. The gate menu can save or reset defaults for new drafts. Only the two gate flags are persisted. The tool takes explicit flags independently of these editor preferences. The `synthesize_logic` tool uses the same host requests. Use `action: "read"` to discover names, `"preview"` with the draft fields, then `"apply"` with the same target and only its `previewId`. Use `"compare"` with inputs and outputs to check an existing sheet and obtain up to three counterexamples without edits. The tool returns the resulting revision and `dirty` state. Automatic save errors are reported on the edit result. The desktop can supply temporary names for unnamed pins during generation, comparison and batch simulation. The names are scoped to component IDs in the current revision. Applying a synthesis preview commits the proposed names and circuit changes in one undo step.

### Clocked checks

For a check that follows an external output through edits, use `outputPins: ["Q"]`. Each call resolves the exact label to one output Pin in the current definition at the revision being traced. Check `resolvedOutputPins` for the selected component, port and width. Missing, blank and ambiguous labels fail before simulation.

Add `expected: [{tick: 0, values: {Q: 0}}, {tick: 4, values: {Q: 2}}]` to check specific output values across the **full** run, even with `rowLimit: 1`. Give one row per checked tick, from 0 through `ticks`, and unsigned values that fit the named output pins. Choose expectations from the specification. Recheck earlier requirements along with the correction.

`completed` reports whether simulation finished. With expectations, `checks` reports `status`, point counts (`total`, `passed`, `failed`, `unreached`) and the first eight issues in tick and label order. Unknown values fail. An interrupted or oscillating trace is `incomplete` even if the prefix matched. A `passed` result covers only the supplied points.

For a repeatable check in the assistant, drive the circuit by pin labels alone. Use JSON integers for ticks and values. Requests containing `expected` or `recheck` are checked before argument coercion. On completion the tool returns `checks.id` even when some points failed. After editing, call `trace_circuit` with `{recheck: "<checks.id>"}`. It reuses the original stimulus and expectations, resolves the outputs again and shows one sample by default. Only `path`, `circuit`, `rowStart` and `rowLimit` may accompany `recheck`. Extra port watches are omitted. Calls using a program, reset button or button events do not issue a reusable ID.

`checks.comparison` identifies the original revision and counts retained passes, fixed points, regressions and points still failing. Inspect `firstRegression` even if the total improved. No comparison is issued for an incomplete run. The original tool call and its local result must remain in the current conversation. The same open document, definition, pin labels, directions, widths and native runtime are required. A rejected cross-document check leaves the default edit target unchanged. Start a new check after replacing a document or changing its interface.

If an ID is missing from a conversation summary, use `{listChecks: true}`. The tool lists `previousChecks` for this document and definition, newest first. Each entry gives its original ID and revision, available counts and, for a file, its relative path and digest. Only `path`, `circuit`, `rowStart` (default 0) and `rowLimit` (1–8, default 8) can accompany the request. When `more` is true, advance `rowStart` by the number of entries returned. The list describes earlier results without simulating or checking the current file. Identify the intended revision before calling `recheck`. If the entries are ambiguous, start a fresh check and leave the comparison open.

In a project folder, a script can generate a longer check as a UTF-8 JSON file. Pass `{traceFile: "checks.json"}` to run it. The file must stay inside the project and fit within 1 MiB. Include `ticks`, `outputPins` and `expected`. Only `inputs`, `inputClocks` and `inputEvents` may also appear in the file. For example, this checks a two-bit register with an active-high enable and no reset input.

```json
{
  "ticks": 4,
  "inputs": { "CLK": 0, "EN": 1, "D": 3 },
  "inputClocks": [{ "name": "CLK", "firstRiseTick": 1, "cycles": 2 }],
  "inputEvents": [
    { "tick": 2, "name": "EN", "value": 0 },
    { "tick": 2, "name": "D", "value": 0 }
  ],
  "outputPins": ["Q"],
  "expected": [
    { "tick": 1, "values": { "Q": 3 } },
    { "tick": 3, "values": { "Q": 3 } }
  ]
}
```

Supply the target and pagination outside the file. The first page defaults to one sample. The tool reports the SHA-256 of the bytes it read as `checks.fileSha256`. A `recheck` rereads the file and rejects changed bytes, including formatting changes. Keep the file alongside the project to check it again. A standalone document accepts inline checks.

For internal signals, use `watches` with current component IDs and port numbers. Inspect again after edits because a different component may occupy the old location. A watch's `name` labels its sample only. Both lists may be combined for up to 24 observations. Keep output labels distinct from each other and from watch names.

To send two pulses to an initially low input, use `inputs: {CLK: 0}`, `ticks: 5` and `inputClocks: [{name: "CLK", firstRiseTick: 2, cycles: 2}]`. The rising edges occur at ticks 2 and 4 and the falling edges at 3 and 5. Set data at tick 1 to have it ready for the first rise. Include all other input values and specify what to sample with `outputPins` or `watches`.

- `firstRiseTick` and `cycles` go together. The first rise must be at tick 1 or later. Each pulse stays high for `highTicks`, then low for `lowTicks` before the next rise (one tick each by default). The final fall must fit within `ticks`. The pin stays low afterward. Each pulse uses two input events. The host accepts up to 6,000 input events, button events and program words combined.
- For compatibility, omitting the pair keeps the old window behavior. At `firstTick` (default 1) the pin repeats its initial level. Subsequent ticks take the high or low phase relative to that tick through `lastTick` (default `ticks`). An initially low pin can skip the first high pulse. Use either the window or the explicit pair per pin.
- At a given tick the runtime settles each clock assignment in clock list order, then each `inputEvents` entry in list order, then each `buttonEvents` entry in list order. It samples once after all these changes. To choose the exact order of a data change and a clock edge, drive both via `inputEvents` and omit that pin from `inputClocks`.
- `stimulus.clocks` summarizes generated input transitions through the last sampled tick (`stimulus.throughTick`), even when viewing one page. Each entry includes mode, first rising and falling ticks (null if absent) and counts. `sameTickCount` counts ticks with multiple events and `firstSameTick` locates the earliest. `sameTickEvents` lists those assignments in execution order on the returned page. A new page reruns the trace from fresh state. Watch the clock and read back the stored value to check the circuit's response. A completed trace alone establishes only sample coverage without oscillation.

## Verification

Use the check that covers the changed boundary:

```sh
npm run check
npm run check:rust
npm run check:contracts
npm run test:core
npm run test:runtime
npm run test:ui
npm run test:files
npm run test:interfaces
npm run test:history
npm run test:native
npm run test:compatibility
npm run build
npm run bundle:agent
```

`test:native` runs the Java adapter against temporary circuits. It requires no model service. Document, simulation and folder scenarios are in [verify.mts](../scripts/workbench/verify.mts); routing scenarios are in [editing-scenarios.mts](../scripts/workbench/editing-scenarios.mts). Memory, trace and observation scenarios are in [simulation-scenarios.mts](../scripts/workbench/simulation-scenarios.mts). The independent [compatibility-check.mts](../scripts/workbench/compatibility-check.mts) workload covers custom symbols, local subcircuits, nested external `.circ` libraries, cross-directory Save As and a generated 3,072-component circuit. Provider compatibility and model behavior require separate checks. `test:runtime` verifies proxy selection with a local authenticated HTTP proxy, reference storage and the built-in runtime instructions. It makes no model request.

`test:files` runs on Linux with temporary project files and an isolated freedesktop trash. It checks move identity, undo preservation, stale-project and unsafe-path rejection, dirty-delete protection, and that trashed content remains recoverable. It does not manipulate the user's files or trash.

`bundle:agent` builds the Node application code and SDK into `.workbench-cache/agent-product`, with dependency notices. Set `VIBE_LOGISIM_AGENT_ROOT` to that absolute directory when running `test:native` to exercise the bundled code.

## Desktop packaging

Build packages on the target platform:

```sh
npm run package:desktop
npm run test:product
npm run test:desktop
```

See [distribution](distribution.md) for package names, resource layout, system requirements, installer checks and tagged releases. Windows installation and upgrade checks run on an ephemeral CI runner. Local desktop checks use isolated state and do not use model credentials.

`VIBE_WORKBENCH_RESOURCES` selects an assembled resource directory. Packaged Tauri builds otherwise use the application resource directory; debug builds use the checkout. The Java bridge can reuse precompiled classes for the pinned jar or compile the included sources against another configured jar.

The sidecar reads proxy environment variables first, then Windows Internet Settings, macOS effective HTTP/HTTPS proxy settings, or manual KDE/GNOME proxy settings. Model discovery, connection tests and model requests share the same HTTP proxy transport. Automatic proxy scripts are reported as unsupported. Native system settings are read at connection time, without changing OS settings.

## Validation boundaries

The native checks use synthetic circuits and no model service. They do not prove remote provider compatibility or model behavior.

The compatibility workload covers a custom two-port symbol, local subcircuit navigation, two levels of relative `.circ` libraries, changed dependencies, malformed libraries, cross-directory Save As and a generated large circuit. External Java plugins, arbitrary custom symbols and remote provider behavior require separate checks. Passing these workloads does not imply every component, circuit or Linux distribution is covered.

## Synthetic compatibility measurements

Run the independent workload against a release host to measure the native boundary:

```sh
cargo build -p vibe-workbench-host --bin vibe-workbench-host --release
VIBE_WORKBENCH_RESOURCES="$PWD" \
VIBE_VERIFY_HOST="$PWD/target/release/vibe-workbench-host" \
node scripts/workbench/compatibility-check.mts
```

The script creates and removes its own files. It reports host startup, native observation, 1,200 × 800 viewport rendering, simulation startup and acknowledged input changes. It uses no model service. The first native request may include Java bridge compilation. These are host API and JVM measurements, not webview frame rates or pointer-response measurements.

Static observations are cached with the revision the worker holds (the latest four per document, up to three documents), and the worker is brought to each new revision from memory, never through a file. Changed external library contents invalidate read and independent-verification workers. A running interactive simulation retains its transient state; explicitly starting it again loads the current library contents in a new process.

Feedback diagnostics contain version, platform, architecture, runtime/recovery state, the runtime version observed from an actual Java response, and bounded failure categories with counts and timestamps. Failures are counted for the current host session; source paths, raw exception strings and request contents are excluded. The dialog previews the exact JSON before export; replacing a selected target checks its observed digest. Opening the public feedback page requires an explicit save action and does not submit an issue. Release checks read the project’s public Atom feed with an eight-second timeout and a 2 MB limit, retain the automatic-check preference and never download or install an update. Development versions are identified as such instead of being reported as the latest release.

Available updates appear beside Settings in the title bar. Automatic checks never open the nonmodal popover or change workspace height. The popover shows current/latest versions and up to three plain-text highlights from the matching Atom entry (its HTML body is cached with a 64 KiB limit, parsed in an inert template, and never rendered as HTML). Escape or clicking outside only closes the popover; ignoring a version persists that choice, while a manual check can show it again. Missing notes do not block the release link. The primary action opens the allowlisted GitHub release page for manual download and installation.
