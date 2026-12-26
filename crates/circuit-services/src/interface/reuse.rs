//! Atomic reuse of a definition closure or isolation of a selected path.
use super::{conflict, specialize};
use crate::{Result, dependencies, err, invalid, text};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
use vibe_circuit_document::{Document, SourceStatus, SymbolPort, symbol};
use vibe_logisim_runtime::{LibraryPaths, LibrarySnapshot, Native};

fn optional<'a>(req: &'a Value, key: &str) -> Result<Option<&'a str>> {
    if req[key].is_null() {
        Ok(None)
    } else {
        text(req, key).map(Some)
    }
}

fn read(req: &Value) -> Result<Document> {
    let source = Document::open(Path::new(text(req, "path")?))?;
    if optional(req, "sourceRevision")?.is_some_and(|revision| revision != source.revision()) {
        return Err(err("EXTERNAL_CHANGE", "源电路已改变，请重新打开后核对"));
    }
    Ok(source)
}

pub(crate) fn new_from_circuit(req: &Value) -> Result<(Document, LibraryPaths)> {
    let source = read(req)?;
    let doc = source.from_circuit(
        optional(req, "circuit")?,
        optional(req, "name")?,
        optional(req, "main")?,
    )?;
    let original = LibraryPaths::from_selection(&source.snapshot(), &doc.snapshot());
    Ok((doc, original))
}

pub(crate) fn save_new(
    doc: &mut Document,
    target: &Path,
    expected: &LibrarySnapshot,
) -> Result<LibrarySnapshot> {
    let mut copy = doc.first_save_preview(target)?;
    let directory = target
        .parent()
        .ok_or_else(|| invalid("请选择保存位置"))?
        .canonicalize()
        .map_err(invalid)?;
    let destination = directory.join(target.file_name().ok_or_else(|| invalid("请选择文件名"))?);
    copy.path = Some(destination.clone());
    let candidate = dependencies(&copy)?;
    if !expected.same_targets(&candidate) {
        return Err(err("LIBRARIES", "保存会改变电路库引用"));
    }
    candidate
        .check_save_target(&destination)
        .map_err(|e| err("LIBRARIES", e))?;
    copy.path = None;
    copy.save(&copy.revision(), Some(&destination))?;
    *doc = copy;
    Ok(candidate)
}

pub(crate) async fn import_circuit(
    native: &mut Native,
    doc: &Document,
    req: &Value,
) -> Result<(Document, String)> {
    let source = read(req)?;
    let selected = source.from_circuit(optional(req, "definition")?, None, None)?;
    let entry = selected.summary().main;
    let mut rename: BTreeMap<String, String> = if req["rename"].is_null() {
        BTreeMap::new()
    } else {
        Deserialize::deserialize(&req["rename"]).map_err(invalid)?
    };
    if let Some(name) = optional(req, "name")?
        && rename.insert(entry.clone(), name.into()).is_some()
    {
        return Err(invalid("入口定义重命名重复"));
    }
    // Authorize every library against the target before starting any runtime.
    let preview = doc.preview_import(text(req, "revision")?, &selected, &rename)?;
    let mut layouts = BTreeMap::new();
    for old in selected.summary().circuits {
        let before = layout(native, &selected, &old).await?;
        layouts.insert(old, before);
    }
    for (old, before) in layouts {
        let new = rename.get(&old).unwrap_or(&old);
        if before != layout(native, &preview, new).await? {
            return Err(conflict(format!("导入会改变「{old}」的端口或逐位连接")));
        }
    }
    if !matches!(source.source_status(), SourceStatus::Unchanged { .. }) {
        return Err(err("EXTERNAL_CHANGE", "导入期间源电路发生变化"));
    }
    Ok((preview, rename.remove(&entry).unwrap_or(entry)))
}

