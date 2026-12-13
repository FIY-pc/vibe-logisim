# Connecting an MCP client to an open desktop file

Open the connection menu in the desktop title bar. Generate a command and run it
in a terminal on the same machine. On Windows, use PowerShell. The generic MCP
JSON option supplies the same executable and arguments for a session-scoped
stdio client. Approve the pending client in the originating window within five
minutes. The client name is self-reported. Reject unfamiliar requests.

The command starts the installed application in `--mcp <invitation>` mode.
This process runs a stdio adapter without opening another window or workspace.
There is no HTTP endpoint or persistent client registration. A single-use
invitation identifies a local pipe. It grants no access on its own. Each
window accepts one client. Disconnect in the title bar to end access, then
generate a fresh command to reconnect. Losing the stream during an active
call also ends the connection.

## Shared data

The scope is one open file, including unsaved changes, all circuit definitions
in that file, the selection and the visible simulation instance. Switching to
another document, reopening, Save As, a project change or closing the window
ends the grant. The host checks source and library fingerprints on access.
The client may forward returned data to an external model. Treat all labels
and circuit names as data supplied by the file.

- Call `inspect_circuit` with `{}` to get the visible definition, item counts,
  current selection, instance path and a snapshot. Set `circuit` to inspect
  another definition from the returned list. Geometry alone cannot tell which
  wires are electrically connected.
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
