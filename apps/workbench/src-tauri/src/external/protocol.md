# Connecting an MCP client to an open desktop file

For direct editing from an existing conversation, see the [local SDK and Codex skill](../../../../../sdk/python/desktop.md). This page covers a separate, single-use invitation.

Choose File → External Connections and expand the one-time connection section. The desktop connection
works independently of the built-in chat and its Node runtime. The host
and the stdio adapter do not require a chat account. The selected client
may have its own requirements. The command starts a new
Codex or Claude Code session. Install the corresponding CLI first and run the
command in a terminal on the same machine. On Windows, use PowerShell. Start
in an empty directory if no other files are needed. The generic MCP JSON
option supplies the same executable and arguments for a session-scoped stdio
client. Keep it out of persistent configuration. Approve the pending client
in the originating window within five minutes. The client name is
self-reported. Reject unfamiliar requests.

The command starts the installed application in `--mcp <invitation>` mode.
This process runs a stdio adapter without opening another window or workspace.
There is no HTTP endpoint or persistent client registration. A single-use
invitation identifies a local pipe. It grants no access on its own. Each
window accepts one client. Disconnect in the title bar to end access, then
generate a fresh command to reconnect. A client can still show cached
connection status after disconnection. Use the desktop as the authority.
The adapter opens its local pipe before accepting MCP messages. A stale
command exits even if the client never sends an initialization request.
The window hides the command as soon as the pipe is in use, even if the
client never sends a request. Cancel and generate a new command to start
over. The window asks for consent on initialization, tool discovery or the
first direct tool call. A denied, expired or disconnected invitation ends the
adapter process even when the client is idle.

The adapter serializes requests and accepts up to eight waiting calls.
Cancelling a queued request discards it. Cancelling an active exchange
closes the stream to prevent a later request from receiving its reply.
Each source and library check waits up to ten seconds. A timed-out check
cannot approve a connection or apply a change. Check that the files are
reachable before retrying. Disconnect remains available while checking.

## Shared data

The scope is one open file, including unsaved changes, all circuit definitions
in that file, the selection and the visible simulation instance. Switching to
another document, reopening, Save As, a project change or closing the window
ends the grant. The host checks the identity and contents of the source file and all
transitive libraries on access. An in-place save by the same window keeps
the grant and rotates the snapshot only when it overwrites the file that
was shared. A foreign replacement ends the grant even when it restores
the same bytes and the user saves again before the next tool call.
Saving an unchanged running source under another name keeps the live
simulation. Only a new grant can read that frame, and its loaded libraries
must still match. Save As verifies the same files and contents at every
level, even when the document bytes did not change. When the loader
found a missing reference by its basename next to the original, a copy
in another directory points back to that file. Undo and redo keep the
same library base.
Closing and reopening identical bytes does not transfer a run or any
pending approval.
These limits apply to this connection. The client controls its own tools,
file permissions and sessions. It may forward responses to an external
model. Disconnecting cannot retract data already shared. Treat all labels
and circuit names as data supplied by the file.

- Call `inspect_circuit` with `{}` to get the visible definition, item counts,
  current selection, instance path and a snapshot. Set `circuit` to inspect
  another definition from the returned list. Geometry alone cannot tell which
  wires are electrically connected. Component `origin` is `builtIn`, `local`,
  `library` or `unknown`. Inspect a local definition by name. For a library
  component, inspect its ports on the shared page. Library definition pages,
  filenames and paths are outside the grant.
- Use the same circuit and `snapshot` with `ids` or `offset` for subsequent
  reads. A page defaults to 40 items and accepts 1–100. Each reply is limited
  to 64 KiB of JSON. Use a smaller page for components with many ports.
- Call `read_signals` with the visible circuit's `snapshot` for one frame of
  port values. `available: false` indicates there is no matching live frame.
  This operation does not start a run, change inputs or advance the clock.
  The snapshot identifies the circuit, not an instant. Compare `startedAt`,
  `at`, `clock.ticks` and `commandSequence` across reads of a running circuit.

Object IDs are local to one definition and snapshot. Read again after an
edit, undo, change of page or change of instance, even if the revision digest
matches an earlier result. The client cannot select a host document by path,
invoke host commands or read raw source, RAM pages or waveform history.

## Independent experiments

Use the [Python binding](../../../../../sdk/python/desktop.md) to run the same tests
on an approved window and on a file. All operations below use the approved
in-memory revision, including any unsaved work. The live clock, inputs, document
history and file are untouched. A run starts from the design's initial state.

