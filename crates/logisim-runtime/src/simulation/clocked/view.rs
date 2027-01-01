//! A canvas follows one instance of the running circuit. Keep the binary
//! readings here: idle frames need neither signal strings nor drawing ops.
mod bank;
mod display;
mod instruments;
mod memory;
pub(super) use memory::Windows;

use crate::{
    builtin::Part,
    evaluation::clocked::Clocked,
    simulation::{
        model::{Control, LiveComponent},
        paint::{Drawing, RawPaint},
    },
};
use logisim_core::{Bit, Component as Spec, Facing, Kind, Point, Value};
use serde_json::value::to_raw_value;
use std::sync::Arc;
use vibe_circuit_document::{Circuit, Component};

#[derive(Default)]
pub(super) struct View {
    path: Vec<String>,
    parts: Vec<Reading>,
    wires: Vec<u32>,
    dots: Vec<u32>,
}

#[derive(Default)]
struct Reading {
    input: Option<Value>,
    ports: Vec<Option<Value>>,
    display: Option<Vec<Option<Value>>>,
    vram_revision: Option<u64>,
    storage: Storage,
}

#[derive(Default)]
enum Storage {
    #[default]
    None,
    Bank(Vec<Option<Value>>),
    Memory(Box<memory::Page>),
}

impl View {
    pub(super) fn snapshot(
        &mut self,
        sim: &Clocked,
        path: &[String],
        sheet: &Circuit,
        full: bool,
        windows: &mut Windows,
    ) -> (Vec<(String, LiveComponent)>, RawPaint) {
        let full = full || self.path != path || self.parts.len() != sheet.components.len();
        if full {
            self.path = path.to_vec();
            self.parts
                .resize_with(sheet.components.len(), Reading::default);
        }
        let mut changes = vec![];
        let mut paint = RawPaint::default();
        let (wires, dots) = sim.geometry(path);
        update_colors(sim, wires, &mut self.wires, &mut paint.wires, full);
        update_colors(sim, dots, &mut self.dots, &mut paint.dots, full);
        for (reading, part) in self.parts.iter_mut().zip(&sheet.components) {
            // User-defined subcircuits may have the same name as a tool.
            let name = if part.library.is_some() {
                part.name.as_str()
            } else {
                ""
            };
            let control = match name {
                "Pin" if attr(part, "output") != Some("true") => Some(if path.is_empty() {
                    Control::Input
                } else {
                    Control::ParentInput
                }),
                "Button" => Some(Control::Pulse),
                "Clock" => Some(Control::Clock),
                _ => None,
            };
            let input = if control == Some(Control::Input) {
                sim.input_value(&part.id)
            } else {
                None
            };
            let mut changed = full || reading.input != input;
            reading.input = input;
            if full {
                reading.ports.resize(sim.port_count(path, &part.id), None);
                reading.storage = match name {
                    "RegisterFile" => Storage::Bank(vec![None; 32]),
                    "ROM" | "RAM" => Storage::Memory(Box::new(memory::Page::new(part))),
                    _ => Storage::None,
                };
            }
            let mut repaint = changed;
            // A trigger may have changed twice within one batch, leaving
            // every raw wire unchanged but a new image on the display.
            let (display, revision) = if part.library.is_none()
                && vibe_circuit_document::display::definition(&part.attributes).is_some()
            {
                (
                    sim.received(path, &part.id),
                    sim.vram_revision(path, &part.id),
                )
            } else {
                (None, None)
            };
            if reading.vram_revision != revision {
                reading.vram_revision = revision;
                changed = true;
            }
            if reading.display.as_deref() != display {
                reading.display = display.map(<[_]>::to_vec);
                changed = true;
            }
            for (i, last) in reading.ports.iter_mut().enumerate() {
                let value = sim.port(path, &part.id, i);
                if *last != value {
                    changed = true;
                    repaint |= match name {
                        "Tunnel" | "Constant" => terminal_color(*last) != terminal_color(value),
                        "Register" | "Counter" => {
                            i == 0 || (i != 2 && terminal_color(*last) != terminal_color(value))
                        }
                        "ROM" | "RAM" => i != 5 && terminal_color(*last) != terminal_color(value),
                        _ => true,
                    };
                    *last = value;
                }
            }
            // A write can change visible words without changing any terminal.
            match &mut reading.storage {
                Storage::Bank(words) => {
                    for (index, last) in words.iter_mut().enumerate() {
                        let word = sim.register(path, &part.id, index);
                        repaint |= *last != word;
                        *last = word;
                    }
                }
                Storage::Memory(page) => {
                    repaint |= page.observe(sim, path, part, windows);
                }
                _ => {}
            }
            if !changed && !repaint {
                continue;
            }
            let ports: Vec<_> = reading.ports.iter().copied().map(bits).collect();
            let width = attr(part, "width")
                .and_then(|s| s.parse::<u8>().ok())
                .unwrap_or(1)
                .clamp(1, 32);
            let input = match control {
                Some(Control::Input) => input.map(|v| bits(Some(v))),
                Some(Control::ParentInput) => ports.first().cloned(),
                _ => None,
            };
            let live = LiveComponent {
                control,
                input,
                ports,
                display: display
                    .map(|values| values.iter().map(|v| v.map(|v| bits(Some(v)))).collect()),
                // Each delta replaces the component, including on port-only changes.
                vram: revision.and_then(|_| sim.vram(path, &part.id)),
                // The two-input coordinate display uses the compatibility backend.
            };
            // Unchanged static bodies (including custom symbols) stay with
            // the editor. A tunnel's only dynamic mark is its net color.
            let ops = match name {
                _ if !repaint => vec![],
                "Pin" if !live.ports.is_empty() => {
                    symbol(part, Kind::Pin, width)
                        .drawing(&live.ports, live.input.as_deref())
                        .0
                }
                "Clock" => symbol(part, Kind::Clock, 1).drawing(&live.ports, None).0,
                "Tunnel" => {
                    symbol(part, Kind::Tunnel, width)
                        .drawing(&live.ports, None)
                        .0
                }
                "D Flip-Flop" | "T Flip-Flop" | "J-K Flip-Flop" | "S-R Flip-Flop" => sim
                    .flip_flop_ports(path, &part.id)
                    .map(|offsets| instruments::flip_flop(part, offsets, &live.ports))
                    .unwrap_or_default(),
                "Register" | "Counter" | "Probe" | "Constant" => {
                    instruments::draw(part, &live.ports)
                }
                _ => match &reading.storage {
                    Storage::Bank(words) => bank::draw(words, &live.ports),
                    Storage::Memory(page) => page.draw(part, &live.ports),
                    Storage::None => display::draw(part, name, &live.ports),
                },
            };
            if !ops.is_empty() {
                let ops = ops
                    .iter()
                    .map(|op| to_raw_value(op).expect("valid JSON drawing"))
                    .collect();
                paint
                    .components
                    .push(Drawing(vec![part.id.clone()], Arc::new(ops)));
            }
            if changed {
                changes.push((part.id.clone(), live));
            }
        }
        (changes, paint)
    }
}

