//! The self-contained runtime for built-in logic. The document remains
//! the source of truth. Resolve library ids and effective attributes once
//! for editor geometry, connectivity and simulation.
mod connections;
mod dispatch;
mod editor;
mod graphics;
mod hierarchy;
mod moves;
mod nets;
mod observation;
pub mod schematic;
mod standard;
#[cfg(test)]
mod tests;

use crate::{Point, Result, Revision};
use logisim_core::{Component, Facing, Gate, GateSize, Kind, Point as Offset};
use std::collections::BTreeMap;
use vibe_circuit_document::Circuit;

pub(crate) use graphics::{color, text_width};
pub(crate) use hierarchy::Design;
pub(crate) use nets::{Nets, Terminals};

type Attrs = BTreeMap<String, String>;

const WIRING: &[Kind] = &[
    Kind::Pin,
    Kind::Tunnel,
    Kind::Clock,
    Kind::Constant,
    Kind::Power,
    Kind::Ground,
];

fn valid_label(value: &str) -> bool {
    value.chars().count() <= 256
        && !value
            .chars()
            .any(|c| (c < ' ' && c != '\t') || matches!(c, '\u{fffe}' | '\u{ffff}'))
}

fn number(s: &str) -> Option<u32> {
    if let Some(value) = s.strip_prefix("0x") {
        u32::from_str_radix(value, 16).ok()
    } else if let Some(value) = s.strip_prefix("0b") {
        u32::from_str_radix(value, 2).ok()
    } else {
        s.parse::<i32>().map(|i| i as u32).ok()
    }
}

fn tools(descriptor: &str) -> Vec<Kind> {
    match descriptor {
        "#Wiring" => WIRING.to_vec(),
        "#Gates" => Gate::ALL.map(Kind::Gate).to_vec(),
        _ => Vec::new(),
    }
}

pub(crate) struct Library {
    revision: Revision,
    headers: std::cell::OnceCell<Vec<vibe_circuit_document::CircuitHeader>>,
    symbols: std::cell::RefCell<BTreeMap<String, Result<std::rc::Rc<hierarchy::Symbol>>>>,
    names: BTreeMap<String, String>,
    legacy: bool,
    classic: bool,
    /// Offer extended controls only when the original reader can handle
    /// a change that takes the part outside the supported range.
    compatibility: bool,
    unavailable_reader: Option<String>,
    electrical: bool,
}

impl Library {
    fn known_reader(revision: &Revision) -> bool {
        revision
            .source_version()
            .is_some_and(|v| v == "2.7.1" || v.starts_with("2.15.") || v.starts_with("2.16."))
    }

    pub fn new(revision: &Revision) -> Result<Self> {
        let mut names = BTreeMap::new();
        for (id, descriptor) in revision.libraries() {
            if id.is_empty() || names.insert(id, descriptor).is_some() {
                return Err("元件库编号重复或为空。请用原版兼容运行时检查工程。".into());
            }
        }
        Ok(Self {
            names,
            revision: revision.clone(),
            headers: Default::default(),
            symbols: Default::default(),
            compatibility: false,
            unavailable_reader: None,
            electrical: false,
            classic: revision.source_version().as_deref() == Some("2.7.1"),
            legacy: revision
                .source_version()
                .is_some_and(|s| s.starts_with("2.15.")),
        })
    }

    // The 2.7.1 reader supplies historical sizes only for parts read
    // from the file. New tools in that same drawing use current defaults.
    fn placed(&self, c: &vibe_circuit_document::Component) -> Result<Part> {
        self.loaded(c, &Attrs::new())
    }

    fn loaded(&self, c: &vibe_circuit_document::Component, changes: &Attrs) -> Result<Part> {
        // Native Logisim ignores pointer mappings on loaded pins. Keep
        // strict template validation and all electrical attributes intact.
        let mut attrs;
        let attributes = if c.library.is_some()
            && matches!(c.name.as_str(), "Pin" | "Constant")
            && c.attributes.contains_key(vibe_circuit_document::mouse::KEY)
        {
            attrs = c.attributes.clone();
            attrs.remove(vibe_circuit_document::mouse::KEY);
            &attrs
        } else {
            &c.attributes
        };
        self.resolve(c.library.as_deref(), &c.name, attributes, Some(changes))
    }

