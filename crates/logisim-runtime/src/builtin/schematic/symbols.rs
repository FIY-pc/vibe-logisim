//! Draw the SDK's native layout, including standard parts which only have
//! an electrical (no Java artwork) description in the standalone editor.
use super::{
    Kind, Part, Result, ops,
    scene::{BLACK, GRAY, LIGHT, Scene, WHITE},
    signal,
};
use logisim_core::{Arithmetic, Gate, Plexer, Point};
use vibe_circuit_document::Component;

fn legend(kind: Kind, name: &str) -> &str {
    match kind {
        Kind::BitExtender => "EXT",
        Kind::Register => "REG",
        Kind::Counter => "CTR",
        Kind::Probe => "?",
        Kind::Button => "B",
        Kind::Plexer(k) => match k {
            Plexer::Multiplexer => "MUX",
            Plexer::Demultiplexer => "DMX",
            Plexer::Decoder => "DEC",
            Plexer::PriorityEncoder => "ENC",
            Plexer::BitSelector => "SEL",
            Plexer::DisplayDecoder => "BCD",
        },
        Kind::Arithmetic(k) => match k {
            Arithmetic::Adder => "+",
            Arithmetic::Subtractor => "−",
            Arithmetic::Multiplier => "×",
            Arithmetic::Divider => "÷",
            Arithmetic::Negator => "−x",
            Arithmetic::Comparator => "<=>",
            Arithmetic::Shifter => "Shift",
            Arithmetic::BitAdder => "Σ",
            Arithmetic::BitFinder => "Find",
        },
        Kind::Parity(_) => {
            if name.starts_with("Odd") {
                "Odd"
            } else {
                "Even"
            }
        }
        Kind::FlipFlop(_) => name.split(' ').next().unwrap_or(name),
        Kind::HexDisplay => "Hex",
        Kind::SevenSegment => "7 seg",
        Kind::DotMatrix => "Matrix",
        _ => name,
    }
}

fn bit_caption(indices: &[u8]) -> String {
    match indices {
        [] => "–".into(),
        [n] => n.to_string(),
        [lo, .., hi] if indices.windows(2).all(|v| v[1] == v[0] + 1) => format!("{hi}:{lo}"),
        _ => indices
            .iter()
            .rev()
            .map(u8::to_string)
            .collect::<Vec<_>>()
            .join(","),
    }
}

impl Scene {
    fn bubble(&mut self, x: i32, y: i32) -> Result<()> {
        self.dot(x, y, 5., BLACK)?;
        self.dot(x, y, 3.25, WHITE)
    }

    pub(super) fn button(&mut self, raw: &str, levels: &[String]) -> Result<()> {
        // electrical_part has validated every attribute of this keycap.
        #[derive(serde::Deserialize)]
        struct Button {
            width: i32,
            height: i32,
            color: String,
            radius: f32,
            label: String,
            key: Option<String>,
            icon: Option<String>,
        }
        let b: Button = serde_json::from_str(raw).map_err(|_| "Invalid button.")?;
        let diameter = (b.radius * b.width.min(b.height) as f32).round() as i32;
        let shape = ops::rounded(
            [-b.width - 10, -b.height / 2, b.width, b.height],
            diameter,
            diameter,
        );
        let fill = ops::color(&b.color)?;
        let light = (fill >> 24) * 299 + ((fill >> 16) & 255) * 587 + ((fill >> 8) & 255) * 114;
        let fg = if light > 136000 { BLACK } else { WHITE };
        let ink = signal(levels, 0)?;
        self.mark(shape.clone(), fill, 0.)?;
        self.mark(
            shape,
            if levels.first().is_some_and(|s| s == "1") {
                ink
            } else {
                GRAY
            },
            2.,
        )?;
        self.line(&[-10, 0, 0, 0], false, ink, 2.)?;
        self.dot(0, 0, 2.5, ink)?;
        let x = -b.width / 2 - 10;
        let split = b.key.is_some() && !b.label.is_empty();
        self.text(
            &b.label,
            [x, if split { -1 } else { 5 }],
            14,
            fg,
            true,
            Some(b.width - 8),
        )?;
        if let Some(key) = b.key {
            self.text(
                &key,
                [x, if split { 13 } else { 4 }],
                10,
                fg,
                true,
                Some(b.width - 8),
            )?;
        }
        if b.icon.is_some() {
            self.notes.insert("Button icons are omitted.".into());
        }
        Ok(())
    }