fn attr<'a>(part: &'a Component, key: &str) -> Option<&'a str> {
    part.attributes.get(key).map(String::as_str)
}

fn bits(value: Option<Value>) -> String {
    let Some(value) = value.filter(|v| v.width() > 0) else {
        return "-".into();
    };
    (0..value.width())
        .rev()
        .map(|i| match value.bit(i) {
            Bit::Zero => '0',
            Bit::One => '1',
            Bit::Unknown => 'x',
            Bit::Error => 'E',
        })
        .collect()
}

fn terminal_color(value: Option<Value>) -> u32 {
    match value {
        Some(v) if v.contains(Bit::Error) => 0xc00000ff,
        Some(v) if v.width() > 1 => 0x000000ff,
        Some(v) if v.width() == 1 => match v.bit(0) {
            Bit::Zero => 0x006e00ff,
            Bit::One => 0x00d200ff,
            _ => 0x2828ffff,
        },
        _ => 0x808080ff,
    }
}

fn update_colors<const N: usize>(
    sim: &Clocked,
    geometry: &[([i32; N], usize)],
    previous: &mut Vec<u32>,
    changes: &mut Vec<([i32; N], u32)>,
    full: bool,
) {
    previous.resize(geometry.len(), 0);
    for (&(points, bus), last) in geometry.iter().zip(previous) {
        let color = terminal_color(sim.bus_value(bus));
        if full || *last != color {
            changes.push((points, color));
            *last = color;
        }
    }
}

fn symbol(part: &Component, kind: Kind, width: u8) -> Part {
    let mut spec = Spec::new(kind, Point::ZERO);
    spec.bits = width;
    spec.output = attr(part, "output") == Some("true");
    spec.label = attr(part, "label").unwrap_or_default().to_owned();
    spec.facing = Facing::ALL
        .into_iter()
        .find(|f| {
            f.name()
                .eq_ignore_ascii_case(attr(part, "facing").unwrap_or("east"))
        })
        .unwrap_or(Facing::East);
    Part {
        spec,
        child_pins: vec![],
        editor_ports: vec![],
        legacy: true,
        attrs: part.attributes.clone(),
    }
}

/// Poke coordinates are absolute; the pin renderer uses a local digit grid.
pub(super) fn poke_bit(part: &Component, width: u8, x: i32, y: i32) -> Option<u8> {
    let pin = symbol(part, Kind::Pin, width);
    let x = x.checked_sub(part.location.x)?;
    let y = y.checked_sub(part.location.y)?;
    let bounds @ [left, top, w, h] = pin.bounds();
    if x <= left || x >= left + w || y <= top || y >= top + h {
        return None;
    }
    pin.pin_bit(bounds, x, y)?.try_into().ok()
}

/// The native circuit accepts clock pokes within a two-unit margin.
/// Bounds include their upper-left corner and exclude the lower-right one.
pub(super) fn clock_hit(part: &Component, x: i32, y: i32) -> bool {
    let [left, top, w, h] = symbol(part, Kind::Clock, 1).bounds();
    let x = x.saturating_sub(part.location.x);
    let y = y.saturating_sub(part.location.y);
    (left - 2..left + w + 2).contains(&x) && (top - 2..top + h + 2).contains(&y)
}

#[cfg(test)]
mod tests;