// Compare actual terminal geometry, direction, width and per-bit connectivity.
// Document order identifies corresponding placements even when a library slot
// or collocated factory changes its generated ID. Network names are ephemeral.
type Contact = (usize, u32, u32);
#[derive(PartialEq, Eq)]
struct Layout {
    pins: Vec<SymbolPort>,
    ports: BTreeMap<(usize, u32), Terminal>,
    nets: BTreeSet<BTreeSet<Contact>>,
}

async fn layout(native: &mut Native, doc: &Document, name: &str) -> Result<Layout> {
    let sheet = doc
        .circuit_view(name)?
        .ok_or_else(|| conflict("找不到导入的定义"))?;
    let ids: BTreeMap<_, _> = sheet
        .components
        .iter()
        .enumerate()
        .map(|(i, c)| (&c.id, i))
        .collect();
    let observed = native
        .electrical(&doc.snapshot(), name)
        .await
        .map_err(conflict)?;
    let parts: Vec<Part> = Vec::deserialize(&observed["focus"]["components"]).map_err(conflict)?;
    let mut seen = BTreeSet::new();
    let mut ports = BTreeMap::new();
    let mut nets = BTreeMap::<String, BTreeSet<Contact>>::new();
    for part in parts {
        let &i = ids
            .get(&part.component_id)
            .ok_or_else(|| conflict("无法对应导入的元件"))?;
        if !seen.insert(i) {
            return Err(conflict("无法唯一对应导入的元件"));
        }
        for port in part.ends {
            if ports.insert((i, port.index), port.terminal).is_some() {
                return Err(conflict("无法唯一对应导入的端口"));
            }
            for bit in port.net_bits {
                if let Some(id) = bit.net_id {
                    nets.entry(id).or_default().insert((i, port.index, bit.bit));
                }
            }
        }
    }
    if seen.len() != ids.len() {
        return Err(conflict("运行时漏掉了导入的元件"));
    }
    // The imported root often has no placements. Check how the next
    // placement will bind its pins, independently of existing call sites.
    let interface = native
        .interface(&doc.snapshot(), name)
        .await
        .map_err(conflict)?;
    let pins = symbol::read(&interface).map_err(conflict)?.draft.ports;
    Ok(Layout {
        pins,
        ports,
        nets: nets.into_values().collect(),
    })
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Part {
    component_id: String,
    ends: Vec<End>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct End {
    index: u32,
    #[serde(flatten)]
    terminal: Terminal,
    net_bits: Vec<Bit>,
}
#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Terminal {
    location: vibe_circuit_document::Point,
    direction: String,
    width: Option<u32>,
    semantic_role: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bit {
    bit: u32,
    net_id: Option<String>,
}

pub(crate) async fn specialize_path(
    native: &mut Native,
    doc: &Document,
    root: &str,
    req: &Value,
) -> Result<Document> {
    let path: Vec<&str> = Deserialize::deserialize(&req["path"]).map_err(invalid)?;
    let name = text(req, "name")?;
    let id = text(req, "component")?;
    if path.is_empty() {
        return Err(invalid("请指定实例路径"));
    }
    let mut candidate = doc.fork();
    let mut names: BTreeSet<_> = doc.summary().circuits.into_iter().collect();
    if !names.insert(name.to_owned()) {
        return Err(invalid("目标名称已存在"));
    }
    let mut parent = root.to_owned();
    for placement in path {
        let part = candidate
            .circuit_view(&parent)?
            .and_then(|sheet| {
                sheet
                    .components
                    .into_iter()
                    .find(|p| p.id == placement && p.library.is_none())
            })
            .ok_or_else(|| conflict("找不到指定的实例路径"))?;
        let base = format!("{} ({name})", part.name);
        let mut next = base.clone();
        let mut suffix = 2;
        while !names.insert(next.clone()) {
            next = format!("{base} {suffix}");
            suffix += 1;
        }
        candidate = specialize(native, &candidate, &parent, placement, &next).await?;
        parent = next;
    }
    specialize(native, &candidate, &parent, id, name).await
}
