//! Resolve the geometry of each reachable definition once. Bind appearance
//! ports by pin location, then carry pin IDs through instance expansion.
use super::{Device, parts};
use crate::{
    Result,
    builtin::{Nets, Terminals},
};
use logisim_core::{Circuit, CircuitDefinition, Kind, Point};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Revision, display::Display};
use xmltree::Element;

pub(super) struct Sheet {
    pub devices: BTreeMap<String, Device>,
    pub receivers: BTreeMap<String, Display>,
    pub nets: Nets,
}

pub(super) fn center(e: &Element) -> Result<Point> {
    let int = |k: &str| {
        e.attributes
            .get(k)
            .and_then(|v| v.parse::<i32>().ok())
            .filter(|v| v.unsigned_abs() <= 1_000_000)
            .ok_or("子电路外观坐标无效")
    };
    Ok(Point::new(
        int("x")? + int("width")? / 2,
        int("y")? + int("height")? / 2,
    ))
}

pub(super) fn instance(
    revision: &Revision,
    name: &str,
    wiring: &BTreeMap<String, String>,
) -> Result<Device> {
    let child = revision
        .circuit_view(name)
        .map_err(|e| e.to_string())?
        .ok_or("找不到子电路")?;
    let mut circuit = Circuit::default();
    let mut ids = BTreeMap::new();
    let mut positions = BTreeMap::new();
    for pin in &child.components {
        if pin.name != "Pin"
            || pin
                .library
                .as_ref()
                .and_then(|k| wiring.get(k))
                .map(String::as_str)
                != Some("#Wiring")
        {
            continue;
        }
        let Device::Part(mut c) = parts::read(pin, "#Wiring", None)? else {
            return Err("无法确定子图引脚".into());
        };
        c.position = Point::new(pin.location.x, pin.location.y);
        let location = format!("{},{}", c.position.x, c.position.y);
        let bits = c.bits;
        if positions.insert(location, (pin.id.clone(), bits)).is_some() || positions.len() > 256 {
            return Err("子电路引脚重复或过多".into());
        }
        ids.insert(circuit.add_component(*c), pin.id.clone());
    }
    let mut pins = vec![];
    if let Some(source) = revision
        .circuit_appearance(name)
        .map_err(|e| e.to_string())?
    {
        let appearance = Element::parse(source.as_bytes()).map_err(|_| "无法读取子电路外观")?;
        let elements = || appearance.children.iter().filter_map(|c| c.as_element());
        let mut anchors = elements().filter(|c| c.name == "circ-anchor");
        let anchor = anchors.next().ok_or("缺少子电路锚点")?;
        if anchors.next().is_some() || anchor.attributes.get("facing").is_some_and(|v| v != "east")
        {
            return Err("暂不支持此子电路锚点".into());
        }
        let origin = center(anchor)?;
        for p in elements().filter(|c| c.name == "circ-port") {
            let (id, bits) = positions
                .remove(p.attributes.get("pin").ok_or("缺少端口绑定")?)
                .ok_or("找不到匹配引脚")?;
            pins.push((id, center(p)? - origin, bits));
        }
        if !positions.is_empty() {
            return Err("子电路端口缺失".into());
        }
    } else {
        let def = CircuitDefinition {
            id: 1,
            name: name.into(),
            circuit,
        };
        for pin in def.default_interface().ports {
            pins.push((ids[&pin.pin].clone(), pin.offset, pin.bits));
        }
    }
    pins.sort_by_key(|p| p.1);
    if pins.windows(2).any(|p| p[0].1 == p[1].1) {
        return Err("子电路端口重叠".into());
    }
    Ok(Device::Instance {
        name: name.into(),
        pins,
    })
}

// A redundant subsegment can occur on a bus with a branch. Discard
// only fully covered spans in the private connectivity view. A real T
// retains its other endpoint, while crossings without a contact stay open.
// Partial overlaps remain unsupported by the shared resolver.
fn covered_spans(wires: &mut Vec<vibe_circuit_document::Wire>) {
    let mut ends = BTreeMap::new();
    let mut spans = Vec::new();
    for (i, w) in wires.iter().enumerate() {
        let (a, b) = (w.from, w.to);
        if a.x == b.x && a.y != b.y {
            spans.push((true, a.x, a.y.min(b.y), a.y.max(b.y), i));
        } else if a.y == b.y && a.x != b.x {
            spans.push((false, a.y, a.x.min(b.x), a.x.max(b.x), i));
        }
    }
    spans.sort_unstable_by_key(|&(axis, line, start, end, _)| {
        (axis, line, start, std::cmp::Reverse(end))
    });
    let mut keep = vec![true; wires.len()];
    for (axis, line, _, end, i) in spans {
        let last = ends.entry((axis, line)).or_insert(i32::MIN);
        if *last >= end {
            keep[i] = false;
        } else {
            *last = end;
        }
    }
    let mut iter = keep.into_iter();
    wires.retain(|_| iter.next().unwrap());
}