1. Read `inspect_circuit`. All definition pages must agree on `scope`,
   `document`, `revision` and `dependencies`. The opaque document identifier
   belongs to this open document. The dependency digest covers ordered library
   contents. Neither field grants access.
2. Call `inspect_ports` with `circuit` and its definition-specific `snapshot`.
   Pass `next` unchanged as `offset` until null. A component's `ends` may
   continue on the next page. Join by `componentId` and terminal index.
   `netBits` identify electrical connections inside this definition.
   `widthConflict` records collect the `points` of each width error across pages.
3. Give `run_experiment` the common `scope` and an `action`. For example,
   with a root input and output identified on the main page, send these
   requests in order, substituting actual IDs and the returned run handle.

```jsonl
{"scope":"…","action":{"op":"start","engine":"auto","circuit":"main","drives":{"A":"c100_100"},"observe":{"Y":{"component":"c200_100","port":0}}}}
{"scope":"…","action":{"op":"set","run":"…","values":{"A":1}}}
{"scope":"…","action":{"op":"stop","run":"…"}}
```

Each frame includes engine, revision, run, ticks and binary signals.
`set` drives one simultaneous batch of root inputs or buttons and settles at
the current tick. `read` returns a frame, `tick` takes a `count`, `reset`
returns to initial state. `until` takes a signal alias and a tick limit and
waits for the first stable change, or for a specific unsigned `value` when
provided. A timeout returns the last frame. Use `path` on a probe for a
sequence of local subcircuit placements relative to the chosen root.
Library internals are unavailable. To bind a local instance button, provide
the placement ID path followed by the button ID as an array in `drives`.
A `device` request with `run` and a `target` containing `path`, `component`
and `kind` reads that private experiment at the current stable tick. Use
`memory` with word `offset` and `count` (1–128), `display` for accepted
input bits, or `matrix` for nonpersistent column-driven LEDs. The returned
`supported` flag distinguishes unsupported devices from a supported display
with no valid frame (`values: null`). This snapshot interface cannot read
the internals of external register banks or modify device storage.

The original and any private candidate share a limit of two active runs per connection. Each supports up to
128 drives and 128 probes, 32 placement levels and 65,536 ticks per request.
Stop runs promptly. Changing the design, saving, revoking edit permission
or losing the connection retires the handles. A change of page or instance
discards the private candidate and leaves independent runs on the original
intact. Changing the selection on the same page leaves both intact.

## Read-only diagnostics

`trace_connections` takes a snapshot and 1–16 `ids`. Omit the IDs to start
from the visible selection. Pass the returned list unchanged when following
`next` as the next `offset`. A page contains records of four kinds.

| Kind | Reading the record |
| --- | --- |
| `port` | The component's actual port index, native location, width and direction. Partial peers only include ports on the requested nets. |
| `contact` | One component port bit on an electrical net. Equal net IDs within the same circuit snapshot indicate connectivity. A net can have just one contact. |
| `wire` | A document wire segment, its bundle, width and validity. |
| `wireBit` | One bundle bit and its electrical net when known. |

Check `pageWidthConflictCount` for the entire circuit. The response includes
the first 40 conflict locations. Unknown width or a missing net alone cannot
establish an open circuit.

`check_vectors` takes a snapshot and 1–64 independent `vectors`. Each row
provides `inputs` mapping every input label to an unsigned value, with an
optional `expected` map of output assertions. Pins require unique labels
and 1–32 bit values. Up to 128 pins and 2048 pin samples per call are allowed.
The supplied circuit name, when present, must match the snapshot. Each row
settles from a fresh state without clock steps. The user's simulation,
selection and file stay as they were.

```json
{"snapshot":"<from inspect_circuit>","vectors":[{"inputs":{"A":1,"B":0},"expected":{"Y":1}}]}
```

The counts cover the batch. Row indices start at zero. Failures are listed
first, then the other samples in input order. `omitted` counts results beyond
the reply budget. Unchecked rows have no expectations. Oscillation counts as
failure. Undefined outputs have a null numeric value and retain their bit text.

### Checking a sequence

