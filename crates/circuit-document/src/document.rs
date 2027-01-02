mod appearance;
mod definition;
mod portable;
mod reuse;
mod selection;

use crate::{
    Error, Result, digest, display, editing, patch,
    splice::{self, Splices, Tree},
};
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap, HashSet},
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
};

pub const EMPTY_CIRCUIT: &str = r##"<?xml version="1.0" encoding="UTF-8"?>
<project source="2.7.1" version="1.0">
  <lib desc="#Wiring" name="0"/>
  <lib desc="#Gates" name="1"/>
  <lib desc="#Plexers" name="2"/>
  <lib desc="#Arithmetic" name="3"/>
  <lib desc="#Memory" name="4"/>
  <lib desc="#I/O" name="5"/>
  <lib desc="#Base" name="6"/>
  <main name="main"/>
  <options/>
  <mappings/>
  <toolbar/>
  <circuit name="main">
    <a name="circuit" val="main"/>
  </circuit>
</project>
"##;
pub const MAX_CIRCUIT_BYTES: usize = 32 * 1024 * 1024;

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, ts_rs::TS, schemars::JsonSchema,
)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}
impl Point {
    /// Reads a location as Logisim does: `(x,y)`, `x,y` or `x y`.
    pub(crate) fn parse(s: &str) -> Result<Self> {
        let invalid = || {
            Error::invalid_file(
                format!("无效坐标: {s}"),
                format!("Invalid coordinates: {s}"),
            )
        };
        fn trim(s: &str) -> &str {
            s.trim_matches(|c: char| c <= ' ')
        }
        let mut value = trim(s);
        if let Some(inner) = value.strip_prefix('(') {
            value = trim(inner.strip_suffix(')').ok_or_else(invalid)?);
        }
        let (x, y) = value
            .split_once(',')
            .or_else(|| value.split_once(' '))
            .ok_or_else(invalid)?;
        let x = trim(x)
            .parse()
            .map_err(|_| Error::invalid_file("无效横坐标", "Invalid x coordinate."))?;
        let y = trim(y)
            .parse()
            .map_err(|_| Error::invalid_file("无效纵坐标", "Invalid y coordinate."))?;
        Ok(Self { x, y })
    }
    pub(crate) fn xml(self) -> String {
        format!("({},{})", self.x, self.y)
    }
    pub(crate) fn translated(self, delta: Point) -> Result<Self> {
        let x = self
            .x
            .checked_add(delta.x)
            .ok_or_else(|| Error::InvalidCommand("坐标越界".into()))?;
        let y = self
            .y
            .checked_add(delta.y)
            .ok_or_else(|| Error::InvalidCommand("坐标越界".into()))?;
        Ok(Self { x, y })
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
#[derive(ts_rs::TS)]
pub struct Component {
    pub id: String,
    pub name: String,
    pub library: Option<String>,
    pub location: Point,
    pub attributes: BTreeMap<String, String>,
}
#[derive(Clone, Debug, Serialize, ts_rs::TS)]
pub struct Wire {
    pub id: String,
    pub from: Point,
    pub to: Point,
}
#[derive(Clone, Debug, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct Circuit {
    pub name: String,
    // Only an intact, generated passive receiver is hidden from the palette.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub display_carrier: Option<bool>,
    pub components: Vec<Component>,
    pub wires: Vec<Wire>,
}
#[derive(Clone, Debug, Serialize, ts_rs::TS)]
pub struct Library {
    pub id: String,
    pub descriptor: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
#[derive(ts_rs::TS)]
pub struct DocumentView {
    pub id: String,
    pub name: String,
    pub path: Option<PathBuf>,
    pub revision: String,
    /// The component palette this document produces; see `Document::palette_identity`.
    pub palette_identity: String,
    pub dirty: bool,
    pub can_undo: bool,
    pub can_redo: bool,
    pub main: String,
    pub circuits: Vec<Circuit>,
    pub libraries: Vec<Library>,
}
/// What an edit, undo or redo did to a document's view: the view's fields at
/// the new revision, except that `circuits` holds only the circuits whose
/// content changed (added ones included) and `order` names every circuit in
/// file order, so a circuit missing from `order` was removed. Applied to the
/// view at `base` it gives the view at `revision`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
#[derive(ts_rs::TS)]
pub struct DocumentChange {
    pub id: String,
    pub name: String,
    pub path: Option<PathBuf>,
    pub base: String,
    pub revision: String,
    pub palette_identity: String,
    pub dirty: bool,
    pub can_undo: bool,
    pub can_redo: bool,
    pub main: String,
    pub order: Vec<String>,
    pub circuits: Vec<Circuit>,
    pub libraries: Vec<Library>,
    /// The points of each of `circuits` whose wire bundle widths disagree,
    /// as the native runtime reads the new revision (the canvas draws those
    /// wires in the conflict color); absent when they were not read.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub width_errors: Option<BTreeMap<String, Vec<[i32; 2]>>>,
}
impl DocumentView {
    /// As a JSON value. Converted here, where the view types are, so the
    /// serialization of the circuits runs at this crate's optimization in
    /// development builds too.
    pub fn to_json(&self) -> serde_json::Result<serde_json::Value> {
        serde_json::to_value(self)
    }
}
impl DocumentChange {
    /// As a JSON value, converted here like `DocumentView::to_json`.
    pub fn to_json(&self) -> serde_json::Result<serde_json::Value> {
        serde_json::to_value(self)
    }
}
/// An open document without its circuits' content: what a client checks to
/// know whether the view it holds is still current.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
#[derive(ts_rs::TS)]
pub struct DocumentSummary {
    pub id: String,
    pub name: String,
    pub path: Option<PathBuf>,
    pub revision: String,
    pub main: String,
    /// Circuit names in file order.
    pub circuits: Vec<String>,
}
/// Source state is separate from the draft revision: saving/reloading requires both.
#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SourceStatus {
    Untitled,
    Unchanged { revision: String },
    Modified { revision: String },
    Missing,
    Unreadable { message: String },
}
/// Optional native libraries that the application can enable explicitly.
/// External descriptors and filesystem paths are never accepted here.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, schemars::JsonSchema, ts_rs::TS)]
pub enum BuiltinLibrary {
    Wiring,
    Gates,
    Memory,
    Plexers,
    Arithmetic,
    Base,
    #[serde(rename = "I/O")]
    Io,
    #[serde(rename = "TTL")]
    Ttl,
}
impl BuiltinLibrary {
    pub fn descriptor(self) -> &'static str {
        match self {
            Self::Wiring => "#Wiring",
            Self::Gates => "#Gates",
            Self::Memory => "#Memory",
            Self::Plexers => "#Plexers",
            Self::Arithmetic => "#Arithmetic",
            Self::Base => "#Base",
            Self::Io => "#I/O",
            Self::Ttl => "#TTL",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[derive(ts_rs::TS)]
pub enum Edit {
    Wire {
        points: Vec<Point>,
    },
    Place {
        name: String,
        library: Option<String>,
        location: Point,
        #[serde(default)]
        attributes: BTreeMap<String, String>,
    },
    /// One placement, declaring a missing built-in in the same change.
    /// This operation is deliberately outside the general batch format.
    #[schemars(skip)] // This placement is a desktop command only.
    PlaceBuiltin {
        library: BuiltinLibrary,
        name: String,
        location: Point,
        #[serde(default)]
        attributes: BTreeMap<String, String>,
    },
    /// Components and wires by an offset. The host keeps what the moved ends
    /// touch connected the way Logisim's move gesture does; `detach` leaves
    /// it behind instead (Logisim's shift-drag). The document alone only
    /// translates.
    Move {
        ids: Vec<String>,
        delta: Point,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        detach: Option<bool>,
    },
    Delete {
        ids: Vec<String>,
    },
    Attributes {
        id: String,
        values: BTreeMap<String, String>,
    },
    /// A file library selected and checked by the desktop host.
    #[schemars(skip)]
    AddCircuitLibrary {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        sha256: Option<String>,
    },
    /// A JAR explicitly approved for this file after inspecting its metadata.
    #[schemars(skip)]
    AddJarLibrary {
        path: String,
        class: String,
        sha256: String,
    },
    AddLibrary {
        library: BuiltinLibrary,
    },
    AddCircuit {
        name: String,
    },
    RenameCircuit {
        name: String,
    },
    DeleteCircuit,
    SetMain,
    /// The whole file; `title` names the undo step (default "替换电路内容").
    Replace {
        xml: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
    },
    /// Wire, place, delete and attributes edits applied in order on one
    /// circuit as one change: one undo step, one title.
    Batch {
        edits: Vec<Edit>,
    },
}

/// What an edit, undo or redo changed: the history title, the circuit it
/// applied to, the objects to select, and the circuits whose bytes differ.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditOutcome {
    pub title: String,
    pub circuit: String,
    pub components: Vec<String>,
    pub wires: Vec<String>,
    pub changed_circuits: Vec<String>,
}

/// Proves a single kind of edit, not its electrical effect. In particular,
/// identical positions after delete-and-paste do not establish identity.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum EditScope {
    Wires,
    Attributes,
}

/// One revision of a circuit file: its bytes and their span index.
pub(crate) struct Source {
    // Only Save As may set this link. Normal edits and undo always
    // create independent sources, even for byte-identical contents.
    rebased_from: Option<RevisionIdentity>,
    pub(crate) edited_from: Option<(EditScope, RevisionIdentity)>,
    pub(crate) tree: Tree,
    /// The stored bytes when they are not the index's UTF-8 text.
    encoded: Option<Vec<u8>>,
    pub(crate) revision: String,
}
impl Source {
    fn scope_from(&self, doc: &Document) -> Option<EditScope> {
        let (scope, origin) = self.edited_from.as_ref()?;
        origin.matches(doc).then_some(*scope)
    }

