//! Import complete local definitions without round-tripping unknown XML.
use super::{Document, EditOutcome, Source, library_file_path, relative};
use crate::{
    Error, Result,
    editing::{display, specialize},
    splice::{Element, Splices, Tree},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::Arc,
};

fn invalid(message: impl Into<String>) -> Error {
    Error::InvalidCommand(message.into())
}

fn check_name(name: &str) -> Result<()> {
    if name.trim().is_empty() || name.trim() != name || name.chars().any(char::is_control) {
        return Err(invalid("电路名称不能为空或含首尾空格及控制字符"));
    }
    Ok(())
}

// Resolve beside the source, including Logisim's basename fallback. Never
// canonicalize a library symlink: nested paths resolve beside the opened name.
fn descriptor(desc: &str, dir: Option<&Path>, save_to: Option<&Path>) -> Result<String> {
    if desc.starts_with('#') && desc.len() > 1 {
        return Ok(desc.to_owned());
    }
    let (prefix, path, suffix) = if let Some(rest) = desc.strip_prefix("file#") {
        ("file#", rest, "")
    } else if let Some(rest) = desc.strip_prefix("jar#") {
        let pos = rest.find('#').ok_or_else(|| invalid("缺少外部库入口类"))?;
        ("jar#", &rest[..pos], &rest[pos..])
    } else {
        return Err(invalid("无法确认外部库的类型"));
    };
    let file = match dir {
        Some(base) => library_file_path(base, path),
        None => Path::new(path).to_owned(),
    };
    if !file.is_absolute() || path.is_empty() || suffix == "#" {
        return Err(invalid("无法确定外部库所在目录或入口类"));
    }
    let mapped = save_to.map_or_else(|| file.clone(), |to| relative(&file, to));
    let text = mapped
        .to_str()
        .filter(|s| !s.contains('#'))
        .ok_or_else(|| invalid("无法无损记录库路径"))?;
    Ok(format!("{prefix}{text}{suffix}"))
}

fn closure(source: &Document, entry: &str) -> Result<BTreeSet<String>> {
    let mut all: BTreeMap<_, _> = source
        .snapshot()
        .circuit_headers()
        .into_iter()
        .map(|row| (row.name.clone(), row))
        .collect();
    let mut names = BTreeSet::new();
    let mut headers = Vec::new();
    let mut pending = vec![entry.to_owned()];
    while let Some(name) = pending.pop() {
        if names.insert(name.clone()) {
            let row = all
                .remove(&name)
                .ok_or_else(|| invalid(format!("找不到电路「{name}」")))?;
            pending.extend(row.children.iter().cloned());
            headers.push(row);
        }
    }
    specialize::check_graph(&headers)?;
    Ok(names)
}

fn validate_node(tree: &Tree, node: usize) -> Result<()> {
    if display::is_carrier(tree, node)
        || tree
            .named(node, "comp")
            .any(|c| specialize::peripheral(tree, c))
    {
        return Err(invalid("所选定义含有外设或素材绑定，不能只复制电路"));
    }
    Ok(())
}

