//! The Logisim process boundary. No Python or desktop APIs are required.
mod builtin;
pub use builtin::schematic;
mod library_destination;
mod observation;
pub use library_destination::LibraryPaths;
pub mod evaluation;
mod opening;
pub use opening::IdleWorker;
mod placement;
mod process;
pub use placement::{Placements, component_attributes, component_values, serialized_component};
pub mod rewire;
mod rom;
pub use rom::{encode_rom, rom_words};
pub mod interface_change;
pub mod routing;
mod runtime;
pub mod simulation;
pub mod timing;
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use process::{StderrCapture, exit_failure, java_path};
pub use runtime::{LEGACY_RUNTIME, Launcher, RuntimeFacts, RuntimeKind};
use serde_json::{Value, json, value::RawValue};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin},
};
use vibe_circuit_document::{FileStamp, Point, Revision, WireEdit, digest};
use xmltree::{Element, XMLNode};
#[derive(Clone, Copy)]
pub struct Viewport {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}
type Result<T> = std::result::Result<T, String>;

/// Which component a `symbols` item records.
#[derive(Clone, Debug)]
pub enum SymbolSource {
    /// The circuit's component with this id.
    Placed { id: String },
    /// One made at (0, 0) from tool `name` of library `library` (none: the
    /// file's circuits) with these attributes, as `template` makes it.
    Made {
        library: Option<String>,
        name: String,
        attributes: BTreeMap<String, String>,
    },
}

/// What a `connections` read starts from (README, Connections).
#[derive(Clone, Debug, Default)]
pub struct ConnectionSeeds {
    /// Component ids.
    pub components: Vec<String>,
    /// Wire ids.
    pub wires: Vec<String>,
    /// Every component with an end within `radius` of the point.
    pub point: Option<(Point, f64)>,
}

pub fn xml(tag: &str, attrs: &[(&str, String)], children: Vec<Element>) -> Element {
    let mut node = Element::new(tag);
    for (k, v) in attrs {
        node.attributes.insert(k.to_string(), v.clone());
    }
    node.children = children.into_iter().map(XMLNode::Element).collect();
    node
}
pub fn encode_xml(node: &Element) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    node.write(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}
pub fn xml_json(node: &Element) -> Value {
    json!({"tag":node.name,"attributes":node.attributes,"text":node.get_text().map(|s|s.into_owned()),"children":node.children.iter().filter_map(XMLNode::as_element).map(xml_json).collect::<Vec<_>>()})
}

/// The documents a worker keeps loaded (CircuitWorker).
const HELD: usize = 3;

/// A worker's answer to one request.
enum Reply {
    Ok(Vec<u8>),
    /// The operation failed; the message says why.
    Error(String),
    /// The worker does not hold what the request builds on.
    Reload,
}

/// How a request brought its revision to the worker.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Sent {
    /// The worker held it.
    Held,
    /// As the change from the revision the worker held.
    Change,
    /// Whole.
    Load,
}

/// Why a request failed: the operation (the worker carries on) or the
/// exchange with the process (it is dropped).
enum Failure {
    Operation(String),
    Exchange(String),
}

struct Worker {
    child: Child,
    stderr: StderrCapture,
    input: ChildStdin,
    lines: Lines<BufReader<tokio::process::ChildStdout>>,
    runtime: PathBuf,
    installation: Option<opening::Installation>,
    dependencies: LibrarySnapshot,
    /// Set while a reply is owed. A caller dropped mid-request leaves it set, and
    /// the unread reply would be taken by the next request.
    awaiting: bool,
    /// The revisions the worker holds, least recently used first; it drops
    /// the least recently used beyond `HELD`, as this list does.
    held: Vec<Revision>,
}
impl Worker {
    async fn receive(&mut self, starting: bool) -> Result<Reply> {
        let line = tokio::time::timeout(Duration::from_secs(60), self.lines.next_line())
            .await
            .map_err(|_| "Logisim 响应超时，请重试")?
            .map_err(|e| e.to_string())?;
        let Some(line) = line else {
            return Err(exit_failure(
                &mut self.child,
                &mut self.stderr,
                if starting {
                    "Logisim 启动握手前退出"
                } else {
                    "Logisim 处理请求时退出"
                },
            )
            .await);
        };
        if line.len() > 48_000_000 {
            return Err("Logisim 响应超过限制".into());
        }
        let (status, payload) = line.split_once('\t').ok_or("无效的 Logisim 响应")?;
        // A worker started with timing enabled appends its phases as a third field.
        let (payload, phases) = payload.split_once('\t').unwrap_or((payload, ""));
        timing::record_java(phases);
        let _decode = timing::span("native.decode");
        let bytes = B64.decode(payload).map_err(|e| e.to_string())?;
        Ok(match status {
            "ok" => Reply::Ok(bytes),
            "reload" => Reply::Reload,
            _ => Reply::Error(String::from_utf8_lossy(&bytes).into_owned()),
        })
    }