    pub(crate) fn new(bytes: Vec<u8>) -> Result<Self> {
        precheck(&bytes)?;
        let revision = digest(&bytes);
        let (text, encoded) = splice::decode(bytes)?;
        let tree = Tree::index(text)?;
        validate(&tree)?;
        Ok(Self {
            rebased_from: None,
            edited_from: None,
            tree,
            encoded,
            revision,
        })
    }
    /// Another revision of the same file, indexing again only the region
    /// where its text differs from this one.
    pub(crate) fn derive(&self, bytes: Vec<u8>) -> Result<Self> {
        precheck(&bytes)?;
        let revision = digest(&bytes);
        let (text, encoded) = splice::decode(bytes)?;
        let (tree, parsed) = self.tree.reindex(text)?;
        match parsed {
            Some(parsed) => {
                validate_project(&tree)?;
                for n in parsed {
                    let circuit = tree.parent(n);
                    if circuit.is_some_and(|c| {
                        tree.parent(c) == Some(tree.root()) && tree.tag(c) == "circuit"
                    }) {
                        validate_element(&tree, n)?;
                    }
                }
            }
            None => validate(&tree)?,
        }
        Ok(Self {
            rebased_from: None,
            edited_from: None,
            tree,
            encoded,
            revision,
        })
    }
    /// Spans in this tree refer to the original bytes only for UTF-8 input.
    pub(crate) fn original_tree(&self) -> Option<&Tree> {
        self.encoded.is_none().then_some(&self.tree)
    }

    pub(crate) fn bytes(&self) -> &[u8] {
        self.encoded
            .as_deref()
            .unwrap_or(self.tree.text().as_bytes())
    }
}

/// One undo or redo step: the bytes of the other revision, and the title of
/// the change between them.
#[derive(Clone)]
pub(crate) struct Step {
    /// In-process evidence only. The journal does not restore a live machine.
    pub(crate) scope: Option<EditScope>,
    pub(crate) bytes: Arc<[u8]>,
    pub(crate) title: String,
}

const UNDO_STEPS: usize = 100;
const UNDO_BYTES: usize = 64 * 1024 * 1024;

/// Adds an undo step and drops the oldest ones beyond the limits. Restoring
/// the session replays changes through the same rule.
pub(crate) fn push_undo(undo: &mut Vec<Step>, step: Step) {
    undo.push(step);
    let mut total: usize = undo.iter().map(|s| s.bytes.len()).sum();
    let mut oldest = 0;
    while undo.len() - oldest > UNDO_STEPS || (undo.len() - oldest > 1 && total > UNDO_BYTES) {
        total -= undo[oldest].bytes.len();
        oldest += 1;
    }
    undo.drain(..oldest);
}

/// A change the session journal has not recorded yet.
#[derive(Clone)]
pub(crate) enum Op {
    /// New bytes, as a patch from the previous ones, under an undo title.
    Change {
        title: String,
        revision: String,
        patch: Vec<u8>,
    },
    /// An undo or redo, with the revision it leads to.
    Undo(String),
    Redo(String),
    Saved(Option<String>),
    Location {
        path: Option<PathBuf>,
        name: String,
    },
}

/// A verified preview can be applied without replaying its editing and
/// routing work. Keep only a patch and the result of the original edit.
/// The weak reference rejects reopening or undoing to identical bytes
/// without keeping either document alive.
pub struct PreparedEdit {
    scope: Option<EditScope>,
    base: RevisionIdentity,
    patch: Vec<u8>,
    result: String,
    outcome: EditOutcome,
}
impl PreparedEdit {
    pub fn matches(&self, doc: &Document) -> bool {
        self.base.matches(doc)
    }
}

/// Process-local identity of one occurrence of a revision. Undoing back to
/// the same bytes still invalidates references into a previous occurrence.
#[derive(Clone)]
pub struct RevisionIdentity(pub(crate) std::sync::Weak<Source>);
impl RevisionIdentity {
    pub fn matches(&self, doc: &Document) -> bool {
        self.0.ptr_eq(&Arc::downgrade(&doc.source))
    }

