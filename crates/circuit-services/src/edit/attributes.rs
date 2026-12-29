//! Validate only attributes the caller supplied. Old unrecognized attributes
//! and unrelated XML stay in the document, including on the edited component.
use crate::{Document, Edit, Native, Result, invalid};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use vibe_circuit_document::{button, display, mouse};

type Attributes = BTreeMap<String, String>;

fn take_metadata(attributes: &mut Attributes) -> Attributes {
    [button::KEY, mouse::KEY, display::KEY, display::LEGACY_KEY]
        .into_iter()
        .filter_map(|k| attributes.remove(k).map(|v| (k.into(), v)))
        .collect()
}

pub(crate) async fn check(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    edit: &mut Edit,
) -> Result<()> {
    let revision = doc.snapshot();
    let edits = match edit {
        Edit::Batch { edits } => edits.as_mut_slice(),
        _ => std::slice::from_mut(edit),
    };
    let mut placed = vibe_logisim_runtime::Placements::default();
    for (index, item) in edits.iter_mut().enumerate() {
        let (values, metadata, reply) = match item {
            Edit::Place {
                name,
                library,
                location,
                attributes,
            } => {
                if display::is_placement(name, library.as_deref(), attributes) {
                    if attributes.len() != 1 {
                        return Err(invalid("放置自定义面板时只能指定画面定义"));
                    }
                    continue;
                }
                if display::definition(attributes).is_some() {
                    return Err(invalid("画面定义需要自定义面板元件"));
                }
                if attributes.len() == 1
                    && attributes.contains_key(button::KEY)
                    && native
                        .facts()
                        .runtime_for_version(revision.source_version().as_deref())
                        .is_err()
                {
                    // A standalone installation has an electrical button, but no
                    // palette factory. Its only attribute was checked by peripherals.
                    continue;
                }
                let metadata = take_metadata(attributes);
                let reply = native
                    .template(
                        &revision,
                        circuit,
                        library.clone(),
                        name.clone(),
                        Some(*location),
                        attributes.clone(),
                    )
                    .await
                    .map_err(|e| {
                        let code = if attributes.is_empty() {
                            "OBSERVATION"
                        } else {
                            "INVALID_REQUEST"
                        };
                        crate::err(
                            code,
                            format!(
                                "第 {} 项 {name} ({}, {})：{e}",
                                index + 1,
                                location.x,
                                location.y
                            ),
                        )
                    })?;
                placed.add(name, *location, &reply).map_err(invalid)?;
                (attributes, metadata, reply)
            }
            Edit::Attributes { id, values } => {
                if display::definition(values).is_some() {
                    let sheet = doc
                        .circuit_view(circuit)?
                        .ok_or_else(|| invalid("找不到电路"))?;
                    if !sheet.components.iter().any(|c| {
                        c.id == *id
                            && display::is_placement(&c.name, c.library.as_deref(), &c.attributes)
                    }) {
                        return Err(invalid("画面定义需要自定义面板元件"));
                    }
                }
                let metadata = take_metadata(values);
                if values.is_empty() {
                    values.extend(metadata);
                    continue;
                }
                let reply = native
                    .properties(&revision, circuit, id, values.clone(), false)
                    .await
                    .map_err(invalid)?;
                (values, metadata, reply)
            }
            _ => continue,
        };
        let canonical = vibe_logisim_runtime::component_values(&reply).map_err(invalid)?;
        for (key, value) in values.iter_mut() {
            *value = canonical
                .get(key)
                .ok_or_else(|| invalid(format!("原生元件无法保存属性 {key}")))?
                .clone();
        }
        values.extend(metadata);
    }
    Ok(())
}

/// Resolved fields use the same native attribute set as validation. Opaque
/// saved fields are still available through the document, not offered here.
pub(crate) async fn properties(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    id: &str,
) -> Result<Value> {
    let result = native
        .properties(&doc.snapshot(), circuit, id, Attributes::new(), true)
        .await
        .map_err(invalid)?;
    let mut fields = serde_json::Map::new();
    for item in result["children"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|element| element["tag"] == "attribute")
    {
        let attrs = &item["attributes"];
        let name = crate::text(attrs, "name")?;
        let choices = item["children"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|c| c["tag"] == "option")
            .map(|c| {
                c["attributes"]["value"]
                    .as_str()
                    .ok_or_else(|| invalid("选项缺少值"))
            })
            .collect::<Result<Vec<_>>>()?;
        fields.insert(
            name.to_owned(),
            json!({
                "value":attrs["value"].as_str().unwrap_or_default(),
                "editable":attrs["editable"]=="true",
                "choices":choices,
            }),
        );
    }
    Ok(Value::Object(fields))
}
