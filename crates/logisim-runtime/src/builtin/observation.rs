//! The SDK uses the same locations, widths, contacts and bit identities as
//! the editor. This projection deliberately does not stand in for a complete
//! compatibility observation (artwork, state, factory provenance, etc.).
use super::{Component, Design, Kind, Library, Nets, Offset, Part, Result, Revision, Sheet};
use crate::{ConnectionSeeds, Native, evaluation::clocked};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::symbol::{self, InstancePort, SymbolPort, SymbolUse};
use vibe_circuit_document::{Component as Placed, button, display};

impl Native {
    pub(crate) fn builtin_electrical(
        revision: &Revision,
        circuit: &str,
        missing_reader: Option<String>,
    ) -> Result<Value> {
        let mut library = Library::electrical_library(revision)?;
        library.unavailable_reader = missing_reader;
        let (sheet, nets) = library.resolve_design(circuit, true)?.root;
        sheet.electrical_observation(&nets)
    }

    /// Interface pins and each existing instance's terminal bindings.
    /// Definition coordinates use the reader's own local symbol origin.
    /// Instance coordinates are absolute, including the actual rotation.
    /// Full custom artwork still requires the compatibility reader.
    pub async fn electrical_interface(
        &mut self,
        revision: &Revision,
        name: &str,
    ) -> Result<(Vec<SymbolPort>, Vec<SymbolUse>)> {
        if !self.builtin(revision) {
            let element = self.interface(revision, name).await?;
            let model = symbol::read(&element).map_err(|e| e.to_string())?;
            return Ok((model.draft.ports, model.uses));
        }
        Library::electrical_library(revision)?.bindings(name)
    }
}

impl Library {
    pub(crate) fn electrical_design(revision: &Revision, root: &str) -> Result<Design> {
        Self::electrical_library(revision)?.design(root)
    }

    pub(crate) fn electrical_library(revision: &Revision) -> Result<Self> {
        let mut library = Self::checked(revision)?;
        if library.names.values().any(|desc| !desc.starts_with('#')) {
            return Err("外部库的电路端口需要 Logisim 兼容运行时确认。".into());
        }
        let mut names = BTreeSet::new();
        if revision
            .circuit_headers()
            .into_iter()
            .any(|h| !names.insert(h.name))
        {
            return Err("电路名重复".into());
        }
        library.electrical = true;
        Ok(library)
    }

    fn bindings(&self, name: &str) -> Result<(Vec<SymbolPort>, Vec<SymbolUse>)> {
        // Ask the normal loader for the default symbol. It refuses custom
        // appearances, ambiguous definitions and duplicate pin positions.
        let symbol = self.resolve(None, name, &BTreeMap::new(), Some(&BTreeMap::new()))?;
        let circuit = |name: &str| {
            self.revision
                .circuit_view(name)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("找不到电路“{name}”"))
        };
        let child = circuit(name)?;
        let mut ids = BTreeMap::new();
        let mut ports = Vec::new();
        for (key, port) in symbol.child_pins.iter().zip(&symbol.spec.interface.ports) {
            let pin = child
                .components
                .iter()
                .find(|c| &c.id == key)
                .ok_or("找不到接口引脚")?;
            let id = format!("{},{}", pin.location.x, pin.location.y);
            ids.insert(key, id.clone());
            ports.push(SymbolPort {
                id,
                label: port.label.clone(),
                direction: if port.output { "output" } else { "input" }.into(),
                width: port.bits.into(),
                internal_x: pin.location.x,
                internal_y: pin.location.y,
                x: port.offset.x,
                y: port.offset.y,
                disconnect: false,
            });
        }
        ports.sort_by_key(|p| (p.y, p.x));