    /// Whether Save As rewrote only the relative library descriptors of
    /// this source. The caller must still verify what those paths load.
    pub fn rebased_to(&self, doc: &Document) -> bool {
        doc.source
            .rebased_from
            .as_ref()
            .is_some_and(|prior| self.0.ptr_eq(&prior.0))
    }
}

#[derive(Clone)]
pub struct Document {
    pub(crate) instance: uuid::Uuid,
    pub id: String,
    pub path: Option<PathBuf>,
    pub(crate) name: String,
    pub(crate) source: Arc<Source>,
    pub(crate) saved_digest: Option<String>,
    /// Only writes by this open document, never restored from a journal.
    pub(crate) last_write: Option<Arc<crate::file::WriteReceipt>>,
    pub(crate) undo: Vec<Step>,
    pub(crate) redo: Vec<Step>,
    /// Changes the session journal has yet to record; `None` when it has to
    /// write the whole document again.
    pub(crate) pending: Option<Vec<Op>>,
}
// External entities and DTDs have no role in a circuit document: the index
// rejects any DOCTYPE.
fn precheck(bytes: &[u8]) -> Result<()> {
    if bytes.len() > MAX_CIRCUIT_BYTES {
        return Err(Error::invalid_file(
            "电路文件超过 32 MB",
            "The circuit file exceeds 32 MB.",
        ));
    }
    Ok(())
}
fn validate(tree: &Tree) -> Result<()> {
    validate_project(tree)?;
    for c in tree.named(tree.root(), "circuit") {
        for &child in tree.children(c) {
            validate_element(tree, child)?;
        }
    }
    Ok(())
}
/// A component's location and a wire's ends parse as points.
fn validate_element(tree: &Tree, n: usize) -> Result<()> {
    match tree.tag(n) {
        "comp" => {
            Point::parse(&tree.get(n, "loc"))?;
            display::attribute(tree, n)?;
        }
        "wire" => {
            Point::parse(&tree.get(n, "from"))?;
            Point::parse(&tree.get(n, "to"))?;
        }
        _ => {}
    }
    Ok(())
}
/// A project element with circuits of distinct, non-empty names, and a main
/// circuit that exists.
fn validate_project(tree: &Tree) -> Result<()> {
    let root = tree.root();
    if tree.tag(root) != "project" {
        return Err(Error::invalid_file(
            "请选择 Logisim .circ 文件",
            "Expected a Logisim .circ file with a <project> root element.",
        ));
    }
    let mut names = HashSet::new();
    for c in tree.named(root, "circuit") {
        let name = tree.get(c, "name");
        if name.is_empty() || !names.insert(name) {
            return Err(Error::invalid_file(
                "电路名称为空或重复",
                "Circuit names must be nonempty and unique.",
            ));
        }
    }
    if names.is_empty() {
        return Err(Error::invalid_file(
            "文件没有电路",
            "The file contains no circuits.",
        ));
    }
    if let Some(main) = tree.named(root, "main").next()
        && !names.contains(&tree.get(main, "name"))
    {
        return Err(Error::invalid_file(
            "主电路不存在",
            "The main circuit does not exist.",
        ));
    }
    Ok(())
}

/// Resolve a recorded library name as the native loader does. If the
/// literal file is missing, try the basename beside the referring file,
/// including names from a different OS. The fallback may also be missing.
/// Keep the opened name, since nested references resolve beside it.
pub fn library_file_path(directory: &Path, name: &str) -> PathBuf {
    let path = directory.join(name);
    if path.is_file() {
        return path;
    }
    directory.join(name.rsplit(['/', '\\']).next().unwrap_or(name))
}

// Resolve each name once across a draft and its undo and redo steps.
// A change on disk during Save As must not split their library bindings.
type LibraryRewrites = HashMap<String, Option<PathBuf>>;

/// Rewrite only the file part of external library descriptors. Move
/// relative references and any resolved fallback, including one used
/// in place of a stale absolute reference. Leave unresolved names intact
/// except for making their original base directory explicit.
fn rewrite_libraries(
    tree: &Tree,
    from: &Path,
    paths: &mut LibraryRewrites,
    rewrite: impl Fn(&Path) -> PathBuf,
) -> Result<Option<String>> {
    let mut out = Splices::new(tree);
    for lib in tree.named(tree.root(), "lib") {
        let desc = tree.get(lib, "desc");
        for prefix in ["file#", "jar#"] {
            let Some(rest) = desc.strip_prefix(prefix) else {
                continue;
            };
            let suffix_start = if prefix == "jar#" {
                rest.find('#').unwrap_or(rest.len())
            } else {
                rest.len()
            };
            let (file, suffix) = rest.split_at(suffix_start);
            let next = paths.entry(file.to_owned()).or_insert_with(|| {
                let literal = from.join(file);
                let loaded = library_file_path(from, file);
                if loaded != literal && loaded.is_file() {
                    Some(rewrite(&loaded))
                } else if Path::new(file).is_relative() {
                    Some(rewrite(&literal))
                } else {
                    None
                }
            });
            if let Some(next) = next {
                out.set(lib, "desc", &format!("{prefix}{}{suffix}", next.display()));
            }
            break;
        }
    }
    if out.is_empty() {
        Ok(None)
    } else {
        Ok(Some(out.finish()?))
    }
}

// Keep relative library references meaningful when Save As changes the source
// directory. History uses the same base so undo cannot resurrect broken paths.
fn rebase_libraries(
    bytes: &[u8],
    from: &Path,
    to: &Path,
    paths: &mut LibraryRewrites,
) -> Result<Vec<u8>> {
    if from == to {
        return Ok(bytes.to_vec());
    }
    let source = Source::new(bytes.to_vec())?;
    let rebased = rewrite_libraries(&source.tree, from, paths, |absolute| relative(absolute, to))?;
    Ok(rebased.map_or_else(|| bytes.to_vec(), String::into_bytes))
}

fn relative(absolute: &Path, to: &Path) -> PathBuf {
    let base: Vec<_> = to.components().collect();
    let target: Vec<_> = absolute.components().collect();
    let common = base.iter().zip(&target).take_while(|(a, b)| a == b).count();
    if common == 0 {
        return absolute.to_path_buf();
    }
    let mut relative = PathBuf::new();
    for _ in common..base.len() {
        relative.push("..");
    }
    for part in &target[common..] {
        relative.push(part.as_os_str());
    }
    relative
}

impl Document {
    /// The open file binding, separate from the persisted history ID.
    pub fn instance(&self) -> uuid::Uuid {
        self.instance
    }
    pub fn revision_identity(&self) -> RevisionIdentity {
        RevisionIdentity(Arc::downgrade(&self.source))
    }
    pub fn new(name: String) -> Self {
        Self::from_bytes(name, None, EMPTY_CIRCUIT.as_bytes().to_vec(), false)
            .expect("valid built-in circuit")
    }
    pub fn open(path: &Path) -> Result<Self> {
        let path = path.canonicalize()?;
        let bytes = std::fs::read(&path)?;
        Self::from_bytes(
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            Some(path),
            bytes,
            true,
        )
    }
    pub fn from_bytes(
        name: String,
        path: Option<PathBuf>,
        bytes: Vec<u8>,
        saved: bool,
    ) -> Result<Self> {
        let source = Source::new(bytes)?;
        let saved_digest = saved.then(|| source.revision.clone());
        Ok(Self {
            instance: uuid::Uuid::new_v4(),
            id: uuid::Uuid::new_v4().to_string(),
            path,
            name,
            source: Arc::new(source),
            saved_digest,
            last_write: None,
            undo: Vec::new(),
            redo: Vec::new(),
            pending: None,
        })
    }
    pub fn bytes(&self) -> &[u8] {
        self.source.bytes()
    }
    pub fn name(&self) -> &str {
        &self.name
    }
    /// The `desc` of every `<lib>`, in file order.
    pub fn library_descriptors(&self) -> Vec<String> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "lib")
            .map(|lib| tree.get(lib, "desc").into_owned())
            .collect()
    }
    fn record(&mut self, op: Op) {
        if let Some(pending) = &mut self.pending {
            pending.push(op);
        }
    }
    /// The bytes to load from a copy stored in another folder: relative
    /// library paths made absolute against the source's folder.
    pub fn bytes_with_absolute_libraries(&self) -> Result<Cow<'_, [u8]>> {
        let Some(directory) = self.path.as_deref().and_then(Path::parent) else {
            return Ok(Cow::Borrowed(self.bytes()));
        };
        let rewritten = rewrite_libraries(
            &self.source.tree,
            directory,
            &mut LibraryRewrites::new(),
            Path::to_path_buf,
        )?;
        Ok(rewritten.map_or(Cow::Borrowed(self.bytes()), |text| {
            Cow::Owned(text.into_bytes())
        }))
    }
    pub fn saved_revision(&self) -> Option<&str> {
        self.saved_digest.as_deref()
    }
    /// The most recent in-process save, identified by the handle we
    /// persisted, even if another writer has since replaced the path.
    pub fn last_write(&self) -> Option<&crate::FileStamp> {
        self.last_write.as_ref().map(|receipt| &receipt.written)
    }
    /// The file that our most recent save locked and replaced. Comparing
    /// only the new file can hide a foreign replacement before that save.
    pub fn replaced_file(&self) -> Option<&crate::FileStamp> {
        self.last_write.as_ref()?.previous.as_ref()
    }
    pub fn bytes_at_path(&self, path: Option<&Path>) -> Result<Vec<u8>> {
        match (
            self.path.as_deref().and_then(Path::parent),
            path.and_then(Path::parent),
        ) {
            (Some(from), Some(to)) if from != to => {
                // Match Save As for existing destinations, including
                // Windows verbatim paths. History can also refer to a
                // directory that no longer exists.
                let target = to.canonicalize().ok();
                rebase_libraries(
                    self.bytes(),
                    from,
                    target.as_deref().unwrap_or(to),
                    &mut LibraryRewrites::new(),
                )
            }
            _ => Ok(self.bytes().to_vec()),
        }
    }
    /// This revision, for the native side: bytes, ids and the difference to a
    /// later revision without either file being written.
    pub fn snapshot(&self) -> crate::Revision {
        crate::Revision::new(
            self.instance,
            &self.id,
            &self.name,
            self.path.as_deref(),
            &self.source,
        )
    }
    /// The content digest: the revision name the window and the AI use.
    pub fn revision(&self) -> String {
        self.source.revision.clone()
    }
    /// Resolve a unique built-in library or report it missing.
    pub fn builtin_id(&self, library: BuiltinLibrary) -> Result<Option<String>> {
        editing::builtin_id(&self.source.tree, library.descriptor())
    }
    /// What the component palette is built from: the project version and its
    /// libraries. Editing a circuit leaves it unchanged, so the UI keeps its
    /// icons instead of asking the native side to redraw them.
    pub fn palette_identity(&self) -> String {
        let tree = &self.source.tree;
        let root = tree.root();
        let mut definition = format!("{} {}", tree.get(root, "source"), tree.get(root, "version"));
        for lib in tree.named(root, "lib") {
            definition.push('\n');
            definition.push_str(tree.source(lib));
        }
        digest(definition.as_bytes())
    }
    pub fn dirty(&self) -> bool {
        self.saved_digest.as_deref() != Some(self.source.revision.as_str())
    }
    pub fn check(&self, expected: &str) -> Result<()> {
        if self.source.revision != expected {
            Err(Error::StaleRevision)
        } else {
            Ok(())
        }
    }
    /// A saved digest only describes the last save. A copy whose source
    /// has since disappeared or diverged still needs an explicit decision.
    pub fn check_close(&self) -> Result<()> {
        if self.dirty() {
            return Err(Error::InvalidCommand("还有未保存的修改".into()));
        }
        if !matches!(self.source_status(), SourceStatus::Unchanged { .. }) {
            return Err(Error::InvalidCommand(format!(
                "「{}」的源文件已变化或无法读取，请先另存副本或确认放弃",
                self.name()
            )));
        }
        Ok(())
    }
    pub fn source_status(&self) -> SourceStatus {
        let Some(path) = &self.path else {
            return SourceStatus::Untitled;
        };
        match std::fs::read(path) {
            Ok(bytes) => {
                let revision = digest(&bytes);
                if self.saved_digest.as_deref() == Some(revision.as_str()) {
                    SourceStatus::Unchanged { revision }
                } else {
                    SourceStatus::Modified { revision }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => SourceStatus::Missing,
            Err(e) => SourceStatus::Unreadable {
                message: e.to_string(),
            },
        }
    }
    /// Replaces the content with the source file's (the draft stays in undo
    /// history) and returns the circuits that changed, as `edit` does.
    pub fn reload(
        &mut self,
        expected: &str,
        source_revision: &str,
        discard: bool,
    ) -> Result<Vec<String>> {
        self.check(expected)?;
        if self.dirty() && !discard {
            return Err(Error::InvalidCommand("还有未保存的修改".into()));
        }
        let path = self
            .path
            .as_ref()
            .ok_or_else(|| Error::InvalidCommand("文档还没有源文件".into()))?;
        let bytes = std::fs::read(path)?;
        let revision = digest(&bytes);
        if revision != source_revision {
            return Err(Error::ExternalChange);
        }
        // Validate before changing anything; keep the draft in undo history.
        let previous = self.source.clone();
        self.change(
            bytes,
            EditOutcome {
                title: "读取磁盘版本".into(),
                ..EditOutcome::default()
            },
        )?;
        self.instance = uuid::Uuid::new_v4();
        self.last_write = None;
        self.saved_digest = Some(revision);
        self.record(Op::Saved(self.saved_digest.clone()));
        Ok(changed_circuits(&previous.tree, &self.source.tree))
    }
    pub fn view(&self) -> Result<DocumentView> {
        let tree = &self.source.tree;
        let circuits = tree
            .named(tree.root(), "circuit")
            .map(|c| Ok(editing::Sheet::new(tree, c)?.view()))
            .collect::<Result<Vec<_>>>()?;
        Ok(DocumentView {
            id: self.id.clone(),
            name: self.name.clone(),
            path: self.path.clone(),
            revision: self.revision(),
            palette_identity: self.palette_identity(),
            dirty: self.dirty(),
            can_undo: !self.undo.is_empty(),
            can_redo: !self.redo.is_empty(),
            main: self.main_circuit(),
            circuits,
            libraries: self.libraries(),
        })
    }
    /// The view change from `base` to this revision, building only the
    /// `changed` circuits (an edit outcome's `changed_circuits`; names no
    /// longer in the file are skipped).
    pub fn view_change(&self, base: &str, changed: &[String]) -> Result<DocumentChange> {
        let tree = &self.source.tree;
        let mut order = Vec::new();
        let mut circuits = Vec::new();
        for c in tree.named(tree.root(), "circuit") {
            let name = tree.get(c, "name");
            if changed.iter().any(|n| *n == name) {
                circuits.push(editing::Sheet::new(tree, c)?.view());
            }
            order.push(name.into_owned());
        }
        Ok(DocumentChange {
            id: self.id.clone(),
            name: self.name.clone(),
            path: self.path.clone(),
            base: base.to_string(),
            revision: self.revision(),
            palette_identity: self.palette_identity(),
            dirty: self.dirty(),
            can_undo: !self.undo.is_empty(),
            can_redo: !self.redo.is_empty(),
            main: self.main_circuit(),
            order,
            circuits,
            libraries: self.libraries(),
            width_errors: None,
        })
    }
    /// Original XML for just this local definition. Names are compared after
    /// XML decoding, while the returned source preserves all original bytes.
    pub fn circuit_xml(&self, name: &str) -> Option<&str> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .find(|&c| tree.get(c, "name") == name)
            .map(|c| tree.source(c))
    }
    /// Circuit definitions added, modified or removed, in the same order
    /// used by edits. Does not expand every component into a view.
    pub fn changed_circuits_since(&self, before: &Document) -> Vec<String> {
        changed_circuits(&before.source.tree, &self.source.tree)
    }
    /// The view change from `before`, an earlier state of this document, to
    /// this one: its fields now and the circuits whose content differs.
    pub fn change_since(&self, before: &Document) -> Result<DocumentChange> {
        let changed = self.changed_circuits_since(before);
        self.view_change(&before.revision(), &changed)
    }
    /// Whether a view of this document shows the same as one of `before`:
    /// same revision, file, name, saved state and undo/redo availability.
    pub fn same_view(&self, before: &Document) -> bool {
        self.source.revision == before.source.revision
            && self.dirty() == before.dirty()
            && self.path == before.path
            && self.name == before.name
            && self.undo.is_empty() == before.undo.is_empty()
            && self.redo.is_empty() == before.redo.is_empty()
    }
    pub fn summary(&self) -> DocumentSummary {
        let tree = &self.source.tree;
        DocumentSummary {
            id: self.id.clone(),
            name: self.name.clone(),
            path: self.path.clone(),
            revision: self.revision(),
            main: self.main_circuit(),
            circuits: tree
                .named(tree.root(), "circuit")
                .map(|c| tree.get(c, "name").into_owned())
                .collect(),
        }
    }
    /// The main circuit's name: the `<main>` element's, else the first circuit's.
    fn main_circuit(&self) -> String {
        let tree = &self.source.tree;
        let root = tree.root();
        tree.named(root, "main")
            .next()
            .or_else(|| tree.named(root, "circuit").next())
            .map(|e| tree.get(e, "name").into_owned())
            .unwrap_or_default()
    }
    fn libraries(&self) -> Vec<Library> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "lib")
            .map(|l| Library {
                id: tree.get(l, "name").into_owned(),
                descriptor: tree.get(l, "desc").into_owned(),
            })
            .collect()
    }
    /// The document `edit` would make of this revision, leaving this one as it
    /// is: same id and path, so it loads with the same libraries, and no
    /// history. For checking what an edit does before applying it; applying
    /// the same edit afterwards gives the same revision.
    pub fn preview(&self, expected: &str, circuit: &str, edit: Edit) -> Result<Document> {
        Ok(self.preview_edit(expected, circuit, edit)?.0)
    }
    /// Copy the local definition used at one site on `parent`, and point only
    /// that component at the copy. All occurrences of the parent see this edit.
    /// Nested definitions stay shared. Check the runtime's instance ports
    /// before committing the returned document with `apply_fork`.
    pub fn preview_specialize(
        &self,
        expected: &str,
        parent: &str,
        id: &str,
        name: &str,
    ) -> Result<Document> {
        self.check(expected)?;
        let xml = editing::specialize::copy(self, parent, id, name)?;
        let mut preview = self.fork();
        preview.change(
            xml.into_bytes(),
            EditOutcome {
                title: format!("创建独立子电路 {name}"),
                circuit: parent.into(),
                ..Default::default()
            },
        )?;
        let tree = &preview.source.tree;
        if editing::display::is_carrier(tree, editing::find(tree, name)?) {
            return Err(Error::InvalidCommand(
                "新名称会将副本识别为自定义面板接口".into(),
            ));
        }
        Ok(preview)
    }
    fn preview_edit(
        &self,
        expected: &str,
        circuit: &str,
        edit: Edit,
    ) -> Result<(Document, EditOutcome)> {
        let mut preview = self.fork();
        let outcome = preview.edit(expected, circuit, edit)?;
        Ok((preview, outcome))
    }
    /// An isolated editable preview at the same revision, without undo history.
    pub fn fork(&self) -> Self {
        Document {
            instance: self.instance,
            id: self.id.clone(),
            path: self.path.clone(),
            name: self.name.clone(),
            source: self.source.clone(),
            saved_digest: self.saved_digest.clone(),
            last_write: self.last_write.clone(),
            undo: Vec::new(),
            redo: Vec::new(),
            pending: None,
        }
    }

    /// Commit a sequence of preview edits as one undo step, using the exact
    /// bytes that were inspected and simulated. The caller checks libraries.
    pub fn apply_fork(
        &mut self,
        base: &RevisionIdentity,
        preview: &Document,
        title: &str,
    ) -> Result<EditOutcome> {
        if !base.matches(self) || preview.instance != self.instance || preview.path != self.path {
            return Err(Error::StaleRevision);
        }
        let outcome = EditOutcome {
            title: title.into(),
            circuit: preview.main_circuit(),
            changed_circuits: changed_circuits(&self.source.tree, &preview.source.tree),
            ..Default::default()
        };
        if self.bytes() == preview.bytes() {
            return Ok(outcome);
        }
        self.change_in_scope(
            preview.bytes().to_vec(),
            outcome,
            preview.source.scope_from(self),
        )
    }
    /// Seal a trial edit against this exact occurrence of the base revision.
    /// The host can publish the result atomically after checking dependencies.
    pub fn prepare_fork(
        &self,
        base: &RevisionIdentity,
        draft: &Document,
        title: &str,
    ) -> Result<(Document, PreparedEdit)> {
        let mut preview = self.fork();
        let outcome = preview.apply_fork(base, draft, title)?;
        Ok(self.prepared_change(preview, outcome, title))
    }

    /// Prepare the same change as `preview` along with a short-lived patch.
    /// The caller owns checks on mutable external state (path, libraries).
    pub fn prepare_edit(
        &self,
        expected: &str,
        circuit: &str,
        edit: Edit,
        title: &str,
    ) -> Result<(Document, PreparedEdit)> {
        let (preview, outcome) = self.preview_edit(expected, circuit, edit)?;
        Ok(self.prepared_change(preview, outcome, title))
    }

    /// Create and populate one page in a single checked patch. Neither the
    /// empty page nor a partial layout should become a real undo step.
    pub fn prepare_new_circuit(
        &self,
        expected: &str,
        source: &str,
        name: &str,
        edits: Vec<Edit>,
        title: &str,
    ) -> Result<(Document, PreparedEdit)> {
        let blank = self.preview(expected, source, Edit::AddCircuit { name: name.into() })?;
        let (preview, outcome) =
            blank.preview_edit(&blank.revision(), name, Edit::Batch { edits })?;
        Ok(self.prepared_change(preview, outcome, title))
    }

    fn prepared_change(
        &self,
        preview: Document,
        mut outcome: EditOutcome,
        title: &str,
    ) -> (Document, PreparedEdit) {
        outcome.title = title.to_owned();
        let prepared = PreparedEdit {
            scope: preview.source.scope_from(self),
            base: self.revision_identity(),
            patch: patch::diff(self.bytes(), preview.bytes()),
            result: preview.revision(),
            outcome,
        };
        (preview, prepared)
    }
    /// Commit the exact, previously checked bytes using normal history
    /// and journal recording. No buffer from the caller can be substituted.
    pub fn apply_prepared(&mut self, prepared: &PreparedEdit) -> Result<EditOutcome> {
        if !prepared.matches(self) {
            return Err(Error::StaleRevision);
        }
        let bytes = patch::apply(self.bytes(), &prepared.patch)?;
        if digest(&bytes) != prepared.result {
            return Err(Error::StaleRevision);
        }
        self.change_in_scope(bytes, prepared.outcome.clone(), prepared.scope)
    }
    /// Applies an edit as splices of the stored file, so bytes the edit does
    /// not touch stay as they are. `Replace` keeps the current bytes of every
    /// top-level element (circuit, library, …) whose content it leaves equal.
    /// Returns what changed, for the host's edit result and history title.
    pub fn edit(&mut self, expected: &str, circuit: &str, edit: Edit) -> Result<EditOutcome> {
        if let Edit::Move { ids, delta, .. } = &edit {
            return self.translate(expected, circuit, ids, *delta, crate::WireEdit::default());
        }
        self.check(expected)?;
        let outcome = EditOutcome {
            title: edit_title(&edit, circuit, self),
            circuit: circuit.to_string(),
            ..EditOutcome::default()
        };
        let selecting = matches!(
            edit,
            Edit::Wire { .. }
                | Edit::Place { .. }
                | Edit::PlaceBuiltin { .. }
                | Edit::Delete { .. }
                | Edit::Attributes { .. }
                | Edit::Batch { .. }
        );
        let wiring = match &edit {
            Edit::Wire { .. } => true,
            Edit::Batch { edits } => edits.iter().any(|e| matches!(e, Edit::Wire { .. })),
            _ => false,
        };
        let old_wires = if wiring {
            wire_ends(&self.source.tree, circuit)?
                .into_iter()
                .collect::<HashSet<_>>()
        } else {
            HashSet::new()
        };
        let next = match &edit {
            Edit::Replace { xml, .. } => {
                precheck(xml.as_bytes())?;
                let input = Tree::index(xml.clone())?;
                validate(&input)?;
                Some(splice::merge(&self.source.tree, &input)?)
            }
            Edit::Batch { edits } => batch(&self.source.tree, circuit, edits)?,
            edit => editing::apply(&self.source.tree, circuit, edit.clone())?,
        };
        // A file read in another encoding indexes as its UTF-8 text.
        let Some(text) = next.filter(|text| *text != self.source.tree.text()) else {
            return Ok(outcome);
        };
        let previous = self.source.clone();
        let mut source = self.source.derive(text.into_bytes())?;
        crate::mouse::check_edit(&source.tree, circuit, &edit)?;
        let wire = |e: &Edit| match e {
            Edit::Wire { .. } => true,
            Edit::Delete { ids } => wire_ids(ids),
            _ => false,
        };
        let items = match &edit {
            Edit::Batch { edits } => edits.as_slice(),
            other => std::slice::from_ref(other),
        };
        if items.iter().all(wire) {
            source.edited_from = Some((EditScope::Wires, self.revision_identity()));
        } else if items.iter().all(|e| matches!(e, Edit::Attributes { .. })) {
            source.edited_from = Some((EditScope::Attributes, self.revision_identity()));
        }
        let mut outcome = self.commit(source, outcome);
        outcome.changed_circuits = changed_circuits(&previous.tree, &self.source.tree);
        if selecting {
            let tree = &self.source.tree;
            if wiring {
                outcome.wires = wire_ends(tree, circuit)?
                    .iter()
                    .enumerate()
                    .filter(|(_, ends)| !old_wires.contains(ends))
                    .map(|(k, _)| format!("w{k}"))
                    .collect();
            }
            let items = match edit {
                Edit::Batch { edits } => edits,
                edit => vec![edit],
            };
            let mut sheet = None;
            for item in items {
                match item {
                    Edit::Place { location, name, .. }
                    | Edit::PlaceBuiltin { location, name, .. } => {
                        let sheet = sheet.get_or_insert_with(|| {
                            editing::find(tree, circuit)
                                .and_then(|c| editing::Sheet::new(tree, c))
                                .ok()
                        });
                        if let Some(id) = sheet.as_ref().and_then(|s| s.placed(location, &name)) {
                            outcome.components.push(id.to_owned());
                        }
                    }
                    Edit::Attributes { id, .. } => outcome.components.push(id),
                    _ => {}
                }
            }
        }
        Ok(outcome)
    }
    /// One circuit's view, without building the others.
    pub fn circuit_view(&self, name: &str) -> Result<Option<Circuit>> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .find(|&c| tree.get(c, "name") == name)
            .map(|c| editing::Sheet::new(tree, c).map(editing::Sheet::view))
            .transpose()
    }
    /// Commits new bytes with `title`, keeping the undo/redo stacks.
    fn change(&mut self, bytes: Vec<u8>, outcome: EditOutcome) -> Result<EditOutcome> {
        self.change_in_scope(bytes, outcome, None)
    }

    fn change_in_scope(
        &mut self,
        bytes: Vec<u8>,
        outcome: EditOutcome,
        scope: Option<EditScope>,
    ) -> Result<EditOutcome> {
        if bytes == self.bytes() {
            return Ok(outcome);
        }
        let mut source = self.source.derive(bytes)?;
        source.edited_from = scope.map(|s| (s, self.revision_identity()));
        Ok(self.commit(source, outcome))
    }

    fn commit(&mut self, source: Source, outcome: EditOutcome) -> EditOutcome {
        let previous = std::mem::replace(&mut self.source, Arc::new(source));
        let title = if outcome.title.is_empty() {
            "编辑电路".to_string()
        } else {
            outcome.title.clone()
        };
        if self.pending.is_some() {
            let patch = patch::diff(previous.bytes(), self.bytes());
            self.record(Op::Change {
                title: title.clone(),
                revision: self.source.revision.clone(),
                patch,
            });
        }
        push_undo(
            &mut self.undo,
            Step {
                scope: self.source.edited_from.as_ref().map(|(s, _)| *s),
                bytes: previous.bytes().into(),
                title,
            },
        );
        self.redo.clear();
        outcome
    }
    pub fn undo(&mut self, expected: &str) -> Result<EditOutcome> {
        self.check(expected)?;
        let Some(step) = self.undo.last() else {
            return Ok(EditOutcome::default());
        };
        let mut source = self.source.derive(step.bytes.to_vec())?;
        source.edited_from = step.scope.map(|s| (s, self.revision_identity()));
        let source = Arc::new(source);
        let step = self.undo.pop().expect("checked above");
        let current = std::mem::replace(&mut self.source, source);
        self.redo.push(Step {
            scope: step.scope,
            bytes: current.bytes().into(),
            title: step.title.clone(),
        });
        self.record(Op::Undo(self.source.revision.clone()));
        Ok(EditOutcome {
            title: step.title,
            changed_circuits: changed_circuits(&current.tree, &self.source.tree),
            ..EditOutcome::default()
        })
    }
    pub fn redo(&mut self, expected: &str) -> Result<EditOutcome> {
        self.check(expected)?;
        let Some(step) = self.redo.last() else {
            return Ok(EditOutcome::default());
        };
        let mut source = self.source.derive(step.bytes.to_vec())?;
        source.edited_from = step.scope.map(|s| (s, self.revision_identity()));
        let source = Arc::new(source);
        let step = self.redo.pop().expect("checked above");
        let current = std::mem::replace(&mut self.source, source);
        self.undo.push(Step {
            scope: step.scope,
            bytes: current.bytes().into(),
            title: step.title.clone(),
        });
        self.record(Op::Redo(self.source.revision.clone()));
        Ok(EditOutcome {
            title: step.title,
            changed_circuits: changed_circuits(&current.tree, &self.source.tree),
            ..EditOutcome::default()
        })
    }
    pub fn save(&mut self, expected: &str, target: Option<&Path>) -> Result<()> {
        self.save_checked(expected, target, None)
    }
    pub fn save_checked(
        &mut self,
        expected: &str,
        target: Option<&Path>,
        target_revision: Option<&str>,
    ) -> Result<()> {
        self.write_checked(expected, target, target_revision, None)
    }
    /// For edits approved against a particular source file. Check the
    /// identity under the same lock as the conditional replacement.
    pub fn save_to_source(&mut self, expected: &str, source: &crate::FileStamp) -> Result<()> {
        self.write_checked(expected, None, None, Some(source))
    }
    fn write_checked(
        &mut self,
        expected: &str,
        target: Option<&Path>,
        target_revision: Option<&str>,
        identity: Option<&crate::FileStamp>,
    ) -> Result<()> {
        self.check(expected)?;
        let target = target
            .or(self.path.as_deref())
            .ok_or_else(|| Error::InvalidCommand("请先选择保存位置".into()))?;
        let target = save_destination(target)?;
        let parent = target.parent().expect("resolved parent").to_path_buf();
        let in_place = self.path.as_deref() == Some(target.as_path());
        if identity.is_some() && !in_place {
            return Err(Error::ExternalChange);
        }
        let overwrite = if in_place {
            Some(self.saved_digest.as_deref().ok_or(Error::ExternalChange)?)
        } else {
            if target_revision.is_none() && target.exists() {
                return Err(Error::InvalidCommand(
                    "目标文件已存在或已经改变，请重新选择保存位置".into(),
                ));
            }
            target_revision
        };
        // Saving into another directory rewrites relative library paths in
        // the draft and in every undo and redo step.
        let rebased = match self.path.as_ref().and_then(|p| p.parent()) {
            Some(previous) if previous != parent => {
                let mut paths = LibraryRewrites::new();
                let bytes = rebase_libraries(self.bytes(), previous, &parent, &mut paths)?;
                let source = if bytes != self.bytes() {
                    let mut rebased = Source::new(bytes)?;
                    rebased.rebased_from = Some(self.revision_identity());
                    Arc::new(rebased)
                } else {
                    self.source.clone()
                };
                let mut rebase = |steps: &[Step]| {
                    steps
                        .iter()
                        .map(|step| {
                            Ok(Step {
                                scope: step.scope,
                                bytes: rebase_libraries(
                                    &step.bytes,
                                    previous,
                                    &parent,
                                    &mut paths,
                                )?
                                .into(),
                                title: step.title.clone(),
                            })
                        })
                        .collect::<Result<Vec<_>>>()
                };
                Some((source, rebase(&self.undo)?, rebase(&self.redo)?))
            }
            _ => None,
        };
        let bytes = rebased
            .as_ref()
            .map_or(self.bytes(), |(source, _, _)| source.bytes());
        // A new file gets a new file's permissions, not the temporary file's private 0600.
        let mut temp = match overwrite {
            #[cfg(unix)]
            None => tempfile::Builder::new()
                .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o666))
                .tempfile_in(&parent)?,
            _ => tempfile::NamedTempFile::new_in(&parent)?,
        };
        temp.write_all(bytes)?;
        temp.as_file().sync_all()?;
        #[cfg(windows)]
        let staged = crate::FileStamp::of(temp.as_file()).ok();
        let (written, previous) = if let Some(expected) = overwrite {
            crate::file::replace(temp, &target, expected, in_place, identity)?
        } else {
            // A competing writer may create the target after the existence check.
            let new_file = temp
                .persist_noclobber(&target)
                .map_err(|e| Error::Io(e.to_string()))?;
            (new_file, None)
        };
        #[cfg(windows)]
        let published = staged.and_then(|stamp| stamp.published(written, &target));
        #[cfg(unix)]
        let published = crate::FileStamp::of(&written).ok();
        self.last_write =
            published.map(|written| Arc::new(crate::file::WriteReceipt { previous, written }));
        if let Some((source, undo, redo)) = rebased {
            self.source = source;
            self.undo = undo;
            self.redo = redo;
            self.pending = None;
        }
        let name = target.file_name().unwrap().to_string_lossy().into_owned();
        if self.path.as_deref() != Some(target.as_path()) || self.name != name {
            self.path = Some(target);
            self.name = name;
            self.instance = uuid::Uuid::new_v4();
            self.record(Op::Location {
                path: self.path.clone(),
                name: self.name.clone(),
            });
        }
        self.saved_digest = Some(self.revision());
        self.record(Op::Saved(self.saved_digest.clone()));
        Ok(())
    }
}