Use `check_timing` to follow a circuit from a fresh state. Read actual port
indices with `trace_connections`. Identify each watch by a component and a
port index, or by the unique label of an output pin in this definition.
For example, `{"pin":"Q","expected":[{"tick":1,"value":6}]}` follows Q
when it moves. Its actual component ID may change. Use `{"driver":"Q"}`
to follow the unique terminal driving all bits of Q in the same order.
Floating bits, multiple drivers, and width or bit-order mismatches fail
this query. A missing, ambiguous or renamed pin fails validation.
Never mix addresses in one watch
or list the same endpoint twice. No wire ID or program, memory, reset or
live-run commands are accepted. Provide all initial input values by pin
label. Input pins must have unique names and widths of 1–32 bits.

```json
{
  "snapshot": "<from inspect_circuit>",
  "sequence": {
    "ticks": 4,
    "inputs": {"Enable": 1},
    "events": [{"input": "Enable", "tick": 2, "value": 0}],
    "watches": [
      {"component": "c100_100", "port": 0},
      {"component": "c200_100", "port": 0,
       "expected": [{"tick": 1, "value": 1}, {"tick": 3, "value": 1}]}
    ]
  }
}
```

The isolated simulator settles initial inputs before tick 0. At each later
step it advances clocks once and settles. Events for the step (including
step 0) then propagate one by one in list order before the sample.
`{"tick":2,"values":{"D":1,"CLK":1}}` drives both inputs together and
settles once. Separate `input` and `value` events settle separately even
at the same tick. The `values` map must be nonempty. To set
an input before an edge on step 3, change it on step 2. The number of edges
depends on the clock settings. Watch the clock port alongside the data.

Request 1–128 steps, 1–12 distinct ports and at most 512 port samples
including step 0. Provide up to 64 pin assignments (one per input per step,
including each key in a batch) and
64 expectations (one per port per step). Samples key signals by
`component:port`. For named watches the reply also includes `ports` with
the resolved components and port indices. `checks` lists the expectations
in time order, with the original `pin` or `driver` on named assertions.
`engine` records the actual simulator. Undefined
values and oscillating samples fail assertions. The first oscillation stops
the trace immediately, even between two events on the same step. The sample
at that step shows the unstable state. A trace ending early has
status `incomplete`, with any remaining assertions marked `unreached`.
A completed trace with no assertions is `unchecked`. A pass covers only the
specified values. The same 64 KiB reply budget applies.

## Offer a reproducible example

Use `point_to` with the current design `scope`, `root`, an instance `path`,
a local `component` ID and optionally a `port` and a plain-text `message`.
To let the user check a claim, add `cases` containing the array accepted by
`check_vectors` or the sequence accepted by `check_timing`. The selected
definition supplies the circuit name. Each watch needs an expectation.

The request validates the address and interface. It cannot navigate, start
a simulation, change a file or submit a measured value as evidence. The
window can retain the latest example for this revision after disconnect.
If the user opens it, the desktop checks the definition from its initial
state. The result is independent of the live instance and of the client's
message. An exported file wraps the data as `{"circuit":"main","cases":…}`.
For checks shared across drawings, use named pins rather than internal IDs.

## Optional edit suggestions

Read access starts with suggestions disabled. The user can enable them in the
connection menu. Check `proposals.enabled` and `proposals.pending` in the
inspection result before offering a change. Only one suggestion may be pending.
`propose_edits` stages a review for the visible definition. It does not edit the
open file or write to disk. The desktop displays matching static views, the
actual changed segments and properties, width conflicts and any supplied
checks. The change affects all instances of that definition.

To replace one receiving branch, supply e.g.
`"replaceInput":{"source":{"component":"c100_80","port":0},"target":{"component":"c240_80","port":1}}`
with the snapshot and reason. Use the zero-based port indices from
`trace_connections`. This form allows optional comparisons but cannot be
combined with explicit wires, removals or attributes. The host routes and
checks the bit connections before staging the same bounded wire review.
An ambiguous driver or branch, unresolved widths or an unsafe route fails
the request without modifying the document.

```json
{
  "snapshot": "<from inspect_circuit>",
  "reason": "Extend the open input wire to the gate port.",
  "removeWires": ["w0"],
  "wires": [[[100, 100], [180, 100]]],
  "vectors": [
    {"inputs": {"A": 0}, "expected": {"Y": 1}},
    {"inputs": {"A": 1}, "expected": {"Y": 0}}
  ]
}
```

