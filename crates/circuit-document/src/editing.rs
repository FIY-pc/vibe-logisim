//! Edits of one circuit, written as splices of the stored file, and the ids
//! the document view gives the circuit's objects.

pub(crate) mod display;
pub(crate) mod specialize;

use crate::{
    Circuit, Component, Edit, Error, Point, Result, Wire,
    junction::Segment,
    splice::{Element, Splices, Tree},
};
use std::{
    borrow::Cow,
    cmp::Ordering,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
};

fn stale() -> Error {
    Error::InvalidCommand("对象已失效".into())
}

pub(crate) struct Comp {
    pub(crate) node: usize,
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) library: Option<String>,
    pub(crate) location: Point,
}

pub(crate) struct Line {
    pub(crate) node: usize,
    pub(crate) segment: Segment,
}

/// One circuit's components and wires, in file order.
pub(crate) struct Sheet<'t> {
    tree: &'t Tree,
    node: usize,
    comps: Vec<Comp>,
    wires: Vec<Line>,
    /// Names of the libraries that provide Logisim's wiring components.
    wiring: HashSet<String>,
}

impl<'t> Sheet<'t> {
    pub(crate) fn new(tree: &'t Tree, node: usize) -> Result<Self> {
        let (mut comps, mut wires) = (Vec::new(), Vec::new());
        for &child in tree.children(node) {
            match tree.tag(child) {
                "comp" => comps.push(Comp {
                    node: child,
                    id: String::new(),
                    name: tree.get(child, "name").into_owned(),
                    library: tree.attr(child, "lib").map(Cow::into_owned),
                    location: Point::parse(&tree.get(child, "loc"))?,
                }),
                "wire" => wires.push(Line {
                    node: child,
                    segment: Segment {
                        from: Point::parse(&tree.get(child, "from"))?,
                        to: Point::parse(&tree.get(child, "to"))?,
                    },
                }),
                _ => {}
            }
        }
        anchor(tree, &mut comps);
        let wiring = tree
            .named(tree.root(), "lib")
            .filter(|&lib| tree.get(lib, "desc") == "#Wiring")
            .map(|lib| tree.get(lib, "name").into_owned())
            .collect();
        Ok(Self {
            tree,
            node,
            comps,
            wires,
            wiring,
        })
    }

    /// The components' element and id, in file order.
    pub(crate) fn components(&self) -> impl Iterator<Item = (usize, &str)> {
        self.comps.iter().map(|c| (c.node, c.id.as_str()))
    }

    /// The id of the component `name` at `location`.
    pub(crate) fn placed(&self, location: Point, name: &str) -> Option<&str> {
        self.comps
            .iter()
            .find(|c| c.location == location && c.name == name)
            .map(|c| c.id.as_str())
    }

    /// The component's label, or its name when it has none.
    pub(crate) fn label(&self, id: &str) -> Option<String> {
        let c = self.comps.iter().find(|c| c.id == id)?;
        let tree = self.tree;
        // Logisim reads the last `<a>` of a name.
        let label = tree
            .named(c.node, "a")
            .filter(|&a| tree.get(a, "name") == "label")
            .last()
            .map(|a| tree.property(a));
        Some(
            label
                .filter(|l| !l.is_empty())
                .unwrap_or_else(|| c.name.clone()),
        )
    }

    /// The wires' ends, in file order.
    pub(crate) fn segments(&self) -> impl Iterator<Item = (Point, Point)> {
        self.wires.iter().map(|w| (w.segment.from, w.segment.to))
    }

    pub(crate) fn view(self) -> Circuit {
        let tree = self.tree;
        Circuit {
            display_carrier: display::is_carrier(tree, self.node).then_some(true),
            name: tree.get(self.node, "name").into_owned(),
            components: self
                .comps
                .into_iter()
                .map(|c| Component {
                    // Logisim reads the last `<a>` of a name.
                    attributes: tree
                        .named(c.node, "a")
                        .map(|a| (tree.get(a, "name").into_owned(), tree.property(a)))
                        .collect(),
                    id: c.id,
                    name: c.name,
                    library: c.library,
                    location: c.location,
                })
                .collect(),
            wires: self
                .wires
                .iter()
                .enumerate()
                .map(|(k, w)| Wire {
                    id: format!("w{k}"),
                    from: w.segment.from,
                    to: w.segment.to,
                })
                .collect(),
        }
    }