impl Document {
    pub fn relocate(&mut self, from: &Path, to: &Path) {
        if let Some(next) = self.path.as_deref().and_then(|p| relocated(p, from, to)) {
            self.name = next
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            self.path = Some(next);
            self.instance = uuid::Uuid::new_v4();
            self.record(Op::Location {
                path: self.path.clone(),
                name: self.name.clone(),
            });
        }
    }
}

/// Resolve the parent, keeping the final path component. Atomic saves
/// replace this directory entry, even for a missing file or a symlink.
pub(crate) fn save_destination(target: &Path) -> Result<PathBuf> {
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    Ok(parent.canonicalize()?.join(
        target
            .file_name()
            .ok_or_else(|| Error::InvalidCommand("无效文件名".into()))?,
    ))
}

/// Where `path` is after `from` moved to `to`: `to` itself when `path` is
/// `from` (joining the empty rest would leave a trailing separator, which
/// the file system then reads as a directory), else `to` joined with the rest.
pub(crate) fn relocated(path: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    let relative = path.strip_prefix(from).ok()?;
    Some(if relative.as_os_str().is_empty() {
        to.to_path_buf()
    } else {
        to.join(relative)
    })
}

impl Document {
    /// A move with the wire edits the native side's `MoveGesture` returned:
    /// one undo step "移动 N 个对象", selecting what moved.
    pub fn translate(
        &mut self,
        expected: &str,
        circuit: &str,
        ids: &[String],
        delta: Point,
        wires: crate::WireEdit,
    ) -> Result<EditOutcome> {
        self.translate_with_ports(expected, circuit, ids, delta, wires, &[])
    }