    fn rectangular_gate(&mut self, p: &Part, name: &str, levels: &[String]) -> Result<()> {
        let ports = p.ports();
        let r = if matches!(p.spec.kind, Kind::Parity(_)) {
            p.spec.parity_half_height()
        } else {
            (ports.len() as i32 - 1) / 2 * 10 + 5
        };
        let depth = p.spec.gate_depth();
        let shape = |x, y| p.spec.facing.transform(Point::new(x, y));
        let a = shape(-depth, -r);
        let b = shape(0, r);
        let bounds = [
            a.x.min(b.x),
            a.y.min(b.y),
            (a.x - b.x).abs(),
            (a.y - b.y).abs(),
        ];
        self.rect(bounds, LIGHT, 0.)?;
        self.rect(bounds, BLACK, 1.6)?;
        let mid = shape(-depth / 2, 0);
        self.text(
            name,
            [mid.x, mid.y + 4],
            12,
            BLACK,
            true,
            Some(bounds[2] - 4),
        )?;
        let dir = shape(1, 0);
        for (i, t) in ports.iter().enumerate() {
            if -(t.x * dir.x + t.y * dir.y) > depth {
                self.bubble(t.x + 5 * dir.x, t.y + 5 * dir.y)?
            }
            self.dot(t.x, t.y, 2.3, signal(levels, i)?)?;
        }
        if dir.x == 0 {
            self.text(
                &p.spec.label,
                [bounds[0] + bounds[2] + 6, mid.y + 4],
                12,
                BLACK,
                false,
                None,
            )
        } else {
            self.text(&p.spec.label, [mid.x, bounds[1] - 5], 12, BLACK, true, None)
        }
    }