    /// The components and wires `ids` name.
    fn resolve(&self, ids: &[String]) -> Result<(BTreeSet<usize>, BTreeSet<usize>)> {
        let comps: HashMap<&str, usize> = self
            .comps
            .iter()
            .enumerate()
            .map(|(i, c)| (c.id.as_str(), i))
            .collect();
        let (mut found, mut wires) = (BTreeSet::new(), BTreeSet::new());
        for id in ids {
            match comps.get(id.as_str()) {
                Some(&i) => found.insert(i),
                None => wires.insert(self.wire(id).ok_or_else(stale)?),
            };
        }
        Ok((found, wires))
    }

    /// Wire ids are `w<k>`, `k` counting the circuit's wires in file order.
    fn wire(&self, id: &str) -> Option<usize> {
        let k: usize = id.strip_prefix('w')?.parse().ok()?;
        (k < self.wires.len() && format!("w{k}") == id).then_some(k)
    }

    fn is_pin(&self, c: &Comp) -> bool {
        c.name == "Pin"
            && c.library
                .as_ref()
                .is_some_and(|lib| self.wiring.contains(lib))
    }

    /// Locations of the pins outside `moved`.
    fn pins_except(&self, moved: &BTreeSet<usize>) -> HashSet<Point> {
        self.comps
            .iter()
            .enumerate()
            .filter(|(i, c)| !moved.contains(i) && self.is_pin(c))
            .map(|(_, c)| c.location)
            .collect()
    }

    /// The custom appearance's `circ-port` elements and the pin location each names.
    fn ports(&self) -> Vec<(usize, Point)> {
        let tree = self.tree;
        tree.named(self.node, "appear")
            .flat_map(|appear| tree.named(appear, "circ-port"))
            .filter_map(|port| Some((port, Point::parse(&tree.attr(port, "pin")?).ok()?)))
            .collect()
    }
}

/// Component ids name the anchor location, `c<x>_<y>` with `m` for a minus
/// sign. Components that share a location are ordered by factory name and
/// then by their stored attributes (Java string order), and the k-th of them
/// (k ≥ 2) gets the suffix `_k`. These are the only component ids: the
/// native side is told them with every circuit it loads and never makes its
/// own.
fn anchor(tree: &Tree, comps: &mut [Comp]) {
    let mut stacks: HashMap<Point, Vec<usize>> = HashMap::new();
    for (i, c) in comps.iter().enumerate() {
        stacks.entry(c.location).or_default().push(i);
    }
    for (location, mut members) in stacks {
        if members.len() > 1 {
            let mut keyed: Vec<(usize, String)> = members
                .iter()
                .map(|&i| (i, fingerprint(tree, comps[i].node)))
                .collect();
            keyed.sort_by(|(a, x), (b, y)| {
                utf16(&comps[*a].name, &comps[*b].name).then_with(|| utf16(x, y))
            });
            members = keyed.into_iter().map(|(i, _)| i).collect();
        }
        let base = format!("c{}_{}", coordinate(location.x), coordinate(location.y));
        for (k, i) in members.into_iter().enumerate() {
            comps[i].id = if k == 0 {
                base.clone()
            } else {
                format!("{base}_{}", k + 1)
            };
        }
    }
}

fn coordinate(value: i32) -> String {
    if value < 0 {
        format!("m{}", value.unsigned_abs())
    } else {
        value.to_string()
    }
}