    async fn exchange(&mut self, line: &str) -> Result<Reply> {
        self.awaiting = true;
        self.input
            .write_all(line.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        self.input.flush().await.map_err(|e| e.to_string())?;
        let reply = self.receive(false).await?;
        self.awaiting = false;
        Ok(reply)
    }

    /// The request line for `operation` on `revision` (README, Worker
    /// protocol): nothing more when the worker holds the revision, the change
    /// from the revision it holds when that is only components and wires of
    /// circuits, the whole document otherwise or when `whole`.
    fn line(
        &self,
        revision: &Revision,
        operation: &Element,
        whole: bool,
    ) -> Result<(String, Sent)> {
        let held = self
            .held
            .iter()
            .find(|held| {
                held.document() == revision.document()
                    && held.name() == revision.name()
                    && held.directory() == revision.directory()
            })
            .filter(|_| !whole);
        let (body, text, sent) = match held {
            Some(held) if held.revision() == revision.revision() => (None, None, Sent::Held),
            held => match held.and_then(|held| {
                let changes = held.changes(revision)?;
                let text = revision.change_text(&changes)?;
                Some((change(held, &changes), text))
            }) {
                Some((body, text)) => (
                    Some(body),
                    Some(std::borrow::Cow::Owned(text.into_bytes())),
                    Sent::Change,
                ),
                None => (
                    Some(load(revision)?),
                    Some(std::borrow::Cow::Borrowed(revision.bytes())),
                    Sent::Load,
                ),
            },
        };
        let mut request = xml(
            "request",
            &[
                ("document", revision.document().into()),
                ("revision", revision.revision().into()),
            ],
            body.into_iter().collect(),
        );
        if self.held.is_empty()
            && matches!(sent, Sent::Load)
            && opening::prepare_fonts(revision, operation)
        {
            request
                .attributes
                .insert("prepareFonts".into(), "true".into());
        }
        request.children.push(XMLNode::Element(operation.clone()));
        let mut line = B64.encode(encode_xml(&request)?);
        if let Some(text) = text {
            line.push('\t');
            B64.encode_string(&*text, &mut line);
        }
        line.push('\n');
        Ok((line, sent))
    }

    /// Records that the worker holds `revision` now, as its latest document.
    fn hold(&mut self, revision: &Revision) {
        self.forget(revision.document());
        self.held.push(revision.clone());
        if self.held.len() > HELD {
            self.held.remove(0);
        }
    }
    fn forget(&mut self, document: &str) {
        self.held.retain(|held| held.document() != document);
    }

    /// Answers `operation` on `revision`, loading the revision whole when the
    /// worker cannot build it from what it holds.
    async fn answer(
        &mut self,
        revision: &Revision,
        operation: &Element,
    ) -> std::result::Result<Vec<u8>, Failure> {
        let mut whole = false;
        loop {
            let encode = timing::span("native.encode");
            let (line, sent) = self
                .line(revision, operation, whole)
                .map_err(Failure::Operation)?;
            drop(encode);
            let roundtrip = timing::span("native.roundtrip");
            let reply = self.exchange(&line).await.map_err(Failure::Exchange)?;
            drop(roundtrip);
            match reply {
                Reply::Ok(bytes) => {
                    self.hold(revision);
                    return Ok(bytes);
                }
                Reply::Error(message) => {
                    // A load that failed leaves the worker without the
                    // document; a change it took or a held revision stays.
                    if sent == Sent::Load {
                        self.forget(revision.document());
                    } else {
                        self.hold(revision);
                    }
                    return Err(Failure::Operation(message));
                }
                Reply::Reload if sent != Sent::Load => {
                    self.forget(revision.document());
                    whole = true;
                }
                Reply::Reload => {
                    return Err(Failure::Exchange("Logisim 没有载入这个修订".into()));
                }
            }
        }
    }
}

/// `<load name directory>`: the file's name and folder (relative libraries
/// resolve there), its `<lib>` names in order, and each circuit's component
/// ids in element order and wires in file order.
fn load(revision: &Revision) -> Result<Element> {
    let mut children: Vec<Element> = revision
        .libraries()
        .into_iter()
        .map(|(name, _)| xml("lib", &[("name", name)], vec![]))
        .collect();
    for circuit in revision.circuits().map_err(|e| e.to_string())? {
        children.push(xml(
            "circuit",
            &[
                ("name", circuit.name),
                ("components", circuit.components.join(" ")),
                ("wires", wires(circuit.wires.iter().map(|w| (w.from, w.to)))),
            ],
            vec![],
        ));
    }
    Ok(xml(
        "load",
        &[
            ("name", revision.name().into()),
            (
                "directory",
                revision
                    .directory()
                    .map(|d| java_path(d).to_string_lossy().into_owned())
                    .unwrap_or_default(),
            ),
        ],
        children,
    ))
}

/// `<change base>`: per changed circuit, the component ids that go, the ids
/// that come (their elements are the request's text) and the wires after it.
fn change(base: &Revision, changes: &[vibe_circuit_document::CircuitChange]) -> Element {
    xml(
        "change",
        &[("base", base.revision().into())],
        changes
            .iter()
            .map(|change| {
                xml(
                    "circuit",
                    &[
                        ("name", change.name.clone()),
                        ("remove", change.removed.join(" ")),
                        (
                            "add",
                            change
                                .added
                                .iter()
                                .map(|(id, _)| id.as_str())
                                .collect::<Vec<_>>()
                                .join(" "),
                        ),
                        ("wires", wires(change.wires.iter().map(|w| (w.from, w.to)))),
                    ],
                    vec![],
                )
            })
            .collect(),
    )
}

/// Wires as the worker reads them: `x0,y0,x1,y1` separated by spaces.
fn wires(wires: impl Iterator<Item = (Point, Point)>) -> String {
    let mut text = String::new();
    for (from, to) in wires {
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&format!("{},{},{},{}", from.x, from.y, to.x, to.y));
    }
    text
}

/// What Logisim's move gesture makes of a move: the document wires it takes
/// out and the segments it adds, at their place after the move, and the
/// places (before the move) where a moved end touched something it found no
/// route back to.
#[derive(Clone, Debug, Default)]
pub struct MoveResult {
    pub wires: WireEdit,
    /// Real component ports under shared endpoints after the translation.
    pub ports: Vec<Point>,
    pub unconnected: Vec<Point>,
}

pub struct Native {
    evaluation: Option<evaluation::Cached>,
    observation: Option<observation::Cached>,
    launcher: Launcher,
    worker: Option<Worker>,
    idle: Option<IdleWorker>,
    opening: Option<opening::Opening>,
    observed_version: Option<String>,
    files: LibraryCache,
}

/// A library file as a request last read it. Libraries rarely change, so a
/// cached scan reads again on a change of file identity or metadata.
struct Known {
    stamp: FileStamp,
    digest: String,
    /// The `desc` of each top-level `<lib>` of a circuit file.
    libraries: Option<Vec<String>>,
}
/// Process-local identity of the loaded library graph. Persistent
/// artifacts keep their portable content fingerprints. A live grant or
/// worker must also distinguish replacement by a byte-identical file.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LibrarySnapshot {
    paths: LibraryPaths,
    contents: BTreeMap<PathBuf, String>,
    files: BTreeMap<PathBuf, FileStamp>,
    // A rebase may change path spelling. Keep each resolved edge in
    // traversal order, including duplicate references to the same file.
    resolved: Vec<(PathBuf, String)>,
    jar_digests: Vec<String>,
}
impl LibrarySnapshot {
    /// Byte identities of executable libraries, including transitive imports.
    /// Descriptor kind, rather than suffix, determines whether Java will load code.
    pub fn jar_digests(&self) -> &[String] {
        &self.jar_digests
    }

