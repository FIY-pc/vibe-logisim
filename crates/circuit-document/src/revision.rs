//! A revision of a document that the native side is sent: what the worker
//! needs to keep its loaded project current without a file, and the
//! per-circuit difference between two revisions.

mod impact;
mod pins;

use crate::{Point, Result, Source, Wire, editing::Sheet, splice::Tree};
use std::{collections::HashMap, path::Path, sync::Arc};

/// File-local hierarchy metadata. Definition order also determines palette order.
/// Library-qualified components never refer to a local circuit.
pub struct CircuitHeader {
    pub name: String,
    pub children: Vec<String>,
    pub plain_symbol: bool,
}

/// One circuit's ids: component ids in file order, wire ends in file order
/// (wire `k` is `w<k>`).
#[derive(Clone, Debug)]
pub struct CircuitIds {
    pub name: String,
    pub components: Vec<String>,
    pub wires: Vec<Wire>,
}

/// One circuit's part of the change between two revisions.
///
/// A component keeps its id while its anchor is free, so a part that moved
/// appears as removed and added. Wires are matched by their ends: `wires` is
/// the whole wire list after the change, in file order, and the worker makes
/// its wires these — which also keeps Logisim's load-time splitting of a wire
/// at a junction in step with the file.
#[derive(Clone, Debug)]
pub struct CircuitChange {
    pub name: String,
    /// Components the circuit has and the other revision does not.
    pub removed: Vec<String>,
    /// Components the other revision has and the circuit does not: id and the
    /// `<comp>` element's text.
    pub added: Vec<(String, String)>,
    pub wires: Vec<Wire>,
}

/// The wires a move takes out and the segments it adds, in file order (the
/// added ones go after the circuit's last wire).
#[derive(Clone, Debug, Default)]
pub struct WireEdit {
    pub removed: Vec<String>,
    pub added: Vec<(Point, Point)>,
}

/// One revision of a document: its id, name, directory and bytes, shareable
/// with the native side so it can hold and compare revisions.
#[derive(Clone)]
pub struct Revision {
    instance: uuid::Uuid,
    id: String,
    name: String,
    directory: Option<std::path::PathBuf>,
    source: Arc<Source>,
}

impl Revision {
    /// Check an edit target without copying every drawing into a circuit view.
    pub fn is_display(&self, circuit: &str, id: &str) -> Result<bool> {
        Ok(crate::editing::display::current(&self.source.tree, circuit, id)?.is_some())
    }

