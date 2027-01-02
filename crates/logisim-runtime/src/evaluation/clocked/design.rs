//! Resolve the geometry of each reachable definition once. Bind appearance
//! ports by pin location, then carry pin IDs through instance expansion.
use super::{Device, parts};
use crate::{
    Result,
    builtin::{Nets, Terminals},
};
use logisim_core::{Circuit, CircuitDefinition, Facing, Kind, Point};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Revision, display::Display};
use xmltree::Element;

// Keep unfamiliar library and subcircuit names intact, even if an
// extension has borrowed the name of a native tool.
pub(super) fn native_name(kind: &str) -> &str {
    match kind {
        "Keyboard" => "键盘",
        "TTY" => "终端",
        "DotMatrix" => "LED 点阵",
        "Button" => "按钮",
        "RGBLed" => "RGB LED",
        "7-Segment Display" => "七段数码管",
        "Hex Digit Display" => "十六进制数码管",
        "Counter" => "计数器",
        "Register" => "寄存器",
        "Shift Register" => "移位寄存器",
        "Random" => "随机数发生器",
        "D Flip-Flop" => "D 触发器",
        "T Flip-Flop" => "T 触发器",
        "J-K Flip-Flop" => "JK 触发器",
        "S-R Flip-Flop" => "SR 触发器",
        "Splitter" => "分线器",
        "Pin" => "引脚",
        "Clock" => "时钟",
        "Pull Resistor" => "上拉 / 下拉电阻",
        "Transistor" => "晶体管",
        "Transmission Gate" => "传输门",
        "Bit Extender" => "位扩展器",
        "Controlled Buffer" => "三态缓冲器",
        "Controlled Inverter" => "受控反相器",
        "Decoder" => "译码器",
        "Multiplexer" => "多路选择器",
        "Demultiplexer" => "多路分配器",
        _ => kind,
    }
}

pub(super) fn location(sheet: &str, kind: &str, label: &str, x: i32, y: i32) -> String {
    let label = label.trim();
    if label.is_empty()
        || label == kind
        || label.chars().count() > 32
        || label.contains(['\r', '\n'])
    {
        format!("「{sheet}」中的 {kind}（{x}, {y}）")
    } else {
        format!("「{sheet}」中的 {kind}「{label}」（{x}, {y}）")
    }
}

/// One failed admission check. The same message is used by the SDK, but
/// only the reader that has the actual document key can attach a location.
#[derive(Debug)]
pub(crate) struct Issue {
    pub message: String,
    pub part: Option<Box<PartIssue>>,
}

#[derive(Debug)]
pub(crate) struct PartIssue {
    pub circuit: String,
    pub id: String,
    pub reason: String,
}

impl Issue {
    pub(super) fn at(circuit: &str, id: &str, description: &str, reason: &str) -> Self {
        Self {
            message: format!("{description}，{reason}"),
            part: Some(Box::new(PartIssue {
                circuit: circuit.into(),
                id: id.into(),
                reason: reason.into(),
            })),
        }
    }
}

impl From<String> for Issue {
    fn from(message: String) -> Self {
        Self {
            message,
            part: None,
        }
    }
}