    fn resolve(
        &self,
        library: Option<&str>,
        name: &str,
        attrs: &Attrs,
        // None for a new template. A saved part may have dormant indexed
        // fields which must not be mistaken for freshly requested edits.
        changes: Option<&Attrs>,
    ) -> Result<Part> {
        let classic = self.classic && changes.is_some();
        // Only the standalone editor without an original reader asks for these
        // layouts. Keep rendering, engine admission and the solver's net order
        // independent of the editable subset.
        if let (Some(id), Some(reason)) = (library, &self.unavailable_reader)
            && let Some(group) = self.names.get(id)
            && let Some(kind) = crate::evaluation::clocked::standard_kind(group, name)
        {
            return self
                .standard_part(group, kind, name, attrs, changes.unwrap_or(attrs))
                .map_err(|error| format!("「{name}」{error}。{reason}"));
        }
        let child = library.is_none().then(|| self.child(name)).transpose()?;
        let mut spec = if let Some(child) = &child {
            child.component()
        } else {
            let kind = library
                .and_then(|id| self.names.get(id))
                .and_then(|desc| tools(desc).into_iter().find(|kind| kind.name() == name))
                .ok_or_else(|| match &self.unavailable_reader {
                    Some(reason) if self.electrical => {
                        format!("无法直接读取「{name}」的端口。{reason}")
                    }
                    Some(reason) => format!("无法用内置编辑器放置或修改「{name}」。{reason}"),
                    None => format!("元件“{name}”需要 Logisim 兼容运行时。"),
                })?;
            Component::new(kind, Offset::ZERO)
        };
        let kind = spec.kind;
        let mut values = Attrs::new();
        let mut default = |key: &str, value: &str| {
            values.insert(key.into(), value.into());
        };
        default(
            "facing",
            match kind {
                Kind::Ground => "south",
                Kind::Power => "north",
                Kind::Tunnel if classic => "west",
                _ => "east",
            },
        );
        if !matches!(kind, Kind::Clock | Kind::Subcircuit(_)) {
            default("width", "1");
        }
        if !matches!(kind, Kind::Constant | Kind::Ground | Kind::Power) {
            default("label", if kind == Kind::Tunnel { "tunnel" } else { "" });
            default("labelfont", "Dialog plain 12");
            if kind != Kind::Tunnel {
                default("labelcolor", "#000000");
            }
        }
        match kind {
            Kind::Pin => {
                default("output", "false");
                default("tristate", "true");
                default("pull", "none");
                default("labelloc", "north");
            }
            Kind::Clock => {
                default("lowDuration", "1");
                default("highDuration", "1");
                default("labelloc", "west");
            }
            Kind::Subcircuit(_) => default("labelloc", "north"),
            // Older readers ignore an explicit default written by a newer reader.
            Kind::Tunnel if !self.legacy || attrs.contains_key("selectedMode") => {
                default("selectedMode", "NormalMode")
            }
            Kind::Constant => default("value", "0x1"),
            Kind::Gate(gate) => {
                default("out", "01");
                if gate == Gate::Not {
                    default("size", if classic { "30" } else { "20" });
                }
                if !gate.unary() {
                    let inputs = if classic { "5" } else { "2" };
                    default("size", if classic { "50" } else { "30" });
                    default("inputs", inputs);
                    let count = attrs
                        .get("inputs")
                        .map_or(inputs, String::as_str)
                        .parse::<u8>()
                        .ok()
                        .filter(|n| (2..=Gate::MAX_INPUTS).contains(n))
                        .ok_or("当前门输入数需要兼容运行时。")?;
                    spec.gate_options.inputs = count;
                    for i in 0..count {
                        default(&format!("negate{i}"), "false");
                    }
                    if matches!(gate, Gate::Xor | Gate::Xnor) {
                        default("xor", if self.legacy { "odd" } else { "1" });
                    }
                }
            }
            _ => {}
        }
        for (key, value) in attrs {
            let valid = values.contains_key(key)
                && match key.as_str() {
                    "facing" | "labelloc" => {
                        matches!(value.as_str(), "north" | "south" | "east" | "west")
                    }
                    "width" => value.parse::<u8>().is_ok_and(|n| (1..=32).contains(&n)),
                    "inputs" => true,
                    "size" if kind == Kind::Gate(Gate::Not) => {
                        matches!(value.as_str(), "20" | "30")
                    }
                    "size" => matches!(value.as_str(), "30" | "50" | "70"),
                    "output" | "tristate" => matches!(value.as_str(), "true" | "false"),
                    "label" => valid_label(value),
                    "labelfont" | "labelcolor"
                        if kind == Kind::Clock && self.unavailable_reader.is_some() =>
                    {
                        standard::valid_style(key, value)
                    }
                    "value" => number(value).is_some(),
                    "xor" => matches!(value.as_str(), "odd" | "1"),
                    "lowDuration" | "highDuration" => value
                        .parse::<u32>()
                        .is_ok_and(|v| (1..=1_000_000).contains(&v)),
                    _ => values[key] == *value,
                };
            if !valid {
                return Err(format!("“{name}”的 {key} 属性需要 Logisim 兼容运行时。"));
            }
            values.insert(key.clone(), value.clone());
        }
        spec.output = values.get("output").is_some_and(|v| v == "true");
        spec.label = values.get("label").cloned().unwrap_or_default();
        spec.facing = Facing::ALL
            .into_iter()
            .find(|f| f.name().eq_ignore_ascii_case(&values["facing"]))
            .ok_or("未知元件方向")?;
        spec.gate_options.size = match values.get("size").map(String::as_str) {
            Some("30") if kind == Kind::Gate(Gate::Not) => GateSize::Wide,
            Some("50") => GateSize::Medium,
            Some("70") => GateSize::Wide,
            _ => GateSize::Narrow,
        };
        if let Some(width) = values.get("width") {
            spec.bits = width.parse().map_err(|_| "无效位宽")?;
        }
        if kind == Kind::Constant {
            spec.constant =
                number(&values["value"]).ok_or("无效常量")? & (u32::MAX >> (32 - spec.bits));
            values.insert("value".to_owned(), format!("0x{:x}", spec.constant));
        }
        let child_pins = child
            .map(|symbol| symbol.bind(&mut spec))
            .unwrap_or_default();
        Ok(Part {
            spec,
            child_pins,
            legacy: self.legacy,
            attrs: values,
            editor_ports: vec![],
        })
    }