    pub(crate) fn new(
        instance: uuid::Uuid,
        id: &str,
        name: &str,
        path: Option<&Path>,
        source: &Arc<Source>,
    ) -> Self {
        Self {
            instance,
            id: id.to_owned(),
            name: name.to_owned(),
            directory: path.and_then(Path::parent).map(Path::to_path_buf),
            source: source.clone(),
        }
    }
    /// Identifies this exact source, including across undo to identical bytes.
    pub fn identity(&self) -> crate::RevisionIdentity {
        crate::RevisionIdentity(Arc::downgrade(&self.source))
    }
    pub fn has_identity(&self, source: &crate::RevisionIdentity) -> bool {
        source.0.ptr_eq(&Arc::downgrade(&self.source))
    }
    /// A still-pending operation belongs to this opening of the file.
    /// Even a round trip through Save As retires that opening.
    pub fn is_current(&self, doc: &crate::Document) -> bool {
        self.instance == doc.instance() && self.id == doc.id && self.identity().matches(doc)
    }
    pub fn document(&self) -> &str {
        &self.id
    }
    pub fn revision(&self) -> &str {
        &self.source.revision
    }
    pub fn name(&self) -> &str {
        &self.name
    }
    /// Where the document's file lives; relative library references resolve
    /// against it. None for a document that has no file yet.
    pub fn directory(&self) -> Option<&Path> {
        self.directory.as_deref()
    }
    pub fn bytes(&self) -> &[u8] {
        self.source.bytes()
    }
    /// Resolve a unique built-in library in a placement snapshot.
    pub fn builtin_id(&self, library: crate::BuiltinLibrary) -> Result<Option<String>> {
        crate::editing::builtin_id(&self.source.tree, library.descriptor())
    }
    /// Every `<lib>`'s name and descriptor, in file order.
    pub fn libraries(&self) -> Vec<(String, String)> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "lib")
            .map(|lib| {
                (
                    tree.get(lib, "name").into_owned(),
                    tree.get(lib, "desc").into_owned(),
                )
            })
            .collect()
    }
    /// A project may replace tool defaults in its library declarations.
    /// The base Text Tool edits annotations and is not a component factory.
    pub fn custom_component_tools(&self) -> bool {
        let tree = &self.source.tree;
        tree.named(tree.root(), "lib").any(|lib| {
            tree.children(lib).iter().any(|&n| {
                tree.get(lib, "desc") != "#Base"
                    || tree.tag(n) != "tool"
                    || tree.get(n, "name") != "Text Tool"
            })
        })
    }
    /// Project options in file order, including duplicate entries.
    pub fn options(&self) -> Vec<(String, String)> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "options")
            .flat_map(|o| tree.named(o, "a"))
            .map(|a| {
                (
                    tree.get(a, "name").into_owned(),
                    tree.get(a, "val").into_owned(),
                )
            })
            .collect()
    }

    /// The `source` attribute of the project element (the file's Logisim version).
    pub fn source_version(&self) -> Option<String> {
        let tree = &self.source.tree;
        tree.attr(tree.root(), "source")
            .map(|v| v.into_owned())
            .filter(|v| !v.is_empty())
    }
    /// Original appearance markup, when present. Electrical readers need
    /// the anchor and each port's binding to a pin in this same revision.
    pub fn circuit_appearance(&self, name: &str) -> Result<Option<&str>> {
        let tree = &self.source.tree;
        let circuit = tree
            .named(tree.root(), "circuit")
            .find(|&c| tree.get(c, "name") == name)
            .ok_or_else(|| crate::Error::InvalidDocument("找不到电路".into()))?;
        let mut appearances = tree.named(circuit, "appear");
        let first = appearances.next();
        if appearances.next().is_some() {
            return Err(crate::Error::InvalidDocument("子电路外观重复".into()));
        }
        Ok(first.map(|node| tree.source(node)))
    }

    /// Read local references without constructing the geometry of each sheet.
    pub fn circuit_headers(&self) -> Vec<CircuitHeader> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .map(|c| CircuitHeader {
                name: tree.get(c, "name").into_owned(),
                children: tree
                    .named(c, "comp")
                    .filter(|&node| tree.attr(node, "lib").is_none())
                    .map(|node| tree.get(node, "name").into_owned())
                    .collect(),
                plain_symbol: tree.named(c, "appear").next().is_none()
                    && tree
                        .named(c, "a")
                        .all(|a| match tree.get(a, "name").as_ref() {
                            "clabel" => tree.attr(a, "val").is_some_and(|v| v.is_empty()),
                            "appearance" => tree.get(a, "val") == "classic",
                            _ => true,
                        }),
            })
            .collect()
    }

    /// True when a palette has no other subcircuit to offer or cycle to resolve.
    pub fn only_circuit(&self, name: &str) -> bool {
        let tree = &self.source.tree;
        let mut circuits = tree.named(tree.root(), "circuit");
        circuits
            .next()
            .is_some_and(|id| tree.get(id, "name") == name)
            && circuits.next().is_none()
    }
    /// Resolve a sheet from the immutable bytes used by the caller. In
    /// particular, do not look a document up again after an async start.
    pub fn circuit_view(&self, name: &str) -> Result<Option<crate::Circuit>> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .find(|&c| tree.get(c, "name") == name)
            .map(|c| Sheet::new(tree, c).map(Sheet::view))
            .transpose()
    }

    /// Preview exactly the same segment splitting as a subsequent document
    /// move. Nothing here edits the source or allocates an undo step.
    pub fn translated_view(
        &self,
        name: &str,
        ids: &[String],
        delta: Point,
        wires: &WireEdit,
        ports: &[Point],
    ) -> Result<Option<crate::Circuit>> {
        self.translated(name, ids, delta, wires, ports)?
            .circuit_view(name)
    }

    /// A move preview that also includes the updated pin references in
    /// custom appearances, for checking how existing instances will bind.
    pub fn translated(
        &self,
        name: &str,
        ids: &[String],
        delta: Point,
        wires: &WireEdit,
        ports: &[Point],
    ) -> Result<Self> {
        let Some((text, _)) =
            crate::editing::translate(&self.source.tree, name, ids, delta, wires, ports)?
        else {
            return Ok(self.clone());
        };
        Ok(Self {
            source: Arc::new(self.source.derive(text.into_bytes())?),
            ..self.clone()
        })
    }

    /// Every circuit's ids, in file order.
    pub fn circuits(&self) -> Result<Vec<CircuitIds>> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .map(|c| ids(tree, c))
            .collect()
    }
    /// Fonts written on components with nonempty labels in this circuit.
    /// An omitted font leaves the choice to the runtime or library.
    pub fn component_label_fonts(&self, name: &str) -> impl Iterator<Item = Option<String>> + '_ {
        let tree = &self.source.tree;
        let circuit = tree
            .named(tree.root(), "circuit")
            .find(|&c| tree.get(c, "name") == name);
        circuit
            .into_iter()
            .flat_map(move |c| tree.named(c, "comp"))
            .filter_map(move |c| {
                let mut labeled = false;
                let mut font = None;
                for a in tree.named(c, "a") {
                    match tree.get(a, "name").as_ref() {
                        "label" => labeled = !tree.property(a).is_empty(),
                        "labelfont" => font = Some(tree.property(a)),
                        _ => {}
                    }
                }
                labeled.then_some(font)
            })
    }
    pub fn circuit(&self, name: &str) -> Result<Option<CircuitIds>> {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .find(|&c| tree.get(c, "name") == name)
            .map(|c| ids(tree, c))
            .transpose()
    }
    /// The text that brings `changes` (to this revision) to the native side:
    /// this revision's prolog (declaration and project start tag), then one
    /// `<circuit>` per change holding the elements it adds, in order. Read
    /// like the file itself, so the runtime's version repairs apply to them
    /// as they would in a whole load. None when the project element is empty.
    pub fn change_text(&self, changes: &[CircuitChange]) -> Option<String> {
        let tree = &self.source.tree;
        let prolog = tree.prolog()?;
        let added: usize = changes
            .iter()
            .flat_map(|change| &change.added)
            .map(|(_, element)| element.len() + 1)
            .sum();
        let mut text = String::with_capacity(prolog.len() + added + 24 * changes.len() + 16);
        text.push_str(prolog);
        for change in changes {
            text.push_str("\n<circuit>");
            for (_, element) in &change.added {
                text.push('\n');
                text.push_str(element);
            }
            text.push_str("\n</circuit>");
        }
        text.push_str("\n</");
        text.push_str(tree.tag(tree.root()));
        text.push_str(">\n");
        Some(text)
    }
    fn edit_trees<'a>(&'a self, next: &'a Revision) -> Option<(&'a Tree, &'a Tree)> {
        if self.instance != next.instance
            || self.id != next.id
            || self.name != next.name
            || self.directory != next.directory
            || self.revision() == next.revision()
        {
            return None;
        }
        Some((self.source.original_tree()?, next.source.original_tree()?))
    }

    /// Only artwork and input mappings on existing components in
    /// this same opening. External dependencies still need their own check.
    pub fn display_only_change(&self, next: &Revision) -> bool {
        self.edit_trees(next)
            .is_some_and(|(a, b)| crate::display::only_drawings(a, b))
    }

    /// What changed between this revision and `next`, per circuit; None when
    /// the two cannot be applied to one loaded project in place.
    ///
    /// In place means everything outside a circuit's components and wires is
    /// equal (the project element, the library list, every other top-level
    /// element, the circuit list, order and names, and each changed circuit's
    /// attributes and appearance). A new or gone circuit, or a changed
    /// attribute set or appearance, loads whole instead: Logisim reads those
    /// once, when a circuit is created.
    pub fn changes(&self, next: &Revision) -> Option<Vec<CircuitChange>> {
        let (before, after) = (&self.source.tree, &next.source.tree);
        let (a, b) = (before.root(), after.root());
        if before.tag(a) != after.tag(b) || before.open_tag(a) != after.open_tag(b) {
            return None;
        }
        let (old, new) = (before.children(a), after.children(b));
        if old.len() != new.len() {
            return None;
        }
        let mut changes = Vec::new();
        for (&x, &y) in old.iter().zip(new) {
            if before.tag(x) != after.tag(y) {
                return None;
            }
            if before.source(x) == after.source(y) {
                continue;
            }
            if before.tag(x) != "circuit" {
                return None;
            }
            changes.push(circuit_change(before, after, x, y)?);
        }
        Some(changes)
    }
}