    /// Ordered library content identity, independent of local paths and timestamps.
    pub fn fingerprint(&self) -> String {
        let mut bytes = Vec::new();
        for (_, hash) in &self.resolved {
            bytes.extend_from_slice(hash.as_bytes());
            bytes.push(0);
        }
        digest(&bytes)
    }

    pub fn read(revision: &Revision) -> Result<Self> {
        LibraryCache::default().snapshot(revision)
    }
    // The target may be unchanged even though an ancestor symlink
    // briefly pointed to a different library. Track just links, without
    // invalidating a run on ordinary directory or sibling file changes.
    fn record_links(&mut self, path: &Path) -> Result<()> {
        let mut pending = vec![path.to_owned()];
        let mut visited = BTreeSet::new();
        while let Some(path) = pending.pop() {
            for entry in path.ancestors().take_while(|p| p.parent().is_some()) {
                if !visited.insert(entry.to_owned()) {
                    break;
                }
                let metadata = std::fs::symlink_metadata(entry).map_err(|e| e.to_string())?;
                #[cfg(unix)]
                let is_link = metadata.is_symlink();
                #[cfg(windows)]
                let is_link = {
                    use std::os::windows::fs::MetadataExt;
                    // FILE_ATTRIBUTE_REPARSE_POINT also covers junctions.
                    metadata.file_attributes() & 0x400 != 0
                };
                if is_link {
                    // Save As can introduce ../ before an unchanged
                    // link. Resolve its parent, never the link itself.
                    let parent = entry.parent().unwrap();
                    let name = entry.file_name().ok_or("无效的组件库链接")?;
                    let key = parent.canonicalize().map_err(|e| e.to_string())?.join(name);
                    self.files
                        .insert(key, FileStamp::entry(entry).map_err(|e| e.to_string())?);
                    if let Ok(target) = std::fs::read_link(entry) {
                        pending.push(parent.join(target));
                    }
                    if pending.len() > 64 || visited.len() > 4096 {
                        return Err("外部组件库链接层数超过限制".into());
                    }
                }
            }
        }
        Ok(())
    }
    /// True when both closures resolve completely to the same targets and contents.
    pub fn same_targets(&self, other: &Self) -> bool {
        self.complete()
            && other.complete()
            && self.files == other.files
            && self.resolved == other.resolved
    }

    pub fn complete(&self) -> bool {
        !self
            .contents
            .values()
            .any(|fingerprint| fingerprint == "missing")
    }
}
/// A per-owner cache for repeated scans. For a conditional write use
/// `revision_dependencies` to re-read the bytes regardless of file stamps.
#[derive(Default)]
pub struct LibraryCache(HashMap<PathBuf, Known>);
impl LibraryCache {
    pub fn scan(&mut self, revision: &Revision) -> Result<BTreeMap<PathBuf, String>> {
        Ok(self.snapshot(revision)?.contents)
    }
    fn snapshot(&mut self, revision: &Revision) -> Result<LibrarySnapshot> {
        let descs = revision
            .libraries()
            .into_iter()
            .map(|(_, desc)| desc)
            .collect();
        self.dependencies(revision.directory(), descs)
    }

