//! Headless diagrams use the same terminal geometry, repaired wire spans and
//! stable occurrence readings as the editor. No runtime probing or Java fallback.
mod appearance;
mod ops;
mod scene;
mod screen;
mod symbols;
#[cfg(test)]
mod tests;
use super::{Kind, Library, Nets, Part};
use crate::{Result, Revision, evaluation::clocked::Clocked, simulation};
use scene::{BLACK, GRAY, Ink, Scene};
pub use scene::{Format, Image};
use std::collections::BTreeMap;
use vibe_circuit_document::display;

fn signal(levels: &[String], i: usize) -> Result<Ink> {
    levels
        .get(i)
        .map_or(Ok(BLACK), |s| ops::color(super::color(s)))
}

/// Try the existing editor layout first. Some saved gates have more
/// inputs than the palette allows, or extra bubbles before the body.
fn symbol_part(
    library: &Library,
    part: &vibe_circuit_document::Component,
    scene: &mut Scene,
) -> Result<Part> {
    let error = match library.electrical_part(part) {
        Ok(p) => return Ok(p),
        Err(error) => error,
    };
    let mut body = part.clone();
    for key in ["labelfont", "labelcolor"] {
        if let Some(style) = part.attributes.get(key)
            && super::standard::valid_style(key, style)
        {
            body.attributes.remove(key);
            scene
                .notes
                .insert("Labels with custom styling use the schematic font.".into());
        }
    }
    if let Ok(p) = library.electrical_part(&body) {
        return Ok(p);
    }
    if !part
        .library
        .as_ref()
        .and_then(|id| library.names.get(id))
        .is_some_and(|d| d == "#Gates")
    {
        return Err(error);
    }
    let ports = crate::evaluation::clocked::gate_ports(&library.revision, part)?;
    let count = ports.len() - 1;
    if count > usize::from(logisim_core::Gate::MAX_INPUTS) {
        body.attributes.insert("inputs".into(), "2".into());
    }
    for i in 0..count {
        body.attributes.remove(&format!("negate{i}"));
    }
    let mut symbol = library.electrical_part(&body)?;
    symbol.editor_ports = ports;
    Ok(symbol)
}