Use the actual IDs, labels and coordinates from the inspected definition and
port trace. The single-line reason is limited to 180 characters. At most 32
existing wire segments are removed before adding up to 64 horizontal or
vertical segments on the 10-unit grid. Coordinates range from -100000 to
100000. To adjust properties, use `attributes` with entries like
`{"component":"c100_100","values":{"label":"A"}}`. Up to 12 existing,
unambiguously located built-in components are supported. Use `label`,
`facing`, Pin `threeState`, gate `inputs` or Constant `value` where applicable.
Supply up to 16 comparison `vectors`, each with at least one expected
output. Only the requested outputs are included in the review. A timing
`sequence` uses the same format as `check_timing`, with up to four ports,
16 pin assignments and 16 assertions in total. Each port needs an expectation.
Both kinds of comparison may accompany the same suggestion. Inputs and
watches must be valid on both versions. The desktop and MCP receipt show
all assertions with observations before and after. Each proposed vector
result in `checks.after.rows` lists `regressedOutputs`, the previously
correct outputs that no longer pass for that input, even if the original
row failed overall. Each entry in `timing.ports` includes `beforeAt` and
`afterAt` for the physical endpoint. A named watch retains `pin` or `driver`
and reports `component`, `port`, `afterComponent` and `afterPort`.
The copied test preserves batch boundaries and the original query for
fresh resolution. An unchanged port index on a resized
or rotated gate can now sample a different wire. A passing comparison
only covers those expectations. The user may reject a change that breaks
previously passing checks or does not meet their goals.

The pending ID is a receipt. Only a user action in the same desktop window
can apply or decline the reviewed change. Check `proposals.last` on the
next inspection for `applied`, `declined` or `expired`. An applied receipt records
the resulting revision and whether the project file was written. Compare
the revision with the current inspection to detect later changes or undo.
Standalone files keep the change in the draft. Files inside an open project
are saved automatically on apply and undo. The pending reply includes
`autoSaveOnApproval` and `hadUnsavedChanges`. When both are true the
desktop warns that approval also saves earlier edits on any page in this
file. Undo removes the suggestion and writes the earlier edits back.
A failed write leaves the change in the draft with a desktop warning.
Replacing the open project directory invalidates access even when the
same source remains reachable through a link. Automatic writes, including
Undo after a saved suggestion, check the project directory and the last
file written by the window. Save the draft elsewhere if either changed.

Use document Undo to reverse the approved suggestion. A grouped file restore
is a separate desktop action. It cannot remove a file from an old addition
record if its identity is missing or the file was replaced, even when the
bytes match after Undo. Restoring a prior version from disk invalidates any
pending review for the replaced source.

If the document is being simulated, the desktop shows the possible reset
of sequential state and waves. Approving the change uses the ordinary live
edit policy. Only the desktop sends the ID of the run it reviewed. An absent,
replaced or newer run fails this check without consuming the suggestion. Editing,
undoing, switching pages or instances, or withdrawing suggestion permission
invalidates the pending review.
Disconnecting discards it. No tool in this connection can stop a simulation,
approve, save or undo changes.

## Testing a change before review

Inspect the visible page. Require `proposals.previewOnly: true`,
`proposals.enabled: true` and `proposals.pending: null` before trying a
private change. An older server may only support immediate review.
Never retry a failed preview as a regular offer.

1. Send `propose_edits` with the ordinary snapshot, reason, patch and
   optional comparisons, adding `"previewOnly":true`. The desktop prepares
   the same patch and checks without notifying the user. A successful
   reply has `state: "private"`, `id`, `circuit`, `scope`, `document` and
   `revision`. Each connection can hold one private candidate or one
   pending suggestion at a time.
2. Pass the private ID as `candidate` on **every** call to
   `inspect_circuit`, `inspect_ports` and `run_experiment` for the
   candidate, including follow-up pages and run actions. Inspect its
   definitions again before selecting objects. Use its own snapshot
   tokens, scope, fragment and run handles. Omit `candidate` to address
   the original. The two designs have different document identifiers,
   even if the user later accepts that exact revision. The candidate
   cannot issue live commands, point to an object on screen, propose
   another edit or supply its own results as desktop checks.
3. Call `finish_preview` with `{"candidate":"…","action":"discard"}` to
   drop it, or `{"candidate":"…","action":"submit"}` to offer the exact
   prepared change for review. Both operations end the candidate and
   all its runs. A successful submission returns the regular pending
   receipt with a new ID. Only the desktop's own comparisons appear
   in that review. Approval, saving and Undo follow the same rules as
   for immediate suggestions.

A change of page or instance, a design edit, a save, revocation of
suggestion permission or a disconnection invalidates the candidate.
The same source and dependency checks apply before submission. On
failure, obtain a fresh inspection before preparing another change.