impl Document {
    /// A fresh, unsaved project from a local definition. Keep the source
    /// runtime version and used tool defaults, never the source path,
    /// unrelated definitions, toolbar, mappings or unused external libraries.
    pub fn from_circuit(
        &self,
        circuit: Option<&str>,
        name: Option<&str>,
        main: Option<&str>,
    ) -> Result<Document> {
        let source = &self.source.tree;
        let entry = circuit.map_or_else(|| self.main_circuit(), str::to_owned);
        let names = closure(self, &entry)?;
        let renamed = name.unwrap_or(&entry);
        check_name(renamed)?;
        if renamed != entry && names.contains(renamed) {
            return Err(invalid(format!("所选电路已引用「{renamed}」")));
        }
        if let Some(parent) = main {
            check_name(parent)?;
            if parent == renamed || (parent != entry && names.contains(parent)) {
                return Err(invalid("新建父图与导入的定义重名"));
            }
        }
        let empty = Self::new("untitled.circ".into());
        let tree = &empty.source.tree;
        let first = |tag: &str| {
            tree.named(tree.root(), tag)
                .next()
                .expect("built-in project")
        };
        let mut out = Splices::new(tree);
        for key in ["source", "version"] {
            if let Some(v) = source.attr(source.root(), key) {
                out.set(tree.root(), key, &v);
            }
        }
        out.set(first("main"), "name", main.unwrap_or(renamed));
        let placeholder = first("circuit");
        if let Some(parent) = main {
            out.set(placeholder, "name", parent);
            out.set_property(tree.named(placeholder, "a").next().unwrap(), parent)?;
        } else {
            out.remove(placeholder);
        }
        if let Some(options) = source.named(source.root(), "options").next() {
            out.remove(first("options"));
            out.insert_copy_after(first("options"), options, Splices::new(source))?;
        }
        let mut used = BTreeMap::<String, BTreeSet<String>>::new();
        for sheet in source.named(source.root(), "circuit") {
            let old = source.get(sheet, "name");
            if !names.contains(old.as_ref()) {
                continue;
            }
            validate_node(source, sheet)?;
            let new = if old == entry { renamed } else { old.as_ref() };
            let copy = specialize::renamed(source, sheet, new)?;
            for part in source.named(sheet, "comp") {
                if let Some(lib) = source.attr(part, "lib") {
                    if lib.is_empty() {
                        return Err(invalid("元件的库标识为空"));
                    }
                    used.entry(lib.into_owned())
                        .or_default()
                        .insert(source.get(part, "name").into_owned());
                }
            }
            out.insert_copy_after(placeholder, sheet, copy)?;
        }
        for id in tree.named(tree.root(), "lib") {
            out.remove(id);
        }
        let mut seen = BTreeSet::new();
        for lib in source.named(source.root(), "lib") {
            let id = source.get(lib, "name");
            let Some(tools) = used.get(id.as_ref()) else {
                continue;
            };
            if !seen.insert(id.clone()) {
                return Err(invalid(format!("库编号「{id}」重复")));
            }
            let desc = descriptor(
                &source.get(lib, "desc"),
                self.path.as_deref().and_then(Path::parent),
                None,
            )?;
            let mut copy = Splices::new(source);
            copy.set(lib, "desc", &desc);
            for tool in source.named(lib, "tool") {
                if !tools.contains(source.get(tool, "name").as_ref()) {
                    copy.remove(tool);
                }
            }
            out.insert_copy_after(first("lib"), lib, copy)?;
        }
        if seen.len() != used.len() {
            return Err(invalid("所选电路引用了未声明的库编号"));
        }
        let doc = Self::from_bytes(empty.name.clone(), None, out.finish()?.into_bytes(), false)?;
        let t = &doc.source.tree;
        for node in t.named(t.root(), "circuit") {
            validate_node(t, node)?;
        }
        Ok(doc)
    }
}

pub(super) fn reserve_names(tree: &Tree) -> BTreeSet<String> {
    let mut busy = BTreeSet::new();
    for &sheet in tree.children(tree.root()) {
        let kind = match tree.tag(sheet) {
            "circuit" => {
                busy.insert(tree.get(sheet, "name").into_owned());
                "comp"
            }
            "toolbar" | "mappings" => "tool",
            _ => continue,
        };
        for item in tree.named(sheet, kind) {
            if tree.get(item, "lib").is_empty() {
                busy.insert(tree.get(item, "name").into_owned());
            }
        }
    }
    busy
}

fn map_libraries(
    target: &Document,
    source: &Document,
    out: &mut Splices<'_>,
) -> Result<BTreeMap<String, String>> {
    let tree = &target.source.tree;
    let mut slots = BTreeSet::new();
    let mut by_desc = BTreeMap::new();
    for (id, desc) in target.snapshot().libraries() {
        let resolved = descriptor(&desc, target.path.as_deref().and_then(Path::parent), None)?;
        if id.is_empty() || !slots.insert(id.clone()) || by_desc.insert(resolved, id).is_some() {
            return Err(invalid("目标项目的库编号或描述重复，无法唯一匹配"));
        }
    }
    // A new number must not connect existing dangling library references.
    for &node in tree.children(tree.root()) {
        for &item in tree.children(node) {
            if let Some(id) = tree.attr(item, "lib") {
                slots.insert(id.into_owned());
            }
        }
    }
    let mut map = BTreeMap::new();
    let mut extra = Vec::new();
    for (old, desc) in source.snapshot().libraries() {
        let new = if let Some(found) = by_desc.get(&desc) {
            found.clone()
        } else if desc.starts_with('#') {
            let id = (0..)
                .map(|i| i.to_string())
                .find(|key| slots.insert(key.clone()))
                .unwrap();
            extra.push(Element::new("lib").attr("name", &id).attr("desc", &desc));
            by_desc.insert(desc, id.clone());
            id
        } else {
            return Err(invalid(
                "目标未绑定所需的外部库。请用 Project.new_from_circuit 从源定义新建工程，或先在目标工程中加载所需的库",
            ));
        };
        map.insert(old, new);
    }
    if !extra.is_empty() {
        out.insert_before(tree.children(tree.root())[0], &extra);
    }
    Ok(map)
}