/// Java's `String.compareTo`: UTF-16 code units.
fn utf16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `name=value;` for each attribute the file stores, in file order (the order
/// Logisim writes them in).
fn fingerprint(tree: &Tree, comp: usize) -> String {
    let mut out = String::new();
    for a in tree.named(comp, "a") {
        out.push_str(&tree.get(a, "name"));
        out.push('=');
        out.push_str(&tree.property(a));
        out.push(';');
    }
    out
}

/// A Logisim `<a>` element; multi-line values (memory contents) are text.
fn property(name: &str, value: &str) -> Element {
    let a = Element::new("a").attr("name", name);
    if value.contains(['\n', '\r']) {
        a.text(value)
    } else {
        a.attr("val", value)
    }
}

fn wire_element(segment: &Segment) -> Element {
    Element::new("wire")
        .attr("from", segment.from.xml())
        .attr("to", segment.to.xml())
}

/// The element of the circuit named `circuit`.
pub(crate) fn find(tree: &Tree, circuit: &str) -> Result<usize> {
    tree.named(tree.root(), "circuit")
        .find(|&c| tree.get(c, "name") == circuit)
        .ok_or_else(|| Error::InvalidCommand("找不到电路".into()))
}

fn check_name(tree: &Tree, name: &str) -> Result<()> {
    if name.trim().is_empty()
        || tree
            .named(tree.root(), "circuit")
            .any(|c| tree.get(c, "name") == name)
    {
        Err(Error::InvalidCommand("电路名称为空或已存在".into()))
    } else {
        Ok(())
    }
}

fn finish(out: Splices<'_>) -> Result<Option<String>> {
    if out.is_empty() {
        Ok(None)
    } else {
        out.finish().map(Some)
    }
}

fn placed_element(
    name: &str,
    library: Option<&str>,
    location: Point,
    attributes: &BTreeMap<String, String>,
) -> Element {
    // Logisim's attribute order: lib, loc, name.
    let mut comp = Element::new("comp");
    if let Some(library) = library {
        comp = comp.attr("lib", library);
    }
    comp = comp.attr("loc", location.xml()).attr("name", name);
    for (key, value) in attributes {
        comp = comp.child(property(key, value));
    }
    comp
}

fn insert_parts(tree: &Tree, node: usize, parts: &[Element], out: &mut Splices<'_>) {
    match tree.named(node, "comp").last() {
        Some(last) => out.insert_after(last, parts),
        None => out.append(node, parts),
    }
}

/// Write consecutive independent insertions in one splice. Stop before any
/// endpoint that would split an earlier wire, or any multi-point gesture.
/// Those go through the regular junction and waypoint rules in order.
pub(crate) fn insert_run(
    tree: &Tree,
    circuit: &str,
    edits: &[Edit],
) -> Result<Option<(usize, String)>> {
    let node = find(tree, circuit)?;
    let mut out = Splices::new(tree);
    let count = match edits.first() {
        Some(Edit::Place { .. }) => {
            let mut parts = Vec::new();
            for edit in edits {
                let Edit::Place {
                    name,
                    library,
                    location,
                    attributes,
                } = edit
                else {
                    break;
                };
                if crate::display::is_placement(name, library.as_deref(), attributes) {
                    break;
                }
                parts.push(placed_element(
                    name,
                    library.as_deref(),
                    *location,
                    attributes,
                ));
            }
            if parts.len() < 2 {
                return Ok(None);
            }
            insert_parts(tree, node, &parts, &mut out);
            parts.len()
        }
        Some(Edit::Wire { .. }) => {
            let sheet = Sheet::new(tree, node)?;
            let mut plan = Plan::new(&sheet);
            for edit in edits {
                let Edit::Wire { points } = edit else {
                    break;
                };
                let &[from, to] = points.as_slice() else {
                    break;
                };
                let next = Segment { from, to };
                if from == to
                    || (from.x != to.x && from.y != to.y)
                    || plan
                        .wires
                        .iter()
                        .flatten()
                        .chain(&plan.added)
                        .any(|w| w.same(&next) || w.inside(from) || w.inside(to))
                {
                    break;
                }
                plan.added.push(next);
            }
            if plan.added.len() < 2 {
                return Ok(None);
            }
            plan.write(&sheet, &mut out);
            plan.added.len()
        }
        _ => return Ok(None),
    };
    Ok(Some((count, out.finish()?)))
}

/// A descriptor and its library id must both be unambiguous, even for
/// imported XML. The projected catalog and the committed drop share this rule.
pub(crate) fn builtin_id(tree: &Tree, descriptor: &str) -> Result<Option<String>> {
    let root = tree.root();
    let mut existing = tree
        .named(root, "lib")
        .filter(|&n| tree.get(n, "desc") == descriptor);
    let Some(n) = existing.next() else {
        return Ok(None);
    };
    let id = tree.get(n, "name").into_owned();
    if existing.next().is_some()
        || id.is_empty()
        || tree
            .named(root, "lib")
            .any(|m| m != n && tree.get(m, "name") == id)
    {
        return Err(Error::InvalidCommand(format!(
            "无法唯一确定元件库 {descriptor}。"
        )));
    }
    Ok(Some(id))
}

/// Allocate from the original tree so a preview and the placement always
/// agree, even in a file that refers to an undeclared library.
fn insert_library(tree: &Tree, desc: &str, out: &mut Splices<'_>) -> String {
    let root = tree.root();
    // Reserve references as well as existing library definitions.
    // An orphaned toolbar or component must never bind by accident.
    let mut ids = HashSet::new();
    let mut nodes = vec![root];
    while let Some(n) = nodes.pop() {
        if tree.tag(n) == "lib" {
            ids.insert(tree.get(n, "name"));
        }
        if let Some(id) = tree.attr(n, "lib") {
            ids.insert(id);
        }
        nodes.extend_from_slice(tree.children(n));
    }
    let id = (0..=ids.len())
        .map(|n| n.to_string())
        .find(|id| !ids.contains(id.as_str()))
        .unwrap();
    let item = Element::new("lib")
        .attr("desc", desc)
        .attr("name", id.as_str());
    if let Some(last) = tree.named(root, "lib").last() {
        out.insert_after(last, &[item]);
    } else {
        out.insert_before(tree.children(root)[0], &[item]);
    }
    id
}

/// The file after `edit`, or `None` when the edit changes nothing.
pub(crate) fn apply(tree: &Tree, circuit: &str, edit: Edit) -> Result<Option<String>> {
    let root = tree.root();
    let node = find(tree, circuit)?;
    let mut out = Splices::new(tree);
    match edit {
        Edit::AddCircuitLibrary { path, .. } => {
            let descriptor = format!("file#{path}");
            if path.is_empty() || path.contains('#') || builtin_id(tree, &descriptor)?.is_some() {
                return Err(Error::InvalidCommand(
                    "请选择未添加的电路库，路径不能含 #".into(),
                ));
            }
            insert_library(tree, &descriptor, &mut out);
        }
        Edit::AddJarLibrary { path, class, .. } => {
            let descriptor = format!("jar#{path}#{class}");
            if path.is_empty()
                || path.contains('#')
                || class.is_empty()
                || class.contains(['#', '/', '\\', ':'])
                || class.chars().any(char::is_whitespace)
                || descriptor.chars().any(char::is_control)
                || builtin_id(tree, &descriptor)?.is_some()
            {
                return Err(Error::InvalidCommand(
                    "请选择未添加的 JAR 元件库，检查路径和入口类".into(),
                ));
            }
            insert_library(tree, &descriptor, &mut out);
        }
        Edit::AddLibrary { library } => {
            let desc = library.descriptor();
            if tree.named(root, "lib").any(|l| tree.get(l, "desc") == desc) {
                return Err(Error::InvalidCommand(format!(
                    "元件库 {desc} 已在当前文件中。"
                )));
            }
            insert_library(tree, desc, &mut out);
        }
        Edit::PlaceBuiltin {
            library,
            name,
            location,
            attributes,
        } => {
            let descriptor = library.descriptor();
            let id = builtin_id(tree, descriptor)?
                .unwrap_or_else(|| insert_library(tree, descriptor, &mut out));
            let part = placed_element(&name, Some(&id), location, &attributes);
            insert_parts(tree, node, &[part], &mut out);
        }
        Edit::AddCircuit { name } => {
            check_name(tree, &name)?;
            let last = tree.named(root, "circuit").last().unwrap_or(node);
            let element = Element::new("circuit")
                .attr("name", name.as_str())
                .child(property("circuit", &name));
            out.insert_after(last, &[element]);
        }
        Edit::RenameCircuit { name } => {
            check_name(tree, &name)?;
            for main in tree.named(root, "main") {
                if tree.get(main, "name") == circuit {
                    out.set(main, "name", &name);
                }
            }
            out.set(node, "name", &name);
            for c in tree.named(root, "circuit") {
                for &child in tree.children(c) {
                    match tree.tag(child) {
                        "comp"
                            if tree.attr(child, "lib").is_none()
                                && tree.get(child, "name") == circuit =>
                        {
                            out.set(child, "name", &name)
                        }
                        "a" if tree.get(child, "name") == "circuit"
                            && tree.get(child, "val") == circuit =>
                        {
                            out.set(child, "val", &name)
                        }
                        _ => {}
                    }
                }
            }
        }
        Edit::DeleteCircuit => {
            let circuits: Vec<usize> = tree.named(root, "circuit").collect();
            let next = circuits
                .iter()
                .copied()
                .find(|&c| c != node && !display::is_carrier(tree, c));
            let Some(next) = next else {
                return Err(Error::InvalidCommand("至少保留一个电路".into()));
            };
            if circuits.iter().any(|&c| {
                tree.named(c, "comp")
                    .any(|x| tree.attr(x, "lib").is_none() && tree.get(x, "name") == circuit)
            }) {
                return Err(Error::InvalidCommand("其他电路仍在使用这个子电路".into()));
            }
            display::retire(
                tree,
                &tree.named(node, "comp").collect::<Vec<_>>(),
                &mut out,
            );
            out.remove(node);
            match tree.named(root, "main").next() {
                Some(main) if tree.get(main, "name") == circuit => {
                    out.set(main, "name", &tree.get(next, "name"))
                }
                // Without an explicit main, the first circuit wins. A shared
                // receiver may precede the next editable circuit in file order.
                None if circuits[0] == node && circuits[1] != next => out.insert_before(
                    node,
                    &[Element::new("main").attr("name", tree.get(next, "name"))],
                ),
                _ => {}
            }
        }
        Edit::SetMain => match tree.named(root, "main").next() {
            Some(main) => {
                if tree.get(main, "name") != circuit {
                    out.set(main, "name", circuit);
                }
            }
            None => {
                let main = [Element::new("main").attr("name", circuit)];
                match tree.named(root, "lib").last() {
                    Some(lib) => out.insert_after(lib, &main),
                    None => out.insert_before(tree.children(root)[0], &main),
                }
            }
        },
        Edit::Wire { points } => wire(&Sheet::new(tree, node)?, &points, &mut out)?,
        Edit::Place {
            name,
            library,
            location,
            mut attributes,
        } => {
            display::place(
                tree,
                node,
                &name,
                library.as_deref(),
                location,
                &mut attributes,
                &mut out,
            )?;
            let part = placed_element(&name, library.as_deref(), location, &attributes);
            insert_parts(tree, node, &[part], &mut out);
        }
        Edit::Delete { ids } => delete(&Sheet::new(tree, node)?, &ids, &mut out)?,
        Edit::Attributes { id, values } => {
            set_attributes(&Sheet::new(tree, node)?, id, &values, &mut out)?
        }
        Edit::Move { .. } | Edit::Replace { .. } | Edit::Batch { .. } => {
            unreachable!("the document handles moves, replacements and batches")
        }
    }
    finish(out)
}

fn wire(sheet: &Sheet, points: &[Point], out: &mut Splices<'_>) -> Result<()> {
    if !(2..=4096).contains(&points.len()) {
        return Err(Error::InvalidCommand("导线需要 2–4096 个点".into()));
    }
    let mut added: Vec<Segment> = Vec::new();
    for pair in points.windows(2) {
        let segment = Segment {
            from: pair[0],
            to: pair[1],
        };
        if segment.from == segment.to {
            continue;
        }
        if segment.from.x != segment.to.x && segment.from.y != segment.to.y {
            return Err(Error::InvalidCommand("导线必须水平或垂直".into()));
        }
        if !sheet.wires.iter().any(|w| w.segment.same(&segment))
            && !added.iter().any(|s| s.same(&segment))
        {
            added.push(segment);
        }
    }
    // Click-to-route can leave several collinear pieces in one gesture. They
    // draw as a single line but otherwise become separately selectable wires.
    // Remove only forward straight waypoints: a bend, retrace or contact with
    // another wire must retain its endpoint and junction semantics.
    let mut straight: Vec<Segment> = Vec::new();
    for (i, segment) in added.iter().enumerate() {
        if let Some(previous) = straight.last_mut() {
            let joined = Segment {
                from: previous.from,
                to: segment.to,
            };
            let middle = segment.from;
            if previous.to == middle
                && joined.inside(middle)
                && !sheet.wires.iter().any(|w| w.segment.touches(middle))
                && !sheet.comps.iter().any(|c| c.location == middle)
                && !added
                    .iter()
                    .enumerate()
                    .any(|(j, other)| j != i && j + 1 != i && other.touches(middle))
            {
                previous.to = segment.to;
                continue;
            }
        }
        straight.push(*segment);
    }
    let added = straight;
    let ends: Vec<Point> = added.iter().flat_map(|s| [s.from, s.to]).collect();
    let mut plan = Plan::new(sheet);
    plan.added = added;
    plan.split(&ends);
    // A piece that duplicates a wire adds nothing.
    let mut kept: Vec<Segment> = Vec::new();
    for piece in std::mem::take(&mut plan.added) {
        if !plan.wires.iter().flatten().any(|w| w.same(&piece))
            && !kept.iter().any(|s| s.same(&piece))
        {
            kept.push(piece);
        }
    }
    if kept.is_empty() {
        return Ok(());
    }
    plan.added = kept;
    plan.write(sheet, out);
    Ok(())
}

/// One plan for the translation and the selection tool's rerouted wires.
/// Return the moved wire IDs in the resulting file, excluding new routes.
pub(crate) fn translate(
    tree: &Tree,
    circuit: &str,
    ids: &[String],
    delta: Point,
    edit: &crate::WireEdit,
    landing_ports: &[Point],
) -> Result<Option<(String, Vec<String>)>> {
    let sheet = &Sheet::new(tree, find(tree, circuit)?)?;
    let mut out = Splices::new(tree);
    let (comps, wires) = sheet.resolve(ids)?;
    let mut gone = BTreeSet::new();
    for id in &edit.removed {
        gone.insert(sheet.wire(id).ok_or_else(stale)?);
    }
    if delta == (Point { x: 0, y: 0 }) || (comps.is_empty() && wires.is_empty()) {
        return Ok(None);
    }
    for &i in &comps {
        let c = &sheet.comps[i];
        out.set(c.node, "loc", &c.location.translated(delta)?.xml());
    }
    // A custom appearance names each port's pin by location.
    let staying = sheet.pins_except(&comps);
    let ports = sheet.ports();
    let mut retargeted = HashSet::new();
    for &i in &comps {
        let pin = &sheet.comps[i];
        if !sheet.is_pin(pin) || staying.contains(&pin.location) {
            continue;
        }
        let to = pin.location.translated(delta)?;
        for &(port, at) in &ports {
            if at == pin.location && retargeted.insert(port) {
                out.set(port, "pin", &format!("{},{}", to.x, to.y));
            }
        }
    }
    let mut plan = Plan::new(sheet);
    for &k in &wires {
        plan.wires[k] = vec![sheet.wires[k].segment.translated(delta)?];
    }
    for &k in &gone {
        if !wires.contains(&k) {
            plan.wires[k].clear();
        }
    }
    // Only the moved wires' ends split what they land on: a new branch that
    // ends inside a wire is a T, which Logisim joins without a split.
    for &(from, to) in &edit.added {
        if from != to {
            plan.added.push(Segment { from, to });
        }
    }
    plan.split_move(sheet, &wires, landing_ports)?;
    // An added piece that duplicates a wire adds nothing.
    let mut kept: Vec<Segment> = Vec::new();
    for piece in std::mem::take(&mut plan.added) {
        if !plan.wires.iter().flatten().any(|w| w.same(&piece))
            && !kept.iter().any(|s| s.same(&piece))
        {
            kept.push(piece);
        }
    }
    plan.added = kept;
    plan.write(sheet, &mut out);

    // Plan::write keeps the old wire order, with any split pieces next
    // to their original. A coincident stationary wire is never selected.
    let mut selected = Vec::new();
    let mut first = 0;
    for (k, pieces) in plan.wires.iter().enumerate() {
        let end = first + pieces.len();
        if wires.contains(&k) {
            selected.extend((first..end).map(|j| format!("w{j}")));
        }
        first = end;
    }
    Ok(finish(out)?.map(|text| (text, selected)))
}

/// Find the moved components by their new anchors and unchanged fingerprints.
pub(crate) fn moved_components(
    before: &Tree,
    after: &Tree,
    circuit: &str,
    ids: &[String],
    delta: Point,
) -> Result<Vec<String>> {
    let old = Sheet::new(before, find(before, circuit)?)?;
    let new = Sheet::new(after, find(after, circuit)?)?;
    let (comps, _) = old.resolve(ids)?;
    let mut picked: HashSet<usize> = HashSet::new();
    let mut components = Vec::new();
    for &i in &comps {
        let c = &old.comps[i];
        let at = c.location.translated(delta)?;
        let mut found = None;
        for (j, other) in new.comps.iter().enumerate() {
            if picked.contains(&j) || other.name != c.name || other.location != at {
                continue;
            }
            if fingerprint(old.tree, c.node) == fingerprint(new.tree, other.node) {
                found = Some(j);
                break;
            }
        }
        let j = found.ok_or_else(stale)?;
        picked.insert(j);
        components.push(new.comps[j].id.clone());
    }
    Ok(components)
}

fn delete(sheet: &Sheet, ids: &[String], out: &mut Splices<'_>) -> Result<()> {
    let (comps, wires) = sheet.resolve(ids)?;
    display::retire(
        sheet.tree,
        &comps
            .iter()
            .map(|&i| sheet.comps[i].node)
            .collect::<Vec<_>>(),
        out,
    );
    for &i in &comps {
        out.remove(sheet.comps[i].node);
    }
    for &k in &wires {
        out.remove(sheet.wires[k].node);
    }
    // A custom appearance port whose pin is gone would fail to load.
    let staying = sheet.pins_except(&comps);
    let gone: HashSet<Point> = comps
        .iter()
        .map(|&i| &sheet.comps[i])
        .filter(|c| sheet.is_pin(c) && !staying.contains(&c.location))
        .map(|c| c.location)
        .collect();
    if !gone.is_empty() {
        for (port, pin) in sheet.ports() {
            if gone.contains(&pin) {
                out.remove(port);
            }
        }
    }
    Ok(())
}

fn set_attributes(
    sheet: &Sheet,
    id: String,
    values: &BTreeMap<String, String>,
    out: &mut Splices<'_>,
) -> Result<()> {
    let (comps, _) = sheet.resolve(std::slice::from_ref(&id))?;
    let Some(&i) = comps.first() else {
        return Err(Error::InvalidCommand("请选择元件".into()));
    };
    let tree = sheet.tree;
    let part = &sheet.comps[i];
    if crate::display::is_placement(&part.name, part.library.as_deref(), values) {
        return display::update(sheet, part, values, out);
    }
    let comp = part.node;
    let current: Vec<usize> = tree.named(comp, "a").collect();
    let mut added = Vec::new();
    for (name, value) in values {
        // Logisim reads the last `<a>` of a name.
        match current
            .iter()
            .rev()
            .find(|&&a| tree.get(a, "name") == *name)
        {
            Some(&a) if tree.property(a) == *value => {}
            Some(&a) if tree.attr(a, "val").is_some() && !value.contains(['\n', '\r']) => {
                out.set(a, "val", value)
            }
            Some(&a) => out.replace(a, &property(name, value)),
            None => added.push(property(name, value)),
        }
    }
    if !added.is_empty() {
        match current.last() {
            Some(&last) => out.insert_after(last, &added),
            None => out.append(comp, &added),
        }
    }
    Ok(())
}

/// The wires of a circuit after an edit.
struct Plan {
    /// What each existing wire becomes, in file order; no pieces removes it.
    wires: Vec<Vec<Segment>>,
    added: Vec<Segment>,
}

impl Plan {
    fn new(sheet: &Sheet) -> Self {
        Self {
            wires: sheet.wires.iter().map(|w| vec![w.segment]).collect(),
            added: Vec::new(),
        }
    }

    /// Two opposite ends moving together are a straight run. A crossing
    /// wire must not be cut at an incidental file break in that run.
    /// Actual branches and ports still split the run on native load.
    fn split_move(
        &mut self,
        sheet: &Sheet,
        moved: &BTreeSet<usize>,
        ports: &[Point],
    ) -> Result<()> {
        if moved.is_empty() {
            return Ok(());
        }
        let mut ends = HashMap::<Point, Vec<(usize, Point)>>::new();
        for &k in moved {
            let Segment { from, to } = self.wires[k][0];
            ends.entry(from).or_default().push((k, to));
            ends.entry(to).or_default().push((k, from));
        }
        let mut cuts = Vec::new();
        let mut straight = HashMap::new();
        for (at, incident) in ends {
            if let &[(i, a), (j, b)] = incident.as_slice()
                && (Segment { from: a, to: b }).inside(at)
            {
                straight.insert(at, (i, j, a.x == b.x));
            } else {
                cuts.push(at);
            }
        }

        // A port or a return route from MoveGesture is a true contact,
        // not a second incidental break in the stationary wiring.
        for at in ports {
            straight.remove(at);
        }
        for added in &self.added {
            straight.remove(&added.from);
            straight.remove(&added.to);
        }

        // If the other run ALSO has a break here, writing all four ends
        // would create a junction. Join just the moving pair. Keep all
        // stationary elements and unrelated waypoints byte-for-byte.
        if !straight.is_empty() {
            let mut fixed = HashMap::<Point, Vec<Point>>::new();
            for segment in self
                .wires
                .iter()
                .enumerate()
                .filter(|(k, _)| !moved.contains(k))
                .flat_map(|(_, pieces)| pieces)
            {
                for (at, far) in [(segment.from, segment.to), (segment.to, segment.from)] {
                    if straight.contains_key(&at) {
                        fixed.entry(at).or_default().push(far);
                    }
                }
            }
            straight.retain(|&at, &mut (_, _, vertical)| {
                matches!(fixed.get(&at).map(Vec::as_slice), Some(&[a,b])
                    if vertical != (a.x == b.x) && (Segment { from: a, to: b }).inside(at))
            });
            for &k in moved {
                if straight.is_empty() {
                    break;
                }
                let Some(mut run) = self.wires[k].first().copied() else {
                    continue;
                };
                // A chain can start in either direction and cross several breaks.
                for end in [&mut run.from, &mut run.to] {
                    let mut current = k;
                    while let Some((i, j, _)) = straight.remove(end) {
                        let next = if i == current { j } else { i };
                        if !sheet.tree.plain_wire(sheet.wires[next].node)
                            || !sheet.tree.plain_wire(sheet.wires[k].node)
                        {
                            return Err(Error::InvalidCommand(format!(
                                "移动到 {} 会误接两条交叉线，带附加信息的导线无法安全合并。请移到相邻网格。",
                                end.xml()
                            )));
                        }
                        let other = self.wires[next].pop().ok_or_else(stale)?;
                        *end = if other.from == *end {
                            other.to
                        } else {
                            other.from
                        };
                        current = next;
                    }
                }
                self.wires[k][0] = run;
            }
        }
        self.split(&cuts);
        Ok(())
    }

    /// The junction rule: every wire is split at the given points inside it.
    fn split(&mut self, points: &[Point]) {
        for pieces in self.wires.iter_mut().chain([&mut self.added]) {
            if pieces.iter().any(|s| points.iter().any(|&p| s.inside(p))) {
                *pieces = pieces.iter().flat_map(|s| s.split(points)).collect();
            }
        }
    }

    /// A changed wire keeps its element for its first piece; further pieces
    /// follow it. New wires go after the circuit's last wire.
    fn write(&self, sheet: &Sheet, out: &mut Splices<'_>) {
        for (line, pieces) in sheet.wires.iter().zip(&self.wires) {
            let Some((first, rest)) = pieces.split_first() else {
                out.remove(line.node);
                continue;
            };
            if first.from != line.segment.from {
                out.set(line.node, "from", &first.from.xml());
            }
            if first.to != line.segment.to {
                out.set(line.node, "to", &first.to.xml());
            }
            if !rest.is_empty() {
                let rest: Vec<Element> = rest.iter().map(wire_element).collect();
                out.insert_after(line.node, &rest);
            }
        }
        if !self.added.is_empty() {
            let added: Vec<Element> = self.added.iter().map(wire_element).collect();
            match sheet.wires.last() {
                Some(last) => out.insert_after(last.node, &added),
                None => out.append(sheet.node, &added),
            }
        }
    }
}
