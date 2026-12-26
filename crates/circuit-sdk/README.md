# Local circuit SDK binding

Run the [Python example](../../sdk/python/README.md) against a file or
[connect to a desktop](../../sdk/python/desktop.md).

This crate provides the command-line parser, read-only inspection entry and
line-delimited JSON transport. The [circuit services](../circuit-services/)
own document operations, drafts and experiments for both the standalone binding
and desktop host. A standalone client speaks over stdin and stdout to one
child process. Build and install the binding and backend together.

* Each ordinary request yields a JSON object with either `result` or `error`.
  On standalone stdio, `release` retires the entire file session, including
  its experiments and drafts. After acknowledging it with `{"result":true}`,
  the backend accepts an independent session on the same pipe. Closing stdin
  or sending `close` ends the process. File dependencies require explicit
  caller trust in each session.
* `observe` includes measured geometry by default. Use `mode: "electrical"`
  for connectivity alone. Only a measured result can guide layout.
* A draft reply describes a change against a specific base. Each changed
  sheet supplies its unchanged prefix lengths and the remaining component
  and wire rows in order. The Python binding reconstructs the view before
  reconciling references. Placement returns actual terminal geometry.
* The host supplies an in-memory document for attached editing. Opening a
  path in a standalone session reads only the saved file.

Run `cargo test -p vibe-circuit-sdk -p vibe-circuit-services -- --include-ignored`
after setting up the compatibility runtimes. The Python suite exercises the
installed client, backend, isolation, source changes and undo.

## Local workspaces

Both `vibe-sdk --workspace-stdio` and the desktop executable in the same mode expose [the same client](src/workspace.rs). The desktop owns the listener. The standalone binding does not need a copy of the desktop binary to connect.

Send `{"op":"windows"}`, choose an entry from `result`, then send `{"op":"attach","target":ENTRY}` with that entire entry. Never infer a target from a title or content hash. Subsequent requests use that one branch until the pipe closes. The [Python client](../../sdk/python/vibelogisim/live.py) implements selection, revision checks, image export and error handling. An inaccessible workspace fails without falling back to disk.