impl Document {
    /// Copy the closed set produced by `from_circuit`. Local calls and library
    /// slots are remapped separately. No new file-backed library is introduced.
    pub fn preview_import(
        &self,
        expected: &str,
        selected: &Document,
        rename: &BTreeMap<String, String>,
    ) -> Result<Document> {
        self.check(expected)?;
        let tree = &self.source.tree;
        let from = &selected.source.tree;
        let mut busy = reserve_names(tree);
        let mut mapping = BTreeMap::new();
        for old in from
            .named(from.root(), "circuit")
            .map(|n| from.get(n, "name").into_owned())
        {
            let new = rename.get(&old).unwrap_or(&old);
            check_name(new)?;
            if !busy.insert(new.clone()) {
                return Err(invalid(format!(
                    "「{old}」的目标名称「{new}」已被使用，请指定其他名称"
                )));
            }
            mapping.insert(old.clone(), new.clone());
        }
        if let Some(key) = rename.keys().find(|k| !mapping.contains_key(*k)) {
            return Err(invalid(format!("「{key}」不在所选电路的依赖内")));
        }
        let mut out = Splices::new(tree);
        let libraries = map_libraries(self, selected, &mut out)?;
        let last = tree.named(tree.root(), "circuit").last().unwrap();
        for node in from.named(from.root(), "circuit") {
            validate_node(from, node)?;
            let name = &mapping[from.get(node, "name").as_ref()];
            let mut copy = specialize::renamed(from, node, name)?;
            for part in from.named(node, "comp") {
                let (field, names) = if from.attr(part, "lib").is_some() {
                    ("lib", &libraries)
                } else {
                    ("name", &mapping)
                };
                let old = from.get(part, field);
                let new = names
                    .get(old.as_ref())
                    .ok_or_else(|| invalid("缺少所引用的库或子电路"))?;
                if new != old.as_ref() {
                    copy.set(part, field, new);
                }
            }
            out.insert_copy_after(last, node, copy)?;
        }
        let mut preview = self.fork();
        preview.change(
            out.finish()?.into_bytes(),
            EditOutcome {
                title: "导入电路".into(),
                circuit: self.main_circuit(),
                ..Default::default()
            },
        )?;
        let t = &preview.source.tree;
        for name in mapping.values() {
            validate_node(t, crate::editing::find(t, name)?)?;
        }
        Ok(preview)
    }

    /// Prepare an unsaved imported design for a first destination. The caller
    /// checks resolved dependency identity before saving the candidate.
    pub fn first_save_preview(&self, destination: &Path) -> Result<Document> {
        if self.path.is_some() {
            return Err(invalid("已有保存位置"));
        }
        let directory = destination
            .parent()
            .ok_or_else(|| invalid("请选择保存位置"))?
            .canonicalize()?;
        let rebase = |tree: &Tree| -> Result<Option<Source>> {
            let mut changes = Splices::new(tree);
            for lib in tree.named(tree.root(), "lib") {
                let desc = tree.get(lib, "desc");
                let local = descriptor(&desc, None, Some(&directory))?;
                if local != desc {
                    changes.set(lib, "desc", &local);
                }
            }
            if changes.is_empty() {
                Ok(None)
            } else {
                Source::new(changes.finish()?.into_bytes()).map(Some)
            }
        };
        let mut copy = self.clone();
        if let Some(mut revision) = rebase(&self.source.tree)? {
            revision.rebased_from = Some(self.revision_identity());
            copy.source = Arc::new(revision);
            for step in copy.undo.iter_mut().chain(&mut copy.redo) {
                if let Some(changed) = rebase(&Source::new(step.bytes.to_vec())?.tree)? {
                    step.bytes = changed.bytes().into();
                }
            }
            copy.pending = None;
        }
        Ok(copy)
    }
}
