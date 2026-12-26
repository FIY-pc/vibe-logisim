//! A selection is never installed as a draft or written back. Re-load the
//! selected drawing with the source's own libraries, definitions and version.
mod extract;
mod network;
use super::{Error, Experiments, Native, Result, err, invalid, text};
pub(crate) use extract::extract;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use vibe_circuit_document::{Document, Edit, Point};

#[derive(Deserialize)]
struct Pin {
    location: Point,
    width: u8,
}

#[derive(Deserialize)]
struct Selection {
    keep: BTreeSet<String>,
    #[serde(default)]
    pins: Vec<Pin>,
}

/// Build an unsaved selection from document IDs. A desktop caller resolves
/// temporary pin locations from verified terminal IDs before calling this.
pub fn snapshot(
    doc: &Document,
    circuit: &str,
    keep: BTreeSet<String>,
    inputs: Vec<(Point, u8)>,
) -> std::result::Result<Document, Error> {
    let pins = inputs
        .into_iter()
        .map(|(location, width)| Pin { location, width })
        .collect();
    preview(doc, circuit, Selection { keep, pins })
}

fn preview(doc: &Document, circuit: &str, selection: Selection) -> Result<Document> {
    let view = doc
        .circuit_view(circuit)?
        .ok_or_else(|| invalid("找不到片段所在电路"))?;
    let mut keep = selection.keep;
    if !view.components.iter().any(|c| keep.contains(&c.id)) {
        return Err(invalid("请选择片段内的元件"));
    }
    let ids: Vec<_> = view
        .components
        .into_iter()
        .map(|c| c.id)
        .chain(view.wires.into_iter().map(|w| w.id))
        .filter(|id| !keep.remove(id))
        .collect();
    if !keep.is_empty() {
        return Err(invalid("所选对象已不在这张图上"));
    }
    let mut edits = vec![];
    if !ids.is_empty() {
        edits.push(Edit::Delete { ids });
    }
    if !selection.pins.is_empty() {
        let library = doc
            .snapshot()
            .libraries()
            .into_iter()
            .find(|(_, desc)| desc == "#Wiring")
            .ok_or_else(|| invalid("提供测试输入需要线路库"))?
            .0;
        for pin in selection.pins {
            if !(1..=32).contains(&pin.width) {
                return Err(invalid("测试输入位宽应为 1 至 32"));
            }
            edits.push(Edit::Place {
                name: "Pin".into(),
                library: Some(library.clone()),
                location: pin.location,
                attributes: [
                    ("width".into(), pin.width.to_string()),
                    ("tristate".into(), "false".into()),
                    ("output".into(), "false".into()),
                    ("facing".into(), "east".into()),
                ]
                .into(),
            });
        }
    }
    if edits.is_empty() {
        return Ok(doc.fork());
    }
    doc.preview(&doc.revision(), circuit, Edit::Batch { edits })
        .map_err(Error::from)
}

pub(super) async fn request(
    runtime: &mut Native,
    experiments: &mut Experiments,
    doc: &Document,
    request: &Value,
) -> Result<Value> {
    let circuit = text(request, "circuit")?;
    let selection = Selection::deserialize(request).map_err(invalid)?;
    let fragment = preview(doc, circuit, selection)?;
    if let Some(start) = request.get("start") {
        // The caller verified the local bit mapping after adding test pins.
        // Start exactly those same bytes, never the document they came from.
        fragment.check(text(request, "preview")?)?;
        if start["circuit"] != circuit {
            return Err(invalid("实验入口与片段所在电路不符"));
        }
        return experiments
            .start(&fragment, start, || {
                Native::with_launcher(runtime.launcher().clone())
            })
            .await
            .map_err(|e| err("SIMULATION", e));
    }
    let observation = runtime
        .electrical(&fragment.snapshot(), circuit)
        .await
        .map_err(|e| err("OBSERVATION", e))?;
    if observation["focus"]["circuit"] != circuit {
        return Err(err("OBSERVATION", "片段所在电路未载入"));
    }
    let uncertain = vibe_logisim_runtime::rewire::uncertain_nets(observation)
        .map_err(|e| err("OBSERVATION", e))?;
    let mut focus = observation["focus"].clone();
    focus["uncertainNets"] = json!(uncertain);
    Ok(json!({"revision":fragment.revision(), "focus":focus,
        "wires":fragment.circuit_view(circuit)?.ok_or_else(|| invalid("片段所在电路未载入"))?.wires}))
}
