//! Read the file the caller named, without opening its dependencies or a
//! simulation. The native entry and Python's inspect command use this projection.
use crate::{Document, Result, err, invalid};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
use vibe_circuit_document::Component;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outline {
    name: String,
    source_version: Option<String>,
    main: String,
    revision: String,
    libraries: BTreeMap<String, String>,
    circuits: Vec<Sheet>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Sheet {
    name: String,
    components: usize,
    wires: usize,
    subcircuits: BTreeMap<String, usize>,
    pins: Vec<Pin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parts: Option<Vec<Part>>,
}

#[derive(Serialize)]
struct Pin {
    name: String,
    id: String,
    width: String,
    direction: &'static str,
}

#[derive(Serialize)]
struct Part {
    id: String,
    kind: String,
    library: Option<String>,
    origin: &'static str,
    label: String,
    x: i32,
    y: i32,
}

fn label(c: &Component, origin: &str) -> String {
    if origin == "builtIn"
        && c.name == "Button"
        && let Some(def) = c.attributes.get("buttonDefinition")
        && let Ok(def) = serde_json::from_str::<Value>(def)
        && let Some(label) = def["label"].as_str()
    {
        return label.to_owned();
    }
    c.attributes.get("label").cloned().unwrap_or_default()
}

pub fn read(path: &Path, name: Option<&str>) -> Result<Outline> {
    from_document(&crate::open_document(path)?, name)
}

pub fn from_document(doc: &Document, name: Option<&str>) -> Result<Outline> {
    let view = doc.view()?;
    let mut libraries = BTreeMap::new();
    for lib in view.libraries {
        if libraries.insert(lib.id, lib.descriptor).is_some() {
            return Err(err("AMBIGUOUS", "Duplicate library ID"));
        }
    }
    let names: BTreeSet<_> = view.circuits.iter().map(|s| s.name.as_str()).collect();
    if names.len() != view.circuits.len() {
        return Err(err("AMBIGUOUS", "Duplicate circuit name"));
    }
    if let Some(name) = name
        && !names.contains(name)
    {
        return Err(err("NOT_FOUND", format!("Circuit {name} not found")));
    }
    let mut circuits = vec![];
    for c in &view.circuits {
        if name.is_some_and(|n| n != c.name) {
            continue;
        }
        let mut sheet = Sheet {
            name: c.name.clone(),
            components: c.components.len(),
            wires: c.wires.len(),
            subcircuits: BTreeMap::new(),
            pins: vec![],
            parts: name.map(|_| vec![]),
        };
        for part in &c.components {
            let desc = part
                .library
                .as_ref()
                .and_then(|id| libraries.get(id))
                .map(String::as_str);
            let origin = match desc {
                Some(s) if s.starts_with('#') => "builtIn",
                Some(_) => "library",
                None if part.library.is_none() && names.contains(part.name.as_str()) => {
                    *sheet.subcircuits.entry(part.name.clone()).or_default() += 1;
                    "local"
                }
                None => "unknown",
            };
            if part.name == "Pin" && matches!(desc, Some("#Wiring" | "#Base")) {
                let output = part.attributes.get("output").is_some_and(|x| x == "true");
                sheet.pins.push(Pin {
                    id: part.id.clone(),
                    name: label(part, origin),
                    width: part
                        .attributes
                        .get("width")
                        .cloned()
                        .unwrap_or_else(|| "1".into()),
                    direction: if output { "out" } else { "in" },
                });
            }
            if let Some(parts) = sheet.parts.as_mut() {
                parts.push(Part {
                    id: part.id.clone(),
                    kind: part.name.clone(),
                    library: part.library.clone(),
                    origin,
                    label: label(part, origin),
                    x: part.location.x,
                    y: part.location.y,
                });
            }
        }
        circuits.push(sheet);
    }
    Ok(Outline {
        name: view.name,
        source_version: doc.snapshot().source_version(),
        main: view.main,
        revision: view.revision,
        libraries,
        circuits,
    })
}

// Labels and library descriptions are file content. Keep terminal controls
// out of human-readable output. JSON retains the exact names.
pub fn visible(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        if c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}') {
            out.extend(c.escape_default());
        } else {
            out.push(c)
        }
    }
    out
}

impl std::fmt::Display for Outline {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        writeln!(
            f,
            "{}  |  Main {}  |  {}",
            visible(&self.name),
            visible(&self.main),
            self.revision.chars().take(12).collect::<String>()
        )?;
        for (id, lib) in &self.libraries {
            if !lib.starts_with('#') {
                writeln!(
                    f,
                    "External library {} (not loaded)  {}",
                    visible(id),
                    visible(lib)
                )?;
            }
        }
        for sheet in &self.circuits {
            writeln!(
                f,
                "{}  Components {}  Wires {}",
                visible(&sheet.name),
                sheet.components,
                sheet.wires
            )?;
            for (child, count) in &sheet.subcircuits {
                writeln!(f, "  Subcircuit  {} x {}", visible(child), count)?;
            }
            for pin in &sheet.pins {
                let name = if pin.name.is_empty() {
                    &pin.id
                } else {
                    &pin.name
                };
                writeln!(
                    f,
                    "  {:3}  {}  {}-bit",
                    pin.direction,
                    visible(name),
                    visible(&pin.width)
                )?;
            }
            for p in sheet.parts.iter().flatten() {
                writeln!(
                    f,
                    "  {}  {}  ({}, {})  {}",
                    p.id,
                    visible(&p.kind),
                    p.x,
                    p.y,
                    visible(&p.label)
                )?;
            }
        }
        Ok(())
    }
}

pub fn inspect(path: &Path, name: Option<&str>, json: bool) -> Result<Value> {
    let result = read(path, name)?;
    Ok(if json {
        serde_json::to_value(result).map_err(|e| invalid(e.to_string()))?
    } else {
        Value::String(result.to_string())
    })
}