        let mut uses = Vec::new();
        for header in self.revision.circuit_headers() {
            if !header.children.iter().any(|n| n == name) {
                continue;
            }
            for c in circuit(&header.name)?.components {
                if c.library.is_some() || c.name != name {
                    continue;
                }
                let instance = self.placed(&c)?;
                let mut bindings = BTreeMap::new();
                for (i, (key, [x, y])) in instance
                    .child_pins
                    .iter()
                    .zip(instance.at(c.location)?)
                    .enumerate()
                {
                    let id = ids.get(key).ok_or("无法确认实例引脚")?;
                    bindings.insert(
                        id.clone(),
                        InstancePort {
                            index: i as u32,
                            x,
                            y,
                        },
                    );
                }
                if bindings.len() != ports.len() {
                    return Err("实例端口不完整".into());
                }
                uses.push(SymbolUse {
                    circuit: header.name.clone(),
                    x: c.location.x,
                    y: c.location.y,
                    facing: instance.attrs["facing"].clone(),
                    ports: bindings,
                });
            }
        }
        Ok((ports, uses))
    }

    pub(crate) fn electrical_part(&self, c: &Placed) -> Result<Part> {
        // An I/O button drives exactly one bit. The keycap has no independent
        // terminal. Read its definition only to validate the metadata.
        if c.name == "Button"
            && (self.unavailable_reader.is_none() || c.attributes.contains_key(button::KEY))
            && c.library
                .as_ref()
                .and_then(|id| self.names.get(id))
                .is_some_and(|d| d == "#I/O")
        {
            let mut spec = Component::new(Kind::Button, Offset::ZERO);
            for (key, value) in &c.attributes {
                match key.as_str() {
                    button::KEY => {
                        button::icon(value).map_err(|e| e.to_string())?;
                    }
                    "label" => spec.label = value.clone(),
                    "facing" if value == "east" => {}
                    _ => return Err(format!("按钮的 {key} 属性需要 Logisim 兼容运行时。")),
                }
            }
            return Ok(Part {
                spec,
                attrs: c.attributes.clone(),
                child_pins: vec![],
                legacy: self.legacy,
                editor_ports: vec![],
            });
        }
        if c.library.is_none() && display::definition(&c.attributes).is_some() {
            let (spec, child_pins) = clocked::receiver(&self.revision, c, &self.names)?;
            return Ok(Part {
                spec,
                child_pins,
                attrs: c.attributes.clone(),
                legacy: self.legacy,
                editor_ports: vec![],
            });
        }
        self.placed(c)
    }
}

impl Sheet {
    fn electrical_observation(&self, nets: &Nets) -> Result<Value> {
        let seeds = ConnectionSeeds {
            components: self.parts.keys().cloned().collect(),
            wires: self.circuit.wires.iter().map(|w| w.id.clone()).collect(),
            point: None,
        };
        let mut value = self.describe(nets, &seeds, true)?;
        let focus = &mut value["focus"];
        focus["circuit"] = json!(self.circuit.name);
        // Report every terminal on a conflicting bundle, including
        // coincident pins and remote tunnel peers, without assigning bits.
        let mut conflicts = BTreeMap::<u32, Vec<Value>>::new();
        for (&location, contact) in &nets.points {
            for (id, index) in &contact.pins {
                let net = nets.ports[id][*index];
                if nets.widths.get(&net) == Some(&0)
                    && let Some(width) = self.parts[id].declared_width(*index)
                {
                    conflicts.entry(net).or_default().push(json!({
                        "location": super::nets::point(location),
                        "width": width,
                    }));
                }
            }
        }
        let invalid: usize = conflicts.values().map(Vec::len).sum();
        let errors: Vec<_> = conflicts
            .into_values()
            .map(|points| json!({"points":points}))
            .collect();
        let count = errors.len();
        focus["widthIncompatibilities"] = Value::Array(errors);
        let mut tunnels = Vec::new();
        let mut labels: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for (id, part) in &self.parts {
            if part.spec.kind == Kind::Tunnel {
                labels.entry(&part.spec.label).or_default().push(id);
            }
        }
        // The compatibility shape repeats a tunnel group at every member.
        // Decline very large groups before constructing a quadratic response.
        const MAX_TUNNEL_RELATIONS: usize = 262_144;
        if labels
            .values()
            .map(|group| group.len().pow(2))
            .sum::<usize>()
            > MAX_TUNNEL_RELATIONS
        {
            return Err("同名隧道数量超出内置观察范围。".into());
        }
        for component in focus["components"].as_array_mut().ok_or("缺少元件")? {
            let id = component["componentId"].as_str().ok_or("缺少元件编号")?;
            let part = &self.parts[id];
            // Only passive parts require a factory discriminator. Do not
            // invent a Java class for a component we loaded entirely in Rust.
            component["factoryClass"] = if part.spec.kind == Kind::Splitter {
                "com.cburch.logisim.circuit.SplitterFactory".into()
            } else if part.spec.kind == Kind::Tunnel {
                let peers = &labels[part.spec.label.as_str()];
                tunnels
                    .push(json!({"componentId":id,"sameLabelPeers":peers,"width":part.width(0)}));
                "com.cburch.logisim.std.wiring.Tunnel".into()
            } else {
                "".into()
            };
        }
        focus["tunnels"] = Value::Array(tunnels);
        value["coverage"] = json!({"invalidBundleEnds":invalid,"widthIncompatibilities":count});
        Ok(value)
    }
}
