# Connecting an MCP client to an open desktop file

Open the connection menu in the desktop title bar. The desktop connection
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
indices with `trace_connections`. A watch identifies a component and one
of its ports. No wire ID or program, memory, reset or live-run commands
are accepted. Provide all initial input values by pin label. Input pins
must have unique names and widths of 1–32 bits.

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
step 0) then propagate one by one in list order before the sample. To set
an input before an edge on step 3, change it on step 2. The number of edges
depends on the clock settings. Watch the clock port alongside the data.

Request 1–128 steps, 1–12 distinct ports and at most 512 port samples
including step 0. Provide up to 64 events (one per input per step) and
64 expectations (one per port per step). Samples key signals by
`component:port`. `checks` lists the expectations in time order. Undefined
values and oscillating samples fail assertions. The first oscillation stops
the trace immediately, even between two events on the same step. The sample
at that step shows the unstable state. A trace ending early has
status `incomplete`, with any remaining assertions marked `unreached`.
A completed trace with no assertions is `unchecked`. A pass covers only the
specified values. The same 64 KiB reply budget applies.

## Optional edit suggestions

Read access starts with suggestions disabled. The user can enable them in the
connection menu. Check `proposals.enabled` and `proposals.pending` in the
inspection result before offering a change. Only one suggestion may be pending.
`propose_edits` stages a review for the visible definition. It does not edit the
open file or write to disk. The desktop displays matching static views, the
actual changed segments and properties, width conflicts and any supplied
checks. The change affects all instances of that definition.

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
16 input events and 16 assertions in total. Each port needs an expectation.
Both kinds of comparison may accompany the same suggestion. Inputs and
watches must be valid on both versions. The desktop and MCP receipt show
all assertions with observations before and after. Each proposed vector
result in `checks.after.rows` lists `regressedOutputs`, the previously
correct outputs that no longer pass for that input, even if the original
row failed overall. Each entry in `timing.ports` includes `beforeAt` and
`afterAt` for the physical endpoint. An unchanged port index on a resized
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

The desktop blocks application while the file is being simulated. Closing the
review and stopping the run keeps the current instance selected. Reopen the
review to apply the same suggestion if its target is still current. Editing,
undoing, switching pages or instances, or withdrawing suggestion permission
invalidates the pending review.
Disconnecting discards it. No tool in this connection can stop a simulation,
approve, save or undo changes.