pub(super) fn load(
    revision: &Revision,
    root: &str,
    bank: Option<&str>,
) -> Result<BTreeMap<String, Sheet>> {
    if !revision
        .source_version()
        .is_some_and(|v| v.starts_with("2.15."))
    {
        return Err("仅支持 2.15 电路".into());
    }
    for (key, value) in revision.options() {
        if matches!(key.as_str(), "gateUndefined" | "simrand" | "simlimit")
            && !matches!(
                (key.as_str(), value.as_str()),
                ("gateUndefined", "ignore") | ("simrand", "0") | ("simlimit", "1000")
            )
        {
            return Err(format!("未支持的仿真设置 {key}"));
        }
    }
    let mut libraries = BTreeMap::new();
    for (id, desc) in revision.libraries() {
        if id.is_empty() || libraries.insert(id, desc).is_some() {
            return Err("元件库编号无效".into());
        }
    }
    let mut defined = BTreeSet::new();
    for h in revision.circuit_headers() {
        if !defined.insert(h.name) {
            return Err("子电路名称重复".into());
        }
    }
    let mut todo = BTreeSet::from([root.to_owned()]);
    let mut sheets = BTreeMap::new();
    let mut total = 0;
    while let Some(name) = todo.pop_first() {
        if sheets.contains_key(&name) {
            continue;
        }
        let mut circuit = revision
            .circuit_view(&name)
            .map_err(|e| e.to_string())?
            .ok_or("找不到电路")?;
        total += circuit.components.len() + circuit.wires.len();
        if total > 32768 {
            return Err("电路过大".into());
        }
        let mut devices = BTreeMap::new();
        let mut receivers = BTreeMap::new();
        for p in &circuit.components {
            let device = match &p.library {
                Some(id) => parts::read(p, libraries.get(id).ok_or("找不到元件库")?, bank),
                None => {
                    if p.attributes.get("facing").is_some_and(|v| v != "east") {
                        return Err("暂不支持旋转的子电路".into());
                    }
                    todo.insert(p.name.clone());
                    instance(revision, &p.name, &libraries)
                }
            }
            .map_err(|e| format!("{name} / {} ({}): {e}", p.id, p.name))?;
            if let Some(display) = Display::of(p)
                && let Device::Instance { pins, .. } = &device
            {
                if pins.len() != display.widths.len()
                    || pins.iter().enumerate().any(|(i, (_, off, width))| {
                        *off != Point::new(0, i as i32 * 20) || *width != display.widths[i]
                    })
                {
                    return Err("显示器端口与电路不匹配".into());
                }
                receivers.insert(p.id.clone(), display);
            }
            devices.insert(p.id.clone(), device);
        }
        covered_spans(&mut circuit.wires);
        let nets = contacts(&circuit, &devices, true)?;
        for (id, ports) in &nets.ports {
            if ports
                .iter()
                .any(|net| nets.widths.get(net).copied().unwrap_or(0) == 0)
            {
                return Err(format!("{name} / {id} 端口位宽冲突或不确定"));
            }
        }
        sheets.insert(
            name,
            Sheet {
                devices,
                nets,
                receivers,
            },
        );
    }
    Ok(sheets)
}

fn contacts(
    circuit: &vibe_circuit_document::Circuit,
    devices: &BTreeMap<String, Device>,
    join_tunnels: bool,
) -> Result<Nets> {
    Nets::resolve(circuit, |part| {
        let device = &devices[&part.id];
        let tunnel = match device {
            Device::Part(c) if join_tunnels && c.kind == Kind::Tunnel => Some(c.label.as_str()),
            _ => None,
        };
        let ports = device
            .terminals()
            .into_iter()
            .map(|(offset, bits)| {
                let x = part
                    .location
                    .x
                    .checked_add(offset.x)
                    .ok_or("端口坐标越界")?;
                let y = part
                    .location
                    .y
                    .checked_add(offset.y)
                    .ok_or("端口坐标越界")?;
                Ok(([x, y], bits))
            })
            .collect::<Result<_>>()?;
        Ok(Terminals { tunnel, ports })
    })
}

/// Reuse exactly the supported 2.15 port geometry. Keep physical bundles
/// separate even when two tunnels or a splitter tie them electrically.
/// Reject overlaps here, including spans the evaluator can simplify.
pub(crate) fn physical_wires(source: &Revision, name: &str, bank: Option<&str>) -> Result<Nets> {
    let circuit = source
        .circuit_view(name)
        .map_err(|e| e.to_string())?
        .ok_or("找不到电路")?;
    let sheets = load(source, name, bank)?;
    contacts(&circuit, &sheets[name].devices, false)
}