    /// Apply a native move with the component contacts at its destination.
    /// Two wire ends that land on a port must remain independently selectable.
    pub fn translate_with_ports(
        &mut self,
        expected: &str,
        circuit: &str,
        ids: &[String],
        delta: Point,
        wires: crate::WireEdit,
        ports: &[Point],
    ) -> Result<EditOutcome> {
        self.check(expected)?;
        let title = format!("移动 {} 个对象", ids.len());
        let outcome = EditOutcome {
            title,
            circuit: circuit.to_string(),
            ..EditOutcome::default()
        };
        let before = self.source.clone();
        let Some((text, selected)) =
            editing::translate(&before.tree, circuit, ids, delta, &wires, ports)?
        else {
            return Ok(outcome);
        };
        let previous = self.source.revision.clone();
        let mut outcome = self.change_in_scope(
            text.into_bytes(),
            outcome,
            wire_ids(ids).then_some(EditScope::Wires),
        )?;
        outcome.changed_circuits = changed_circuits(&before.tree, &self.source.tree);
        if outcome.changed_circuits.is_empty() && self.source.revision == previous {
            return Ok(outcome);
        }
        outcome.components =
            editing::moved_components(&before.tree, &self.source.tree, circuit, ids, delta)?;
        outcome.wires = selected;
        Ok(outcome)
    }
}