/// A live view is identified by instance IDs, not the name of the definition.
pub fn render(
    source: &Revision,
    name: &str,
    live: Option<(&Clocked, &[String])>,
    format: Format,
    scale: u32,
) -> Result<Image> {
    if let Some((sim, path)) = live
        && sim.sheet_name(path) != Some(name)
    {
        return Err("Select an instance of this circuit in the current simulation.".into());
    }
    let mut library = Library::electrical_library(source).map_err(|_| {
        "Rendering requires a standard circuit without external libraries or custom tool defaults."
    })?;
    // Opt into the standalone reader even when the original runtime is installed.
    library.unavailable_reader = Some("This component needs the original runtime.".into());
    let mut circuit = source
        .circuit_view(name)
        .map_err(|e| e.to_string())?
        .ok_or("Circuit not found.")?;
    if circuit.components.len() > 16_384 || circuit.wires.len() > 100_000 {
        return Err("Too many elements to render. Choose a smaller subcircuit.".into());
    }
    let mut scene = Scene::default();
    let mut parts = BTreeMap::new();
    let mut faces = BTreeMap::new();
    for part in &circuit.components {
        if part.location.x.unsigned_abs() > 4_000_000 || part.location.y.unsigned_abs() > 4_000_000
        {
            return Err("Component coordinates are outside the drawing range.".into());
        }
        let unsupported = || {
            format!(
                "Cannot render {} at ({}, {}) with its current attributes. Use picture() with Logisim-ITA for this drawing.",
                part.name, part.location.x, part.location.y
            )
        };
        let symbol = match symbol_part(&library, part, &mut scene) {
            Ok(symbol) => Some(symbol),
            Err(_)
                if part.library.is_none()
                    && display::definition(&part.attributes).is_none()
                    && part.attributes.get("facing").is_none_or(|f| f == "east") =>
            {
                if !faces.contains_key(&part.name) {
                    let face =
                        crate::evaluation::clocked::appearance(source, &part.name, &library.names)
                            .map_err(|_| unsupported())?;
                    faces.insert(part.name.clone(), face);
                }
                None
            }
            Err(_) => return Err(unsupported()),
        };
        if parts.insert(part.id.clone(), symbol).is_some() {
            return Err("Duplicate component ID.".into());
        }
    }
    let mut readings = BTreeMap::new();
    let mut artwork = BTreeMap::new();
    if let Some((sim, path)) = live {
        let (values, paint) = simulation::schematic_frame(sim, path, &circuit);
        readings.extend(values);
        for drawing in paint.components {
            let ops = drawing
                .1
                .iter()
                .map(|v| serde_json::from_str(v.get()))
                .collect::<serde_json::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?;
            for id in drawing.0 {
                artwork.insert(id, ops.clone());
            }
        }
        for (line, ink) in paint.wires {
            scene.wire(line, ink)?;
        }
        for ([x, y], ink) in paint.dots {
            scene.dot(x, y, 3.4, ink)?;
        }
    } else {
        crate::evaluation::clocked::covered_spans(&mut circuit.wires);
        let nets = Nets::resolve(&circuit, |c| match &parts[&c.id] {
            Some(p) => p.terminals_at(c.location),
            None => Ok(appearance::terminals(&faces[&c.name], c.location)),
        })
        .map_err(|_| "Unable to resolve the wire geometry for this circuit.")?;
        for (line, id) in nets.paint {
            let ink = if nets.widths.get(&id) == Some(&0) {
                0xcb4725ff
            } else {
                BLACK
            };
            scene.wire(line, ink)?;
        }
        for ([x, y], _) in nets.dots {
            scene.dot(x, y, 3.4, BLACK)?;
        }
    }
    for part in &circuit.components {
        scene.origin = [part.location.x, part.location.y];
        let state = readings.get(&part.id);
        let levels = state.map_or(&[][..], |s| s.ports.as_slice());
        let Some(symbol) = &parts[&part.id] else {
            appearance::draw(&mut scene, &faces[&part.name], levels, part)?;
            continue;
        };
        if part.library.is_none()
            && let Some(raw) = display::definition(&part.attributes)
        {
            screen::draw(
                &mut scene,
                raw,
                state.and_then(|s| s.vram.as_deref()),
                levels,
            )?;
        } else if symbol.spec.kind == Kind::Button
            && let Some(raw) = part.attributes.get(vibe_circuit_document::button::KEY)
        {
            scene.button(raw, levels)?;
        } else if matches!(symbol.spec.kind, Kind::Pin | Kind::Clock | Kind::Tunnel)
            && let Some(sample) = state
        {
            // Reuse the resolved defaults of this file version for both frames.
            scene.draw_ops(&symbol.drawing(levels, sample.input.as_deref()).0)?;
        } else if let Some(ops) = artwork.get(&part.id) {
            scene.draw_ops(ops)?;
        } else {
            scene.symbol(symbol, part, levels)?;
        }
    }
    for bank in vibe_circuit_document::mouse::devices(&circuit.components, |key| {
        library.names.get(key).is_some_and(|v| v == "#Wiring")
    }) {
        for ((pin, width), label) in bank
            .ports
            .into_iter()
            .zip(bank.widths)
            .zip(["X", "Y", "Buttons", "Valid"])
        {
            scene.origin = [pin.location.x, pin.location.y];
            let size = (i32::from(width.div_ceil(4)) * 10 - 4).max(16);
            scene.text(label, [-size - 23, 4], 10, GRAY, true, Some(38))?;
        }
    }
    scene.encode(format, scale)
}

impl Scene {
    fn wire(&mut self, line: [i32; 4], ink: Ink) -> Result<()> {
        if line.iter().any(|n| n.unsigned_abs() > 4_000_000) {
            return Err("Wire coordinates are outside the drawing range.".into());
        }
        self.line(&line, false, ink, 2.4)
    }
}
