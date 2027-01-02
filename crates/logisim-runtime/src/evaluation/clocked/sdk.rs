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

/// Immutable contact data in the order exposed by the original editor.
/// The solver uses a different ordering, including a separate RAM load pin.
pub(crate) struct EditorPort {
    pub offset: Point,
    pub width: Option<u8>,
    pub output: bool,
}

pub(crate) fn editor_layout(
    source: &Revision,
    part: &Placed,
    library: &str,
) -> Result<(Component, Vec<EditorPort>)> {
    let device = super::parts::read_layout(part, library, None, super::parts::Reader::of(source)?)?;
    let ordered: Vec<_> = super::static_checks::ordered_ports(&device).collect();
    let Device::Part(component) = device else {
        return Err("无法确定元件端口".into());
    };
    let mut ports: Vec<_> = ordered
        .into_iter()
        .map(|(i, (offset, bits))| {
            EditorPort {
                offset,
                // Probes do not impose a width. Unassigned splitter branches
                // have no data bits and appear with an unknown width in ITA.
                width: bits.filter(|n| *n != 0),
                output: component.drives_port(i),
            }
        })
        .collect();
    // Row/column selection needs no address for a one-cell axis. With
    // a single row and column, the remaining terminal is Columns.
    if component.kind == Kind::DotMatrix
        && component.io.matrix_input == logisim_core::MatrixInput::Select
        && (component.io.matrix_rows == 1 || component.io.matrix_columns == 1)
    {
        ports.truncate(1);
        ports[0].width = Some(component.io.matrix_rows.max(component.io.matrix_columns));
    }
    Ok((*component, ports))
}

// Gates with individually inverted inputs or more than eight inputs are
// readable by the solver even when they cannot be placed by the editor.
pub(crate) fn gate_ports(source: &Revision, part: &Placed) -> Result<Vec<EditorPort>> {
    let device =
        super::parts::read_layout(part, "#Gates", None, super::parts::Reader::of(source)?)?;
    if !matches!(&device, Device::WideGate { .. })
        && !matches!(&device,Device::Part(c) if matches!(c.kind,Kind::Gate(_)))
    {
        return Err("Expected a logic gate.".into());
    }
    Ok(device
        .terminals()
        .into_iter()
        .enumerate()
        .map(|(i, (offset, width))| EditorPort {
            offset,
            width,
            output: i == 0,
        })
        .collect())
}

/// Keep a custom chip's artwork and the solver's resolved port positions
/// together. A port omitted in the drawing may still be placed by Logisim.
pub(crate) struct Appearance {
    pub draw: Element,
    pub anchor: Point,
    pub pins: Vec<(String, Point, u8)>,
}

pub(crate) fn appearance(
    source: &Revision,
    name: &str,
    wiring: &BTreeMap<String, String>,
) -> Result<Appearance> {
    let Device::Instance { pins, .. } = design::instance(source, name, wiring)? else {
        return Err("缺少自定义面板端口".into());
    };
    let appearance = source
        .circuit_appearance(name)
        .map_err(|e| e.to_string())?
        .ok_or("缺少自定义面板外观")?;
    let draw = Element::parse(appearance.as_bytes()).map_err(|e| e.to_string())?;
    let anchor = design::center(draw.get_child("circ-anchor").ok_or("缺少锚点")?)?;
    Ok(Appearance { draw, anchor, pins })
}

/// The document reader certifies the entire generated carrier, including
/// its appearance. Resolve its actual pin bindings and rectangle.
pub(crate) fn receiver(
    source: &Revision,
    part: &Placed,
    wiring: &BTreeMap<String, String>,
) -> Result<(Component, Vec<String>)> {
    let display = Display::of(part).ok_or("自定义面板端口定义无效")?;
    let name = &part.name;
    let child = source
        .circuit_view(name)
        .map_err(|e| e.to_string())?
        .ok_or("找不到自定义面板的接收电路")?;
    if child.display_carrier != Some(true) {
        return Err("自定义面板的接收电路已修改，需要原版 Logisim 引擎。".into());
    }
    let Appearance { draw, anchor, pins } = appearance(source, name, wiring)?;
    let rect = draw.get_child("rect").ok_or("缺少自定义面板边界")?;
    let at = |attr: &str| {
        rect.attributes
            .get(attr)
            .and_then(|v| v.parse::<i32>().ok())
            .ok_or("无效自定义面板边界")
    };
    let id = source
        .circuit_headers()
        .iter()
        .position(|sheet| &sheet.name == name)
        .ok_or("找不到自定义面板")?;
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
            .ok_or("自定义面板引脚已变化")?;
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
        return Err("自定义面板位宽不匹配".into());
    }
    Ok((spec, ids))
}

fn convert(
    sheet: Sheet,
    nets: Nets,
    libraries: &BTreeMap<String, String>,
) -> Result<design::Sheet> {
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
        mice: design::mice(&sheet.circuit, libraries),
    })
}

impl Clocked {
    pub fn compile_sdk(source: &Revision, root: &str) -> Result<Self> {
        Self::compile_checked(source, root)
    }

    // Both entry points bind the reachable definitions of the same immutable
    // revision. A successful load must still pass the timing and storage checks.
    // Never try a different reader to get around a failed timing check.
    pub(crate) fn for_run(
        source: &Revision,
        root: &str,
        bank: Option<&str>,
        pins: &BTreeMap<String, String>,
    ) -> std::result::Result<Self, design::Issue> {
        let sheets = match design::load(source, root, bank) {
            Ok(sheets) => sheets,
            Err(primary) => Self::builtin_sheets(source, root).map_err(|_| primary)?,
        };
        Self::from_sheets(&sheets, root, pins, true)
    }

    fn builtin_sheets(source: &Revision, root: &str) -> Result<BTreeMap<String, design::Sheet>> {
        let design = Library::electrical_design(source, root)?;
        let libraries = source.libraries().into_iter().collect();
        let mut sheets = BTreeMap::new();
        for (name, (sheet, nets)) in design
            .children
            .into_iter()
            .chain([(root.to_owned(), design.root)])
        {
            sheets.insert(name, convert(sheet, nets, &libraries)?);
        }
        Ok(sheets)
    }
}