fn wire_ids(ids: &[String]) -> bool {
    !ids.is_empty()
        && ids.iter().all(|id| {
            id.strip_prefix('w')
                .is_some_and(|s| s.parse::<usize>().is_ok())
        })
}

/// The circuits whose element differs between two revisions: added and
/// changed ones in file order, then removed ones. Display carrier identity
/// also depends on which library supplies the native pins.
fn changed_circuits(before: &Tree, after: &Tree) -> Vec<String> {
    let circuits = |tree: &Tree| -> Vec<(String, usize)> {
        tree.named(tree.root(), "circuit")
            .map(|c| (tree.get(c, "name").into_owned(), c))
            .collect()
    };
    let (old, new) = (circuits(before), circuits(after));
    let sources: HashMap<&str, usize> = old.iter().map(|(name, c)| (name.as_str(), *c)).collect();
    let mut changed: Vec<String> = new
        .iter()
        .filter(|(name, c)| {
            sources.get(name.as_str()).is_none_or(|&previous| {
                before.source(previous) != after.source(*c)
                    || (name.starts_with("VibeDisplay_")
                        && editing::display::is_carrier(before, previous)
                            != editing::display::is_carrier(after, *c))
            })
        })
        .map(|(name, _)| name.clone())
        .collect();
    for (name, _) in &old {
        if !new.iter().any(|(other, _)| other == name) {
            changed.push(name.clone());
        }
    }
    changed
}

