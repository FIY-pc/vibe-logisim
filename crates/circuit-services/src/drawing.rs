//! A drawing has explicit geometry. Apply its components, then its ordered
//! wire gestures, without observing a succession of incomplete versions.
use crate::{Document, Edit, Native, Result, err, interface, invalid, peripherals, text};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeSet;
use vibe_circuit_document::{display, mouse};

pub(super) async fn draw(native: &mut Native, doc: &Document, req: &Value) -> Result<Document> {
    let name = text(req, "circuit")?;
    let edits = Vec::<Edit>::deserialize(&req["edits"]).map_err(invalid)?;
    let sheet = doc
        .circuit_view(name)?
        .ok_or_else(|| invalid("找不到电路"))?;
    let mut seen: BTreeSet<_> = sheet
        .components
        .iter()
        .map(|p| (p.location.x, p.location.y, p.name.as_str()))
        .collect();
    let libraries = doc.snapshot().libraries();
    let mut joining = false;
    for item in &edits {
        match item {
            Edit::Place {
                name: kind,
                library,
                location,
                attributes,
            } if !joining => {
                if !seen.insert((location.x, location.y, kind)) {
                    return Err(err(
                        "AMBIGUOUS",
                        format!("({}, {}) 处已有同类元件 {kind}", location.x, location.y),
                    ));
                }
                if library
                    .as_ref()
                    .is_some_and(|id| libraries.iter().filter(|(k, _)| k == id).count() != 1)
                {
                    return Err(invalid("找不到唯一的元件库"));
                }
                if attributes.contains_key(mouse::KEY) || display::definition(attributes).is_some()
                {
                    return Err(invalid("请单独放置鼠标输入或自定义面板"));
                }
                peripherals::check(doc, name, item)?;
                if library.is_none() && native.facts().is_sdk() {
                    interface::check_child(native, doc, name, kind)?;
                }
            }
            Edit::Wire { .. } => joining = true,
            _ => return Err(invalid("图中只可先放置元件，再按坐标画线")),
        }
    }
    let mut edit = Edit::Batch { edits };
    crate::edit::attributes::check(native, doc, name, &mut edit).await?;
    let candidate = doc.preview(text(req, "revision")?, name, edit.clone())?;
    let candidate = interface::verify_edit(native, doc, name, &edit, candidate).await?;
    let observation = native
        .electrical(&candidate.snapshot(), name)
        .await
        .map_err(|e| err("OBSERVATION", e))?;
    let visible: BTreeSet<_> = observation["focus"]["components"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| c["componentId"].as_str())
        .collect();
    let updated = candidate
        .circuit_view(name)?
        .ok_or_else(|| invalid("找不到电路"))?;
    for part in updated.components {
        if !visible.contains(part.id.as_str()) {
            return Err(err(
                "OBSERVATION",
                format!(
                    "未能载入 {} ({}, {})",
                    part.name, part.location.x, part.location.y
                ),
            ));
        }
    }
    Ok(candidate)
}
