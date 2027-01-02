pub(super) mod attributes;
pub(super) use attributes::properties;
mod movement;
use crate::{
    Document, Edit, Native, Result, draft, drawing, err, fragment, interface, invalid, memory,
    peripherals, text,
};
use serde::Deserialize;
use serde_json::Value;
use vibe_logisim_runtime::rewire;

// Finish every fallible check, including the native load, before replacing
// the draft. A rejected placement must not leave an unopenable document.
pub(super) async fn stage(
    native: &mut Native,
    doc: &Document,
    op: &str,
    req: &Value,
) -> Result<(Document, Value)> {
    let circuit = text(req, "circuit")?;
    let expected = text(req, "revision")?;
    let mut placement = None;
    let mut imported = None;
    let preview = match op {
        "extract" => fragment::extract(native, doc, req).await?,
        "insertBefore" => {
            let mut insert = rewire::InsertBefore::deserialize(req).map_err(invalid)?;
            let Edit::Place {
                name,
                library,
                location,
                ..
            } = &insert.edit
            else {
                return Err(invalid("请指定一个要插入的元件"));
            };
            peripherals::check(doc, circuit, &insert.edit)?;
            if library.is_none() {
                interface::check_child(native, doc, circuit, name)?;
            }
            placement = Some(*location);
            attributes::check(native, doc, circuit, &mut insert.edit).await?;
            rewire::insert_before(native, doc, circuit, &insert)
                .await
                .map_err(|e| err("REWIRE", e))?
        }
        "insertAfter" => {
            let insert: rewire::Insert = serde_json::from_value(req.clone()).map_err(invalid)?;
            let edit = rewire::insert_after(native, doc, circuit, &insert)
                .await
                .map_err(|e| err("REWIRE", e))?;
            doc.preview(expected, circuit, edit)?
        }
        "draw" => drawing::draw(native, doc, req).await?,
        "setSymbol" => interface::drawing::replace(native, doc, req).await?,
        "loadRom" => memory::load(doc, req)?,
        "importCircuit" => {
            let (candidate, name) = interface::import_circuit(native, doc, req).await?;
            imported = Some(name);
            candidate
        }
        "specializePath" => interface::specialize_path(native, doc, circuit, req).await?,
        "specialize" => {
            interface::specialize(
                native,
                doc,
                circuit,
                text(req, "component")?,
                text(req, "name")?,
            )
            .await?
        }
        "edit" => {
            let mut edit: Edit = serde_json::from_value(req["edit"].clone()).map_err(invalid)?;
            if !matches!(
                edit,
                Edit::AddCircuit { .. }
                    | Edit::Attributes { .. }
                    | Edit::Move { .. }
                    | Edit::Delete { .. }
                    | Edit::Place { .. }
                    | Edit::Wire { .. }
            ) && !peripherals::mouse_batch(&edit)
            {
                return Err(invalid("不支持此编辑"));
            }
            peripherals::check(doc, circuit, &edit)?;
            if let Edit::Place {
                name,
                library: None,
                attributes,
                ..
            } = &edit
                && !vibe_circuit_document::display::is_placement(name, None, attributes)
            {
                interface::check_child(native, doc, circuit, name)?;
            }
            attributes::check(native, doc, circuit, &mut edit).await?;
            let candidate = if matches!(edit, Edit::Move { .. }) {
                movement::preview(native, doc, expected, circuit, &edit).await?
            } else {
                doc.preview(expected, circuit, edit.clone())?
            };
            let candidate = interface::verify_edit(native, doc, circuit, &edit, candidate).await?;
            if let Edit::Place { location, .. } = edit {
                placement = Some(location);
            }
            candidate
        }
        "route" => {
            let routes =
                Vec::<rewire::RouteIntent>::deserialize(&req["connections"]).map_err(invalid)?;
            rewire::route_intents(native, doc, circuit, routes)
                .await
                .map_err(|e| err(e.code, e.message))?
        }
        "routeMany" => {
            #[derive(Deserialize)]
            struct Route {
                action: rewire::Action,
                #[serde(flatten)]
                request: rewire::Request,
            }
            let routes = Vec::<Route>::deserialize(&req["connections"]).map_err(invalid)?;
            let links: Vec<_> = routes.iter().map(|r| (r.action, &r.request)).collect();
            rewire::route_many(native, doc, circuit, &links)
                .await
                .map_err(|e| err("REWIRE", e))?
        }
        "connectMany" => {
            let links =
                Vec::<rewire::Request>::deserialize(&req["connections"]).map_err(invalid)?;
            rewire::connect_many(native, doc, circuit, &links)
                .await
                .map_err(|e| err("REWIRE", e))?
        }
        "connect" | "connectAt" | "replaceInput" => {
            let inputs = rewire::Request::deserialize(req).map_err(invalid)?;
            if op == "connectAt" && inputs.tap.is_none() {
                return Err(invalid("请指定分支点"));
            }
            let action = if op != "replaceInput" {
                rewire::Action::Connect
            } else {
                rewire::Action::Replace
            };
            match rewire::ensure(native, doc, circuit, &inputs, action)
                .await
                .map_err(|e| err("REWIRE", e))?
            {
                Some(edit) => doc.preview(expected, circuit, edit)?,
                None => doc.clone(),
            }
        }
        _ => return Err(invalid("不支持此编辑")),
    };
    let mut result = draft::change(doc, &preview)?;
    if let Some(name) = imported {
        result["imported"] = Value::String(name);
    }
    if let Some(location) = placement {
        let data = native
            .electrical(&preview.snapshot(), circuit)
            .await
            .map_err(|e| err("OBSERVATION", e))?;
        let placed = draft::terminals(&data["focus"], location);
        if !placed.is_empty() {
            result["placed"] = Value::Array(placed);
        }
    }
    Ok((preview, result))
}