/// A batch's edits applied in order, each on the text the previous one made;
/// the final text, or None when nothing changed.
fn batch(tree: &Tree, circuit: &str, edits: &[Edit]) -> Result<Option<String>> {
    if edits.is_empty() {
        return Err(Error::InvalidCommand("批量修改是空的".into()));
    }
    let mut current: Option<Tree> = None;
    let mut remaining = edits;
    while let Some((edit, rest)) = remaining.split_first() {
        if !matches!(
            edit,
            Edit::Wire { .. } | Edit::Place { .. } | Edit::Delete { .. } | Edit::Attributes { .. }
        ) {
            return Err(Error::InvalidCommand(
                "批量修改只能包含导线、放置、删除和属性修改".into(),
            ));
        }
        let base = current.as_ref().unwrap_or(tree);
        let (count, text) = if matches!(
            (edit, rest.first()),
            (Edit::Place { .. }, Some(Edit::Place { .. }))
                | (Edit::Wire { .. }, Some(Edit::Wire { .. }))
        ) && let Some((n, text)) =
            editing::insert_run(base, circuit, remaining)?
        {
            (n, Some(text))
        } else {
            (1, editing::apply(base, circuit, edit.clone())?)
        };
        if let Some(text) = text {
            current = Some(base.reindex(text)?.0);
        }
        remaining = &remaining[count..];
    }
    Ok(current.map(|tree| tree.text().to_owned()))
}