fn circuit_change(before: &Tree, after: &Tree, x: usize, y: usize) -> Option<CircuitChange> {
    let name = after.get(y, "name").into_owned();
    if before.get(x, "name") != name || before.open_tag(x) != after.open_tag(y) {
        return None;
    }
    // Everything that is not a component or a wire is read when the circuit
    // is created and has to be equal.
    let other = |tree: &Tree, node: usize| -> Vec<usize> {
        tree.children(node)
            .iter()
            .copied()
            .filter(|&child| !matches!(tree.tag(child), "comp" | "wire"))
            .collect()
    };
    let (old_other, new_other) = (other(before, x), other(after, y));
    if old_other.len() != new_other.len() {
        return None;
    }
    for (&o, &n) in old_other.iter().zip(&new_other) {
        if before.tag(o) != after.tag(n) || before.source(o) != after.source(n) {
            return None;
        }
    }
    let old_sheet = Sheet::new(before, x).ok()?;
    let new_sheet = Sheet::new(after, y).ok()?;
    // A component stays when the same id is still in the circuit with the
    // same element text; anything else is removed and put back by id, which
    // is also how a changed attribute set reaches the loaded circuit.
    let old: HashMap<&str, &str> = old_sheet
        .components()
        .map(|(node, id)| (id, before.source(node)))
        .collect();
    let new: HashMap<&str, &str> = new_sheet
        .components()
        .map(|(node, id)| (id, after.source(node)))
        .collect();
    let removed = old_sheet
        .components()
        .filter(|&(node, id)| new.get(id) != Some(&before.source(node)))
        .map(|(_, id)| id.to_owned())
        .collect();
    let added: Vec<(String, String)> = new_sheet
        .components()
        .filter(|&(node, id)| old.get(id) != Some(&after.source(node)))
        .map(|(node, id)| (id.to_owned(), after.source(node).to_owned()))
        .collect();
    Some(CircuitChange {
        name,
        removed,
        added,
        wires: new_sheet
            .segments()
            .enumerate()
            .map(|(k, (from, to))| Wire {
                id: format!("w{k}"),
                from,
                to,
            })
            .collect(),
    })
}

fn ids(tree: &Tree, node: usize) -> Result<CircuitIds> {
    let sheet = Sheet::new(tree, node)?;
    Ok(CircuitIds {
        name: tree.get(node, "name").into_owned(),
        components: sheet.components().map(|(_, id)| id.to_owned()).collect(),
        wires: sheet
            .segments()
            .enumerate()
            .map(|(k, (from, to))| Wire {
                id: format!("w{k}"),
                from,
                to,
            })
            .collect(),
    })
}