    fn get(&mut self, path: &Path, circuit: bool) -> Result<&Known> {
        let stamp = FileStamp::at(path).map_err(|e| e.to_string())?;
        if !self
            .0
            .get(path)
            .is_some_and(|known| known.stamp == stamp && (!circuit || known.libraries.is_some()))
        {
            let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
            if stamp != FileStamp::at(path).map_err(|e| e.to_string())? {
                return Err("读取时组件库已改变，请重试。".into());
            }
            let known = Known {
                stamp,
                digest: digest(&bytes),
                libraries: circuit.then(|| library_descriptors(&bytes)).transpose()?,
            };
            if self.0.len() >= 256 {
                self.0.clear();
            }
            self.0.insert(path.to_path_buf(), known);
        }
        Ok(&self.0[path])
    }
    /// The library files that the descriptors `descs`, read in `directory`,
    /// load, with the digest of each, and the libraries of the circuit files
    /// among them, resolved the way the native loader does. A file that
    /// cannot be found is recorded as `missing`.
    fn dependencies(
        &mut self,
        directory: Option<&Path>,
        descs: Vec<String>,
    ) -> Result<LibrarySnapshot> {
        let mut snapshot = LibrarySnapshot::default();
        snapshot.paths = LibraryPaths::scan(directory, descs, |path, circuit, found| {
            if !found {
                // Let the native loader resolve runtime-specific plugin
                // aliases and report missing files with its own context.
                snapshot.contents.insert(path.to_owned(), "missing".into());
                return Ok(None);
            }
            let target = path.canonicalize().map_err(|e| e.to_string())?;
            let known = self.get(&target, circuit)?;
            if !circuit {
                snapshot.jar_digests.push(known.digest.clone());
            }
            snapshot.files.insert(target.clone(), known.stamp.clone());
            snapshot
                .resolved
                .push((target.clone(), known.digest.clone()));
            let fingerprint = if path == target {
                known.digest.clone()
            } else {
                snapshot.record_links(path)?;
                format!(
                    "{}@{}",
                    known.digest,
                    digest(target.as_os_str().as_encoded_bytes())
                )
            };
            snapshot.contents.insert(path.to_owned(), fingerprint);
            Ok(known.libraries.clone())
        })?;
        Ok(snapshot)
    }
}
impl Native {
    pub fn new(root: PathBuf, state: PathBuf, runtime: Option<PathBuf>) -> Self {
        Self::with_launcher(Launcher::new(RuntimeFacts::new(root, runtime), state))
    }
    /// An editor process owner that shares runtime facts and bridge builds
    /// with other owners of the same launcher.
    pub fn with_launcher(launcher: Launcher) -> Self {
        Self {
            launcher,
            worker: None,
            idle: None,
            opening: None,
            evaluation: None,
            observation: None,
            observed_version: None,
            files: LibraryCache::default(),
        }
    }
    fn builtin(&self, revision: &Revision) -> bool {
        self.facts()
            .runtime_for_version(revision.source_version().as_deref())
            .is_err()
    }
    pub fn launcher(&self) -> &Launcher {
        &self.launcher
    }
    pub fn facts(&self) -> &RuntimeFacts {
        self.launcher.facts()
    }
    pub fn observed_version(&self) -> Option<&str> {
        self.observed_version.as_deref()
    }
    pub fn runtime(&self) -> Result<PathBuf> {
        self.facts().runtime()
    }
    pub fn status(&self) -> Value {
        self.facts().status()
    }
    async fn worker(&mut self, runtime: &Path) -> Result<&mut Worker> {
        if self.worker.as_mut().is_some_and(|w| {
            w.awaiting || w.child.try_wait().ok().flatten().is_some() || w.runtime != runtime
        }) {
            self.worker = None;
        }
        if self.worker.is_none() {
            let prepared = if let Some(idle) = self.idle.take() {
                idle.resume(&self.launcher, runtime).await
            } else if let Some(opening) = self.opening.take() {
                opening.claim(runtime).await
            } else {
                None
            };
            let (worker, version) = match prepared {
                Some(ready) => ready,
                None => {
                    let classes = self.launcher.classes(runtime).await?;
                    let hash = digest(&std::fs::read(runtime).map_err(|e| e.to_string())?);
                    Worker::start(&self.launcher, runtime, &classes, &hash).await?
                }
            };
            if let Some(version) = version {
                self.facts().record_version(version.clone());
                self.observed_version = Some(version);
            }
            self.worker = Some(worker);
        }
        Ok(self.worker.as_mut().unwrap())
    }
    /// Prime the next native request with fresh file contents, even if the
    /// platform cannot distinguish two saves by their metadata.
    pub fn refresh_dependencies(
        &mut self,
        revision: &Revision,
    ) -> Result<BTreeMap<PathBuf, String>> {
        Ok(self.refresh_snapshot(revision)?.contents)
    }
    /// Refresh both byte digests and the identities of the files being used.
    pub fn refresh_snapshot(&mut self, revision: &Revision) -> Result<LibrarySnapshot> {
        self.files = LibraryCache::default();
        self.files.snapshot(revision)
    }
    /// Answers `operation` on `revision`. The worker is brought to the
    /// revision on the way, from what it holds or whole, in the same round
    /// trip; nothing is written to disk.
    pub async fn request(&mut self, revision: &Revision, operation: Element) -> Result<Vec<u8>> {
        let (runtime, _) = self
            .facts()
            .runtime_for_version(revision.source_version().as_deref())?;
        let scan = timing::span("native.dependencies");
        let dependencies = self.files.snapshot(revision)?;
        drop(scan);
        // Logisim's LibraryManager also caches external files globally. Drop the
        // process when dependencies change, so geometry and verification cannot
        // disagree with a newly started interactive simulation.
        if self
            .worker
            .as_ref()
            .is_some_and(|worker| worker.dependencies != dependencies)
        {
            self.worker = None;
        }
        if self.idle.is_some()
            && (dependencies != LibrarySnapshot::default()
                || revision
                    .libraries()
                    .iter()
                    .any(|(_, d)| !d.starts_with('#')))
        {
            self.idle = None;
        }
        let worker = self.worker(&runtime).await?;
        worker.dependencies = dependencies;
        match worker.answer(revision, &operation).await {
            Ok(bytes) => Ok(bytes),
            Err(Failure::Operation(message)) => Err(message),
            Err(Failure::Exchange(message)) => {
                self.worker = None;
                Err(message)
            }
        }
    }
    /// The observation of one circuit as the JSON the worker wrote.
    async fn observe_bytes(&mut self, revision: &Revision, circuit: &str) -> Result<Vec<u8>> {
        self.request(
            revision,
            xml("observe", &[("circuit", circuit.into())], vec![]),
        )
        .await
    }
    pub async fn observe(&mut self, revision: &Revision, circuit: &str) -> Result<Value> {
        let bytes = self.observe_bytes(revision, circuit).await?;
        let _parse = timing::span("native.json");
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())
    }
    /// The observation as JSON text, checked but not parsed, for callers that
    /// pass it on whole.
    pub async fn observe_raw(
        &mut self,
        revision: &Revision,
        circuit: &str,
    ) -> Result<Box<RawValue>> {
        let bytes = self.observe_bytes(revision, circuit).await?;
        let _check = timing::span("native.json");
        let text = String::from_utf8(bytes).map_err(|e| e.to_string())?;
        RawValue::from_string(text).map_err(|e| e.to_string())
    }
    /// The vector picture of each item's component, in order, and the points
    /// of the circuit's wire bundles whose widths disagree, as the JSON the
    /// worker wrote: `{symbols: [{bounds, ink, ports, ops} | {error, requiredRuntime?}],
    /// widthErrors: [[x, y]]}` (README, Symbols).
    pub async fn symbols(
        &mut self,
        revision: &Revision,
        circuit: &str,
        items: &[SymbolSource],
    ) -> Result<Box<RawValue>> {
        if let Some(result) =
            self.editor_read(revision, |lib| lib.symbols(revision, circuit, items))
        {
            return result;
        }
        let made = items
            .iter()
            .any(|item| matches!(item, SymbolSource::Made { .. }));
        let mut children = if made { libraries(revision) } else { vec![] };
        children.extend(items.iter().map(|item| {
            match item {
                SymbolSource::Placed { id } => xml("symbol", &[("id", id.clone())], vec![]),
                SymbolSource::Made {
                    library,
                    name,
                    attributes,
                } => xml(
                    "symbol",
                    &[
                        ("library", library.clone().unwrap_or_default()),
                        ("tool", name.clone()),
                    ],
                    attributes
                        .iter()
                        .map(|(name, value)| {
                            xml(
                                "set",
                                &[("name", name.clone()), ("value", value.clone())],
                                vec![],
                            )
                        })
                        .collect(),
                ),
            }
        }));
        let bytes = self
            .request(
                revision,
                xml("symbols", &[("circuit", circuit.into())], children),
            )
            .await?;
        let text = String::from_utf8(bytes).map_err(|e| e.to_string())?;
        RawValue::from_string(text).map_err(|e| e.to_string())
    }
    /// The connections of chosen objects of one circuit, as the JSON the
    /// worker wrote: `{focus: {components, wires, wireBundles, bitNets}}`,
    /// the bit nets the seeds are on with every component end on them and
    /// the wire bundles and wires they pass through (README, Connections).
    pub async fn connections(
        &mut self,
        revision: &Revision,
        circuit: &str,
        seeds: &ConnectionSeeds,
    ) -> Result<Box<RawValue>> {
        let mut children = Vec::new();
        if let Some(result) = self.editor_read(revision, |lib| {
            lib.sheet(revision, circuit)?.connections(seeds)
        }) {
            return result;
        }
        for id in &seeds.components {
            children.push(xml("component", &[("id", id.clone())], vec![]));
        }
        for id in &seeds.wires {
            children.push(xml("wire", &[("id", id.clone())], vec![]));
        }
        if let Some((at, radius)) = seeds.point {
            children.push(xml(
                "point",
                &[
                    ("x", at.x.to_string()),
                    ("y", at.y.to_string()),
                    ("radius", radius.to_string()),
                ],
                vec![],
            ));
        }
        let bytes = self
            .request(
                revision,
                xml("connections", &[("circuit", circuit.into())], children),
            )
            .await?;
        let text = String::from_utf8(bytes).map_err(|e| e.to_string())?;
        RawValue::from_string(text).map_err(|e| e.to_string())
    }
    /// The wires that keep a move's ends connected, as Logisim's select tool
    /// finds them when the mouse is released (README, Moves). `ids` are
    /// component and wire ids (`w<k>`); with `connect` false the move keeps
    /// no connection (Logisim's shift-drag) and the answer is empty.
    pub async fn moves(
        &mut self,
        revision: &Revision,
        circuit: &str,
        ids: &[String],
        delta: Point,
        connect: bool,
    ) -> Result<MoveResult> {
        if let Some(result) = self.editor_read(revision, |lib| {
            lib.moves(revision, circuit, ids, delta, connect)
        }) {
            return result;
        }
        let is_wire = |id: &&String| {
            id.strip_prefix('w')
                .is_some_and(|k| !k.is_empty() && k.bytes().all(|b| b.is_ascii_digit()))
        };
        let wires: Vec<&str> = ids.iter().filter(is_wire).map(String::as_str).collect();
        let components: Vec<&str> = ids
            .iter()
            .filter(|id| !is_wire(id))
            .map(String::as_str)
            .collect();
        let bytes = self
            .request(
                revision,
                xml(
                    "move",
                    &[
                        ("circuit", circuit.into()),
                        ("dx", delta.x.to_string()),
                        ("dy", delta.y.to_string()),
                        ("connect", connect.to_string()),
                        ("components", components.join(" ")),
                        ("wires", wires.join(" ")),
                    ],
                    vec![],
                ),
            )
            .await?;
        #[derive(serde::Deserialize)]
        struct Moved {
            remove: Vec<String>,
            add: Vec<[i32; 4]>,
            unconnected: Vec<[i32; 2]>,
            ports: Vec<[i32; 2]>,
        }
        let moved: Moved = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        Ok(MoveResult {
            wires: WireEdit {
                removed: moved.remove,
                added: moved
                    .add
                    .into_iter()
                    .map(|[x0, y0, x1, y1]| (Point { x: x0, y: y0 }, Point { x: x1, y: y1 }))
                    .collect(),
            },
            ports: moved
                .ports
                .into_iter()
                .map(|[x, y]| Point { x, y })
                .collect(),
            unconnected: moved
                .unconnected
                .into_iter()
                .map(|[x, y]| Point { x, y })
                .collect(),
        })
    }
    /// The points of each circuit's wire bundles whose widths disagree, in
    /// the order asked; None for a circuit the file does not have.
    pub async fn width_errors(
        &mut self,
        revision: &Revision,
        circuits: &[String],
    ) -> Result<Vec<Option<Vec<[i32; 2]>>>> {
        if let Some(result) = self.editor_read(revision, |library| {
            circuits
                .iter()
                .map(|name| {
                    if revision.circuit(name).map_err(|e| e.to_string())?.is_none() {
                        return Ok(None);
                    }
                    Ok(Some(library.sheet(revision, name)?.width_errors()?))
                })
                .collect()
        }) {
            return result;
        }
        let children = circuits
            .iter()
            .map(|name| xml("circuit", &[("name", name.clone())], vec![]))
            .collect();
        let bytes = self
            .request(revision, xml("width-errors", &[], children))
            .await?;
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())
    }
    /// A circuit's interface as the runtime draws it: the `<interface>`
    /// element the worker wrote (README, Interfaces).
    pub async fn interface(&mut self, revision: &Revision, circuit: &str) -> Result<Element> {
        let bytes = self
            .request(
                revision,
                xml("interface", &[("circuit", circuit.into())], vec![]),
            )
            .await?;
        Element::parse(bytes.as_slice()).map_err(|e| e.to_string())
    }
    pub async fn catalog(&mut self, revision: &Revision, circuit: &str) -> Result<Value> {
        if let Err(reason) = self
            .facts()
            .runtime_for_version(revision.source_version().as_deref())
        {
            return Ok(self.without_reader(revision, reason)?.catalog(circuit));
        }
        if let Some(catalog) = self.packaged_catalog(revision, circuit) {
            return Ok(catalog);
        }
        let bytes = self
            .request(
                revision,
                xml(
                    "component-catalog",
                    &[("circuit", circuit.into())],
                    libraries(revision),
                ),
            )
            .await?;
        Ok(xml_json(
            &Element::parse(bytes.as_slice()).map_err(|e| e.to_string())?,
        ))
    }
    pub async fn template(
        &mut self,
        revision: &Revision,
        circuit: &str,
        library: Option<String>,
        name: String,
        location: Option<Point>,
        attributes: BTreeMap<String, String>,
    ) -> Result<Value> {
        if let Some(result) = self.editor_read(revision, |library_model| {
            if library.is_none() && location.is_none() {
                library_model.check_child(circuit, &name)?;
            }
            library_model.template(
                library.as_deref(),
                &name,
                location.map(|at| (revision, circuit, at)),
                &attributes,
            )
        }) {
            return result;
        }
        let mut children = libraries(revision);
        children.extend(
            attributes
                .into_iter()
                .map(|(name, value)| xml("set", &[("name", name), ("value", value)], vec![])),
        );
        let mut attrs = vec![
            ("circuit", circuit.into()),
            ("library", library.unwrap_or_default()),
            ("tool", name),
            ("strictAttributes", "true".into()),
        ];
        if let Some(p) = location {
            attrs.extend([("x", p.x.to_string()), ("y", p.y.to_string())]);
        }
        let bytes = self
            .request(
                revision,
                xml(
                    if location.is_some() {
                        "place-component"
                    } else {
                        "component-template"
                    },
                    &attrs,
                    children,
                ),
            )
            .await?;
        Ok(xml_json(
            &Element::parse(bytes.as_slice()).map_err(|e| e.to_string())?,
        ))
    }
    /// The attributes of component `component` with `values` applied, as
    /// the runtime would store them; the circuit is not changed. With
    /// `list`, also every attribute with its label and choices (what an
    /// inspector shows; slower).
    pub async fn properties(
        &mut self,
        revision: &Revision,
        circuit: &str,
        component: &str,
        values: BTreeMap<String, String>,
        list: bool,
    ) -> Result<Value> {
        if let Some(result) = self.editor_read(revision, |lib| {
            lib.properties(revision, circuit, component, values.clone(), list)
        }) {
            return result;
        }
        let bytes = self
            .request(
                revision,
                xml(
                    "component-attributes",
                    &[
                        ("circuit", circuit.into()),
                        ("component", component.into()),
                        ("strictAttributes", "true".into()),
                        ("list", list.to_string()),
                    ],
                    values
                        .into_iter()
                        .map(|(name, value)| {
                            xml("set", &[("name", name), ("value", value)], vec![])
                        })
                        .collect(),
                ),
            )
            .await?;
        Ok(xml_json(
            &Element::parse(bytes.as_slice()).map_err(|e| e.to_string())?,
        ))
    }
    /// A page of component `component`'s stored memory, or with `write` the
    /// `contents` attribute that writing `attrs` into it gives.
    pub async fn memory(
        &mut self,
        revision: &Revision,
        circuit: &str,
        component: &str,
        attrs: BTreeMap<String, String>,
        write: bool,
    ) -> Result<Value> {
        let mut node = xml(
            if write { "property" } else { "memory" },
            &[
                ("circuit", circuit.into()),
                ("component", component.into()),
                ("componentId", component.into()),
            ],
            vec![],
        );
        node.attributes.extend(attrs);
        if write {
            node.attributes
                .insert("attribute".into(), "contents".into());
        }
        let bytes = self.request(revision, node).await?;
        let result = Element::parse(bytes.as_slice()).map_err(|e| e.to_string())?;
        if write {
            Ok(json!({"contents": result.get_text().unwrap_or_default()}))
        } else {
            Ok(xml_json(&result))
        }
    }
    pub async fn render(
        &mut self,
        revision: &Revision,
        circuit: &str,
        viewport: Viewport,
    ) -> Result<String> {
        self.draw(revision, circuit, viewport, vec![]).await
    }

    /// Render a complete trial assignment in a private circuit state. The
    /// painting worker must agree with the verification worker's outputs.
    pub async fn render_trial<T: Copy + Into<u32>>(
        &mut self,
        revision: &Revision,
        circuit: &str,
        viewport: Viewport,
        inputs: &[(String, T)],
        expected: &[(String, T)],
    ) -> Result<String> {
        let pins = |tag: &str, values: &[(String, T)]| -> Vec<Element> {
            values
                .iter()
                .map(|(name, value)| {
                    xml(
                        tag,
                        &[
                            ("name", name.clone()),
                            ("value", Into::<u32>::into(*value).to_string()),
                        ],
                        vec![],
                    )
                })
                .collect()
        };
        let mut nodes = pins("input", inputs);
        nodes.extend(pins("expected", expected));
        self.draw(revision, circuit, viewport, vec![xml("trial", &[], nodes)])
            .await
    }
    async fn draw(
        &mut self,
        revision: &Revision,
        circuit: &str,
        viewport: Viewport,
        children: Vec<Element>,
    ) -> Result<String> {
        let Viewport {
            x,
            y,
            width,
            height,
            scale,
        } = viewport;
        if !scale.is_finite()
            || scale <= 0.
            || scale > 8.
            || width == 0
            || height == 0
            || width as f64 * height as f64 * scale * scale > 8_000_000.
        {
            return Err("画布大小超过限制".into());
        }
        let bytes = self
            .request(
                revision,
                xml(
                    if children.is_empty() {
                        "render"
                    } else {
                        "render-trial"
                    },
                    &[
                        ("circuit", circuit.into()),
                        ("x", x.to_string()),
                        ("y", y.to_string()),
                        ("width", width.to_string()),
                        ("height", height.to_string()),
                        ("scale", scale.to_string()),
                    ],
                    children,
                ),
            )
            .await?;
        Ok(format!("data:image/png;base64,{}", B64.encode(bytes)))
    }
    pub async fn shutdown(&mut self) {
        self.opening = None;
        self.observation = None;
        self.evaluation = None;
        if let Some(idle) = self.idle.take() {
            idle.shutdown().await;
        }
        if let Some(mut worker) = self.worker.take() {
            let _ = worker.child.kill().await;
        }
    }
}

