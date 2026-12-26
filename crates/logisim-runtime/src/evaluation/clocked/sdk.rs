//! Run only the subset the editor can bind in this exact file version.
//! Reuse the resolved ports and nets, including classic gate defaults.
use super::{Clocked, Device, design};
use crate::{
    Result,
    builtin::{Library, Nets, Sheet},
};
use logisim_core::{Component, InterfacePort, Kind, Point};
use std::collections::BTreeMap;
use vibe_circuit_document::{Component as Placed, Revision, display::Display};
use xmltree::Element;

/// The document reader certifies the entire generated carrier, including
/// its appearance. Resolve its actual pin bindings and rectangle.
pub(crate) fn receiver(
    source: &Revision,
    part: &Placed,
    wiring: &BTreeMap<String, String>,
) -> Result<(Component, Vec<String>)> {
    let display = Display::of(part).ok_or("显示器端口定义无效")?;
    let name = &part.name;
    let child = source
        .circuit_view(name)
        .map_err(|e| e.to_string())?
        .ok_or("找不到显示器载体")?;
    if child.display_carrier != Some(true) {
        return Err("自定义显示器载体需要 Logisim 兼容运行时。".into());
    }
    let Device::Instance { pins, .. } = design::instance(source, name, wiring)? else {
        return Err("缺少显示器端口".into());
    };
    let appearance = source
        .circuit_appearance(name)
        .map_err(|e| e.to_string())?
        .ok_or("缺少显示器外观")?;
    let draw = Element::parse(appearance.as_bytes()).map_err(|e| e.to_string())?;
    let anchor = design::center(draw.get_child("circ-anchor").ok_or("缺少锚点")?)?;
    let rect = draw.get_child("rect").ok_or("缺少显示器边界")?;
    let at = |attr: &str| {
        rect.attributes
            .get(attr)
            .and_then(|v| v.parse::<i32>().ok())
            .ok_or("无效显示器边界")
    };
    let id = source
        .circuit_headers()
        .iter()
        .position(|sheet| &sheet.name == name)
        .ok_or("找不到显示器")?;
    let mut spec = Component::new(Kind::Subcircuit(id as u64 + 1), Point::ZERO);
    let face = &mut spec.interface;
    face.name = name.clone();
    face.min = Point::new(at("x")?, at("y")?) - anchor;
    face.max = face.min + Point::new(at("width")?, at("height")?);
    let mut ids = vec![];
    for (i, (id, offset, bits)) in pins.into_iter().enumerate() {
        let pin = child
            .components
            .iter()
            .find(|c| c.id == id)
            .ok_or("显示器引脚已变化")?;
        ids.push(id);
        face.ports.push(InterfacePort {
            pin: i as u64 + 1,
            offset,
            bits,
            output: false,
            label: pin.attributes["label"].clone(),
        });
    }
    if !face.ports.iter().map(|p| p.bits).eq(display.widths) {
        return Err("显示器位宽不匹配".into());
    }
    Ok((spec, ids))
}

fn convert(sheet: Sheet, nets: Nets) -> Result<design::Sheet> {
    let mut devices = BTreeMap::new();
    let mut receivers = BTreeMap::new();
    for part in &sheet.circuit.components {
        if let Some(display) = Display::of(part) {
            receivers.insert(part.id.clone(), display);
        }
    }
    for (key, part) in sheet.parts {
        let mut c = part.spec;
        let device = if matches!(c.kind, Kind::Subcircuit(_)) {
            if part.child_pins.len() != c.interface.ports.len() {
                return Err("子电路端口未绑定".into());
            }
            let pins = part
                .child_pins
                .into_iter()
                .zip(c.ports())
                .zip(c.interface.ports)
                .map(|((id, at), port)| (id, at, port.bits))
                .collect();
            Device::Instance {
                name: c.interface.name,
                pins,
            }
        } else {
            // The editor keeps these accepted attributes separately from
            // the geometric specification. Preserve the effective defaults.
            if c.kind == Kind::Pin {
                c.pin.three_state = part.attrs["tristate"] == "true";
            }
            if let Some(value) = part.attrs.get("xor") {
                c.gate_options.xor_odd = value == "odd";
            }
            if c.kind == Kind::Clock {
                c.sequential.high_ticks = part.attrs["highDuration"]
                    .parse()
                    .map_err(|_| "时钟高电平时间无效")?;
                c.sequential.low_ticks = part.attrs["lowDuration"]
                    .parse()
                    .map_err(|_| "时钟低电平时间无效")?;
            }
            Device::Part(Box::new(c))
        };
        devices.insert(key, device);
    }
    Ok(design::Sheet {
        devices,
        nets,
        receivers,
    })
}

impl Clocked {
    /// Files outside the 2.15 family lack the specialized clocked reader.
    pub fn needs_builtin_reader(source: &Revision) -> bool {
        !source
            .source_version()
            .is_some_and(|v| v.starts_with("2.15."))
    }

    pub fn compile_sdk(source: &Revision, root: &str) -> Result<Self> {
        if Self::needs_builtin_reader(source) {
            return Self::from_builtin(source, root);
        }
        // The specialized reader can run larger 2.15 designs, but rejects
        // some ordinary gates without explicit dimensions. Try the same
        // validated built-in projection as the editor. Both paths enforce
        // admission after expanding the complete reachable circuit.
        Self::compile_checked(source, root)
            .or_else(|primary| Self::from_builtin(source, root).map_err(|_| primary))
    }

    fn from_builtin(source: &Revision, root: &str) -> Result<Self> {
        let design = Library::electrical_design(source, root)?;
        let mut sheets = BTreeMap::new();
        for (name, (sheet, nets)) in design
            .children
            .into_iter()
            .chain([(root.to_owned(), design.root)])
        {
            sheets.insert(name, convert(sheet, nets)?);
        }
        Self::from_sheets(&sheets, root, &BTreeMap::new(), true)
    }
}