impl From<&str> for Issue {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

pub(super) struct Sheet {
    pub devices: BTreeMap<String, Device>,
    pub receivers: BTreeMap<String, Display>,
    pub mice: Vec<[String; 4]>,
    pub nets: Nets,
}

// Keep the native components for geometry. Only a complete, validated
// device supplies controllable sources when an occurrence is expanded.
pub(super) fn mice(
    circuit: &vibe_circuit_document::Circuit,
    libraries: &BTreeMap<String, String>,
) -> Vec<[String; 4]> {
    vibe_circuit_document::mouse::devices(&circuit.components, |id| {
        libraries.get(id).is_some_and(|desc| desc == "#Wiring")
    })
    .into_iter()
    .map(|device| device.ports.map(|part| part.id.clone()))
    .collect()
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

struct Binding {
    pin: Point,
    facing: Facing,
    symbol: Point,
}

// The native loader adds omitted ports next to an already placed pin of
// the same facing. It ranks the pins on the inner sheet, then scans the
// symbol for a free position. The first pin also scans forwards from its
// successor. Without a peer placement depends on the full drawing bounds.
fn added_port(placed: &[Binding], pin: Point, facing: Facing) -> Option<Point> {
    let vertical = matches!(facing, Facing::East | Facing::West);
    let order = |p: Point| if vertical { (p.y, p.x) } else { (p.x, p.y) };
    let mut peers: Vec<_> = placed.iter().filter(|p| p.facing == facing).collect();
    peers.sort_by_key(|p| order(p.pin));
    let index = peers.partition_point(|p| order(p.pin) < order(pin));
    let mut at = peers.get(index.saturating_sub(1))?.symbol;
    if at.x < 0 || at.y < 0 {
        return None;
    }
    let step = if vertical {
        Point::new(0, 10)
    } else {
        Point::new(10, 0)
    };
    loop {
        at = at + step;
        if !placed.iter().any(|p| p.symbol == at) {
            return Some(at);
        }
    }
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
    let reader = parts::Reader::of(revision)?;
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
        let Device::Part(c) = parts::read(pin, "#Wiring", None, reader)? else {
            return Err("无法确定子图引脚".into());
        };
        let location = format!("{},{}", c.position.x, c.position.y);
        let spec = (pin.id.clone(), c.bits, c.position, c.facing);
        if positions.insert(location, spec).is_some() || positions.len() > 256 {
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
        let mut placed = Vec::new();
        for p in elements().filter(|c| c.name == "circ-port") {
            let (id, bits, pin, facing) = positions
                .remove(p.attributes.get("pin").ok_or("缺少端口绑定")?)
                .ok_or("找不到匹配引脚")?;
            let symbol = center(p)?;
            placed.push(Binding {
                pin,
                facing,
                symbol,
            });
            pins.push((id, symbol - origin, bits));
        }
        let mut pending: Vec<_> = positions.into_values().collect();
        pending.sort_by_key(|(_, _, pin, _)| (pin.y, pin.x));
        for (id, bits, pin, facing) in pending {
            let symbol = added_port(&placed, pin, facing)
                .filter(|_| child.display_carrier != Some(true))
                .ok_or_else(|| {
                    format!(
                        "无法确定子图「{name}」引脚（{}, {}）在外观上的位置",
                        pin.x, pin.y
                    )
                })?;
            placed.push(Binding {
                pin,
                facing,
                symbol,
            });
            pins.push((id, symbol - origin, bits));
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
pub(crate) fn covered_spans(wires: &mut Vec<vibe_circuit_document::Wire>) {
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
) -> std::result::Result<BTreeMap<String, Sheet>, Issue> {
    let reader = parts::Reader::of(revision)?;
    for (key, value) in revision.options() {
        let setting = match (key.as_str(), value.as_str()) {
            ("gateUndefined", "ignore") | ("simrand", "0") | ("simlimit", "1000") => continue,
            ("gateUndefined", _) => "逻辑门悬空输入",
            ("simrand", _) => "随机传播延迟",
            ("simlimit", _) => "传播步数上限",
            _ => continue,
        };
        return Err(format!("这张图的{setting}设置暂不支持高速引擎").into());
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
        let describe = |p: &vibe_circuit_document::Component, why: &str| {
            let library = p.library.as_ref().and_then(|id| libraries.get(id));
            let kind = match library.map(String::as_str) {
                Some("#I/O" | "#Memory" | "#Wiring" | "#Gates" | "#Plexers") => {
                    native_name(&p.name)
                }
                _ => p.name.as_str(),
            };
            let label = p.attributes.get("label").map(String::as_str).unwrap_or("");
            let at = location(&name, kind, label, p.location.x, p.location.y);
            Issue::at(&name, &p.id, &at, why)
        };
        for p in &circuit.components {
            let device = match &p.library {
                Some(id) => libraries
                    .get(id)
                    .ok_or_else(|| "找不到元件库".to_owned())
                    .and_then(|library| parts::read(p, library, bank, reader)),
                None if p.attributes.get("facing").is_some_and(|v| v != "east") => {
                    Err("暂不支持旋转的子电路".into())
                }
                None => {
                    todo.insert(p.name.clone());
                    instance(revision, &p.name, &libraries)
                }
            }
            .map_err(|e| describe(p, &e))?;
            if let Some(display) = Display::of(p)
                && let Device::Instance { pins, .. } = &device
            {
                if pins.len() != display.widths.len()
                    || pins.iter().enumerate().any(|(i, (_, off, width))| {
                        *off != Point::new(0, i as i32 * 20) || *width != display.widths[i]
                    })
                {
                    return Err(describe(p, "自定义面板端口与电路不匹配"));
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
                let p = circuit
                    .components
                    .iter()
                    .find(|p| &p.id == id)
                    .ok_or("找不到端口所属元件")?;
                return Err(describe(p, "端口位宽冲突或不确定"));
            }
        }
        sheets.insert(
            name,
            Sheet {
                devices,
                nets,
                receivers,
                mice: mice(&circuit, &libraries),
            },
        );
    }
    Ok(sheets)
}

pub(super) fn contacts(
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

/// Reuse exactly the selected reader's port geometry. Keep physical bundles
/// separate even when two tunnels or a splitter tie them electrically.
/// Reject overlaps here, including spans the evaluator can simplify.
pub(crate) fn physical_wires(source: &Revision, name: &str, bank: Option<&str>) -> Result<Nets> {
    let circuit = source
        .circuit_view(name)
        .map_err(|e| e.to_string())?
        .ok_or("找不到电路")?;
    let sheets = load(source, name, bank).map_err(|e| e.message)?;
    contacts(&circuit, &sheets[name].devices, false)
}