/// The `<library id desc>` elements the palette requests name: every
/// `<lib>` of the revision.
fn libraries(revision: &Revision) -> Vec<Element> {
    revision
        .libraries()
        .into_iter()
        .map(|(id, desc)| xml("library", &[("id", id), ("desc", desc)], vec![]))
        .collect()
}

/// Fresh content and path fingerprints for all transitive libraries. Do
/// not trust file stamps across a preview and a later conditional write.
pub fn revision_dependencies(revision: &Revision) -> Result<BTreeMap<PathBuf, String>> {
    LibraryCache::default().scan(revision)
}

/// The paths a circuit file loads and their content fingerprints, including
/// any resolved path change. Missing files are recorded as `missing`.
pub fn library_dependencies(file: &Path) -> Result<BTreeMap<PathBuf, String>> {
    let mut files = LibraryCache::default();
    let path = std::path::absolute(file).map_err(|e| e.to_string())?;
    let descs = files
        .get(&path, true)?
        .libraries
        .clone()
        .unwrap_or_default();
    Ok(files.dependencies(path.parent(), descs)?.contents)
}

/// The file a library descriptor read in `directory` names and whether it
/// is a circuit file; None for built-in libraries. A missing file is
/// returned as is: the native loader resolves runtime-specific plugin
/// aliases and reports missing files with its own error context.
fn library_file(directory: Option<&Path>, desc: &str) -> Option<(PathBuf, bool)> {
    library_reference(directory, desc).map(|(actual, circuit, _)| (actual, circuit))
}