/// The history title for an edit, in the old application's formats.
fn edit_title(edit: &Edit, circuit: &str, doc: &Document) -> String {
    let short = |value: &str| {
        let mut text: String = value.chars().take(24).collect();
        if value.chars().count() > 24 {
            text.push('\u{2026}');
        }
        text.replace(['\n', '\r'], " ")
    };
    match edit {
        Edit::Wire { points } => match (points.first(), points.last()) {
            (Some(a), Some(b)) => format!("连接导线 ({},{}) \u{2192} ({},{})", a.x, a.y, b.x, b.y),
            _ => "绘制导线".into(),
        },
        Edit::Place {
            name,
            library,
            attributes,
            ..
        } if display::is_placement(name, library.as_deref(), attributes) => {
            let label = display::definition(attributes)
                .and_then(|raw| display::Display::parse(raw).ok())
                .map_or("自定义面板", |panel| panel.label());
            format!("放置{label}")
        }
        Edit::Attributes { id, values }
            if let Some(raw) = display::definition(values)
                && let Ok(Some(attr)) =
                    editing::display::current(&doc.source.tree, circuit, id) =>
        {
            let label = display::Display::parse(raw).map_or("自定义面板", |d| d.label());
            editing::display::change_title(&doc.source.tree, attr, raw)
                .map(|title| format!("{label} · {title}"))
                .unwrap_or_else(|| format!("修改{label}"))
        }
        Edit::Place { attributes, .. } | Edit::PlaceBuiltin { attributes, .. }
            if attributes.contains_key(crate::button::KEY) =>
        {
            "放置按钮".into()
        }
        Edit::Attributes { values, .. } if values.contains_key(crate::button::KEY) => {
            "修改按钮".into()
        }
        Edit::Attributes { values, .. } if values.contains_key(crate::mouse::KEY) => {
            if values.contains_key("width") {
                "调整鼠标输出位宽".into()
            } else {
                "修改鼠标".into()
            }
        }
        Edit::Place { name, .. } => format!("放置 {name}"),
        Edit::PlaceBuiltin { name, library, .. } => {
            let desc = library.descriptor();
            if doc
                .source
                .tree
                .named(doc.source.tree.root(), "lib")
                .any(|item| doc.source.tree.get(item, "desc") == desc)
            {
                format!("放置 {name}")
            } else {
                format!("放置 {name} 并添加元件库 {desc}")
            }
        }
        Edit::Move { ids, .. } => format!("移动 {} 个对象", ids.len()),
        Edit::Delete { ids } => format!("删除 {} 个对象", ids.len()),
        Edit::Attributes { id, values } => {
            let tree = &doc.source.tree;
            let label = editing::find(tree, circuit)
                .and_then(|c| editing::Sheet::new(tree, c))
                .ok()
                .and_then(|sheet| sheet.label(id))
                .unwrap_or_else(|| id.clone());
            let parts: Vec<String> = values
                .iter()
                .map(|(name, value)| format!("{} \u{2192} {}", name, short(value)))
                .collect();
            format!("{} \u{b7} {}", label, parts.join("\u{3001}"))
        }
        Edit::Replace { title, .. } => title.clone().unwrap_or_else(|| "替换电路内容".into()),
        Edit::Batch { edits } => match edits.as_slice() {
            [one] => edit_title(one, circuit, doc),
            all if let Some(title) = crate::mouse::batch_title(all) => title.into(),
            all if all.iter().all(|e| matches!(e, Edit::Place { .. })) => {
                format!("放置 {} 个元件", all.len())
            }
            all if all.iter().all(|e| matches!(e, Edit::Wire { .. })) => {
                format!("绘制 {} 条导线", all.len())
            }
            all if all.iter().all(|e| matches!(e, Edit::Attributes { .. })) => {
                format!("修改 {} 个元件的属性", all.len())
            }
            all => format!("{} 处修改", all.len()),
        },
        Edit::AddCircuitLibrary { .. } => "添加电路元件库".into(),
        Edit::AddJarLibrary { .. } => "添加 JAR 元件库".into(),
        Edit::AddLibrary { library } => format!("添加元件库 {}", library.descriptor()),
        Edit::AddCircuit { .. } => "添加电路".into(),
        Edit::RenameCircuit { .. } => "重命名电路".into(),
        Edit::DeleteCircuit => "删除电路".into(),
        Edit::SetMain => "设置主电路".into(),
    }
}

/// Canonical endpoint pairs survive deletions and Logisim junction splitting.
fn wire_ends(tree: &Tree, circuit: &str) -> Result<Vec<(Point, Point)>> {
    editing::Sheet::new(tree, editing::find(tree, circuit)?)?
        .segments()
        .map(|(a, b)| {
            Ok(if (a.x, a.y) <= (b.x, b.y) {
                (a, b)
            } else {
                (b, a)
            })
        })
        .collect()
}
