//! Keep the native Pin-to-terminal correspondence of existing instances.
//! A definition's bounding box and even the order of its ports can change
//! without a single edit to the parent's wires.
pub(super) mod drawing;
mod mouse;
use crate::{Error, Result, err};
pub use mouse::verify_mouse_pins;
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{
    Component, Document, Edit,
    symbol::{SymbolPort, SymbolUse},
};
use vibe_logisim_runtime::Native;

fn conflict(detail: impl ToString) -> Error {
    err("INTERFACE", detail)
}

type Instance = (String, i32, i32);

#[derive(Debug, PartialEq, Eq)]
struct Binding {
    index: u32,
    position: (i32, i32),
    direction: String,
    width: u32,
}
type Ports = BTreeMap<String, Binding>;

fn placements(doc: &Document, name: &str) -> Result<Vec<Instance>> {
    let mut instances = Vec::new();
    for sheet in doc.view()?.circuits {
        for part in sheet.components {
            if part.library.is_none() && part.name == name {
                instances.push((sheet.name.clone(), part.location.x, part.location.y));
            }
        }
    }
    Ok(instances)
}

async fn bindings(
    native: &mut Native,
    doc: &Document,
    name: &str,
) -> Result<BTreeMap<Instance, Ports>> {
    let (pins, uses) = native
        .electrical_interface(&doc.snapshot(), name)
        .await
        .map_err(conflict)?;
    checked_bindings(doc, name, &pins, &uses)
}

fn checked_bindings(
    doc: &Document,
    name: &str,
    pins: &[SymbolPort],
    uses: &[SymbolUse],
) -> Result<BTreeMap<Instance, Ports>> {
    let mut result = BTreeMap::new();
    for usage in uses {
        let mut ports = Ports::new();
        for pin in pins {
            let port = usage
                .ports
                .get(&pin.id)
                .ok_or_else(|| conflict("找不到对应引脚"))?;
            let binding = Binding {
                index: port.index,
                position: (port.x, port.y),
                direction: pin.direction.clone(),
                width: pin.width,
            };
            if ports.insert(pin.id.clone(), binding).is_some() {
                return Err(conflict("无法区分同位置的引脚"));
            }
        }
        let key = (usage.circuit.clone(), usage.x, usage.y);
        if ports.len() != usage.ports.len() || result.insert(key, ports).is_some() {
            return Err(conflict("无法唯一对应子电路接口"));
        }
    }
    let instances = placements(doc, name)?;
    if instances.iter().any(|at| !result.contains_key(at)) {
        return Err(conflict("运行时没有找到文件中的子电路实例"));
    }
    if instances.len() != result.len() {
        return Err(conflict("运行时和文档中的实例数不一致"));
    }
    Ok(result)
}

// Check the candidate so a display can introduce its own passive definition
// in the same edit. Library-qualified components never enter this graph.
pub(super) fn check_child(
    native: &Native,
    candidate: &Document,
    parent: &str,
    child: &str,
) -> Result<()> {
    let graph: BTreeMap<_, _> = candidate
        .snapshot()
        .circuit_headers()
        .into_iter()
        .map(|s| (s.name, s.children))
        .collect();
    let mut pending = vec![child];
    let mut visited = BTreeSet::new();
    while let Some(name) = pending.pop() {
        if name == parent {
            let reason = if native.facts().is_sdk() {
                "A circuit cannot contain itself, even through another subcircuit."
            } else {
                "子电路不能循环包含自身"
            };
            return Err(err("REFERENCE", reason));
        }
        if visited.insert(name) {
            let children = graph.get(name).ok_or_else(|| {
                let message = if !native.facts().is_sdk() {
                    format!("找不到电路 {name}")
                } else if name == child {
                    format!(
                        "No local circuit named {name:?}. For a built-in component, pass its library descriptor (including '#') as the library argument."
                    )
                } else {
                    format!("Subcircuit {child:?} refers to a missing circuit {name:?}.")
                };
                err("NOT_FOUND", message)
            })?;
            pending.extend(children.iter().map(String::as_str));
        }
    }
    Ok(())
}