    pub(crate) fn covers(revision: &Revision, sheet: &Circuit) -> bool {
        Self::known_reader(revision)
            && Self::new(revision)
                .is_ok_and(|lib| sheet.components.iter().all(|c| lib.placed(c).is_ok()))
    }

    pub fn simulation(revision: &Revision, root: &str) -> Result<Design> {
        Self::checked(revision)?.design(root)
    }

    fn checked(revision: &Revision) -> Result<Self> {
        if !Self::known_reader(revision) {
            return Err("这个文件的 Logisim 版本需要原版兼容运行时确认。".into());
        }
        if revision.custom_component_tools() {
            return Err("工程自定义了元件默认值，需要原版兼容运行时。".into());
        }
        for (key, value) in revision.options() {
            if matches!(key.as_str(), "gateUndefined" | "simlimit" | "simrand")
                && !matches!(
                    (key.as_str(), value.as_str()),
                    ("gateUndefined", "ignore") | ("simlimit", "1000") | ("simrand", "0")
                )
            {
                return Err(format!("仿真设置 {key} 需要 Logisim 兼容运行时。"));
            }
        }
        Self::new(revision)
    }

    pub fn sheet(&self, revision: &Revision, name: &str) -> Result<Sheet> {
        let circuit = revision
            .circuit_view(name)
            .map_err(|e| e.to_string())?
            .ok_or("找不到电路")?;
        self.compile(circuit)
    }
    fn compile(&self, circuit: Circuit) -> Result<Sheet> {
        let mut parts = BTreeMap::new();
        for component in &circuit.components {
            let part = if self.electrical {
                self.electrical_part(component)?
            } else {
                self.placed(component)?
            };
            if parts.insert(component.id.clone(), part).is_some() {
                return Err("元件标识重复".into());
            }
        }
        Ok(Sheet {
            circuit,
            parts,
            legacy: self.legacy,
        })
    }
}

pub(crate) struct Sheet {
    legacy: bool,
    pub circuit: Circuit,
    pub parts: BTreeMap<String, Part>,
}

pub(crate) struct Part {
    pub(crate) legacy: bool,
    pub spec: Component,
    pub child_pins: Vec<String>,
    pub attrs: Attrs,
    pub(crate) editor_ports: Vec<crate::evaluation::clocked::EditorPort>,
}

impl Part {
    pub fn ports(&self) -> Vec<Offset> {
        if !self.editor_ports.is_empty() {
            return self.editor_ports.iter().map(|p| p.offset).collect();
        }
        self.spec.ports()
    }
    pub(super) fn has_editor_layout(&self) -> bool {
        // Text is editable even though it has no contacts.
        !self.editor_ports.is_empty() || self.spec.kind == Kind::Text
    }
    pub(super) fn declared_width(&self, index: usize) -> Option<u8> {
        match self.editor_ports.get(index) {
            Some(port) => port.width,
            None => Some(self.width(index)),
        }
    }
    pub fn width(&self, index: usize) -> u8 {
        if let Some(p) = self.editor_ports.get(index) {
            return p.width.unwrap_or(0);
        }
        match self.spec.kind {
            Kind::Subcircuit(_) => self.spec.interface.ports[index].bits,
            _ => self.spec.bits,
        }
    }
    pub fn direction(&self, index: usize) -> &'static str {
        if self.spec.kind == Kind::Splitter {
            return "inout";
        }
        if let Some(p) = self.editor_ports.get(index) {
            return if p.output { "output" } else { "input" };
        }
        match self.spec.kind {
            Kind::Subcircuit(_) => {
                if self.spec.interface.ports[index].output {
                    "output"
                } else {
                    "input"
                }
            }
            Kind::Tunnel => "inout",
            Kind::Pin if self.spec.output => "input",
            _ if index > 0 => "input",
            _ => "output",
        }
    }
    pub fn at(&self, location: Point) -> Result<Vec<[i32; 2]>> {
        self.ports()
            .into_iter()
            .map(|p| {
                Ok([
                    location.x.checked_add(p.x).ok_or("端口坐标越界")?,
                    location.y.checked_add(p.y).ok_or("端口坐标越界")?,
                ])
            })
            .collect()
    }
}
