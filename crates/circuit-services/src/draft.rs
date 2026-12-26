//! Transport for draft replies. The document owns the change, including
//! additional circuits created as a side effect of placing a component.
use super::Result;
use serde_json::{Value, json};
use vibe_circuit_document::{Document, Point};

pub(super) fn change(before: &Document, after: &Document) -> Result<Value> {
    let mut change = json!(after.change_since(before)?);
    for sheet in change["circuits"].as_array_mut().unwrap() {
        let name = sheet["name"].as_str().unwrap();
        let previous = json!(before.circuit_view(name)?);
        for field in ["components", "wires"] {
            let rows = sheet[field].as_array_mut().unwrap();
            let keep = previous[field].as_array().map_or(0, |old| {
                old.iter()
                    .zip(rows.iter())
                    .take_while(|(a, b)| a == b)
                    .count()
            });
            rows.drain(..keep);
            sheet["keep"][field] = json!(keep);
        }
    }
    Ok(change)
}

/// Port geometry and names come from the native load already performed for
/// placement. Net IDs and contacts have the lifetime of a single revision.
pub(super) fn terminals(focus: &Value, location: Point) -> Vec<Value> {
    let point = json!(location);
    focus["components"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| part["location"] == point)
        .map(|part| {
            let ends: Vec<_> = part["ends"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|end| {
                    json!({
                        "index":end["index"], "width":end["width"],
                        "location":end["location"], "direction":end["direction"],
                        "semanticRole":end["semanticRole"], "runtimeTooltip":end["runtimeTooltip"]
                    })
                })
                .collect();
            json!({"componentId":part["componentId"],"ends":ends})
        })
        .collect()
}
