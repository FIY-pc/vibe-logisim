# Shared circuit operations

Both the [desktop host](../workbench-host/) and the [command-line binding](../circuit-sdk/)
use this library. Each manages its own documents. They share the editing,
connection checks, isolated experiments, and packaging implementations.

## Who manages the document?

* `Workspace::new()` starts empty. Open an existing file or create a project.
  A standalone session owns its source stamps, pending image imports and save
  destination. File writes require an explicit save or export.
* `Workspace::from_document_with_launcher` takes an admitted workbench document
  and uses the host's runtime installation. The branch includes unsaved edits
  and uses the document's original base directory to resolve libraries. Its
  draft operations cannot import from another file, save, or export. Compare
  `libraries()` with the host's approved dependency snapshot before use.
* Both accept the same draft and experiment requests. A standalone session
  applies a draft to its document in one undo step. A host uses `prepared()`
  to seal the exact tested draft for its own transaction. The host checks the
  document instance, revision occurrence and dependencies at publication and
  owns undo history, auto-save, and live simulation updates.
* `Experiments` manages independent runs bound to specific revisions. Engine
  selection happens only at startup. A timed wait measures settled ticks of
  that engine. A worker failure cannot switch engines or replay the run.
  Call `shutdown()` when the session ends, including after a transport failure.

See the [workspace tests](tests/workspace.rs) for the same edit performed
through both paths and for the consequences of undo or dependency replacement.
Run `cargo test -p vibe-circuit-services -- --include-ignored` with the
compatibility runtimes installed to include JVM comparisons and bus rewiring.

A private run accepts `device` with its run handle and a target containing
`path` (placement IDs from the launch circuit), `component`, and `kind`.
Memory requests include word offset and count (1–128). Display, matrix and
register bank reads are ordered binary strings. Results identify the engine,
revision, run and current stable tick. Unsupported targets have
`supported: false`. A supported display with no valid trigger has null
`values`. Individual unconnected inputs are null entries. These reads
neither settle nor tick. The next input can change a device at the same tick.

Drive aliases may identify a root input or button by ID, or a nested button
by a placement path with the button ID appended. Only root input pins can
receive power-on values.
