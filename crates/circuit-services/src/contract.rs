//! Public program operations. Transport-independent minimum request and
//! response shapes. Representation-specific checks (including cross-field
//! invariants) belong to the document, simulator and host.
use serde::Serialize;

#[derive(Serialize)]
pub struct Operation {
    pub scope: &'static str,
    pub required: &'static [&'static str],
    pub result: &'static str,
}

/// Single source for both program transports. A name changing the meaning of
/// an existing call must be introduced as a new operation (e.g. route).
pub const VERSION: u32 = 1;
pub fn operations() -> std::collections::BTreeMap<&'static str, Operation> {
    let mut map = std::collections::BTreeMap::new();
    let mut add = |scope, names: &'static str, required: &'static [&'static str], result| {
        for name in names.split_whitespace() {
            assert!(
                map.insert(
                    name,
                    Operation {
                        scope,
                        required,
                        result
                    }
                )
                .is_none()
            );
        }
    };
    add("file", "open newFromCircuit inspect", &["path"], "document");
    add("file", "new", &[], "document");
    add("file", "save undo redo", &["revision"], "document");
    add("file", "export", &["revision", "path"], "archive");
    add("discovery", "windows", &[], "array");
    add("discovery", "attach", &["target"], "document");
    add("discovery", "reference change", &["id"], "object");
    add("desktop", "signals", &["revision"], "object");
    add(
        "desktop",
        "show location",
        &["revision", "circuit", "focus"],
        "location",
    );
    add("desktop", "replace", &["revision", "xml"], "commit");
    add("document", "outline", &[], "outline");
    add("document", "source", &["revision"], "string");
    add("document", "fork", &["revision"], "fork");
    add(
        "snapshot",
        "picture observe symbol",
        &["revision", "circuit"],
        "object",
    );
    add(
        "snapshot",
        "fragment",
        &["revision", "circuit", "keep"],
        "object",
    );
    add(
        "snapshot",
        "properties",
        &["revision", "circuit", "component"],
        "object",
    );
    add("snapshot", "definitionHashes", &["revision"], "object");
    add(
        "snapshot",
        "romWords",
        &["revision", "circuit", "component"],
        "array",
    );
    add("snapshot", "start", &["revision", "circuit"], "sample");
    add("run", "read reset", &["run"], "sample");
    add("run", "tick", &["run", "count"], "sample");
    add("run", "set", &["run", "values"], "sample");
    add("run", "until", &["run", "signal", "limit"], "sample");
    add(
        "snapshot",
        "render",
        &["revision", "circuit", "format", "scale"],
        "object",
    );
    add(
        "run",
        "renderRun",
        &["run", "circuit", "format", "scale"],
        "object",
    );
    add("run", "device", &["run", "target"], "reading");
    add("run", "stop", &["run"], "stopped");
    add("draft", "draftSource", &["revision", "draft"], "string");
    add(
        "draft",
        "draftPicture",
        &["revision", "draft", "circuit"],
        "object",
    );
    add("draft", "discard", &["draft"], "null");
    add("draft", "apply", &["draft", "revision", "title"], "commit");
    add(
        "draft",
        "importImage",
        &["revision", "draft", "data"],
        "string",
    );
    add(
        "draft",
        "route",
        &["revision", "draft", "circuit", "connections"],
        "patch",
    );
    add(
        "draft",
        "edit",
        &["revision", "draft", "circuit", "edit"],
        "patch",
    );
    add(
        "draft",
        "draw",
        &["revision", "draft", "circuit", "edits"],
        "patch",
    );
    add(
        "draft",
        "loadRom",
        &["revision", "draft", "circuit", "component", "words"],
        "patch",
    );
    add(
        "draft",
        "specialize",
        &["revision", "draft", "circuit", "component", "name"],
        "patch",
    );
    add(
        "draft",
        "setSymbol",
        &["revision", "draft", "circuit", "symbol"],
        "patch",
    );
    add(
        "draft",
        "specializePath",
        &["revision", "draft", "circuit", "component", "name", "path"],
        "patch",
    );
    add(
        "draft",
        "insertAfter",
        &["revision", "draft", "circuit", "source", "input", "output"],
        "patch",
    );
    add(
        "draft",
        "insertBefore",
        &[
            "revision", "draft", "circuit", "target", "edit", "entry", "output",
        ],
        "patch",
    );
    add(
        "draft",
        "importCircuit",
        &["revision", "draft", "circuit", "path"],
        "patch",
    );
    add(
        "draft",
        "extract",
        &[
            "revision", "draft", "circuit", "keep", "pins", "name", "preview",
        ],
        "patch",
    );
    map
}

pub fn results() -> std::collections::BTreeMap<&'static str, &'static [&'static str]> {
    // "commit" may return a successful receipt even when the workspace
    // changed before refresh. Never replay a write to recover that view.
    std::collections::BTreeMap::from([
        ("document", &["id", "revision", "main", "circuits"][..]),
        (
            "patch",
            &["id", "base", "revision", "circuits", "order"][..],
        ),
        (
            "sample",
            &["run", "ticks", "signals", "revision", "engine", "clocked"][..],
        ),
        (
            "reading",
            &["run", "ticks", "revision", "engine", "supported", "values"][..],
        ),
        ("fork", &["id", "view"][..]),
        ("location", &["url"][..]),
        ("archive", &["entry", "artifactSha256"][..]),
    ])
}