pub(super) async fn verify_edit(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    edit: &Edit,
    candidate: Document,
) -> Result<Document> {
    let pin = |p: &Component| p.name == "Pin" && p.library.is_some();
    let touches_pins = match edit {
        Edit::Batch { edits } => {
            let mut children = BTreeSet::new();
            for edit in edits {
                if let Edit::Place {
                    name,
                    library: None,
                    ..
                } = edit
                {
                    children.insert(name);
                }
            }
            for child in children {
                check_child(native, &candidate, circuit, child)?;
            }
            edits.iter().any(|edit| match edit {
                Edit::Place { name, library, .. } => name == "Pin" && library.is_some(),
                Edit::Wire { .. } => false,
                _ => true,
            })
        }
        Edit::Place {
            name,
            library: None,
            ..
        } => {
            check_child(native, &candidate, circuit, name)?;
            return Ok(candidate);
        }
        Edit::Place { name, library, .. } => name == "Pin" && library.is_some(),
        Edit::Attributes { id, .. } => doc
            .circuit_view(circuit)?
            .is_some_and(|c| c.components.iter().any(|p| p.id == *id && pin(p))),
        Edit::Move { ids, .. } | Edit::Delete { ids } => doc
            .circuit_view(circuit)?
            .is_some_and(|c| c.components.iter().any(|p| ids.contains(&p.id) && pin(p))),
        _ => false,
    };
    if touches_pins
        && doc
            .snapshot()
            .circuit_headers()
            .iter()
            .any(|s| s.children.iter().any(|child| child == circuit))
    {
        let old = bindings(native, doc, circuit).await?;
        let new = bindings(native, &candidate, circuit).await?;
        if old == new {
            return Ok(candidate);
        }
        // Only an additive change with a complete Pin identity mapping can
        // be reattached without asking the caller which terminal to drop.
        let additive = old.len() == new.len()
            && old.iter().all(|(key, pins)| {
                new.get(key).is_some_and(|after| {
                    after.len() > pins.len()
                        && pins.iter().all(|(id, pin)| {
                            after.get(id).is_some_and(|p| {
                                p.direction == pin.direction && p.width == pin.width
                            })
                        })
                })
            });
        if additive && matches!(edit, Edit::Place { .. } | Edit::Batch { .. }) {
            let before = drawing::read(native, doc, circuit).await?;
            let actual = drawing::read(native, &candidate, circuit).await?;
            return drawing::reconnect(native, doc, candidate, circuit, &before, &actual).await;
        }
        return Err(conflict(format!(
            "修改会改变已有「{circuit}」实例的接线，请先处理父图中的实例"
        )));
    }
    Ok(candidate)
}

pub(super) async fn specialize(
    native: &mut Native,
    doc: &Document,
    parent: &str,
    id: &str,
    name: &str,
) -> Result<Document> {
    let part = doc
        .circuit_view(parent)?
        .and_then(|c| {
            c.components
                .into_iter()
                .find(|p| p.id == id && p.library.is_none())
        })
        .ok_or_else(|| conflict("请选择本文件中的子电路实例"))?;
    let candidate = doc.preview_specialize(&doc.revision(), parent, id, name)?;
    let mut expected = bindings(native, doc, &part.name).await?;
    let key = (parent.to_owned(), part.location.x, part.location.y);
    let ports = expected
        .remove(&key)
        .ok_or_else(|| conflict("找不到原实例的接口"))?;
    if bindings(native, &candidate, name).await? != BTreeMap::from([(key, ports)])
        || bindings(native, &candidate, &part.name).await? != expected
    {
        return Err(conflict("独立定义会改变原有引脚的对应关系"));
    }
    Ok(candidate)
}

mod reuse;
pub(super) use reuse::{import_circuit, new_from_circuit, save_new, specialize_path};

#[test]
fn missing_child_preserves_workbench_diagnostics() {
    let root = tempfile::tempdir().unwrap();
    let native = Native::new(root.path().into(), root.path().into(), None);
    let doc = Document::new("test.circ".into());
    let error = check_child(&native, &doc, "main", "Adder").unwrap_err();
    assert_eq!(error.code, "NOT_FOUND");
    assert_eq!(error.message, "找不到电路 Adder");
    let error = check_child(&native, &doc, "main", "main").unwrap_err();
    assert_eq!(error.code, "REFERENCE");
    assert_eq!(error.message, "子电路不能循环包含自身");
}