fn library_reference(directory: Option<&Path>, desc: &str) -> Option<(PathBuf, bool, PathBuf)> {
    let (name, circuit) = if let Some(name) = desc.strip_prefix("file#") {
        (name, true)
    } else {
        let name = desc.strip_prefix("jar#")?;
        (name.split_once('#').map_or(name, |(file, _)| file), false)
    };
    let Some(directory) = directory else {
        return Some((PathBuf::from(name), circuit, PathBuf::from(name)));
    };
    let literal = directory.join(name);
    let actual = vibe_circuit_document::library_file_path(directory, name);
    Some((actual, circuit, literal))
}

/// The `desc` of each top-level `<lib>` of a library file, scanned without
/// building a tree.
fn library_descriptors(bytes: &[u8]) -> Result<Vec<String>> {
    use quick_xml::{XmlVersion, events::Event, reader::Reader};
    let Ok(text) = std::str::from_utf8(bytes) else {
        let tree = Element::parse(bytes).map_err(|e| e.to_string())?;
        return Ok(tree
            .children
            .iter()
            .filter_map(XMLNode::as_element)
            .filter(|e| e.name == "lib")
            .filter_map(|e| e.attributes.get("desc").cloned())
            .collect());
    };
    let mut reader = Reader::from_str(text);
    let (mut depth, mut libraries) = (0usize, Vec::new());
    loop {
        let (element, opens) = match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(element) => (element, true),
            Event::Empty(element) => (element, false),
            Event::End(_) => {
                depth = depth.saturating_sub(1);
                continue;
            }
            Event::Eof => return Ok(libraries),
            _ => continue,
        };
        if depth == 1 && element.name().as_ref() == "lib" {
            for attribute in element.attributes() {
                let attribute = attribute.map_err(|e| e.to_string())?;
                if attribute.key.as_ref() == "desc" {
                    let value = attribute
                        .normalized_value(XmlVersion::Implicit1_0)
                        .map_err(|e| e.to_string())?;
                    libraries.push(value.into_owned());
                }
            }
        }
        depth += usize::from(opens);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vibe_circuit_document::{Document, Edit};

    const CIRCUIT: &str = r##"<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<project source="2.16.1.4" version="1.0">
  <lib desc="#Wiring" name="0"/>
  <main name="main"/>
  <circuit name="main">
    <comp lib="0" loc="(100,100)" name="Pin"/>
  </circuit>
</project>
"##;

    #[test]
    fn rebasing_may_change_spelling_but_never_swap_identical_library_targets() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let child = root.join("nested");
        std::fs::create_dir(&child).unwrap();
        for file in ["a.circ", "b.circ"] {
            std::fs::write(root.join(file), CIRCUIT).unwrap();
        }
        let scan = |base: &Path, paths: [&str; 2]| {
            LibraryCache::default()
                .dependencies(
                    Some(base),
                    paths.iter().map(|s| format!("file#{s}")).collect(),
                )
                .unwrap()
        };
        let original = scan(&root, ["a.circ", "b.circ"]);
        let moved = scan(&child, ["../a.circ", "../b.circ"]);
        let switched = scan(&root, ["b.circ", "a.circ"]);
        assert_ne!(original.contents, moved.contents);
        assert!(original.same_targets(&moved));
        assert_eq!(original.files, switched.files);
        assert_eq!(original.contents, switched.contents);
        assert!(!original.same_targets(&switched));
        assert_eq!(original.fingerprint(), moved.fingerprint());
        assert_eq!(original.fingerprint(), switched.fingerprint());
        std::fs::write(root.join("b.circ"), format!("{CIRCUIT}\n")).unwrap();
        let changed = scan(&root, ["a.circ", "b.circ"]);
        assert_ne!(original.fingerprint(), changed.fingerprint());
        assert_ne!(
            changed.fingerprint(),
            scan(&root, ["b.circ", "a.circ"]).fingerprint()
        );
        let missing = scan(&root, ["a.circ", "missing.circ"]);
        assert!(!missing.same_targets(&missing));
    }

    #[test]
    #[cfg(unix)]
    fn moving_a_running_file_keeps_unchanged_links_but_not_replacements() {
        use std::{fs, os::unix::fs::symlink};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let child = root.join("copies");
        fs::create_dir(&child).unwrap();
        let actual = root.join("actual.circ");
        let link = root.join("parts.circ");
        fs::write(&actual, CIRCUIT).unwrap();
        symlink(&actual, &link).unwrap();
        let scan = |base: &Path, path: &str| {
            LibraryCache::default()
                .dependencies(Some(base), vec![format!("file#{path}")])
                .unwrap()
        };
        let original = scan(&root, "parts.circ");
        let moved = scan(&child, "../parts.circ");
        assert!(original.same_targets(&moved));
        let replacement = root.join("new-link");
        symlink(&actual, &replacement).unwrap();
        fs::rename(&replacement, &link).unwrap();
        let replaced = scan(&child, "../parts.circ");
        assert!(!original.same_targets(&replaced));
    }

    #[test]
    #[cfg(unix)]
    fn scans_bind_library_names_to_targets_and_read_beside_aliases() {
        use std::{fs, os::unix::fs::symlink};
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let stored = root.join("stored");
        fs::create_dir(&stored).unwrap();
        // Even byte-identical targets are distinct files.
        for file in ["first.circ", "second.circ"] {
            fs::write(
                stored.join(file),
                r#"<project><lib desc="file#next.circ"/></project>"#,
            )
            .unwrap();
        }
        let a = root.join("A.circ");
        let b = root.join("B.circ");
        symlink(stored.join("first.circ"), &a).unwrap();
        symlink(stored.join("second.circ"), &b).unwrap();
        let next = root.join("next.circ");
        fs::write(&next, CIRCUIT).unwrap();
        fs::write(stored.join("next.circ"), CIRCUIT).unwrap();
        let mut files = LibraryCache::default();
        let mut scan = || {
            files
                .dependencies(
                    Some(&root),
                    vec!["file#A.circ".into(), "file#B.circ".into()],
                )
                .unwrap()
                .contents
        };
        let before = scan();
        assert_eq!(before.len(), 3);
        assert_eq!(before[&next], digest(CIRCUIT.as_bytes()));
        assert!(library_dependencies(&a).unwrap().contains_key(&next));
        fs::remove_file(stored.join("next.circ")).unwrap();
        assert_eq!(scan(), before);
        fs::remove_file(&a).unwrap();
        fs::remove_file(&b).unwrap();
        symlink(stored.join("second.circ"), &a).unwrap();
        symlink(stored.join("first.circ"), &b).unwrap();
        let swapped = scan();
        assert_ne!(swapped, before);
        assert_eq!(swapped[&a], before[&b]);
        fs::remove_file(&next).unwrap();
        assert_eq!(scan()[&next], "missing");
    }

    fn native() -> (Native, tempfile::TempDir) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap();
        let state = tempfile::tempdir().unwrap();
        (Native::new(root, state.path().into(), None), state)
    }

    /// A caller that goes away while its reply is owed must not hand that reply
    /// to the next request. Needs a JDK and the runtime in `.workbench-cache`.
    #[tokio::test]
    #[ignore = "starts JVMs"]
    async fn abandoned_request_does_not_shift_replies() {
        let (mut native, _state) = native();
        let doc = Document::from_bytes("main.circ".into(), None, CIRCUIT.into(), false).unwrap();
        let revision = doc.snapshot();
        native.observe(&revision, "main").await.unwrap();
        // The catalog request is written on the first poll; its XML reply is
        // still owed when the timeout drops the call.
        let catalog = xml("component-catalog", &[("circuit", "main".into())], vec![]);
        let abandoned =
            tokio::time::timeout(Duration::from_micros(1), native.request(&revision, catalog))
                .await;
        assert!(
            abandoned.is_err(),
            "the catalog call should still be waiting"
        );
        let observed = native.observe(&revision, "main").await.unwrap();
        assert!(observed.is_object(), "{observed}");
    }

    #[tokio::test]
    #[ignore = "starts JVMs"]
    async fn trial_pictures_reject_disagreement_and_do_not_mutate_the_project() {
        let (mut native, _state) = native();
        let bytes = br##"<project source="2.7.1" version="1.0">
          <lib name="0" desc="#Wiring"/><main name="main"/>
          <options/><mappings/><toolbar/><circuit name="main">
            <comp name="Pin" lib="0" loc="(100,100)"><a name="label" val="A"/></comp>
            <comp name="Pin" lib="0" loc="(200,100)"><a name="label" val="Y"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
            <wire from="(100,100)" to="(200,100)"/>
          </circuit></project>"##;
        let doc = Document::from_bytes("drawing.circ".into(), None, bytes.to_vec(), false).unwrap();
        let revision = doc.snapshot();
        let view = Viewport {
            x: 20,
            y: 20,
            width: 260,
            height: 180,
            scale: 1.0,
        };
        let original = native.render(&revision, "main", view).await.unwrap();
        let mut frames = Vec::new();
        for bit in [false, true, false] {
            let pins = [("A".to_owned(), bit)];
            let wrong = native
                .render_trial(&revision, "main", view, &pins, &[("Y".to_owned(), !bit)])
                .await
                .unwrap_err();
            assert!(wrong.contains("不符"), "{wrong}");
            let picture = native
                .render_trial(&revision, "main", view, &pins, &[("Y".to_owned(), bit)])
                .await
                .unwrap();
            assert!(picture.starts_with("data:image/png;base64,"));
            frames.push(picture);
        }
        assert_ne!(frames[0], frames[1]);
        assert_eq!(frames[0], frames[2]);
        assert_eq!(
            original,
            native.render(&revision, "main", view).await.unwrap()
        );
        native.shutdown().await;
    }

    async fn errors(native: &mut Native, doc: &Document) -> Vec<Option<Vec<[i32; 2]>>> {
        let revision = doc.snapshot();
        native
            .width_errors(&revision, &["main".into()])
            .await
            .unwrap()
    }

    /// The worker follows a document through edits and an undo as changes
    /// from the revision it holds, and reads each revision as a whole load
    /// of it would. Needs a JDK and the runtime in `.workbench-cache`.
    #[tokio::test]
    #[ignore = "starts JVMs"]
    async fn held_revision_follows_edits_and_undo() {
        let (mut native, _state) = native();
        let mut doc =
            Document::from_bytes("main.circ".into(), None, CIRCUIT.into(), false).unwrap();
        assert_eq!(errors(&mut native, &doc).await, [Some(vec![])]);
        let place = |name: &str, x, y, width: &str| Edit::Place {
            name: name.into(),
            library: Some("0".into()),
            location: Point { x, y },
            attributes: [("width".to_string(), width.to_string())].into(),
        };
        let r = doc.revision();
        doc.edit(&r, "main", place("Pin", 200, 100, "8")).unwrap();
        let r = doc.revision();
        doc.edit(
            &r,
            "main",
            Edit::Wire {
                points: vec![Point { x: 100, y: 100 }, Point { x: 200, y: 100 }],
            },
        )
        .unwrap();
        // A 1-bit and an 8-bit pin on one wire disagree about its width.
        let wired = errors(&mut native, &doc).await;
        assert_eq!(wired.len(), 1);
        assert!(!wired[0].as_ref().unwrap().is_empty(), "{wired:?}");
        let r = doc.revision();
        doc.undo(&r).unwrap();
        assert_eq!(errors(&mut native, &doc).await, [Some(vec![])]);
        let r = doc.revision();
        doc.redo(&r).unwrap();
        let again = errors(&mut native, &doc).await;
        assert_eq!(again, wired);
        // An attribute edit replaces the component under its id.
        let r = doc.revision();
        doc.edit(
            &r,
            "main",
            Edit::Attributes {
                id: "c200_100".into(),
                values: [("width".to_string(), "1".to_string())].into(),
            },
        )
        .unwrap();
        assert_eq!(errors(&mut native, &doc).await, [Some(vec![])]);
        // The ids the worker answers with are the document's.
        let revision = doc.snapshot();
        let seeds = ConnectionSeeds {
            wires: vec!["w0".into()],
            ..ConnectionSeeds::default()
        };
        let connections = native.connections(&revision, "main", &seeds).await.unwrap();
        let connections: Value = serde_json::from_str(connections.get()).unwrap();
        let mut ids: Vec<&str> = connections["focus"]["components"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["componentId"].as_str().unwrap())
            .collect();
        ids.sort();
        assert_eq!(ids, ["c100_100", "c200_100"]);
    }
}