    pub(super) fn symbol(&mut self, p: &Part, part: &Component, levels: &[String]) -> Result<()> {
        let kind = p.spec.kind;
        let bounds = p.bounds();
        let [x, y, w, h] = bounds;
        let mid = [x + w / 2, y + h / 2 + 4];
        match kind {
            Kind::Gate(_) if p.editor_ports.len() > usize::from(Gate::MAX_INPUTS) + 1 => {
                let name = if kind == Kind::Gate(Gate::Or) {
                    "OR"
                } else {
                    "AND"
                };
                return self.rectangular_gate(p, name, levels);
            }
            Kind::Parity(_) => {
                return self.rectangular_gate(p, legend(kind, &part.name), levels);
            }
            Kind::Text => {
                let size = p.attrs["font"]
                    .split_whitespace()
                    .next_back()
                    .and_then(|s| s.parse::<i32>().ok())
                    .unwrap_or(12);
                let ink = ops::color(p.attrs.get("color").map_or("#000000", String::as_str))?;
                for (row, line) in p.attrs["text"].split(|c| !p.legacy && c == '$').enumerate() {
                    let at = [x + 4, y + 4 + size + row as i32 * (size * 17 / 12)];
                    self.text(line, at, size, ink, false, None)?;
                }
                return Ok(());
            }
            Kind::Gate(_)
            | Kind::Pin
            | Kind::Power
            | Kind::Ground
            | Kind::Clock
            | Kind::Tunnel
            | Kind::Constant
            | Kind::Subcircuit(_) => {
                // A static drawing has no pin values. Preserve the shell but
                // never manufacture a reading from the pin's power-up default.
                let blank = (kind == Kind::Pin && levels.is_empty()).then_some("");
                let (ops, _) = p.drawing(levels, blank);
                self.draw_ops(&ops)?;
                if matches!(kind, Kind::Gate(_)) && !p.editor_ports.is_empty() {
                    for (tip, base) in p.ports().iter().zip(p.spec.ports()) {
                        if *tip != base {
                            let (x, y) = ((tip.x + base.x) / 2, (tip.y + base.y) / 2);
                            self.bubble(x, y)?;
                        }
                    }
                }
                if matches!(kind, Kind::Gate(Gate::Xor | Gate::Xnor))
                    && p.spec.gate_options.inputs > 2
                {
                    let mode = if p.attrs.get("xor").is_some_and(|v| v == "odd") {
                        "odd"
                    } else {
                        "=1"
                    };
                    let pos = p
                        .spec
                        .facing
                        .transform(Point::new(-p.spec.gate_width() / 2 - 2, 0));
                    self.text(mode, [pos.x, pos.y + 3], 8, BLACK, true, Some(13))?;
                }
                if blank.is_some() && p.spec.bits > 1 {
                    self.text(
                        &format!("{} bit", p.spec.bits),
                        mid,
                        10,
                        GRAY,
                        true,
                        Some(w - 8),
                    )?;
                }
                if matches!(kind, Kind::Subcircuit(_)) {
                    self.text(
                        &part.name,
                        [mid[0], mid[1] + 2],
                        11,
                        BLACK,
                        true,
                        Some(w - 7),
                    )?;
                }
                return Ok(());
            }
            Kind::Splitter => {
                let ports = p.ports();
                let Some(root) = ports.first() else {
                    return Err("Splitter has no trunk.".into());
                };
                // Reserve the stub next to the trunk for the spine. This leaves
                // room for a bit range between the spine and the contact dot.
                let dir = p.spec.facing.transform(Point::new(1, 0));
                let (sx, sy) = (root.x + dir.x * 4, root.y + dir.y * 4);
                for q in &ports[1..] {
                    let cols = if dir.x != 0 {
                        [root.x, root.y, sx, root.y, sx, q.y, q.x, q.y]
                    } else {
                        [root.x, root.y, root.x, sy, q.x, sy, q.x, q.y]
                    };
                    self.line(&cols, false, GRAY, 2.)?;
                }
                for (i, q) in ports[1..].iter().enumerate() {
                    let caption = bit_caption(&p.spec.splitter.branch_bits(p.spec.bits, i as u8));
                    let (u, v) = (q.x - dir.x * 9, q.y - dir.y * 9);
                    // Vertical branches can sit just ten units apart.
                    let max_width = if dir.x == 0 { 10 } else { 12 };
                    let w = (caption.len() as i32 * 4 + 2).clamp(6, max_width);
                    self.rect([u - w / 2, v - 4, w, 8], WHITE, 0.)?;
                    self.text(&caption, [u, v + 3], 8, BLACK, true, Some(w - 1))?;
                    if caption.len() > 4 {
                        self.notes.insert("Long splitter mappings are compressed. Read the SVG title for the full bit order.".into());
                    }
                }
            }
            Kind::Led => {
                self.dot(mid[0], y + h / 2, 9.8, BLACK)?;
                self.dot(mid[0], y + h / 2, 8.2, LIGHT)?;
            }
            Kind::ControlledBuffer | Kind::ControlledInverter => {
                let inverse = kind == Kind::ControlledInverter;
                let a = p.spec.gate_width().max(20) - 1;
                let tip = if inverse { -8 } else { 0 };
                let shape =
                    |x: i32, y: i32| p.spec.facing.transform(logisim_core::Point::new(x, y));
                let points = [shape(-a, -9), shape(-a, 9), shape(tip, 0)]
                    .into_iter()
                    .flat_map(|s| [s.x, s.y])
                    .collect::<Vec<_>>();
                self.line(&points, true, WHITE, 0.)?;
                self.line(&points, true, BLACK, 1.7)?;
                if inverse {
                    let c = shape(-4, 0);
                    self.dot(c.x, c.y, 4., BLACK)?;
                    self.dot(c.x, c.y, 2.4, WHITE)?;
                }
                for pt in p.ports().iter().skip(2) {
                    let c = shape(-a / 2, 0);
                    self.line(&[pt.x, pt.y, c.x, c.y], false, GRAY, 1.3)?;
                    if p.spec.bus.negate_control {
                        self.bubble((pt.x + c.x) / 2, (pt.y + c.y) / 2)?;
                    }
                }
            }
            _ => {
                if let Kind::Plexer(_) = kind {
                    let points: Vec<_> = p
                        .spec
                        .plexer_body()
                        .into_iter()
                        .map(|q| p.spec.facing.transform(q))
                        .flat_map(|q| [q.x, q.y])
                        .collect();
                    self.line(&points, true, LIGHT, 0.)?;
                    self.line(&points, true, BLACK, 1.6)?;
                } else {
                    self.rect(bounds, LIGHT, 0.)?;
                    self.rect(bounds, BLACK, 1.6)?;
                }
                let title = if kind == Kind::BitExtender {
                    match p.attrs.get("type").map(String::as_str) {
                        Some("zero") => "0 ext",
                        Some("one") => "1 ext",
                        Some("sign") => "Sign",
                        _ => "Input",
                    }
                } else {
                    legend(kind, &part.name)
                };
                self.text(
                    title,
                    mid,
                    if title.chars().count() == 1 { 15 } else { 11 },
                    BLACK,
                    true,
                    Some(w - 6),
                )?;
            }
        }
        if matches!(kind, Kind::Register | Kind::Counter | Kind::FlipFlop(_)) {
            let trigger = if p.attrs.get("trigger").is_some_and(|x| x == "falling") {
                "↓"
            } else {
                "↑"
            };
            self.text(trigger, [mid[0], mid[1] + 12], 10, GRAY, true, None)?;
        }
        let label = part.attributes.get("label").filter(|s| !s.is_empty());
        if let Some(label) = label {
            let ink = ops::color(p.attrs.get("labelcolor").map_or("#000000", String::as_str))?;
            let at = if let Some([a, b, _, _]) = p.label_bounds() {
                [a, b + 13]
            } else {
                [x + w / 2, y - 6]
            };
            self.text(label, at, 12, ink, p.label_bounds().is_none(), None)?;
        }
        for (i, pt) in p.ports().iter().enumerate() {
            let ink = signal(levels, i)?;
            if p.direction(i) == "input" {
                self.rect([pt.x - 2, pt.y - 2, 4, 4], ink, 0.)?
            } else {
                self.dot(pt.x, pt.y, 2.4, ink)?;
            }
        }
        Ok(())
    }
}
