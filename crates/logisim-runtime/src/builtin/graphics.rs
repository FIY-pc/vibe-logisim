//! Vector instructions use the same local coordinates as terminal hit tests.
//! A live drawing changes only the colors and signal text.
mod pin;
mod text;
use super::{Facing, Gate, Kind, Offset, Part};
use serde_json::{Value, json};

pub(crate) fn color(level: &str) -> &'static str {
    match level {
        "0" => "#006e00",
        "1" => "#00d200",
        "x" => "#2828ff",
        _ if level.contains('E') => "#c00000",
        _ if level.len() > 1 => "#000000",
        _ => "#808080",
    }
}

pub(crate) fn text_width(text: &str) -> i32 {
    text.chars()
        .map(|c| match c {
            'i' | 'j' | 'l' | 'J' => 3,
            'I' | 'f' | 't' | '-' | '.' | ',' | ' ' | '|' => 4,
            'r' | '_' => 5,
            'F' | 'L' | 'c' | 'k' | 's' | 'v' | 'x' | 'y' | 'z' => 6,
            'A' | 'B' | 'C' => 8,
            'D' | 'G' | 'H' | 'N' | 'O' | 'Q' | 'U' | 'w' => 9,
            'm' | 'W' | 'M' => 11,
            _ if c.is_ascii() => 7,
            _ => 12,
        })
        .sum()
}

fn envelope(points: impl IntoIterator<Item = Offset>) -> [i32; 4] {
    let mut points = points.into_iter();
    let Some(first) = points.next() else {
        return [0; 4];
    };
    let (mut x, mut y, mut right, mut bottom) = (first.x, first.y, first.x, first.y);
    for p in points {
        x = x.min(p.x);
        right = right.max(p.x);
        y = y.min(p.y);
        bottom = bottom.max(p.y);
    }
    [x, y, right - x, bottom - y]
}

impl Part {
    fn xy(&self, x: i32, y: i32) -> [i32; 2] {
        let p = self.spec.facing.transform(Offset::new(x, y));
        [p.x, p.y]
    }
    fn line(&self, points: &[(i32, i32)]) -> Vec<i32> {
        points.iter().flat_map(|&(x, y)| self.xy(x, y)).collect()
    }
    fn rect(&self, a: i32, b: i32, c: i32, d: i32) -> [i32; 4] {
        let [x, y] = self.xy(a, b);
        let [u, v] = self.xy(c, d);
        [x.min(u), y.min(v), (x - u).abs(), (y - v).abs()]
    }
    pub fn bounds(&self) -> [i32; 4] {
        let (len, half) = match self.spec.kind {
            Kind::Subcircuit(_) => {
                let (a, b) = (self.spec.interface.min, self.spec.interface.max);
                return self.rect(a.x - 1, a.y - 1, b.x + 1, b.y + 1);
            }
            Kind::Pin => self.pin_size(),
            Kind::Constant => {
                let width = (i32::from(self.spec.bits.div_ceil(4)) * 10 - 4).max(16);
                return match self.spec.facing {
                    Facing::East => [-width, -8, width, 16],
                    Facing::West => [0, -8, width, 16],
                    Facing::North => [-width / 2, 0, width, 16],
                    Facing::South => [-width / 2, -16, width, 16],
                };
            }
            Kind::Gate(g) if g.unary() => (self.spec.gate_depth(), 9),
            Kind::Gate(_) => {
                let span = self
                    .spec
                    .local_ports()
                    .iter()
                    .map(|p| p.y.abs())
                    .max()
                    .unwrap_or_default();
                (
                    self.spec.gate_depth(),
                    (self.spec.gate_width() / 2).max(span + 5),
                )
            }
            Kind::Clock | Kind::Button | Kind::Probe | Kind::Led => (20, 10),
            Kind::BitExtender => (40, 20),
            Kind::ControlledBuffer | Kind::ControlledInverter => (self.spec.gate_width(), 10),
            Kind::Parity(_) => (
                self.spec.gate_width() + if self.spec.parity.negated != 0 { 10 } else { 0 },
                self.spec.parity_half_height(),
            ),
            Kind::Splitter => {
                let [x, y, w, h] = envelope(self.ports());
                return [x, y, w + 1, h + 1];
            }
            Kind::Plexer(_) => {
                return envelope(
                    self.spec
                        .plexer_body()
                        .into_iter()
                        .map(|p| self.spec.facing.transform(p)),
                );
            }
            Kind::SevenSegment | Kind::HexDisplay | Kind::DotMatrix => {
                let [a, b] = self.spec.io_body();
                let mut rect = self.rect(a.x, a.y, b.x, b.y);
                if self.spec.kind == Kind::DotMatrix
                    && self.spec.io.matrix_input == logisim_core::MatrixInput::Select
                {
                    rect[1] = -5 * (i32::from(self.spec.io.matrix_rows) - 1).max(1);
                }
                return rect;
            }
            Kind::Text => return self.text_bounds(),
            Kind::Rom | Kind::Ram => (140, 40),
            Kind::Register | Kind::Counter => (30, 20),
            Kind::FlipFlop(_) if self.spec.sequential.new_layout => return [-60, -20, 60, 80],
            Kind::FlipFlop(_) => return [-40, -10, 40, 40],
            Kind::Arithmetic(logisim_core::Arithmetic::BitAdder)
                if self.spec.arithmetic.bit_inputs >= 4 =>
            {
                let n = i32::from(self.spec.arithmetic.bit_inputs);
                return [-40, -10 * ((n - 1) / 2) - 5, 40, n * 10];
            }
            Kind::Arithmetic(_) => (40, 20),
            Kind::Tunnel => {
                let w = (text_width(&self.spec.label) + 8).max(18);
                return match self.spec.facing {
                    Facing::East => [-w, -11, w + 1, 23],
                    Facing::West => [0, -11, w, 23],
                    Facing::North => [-(w - 2) / 2, 0, w - 2, 25],
                    Facing::South => [-(w - 2) / 2, -25, w - 2, 26],
                };
            }
            Kind::Power => return self.rect(0, -8, 15, 8),
            Kind::Ground => return self.rect(0, -8, 14, 8),
            _ => (16, 8),
        };
        self.rect(-len, -half, 0, half)
    }

    pub(super) fn label_bounds(&self) -> Option<[i32; 4]> {
        let text = &self.spec.label;
        if text.is_empty() {
            return None;
        }
        let [x, y, w, h] = self.bounds();
        let width = text_width(text);
        let side = self.attrs.get("labelloc").map(String::as_str);
        let along = side == self.attrs.get("facing").map(String::as_str);
        let (u, v) = match side {
            Some("north") if along => (x + w / 2 + 2, y - 6),
            Some("south") if along => (x + w / 2 + 2, y + h + 15),
            Some("east") if along => (x + w + 4, y + h / 2 - 6),
            Some("west") if along => (x - 4 - width, y + h / 2 - 6),
            Some("east") => (x + w + 4, y + h / 2 + 5),
            Some("west") => (x - 4 - width, y + h / 2 + 5),
            Some("south") => (x + w / 2 - width / 2, y + h + 15),
            _ => (x + w / 2 - width / 2, y - 6),
        };
        Some([u, v - 13, width, 17])
    }

    fn gate(&self, ops: &mut Vec<Value>, g: Gate, levels: &[String]) {
        let size = self.spec.gate_width();
        let depth = self.spec.gate_depth();
        let radius = size / 2;
        let tip = if g.inverted() {
            if size == 20 { -6 } else { -10 }
        } else {
            0
        };
        let ports = self.spec.local_ports();
        let extent = ports.iter().map(|p| p.y.abs()).max().unwrap_or_default() + 5;
        let outside = (extent - radius).max(0);
        let (bow, shoulder) = match size {
            50 => (13, 20),
            70 => (20, 25),
            _ => (8, 10),
        };
        if !g.unary() && !matches!(g, Gate::And | Gate::Nand) {
            // Draw the short input leads behind the curved body. In static
            // symbols the canvas decides whether each point is connected.
            for (i, p) in ports.iter().enumerate().skip(1) {
                let distance = p.y.abs();
                let length = match (size, distance) {
                    (30, 0) => 3,
                    (50, 0) | (70, 20) => 6,
                    (50, 10) => 5,
                    (70, 0 | 10) => 9,
                    _ if distance <= radius => 2,
                    _ => ((distance - radius) * (extent - distance) / (2 * outside)).max(1),
                };
                let [x, y] = self.xy(p.x, p.y);
                let [u, v] = self.xy(p.x + length, p.y);
                let c = levels.get(i).map_or("#000000", |s| color(s));
                ops.push(json!(["C", c]));
                if i == 1 {
                    ops.push(json!(["W", 3, 1, 1]));
                }
                if levels.is_empty() {
                    ops.push(json!(["U", x, y]));
                }
                ops.push(json!(["L", x, y, u, v]));
            }
        }
        ops.extend([json!(["C", "#000000"]), json!(["W", 2, 1, 1])]);
        let at = |x, y| {
            let [u, v] = self.xy(x, y);
            format!("{u} {v}")
        };
        if g.unary() {
            let h = if g == Gate::Not && size == 20 { 6 } else { 7 };
            ops.push(json!([
                "Y",
                self.line(&[(tip, 0), (1 - depth, -h), (1 - depth, h), (tip, 0)])
            ]));
        } else if matches!(g, Gate::And | Gate::Nand) {
            let [x, y, w, h] = self.rect(tip - size, -radius, tip, radius);
            let angle = match self.spec.facing {
                Facing::East => -90,
                Facing::South => -180,
                Facing::West => 90,
                Facing::North => 0,
            };
            ops.push(json!(["A", x, y, w, h, angle, 180]));
            ops.push(json!([
                "Y",
                self.line(&[
                    (tip - radius, -radius),
                    (1 - depth, -radius),
                    (1 - depth, radius),
                    (tip - radius, radius)
                ])
            ]));
            if outside > 0 {
                let [x, y] = self.xy(1 - depth, -extent);
                let [u, v] = self.xy(1 - depth, extent);
                ops.push(json!(["L", x, y, u, v]));
            }
        } else {
            let left = tip - size;
            let path = format!(
                "M{}Q{} {}Q{} {}Q{} {}Z",
                at(tip, 0),
                at(tip - shoulder, -radius),
                at(left, -radius),
                at(left + bow, 0),
                at(left, radius),
                at(tip - shoulder, radius),
                at(tip, 0)
            );
            ops.push(json!(["P", path]));
            if outside > 0 || matches!(g, Gate::Xor | Gate::Xnor) {
                let mut arc = format!("M{}", at(-depth, -extent.max(radius)));
                let middle = radius + outside / 2;
                let side = outside / 4 - depth;
                if outside > 0 {
                    arc.push_str(&format!("Q{} {}", at(side, -middle), at(-depth, -radius)));
                }
                arc.push_str(&format!("Q{} {}", at(bow - depth, 0), at(-depth, radius)));
                if outside > 0 {
                    arc.push_str(&format!("Q{} {}", at(side, middle), at(-depth, extent)));
                }
                ops.push(json!(["P", arc]));
            }
        }
        if g.inverted() {
            let diameter = if size == 20 { 6 } else { 9 };
            let [x, y] = self.xy(tip / 2, 0);
            ops.push(json!([
                "O",
                x - diameter / 2,
                y - diameter / 2,
                diameter,
                diameter
            ]));
        }
    }

    fn tunnel(&self, ops: &mut Vec<Value>, value: Option<&str>) {
        let [x, y, w, h] = self.bounds();
        let width = text_width(&self.spec.label);
        let (points, u, v) = match self.spec.facing {
            Facing::East => (
                vec![x, y, -3, y, -3, -10, 1, 0, -3, 10, -3, y + h, x, y + h],
                -5 - width,
                if self.legacy { 4 } else { 5 },
            ),
            Facing::West => (
                vec![4, y, w, y, w, y + h, 4, y + h, 4, 10, 0, 0, 4, -10],
                5,
                if self.legacy { 4 } else { 5 },
            ),
            Facing::North if w > 20 => (
                vec![x, 4, -10, 4, 0, 0, 10, 4, x + w, 4, x + w, h, x, h],
                -width / 2,
                18,
            ),
            Facing::North => (vec![x, 4, 0, 0, x + w, 4, x + w, h, x, h], -width / 2, 18),
            Facing::South if w > 20 => (
                vec![x, y, x + w, y, x + w, -3, 10, -3, 0, 1, -10, -3, x, -3],
                -width / 2,
                -9,
            ),
            Facing::South => (vec![x, y, x + w, y, x + w, -3, 0, 1, x, -3], -width / 2, -9),
        };
        if !self.spec.label.is_empty() {
            // The original reader positions the general label before the
            // tunnel draws its own opaque body and final label.
            let (a, b) = match self.spec.facing {
                Facing::East => (x / 2 - 1 - width / 2, 5),
                Facing::West => (w / 2 + 1 - width / 2, 5),
                _ => (u, v),
            };
            ops.extend([
                json!(["C", "#000000"]),
                json!(["F", "Dialog", 0, 12]),
                json!(["T", self.spec.label, a, b]),
            ]);
        }
        ops.extend([
            json!(["C", "#ffffff"]),
            json!(["g", points]),
            json!(["C", "#000000"]),
            json!(["W", 2, 1, 1]),
            json!(["G", points]),
            json!(["C", value.map_or("#000000", color)]),
            json!(["g", [0, -4, -4, 0, 0, 4, 4, 0]]),
        ]);
        if !self.spec.label.is_empty() {
            ops.extend([json!(["C", "#000000"]), json!(["T", self.spec.label, u, v])]);
        }
    }

    pub fn drawing(&self, levels: &[String], input: Option<&str>) -> (Vec<Value>, [i32; 4]) {
        let mut ops = vec![];
        let value = levels.first().map(String::as_str);
        let [x, y, w, h] = self.bounds();
        let mut ink = [x - 4, y - 4, x + w + 4, y + h + 4];
        match self.spec.kind {
            Kind::Pin => {
                let default;
                let bits = if let Some(bits) = input.or(value) {
                    bits
                } else {
                    default = (if self.attrs["tristate"] == "false" {
                        "0"
                    } else {
                        "x"
                    })
                    .repeat(self.spec.bits.into());
                    &default
                };
                self.pin(&mut ops, bits, value);
                ink = [
                    (x - 2).min(-4),
                    (y - 2).min(-4),
                    (x + w + 2).max(4),
                    (y + h + 2).max(4),
                ];
            }
            Kind::Subcircuit(_) => {
                let shape = &self.spec.interface;
                let mid = (shape.min.x + shape.max.x) / 2;
                let top = shape.min.y;
                let [a, b] = self.xy(mid - 4, top + 2);
                let [c, d] = self.xy(mid, top + 11);
                let [e, f] = self.xy(mid + 4, top + 2);
                ops.extend([
                    json!(["C", "#ffffff"]),
                    json!(["q", x + 1, y + 1, w - 2, h - 2, 10, 10]),
                    json!(["C", "#000000"]),
                    json!(["W", 2, 1, 1]),
                    json!(["Q", x + 1, y + 1, w - 2, h - 2, 10, 10]),
                    json!(["C", "#808080"]),
                    json!(["P", format!("M{a} {b}Q{c} {d} {e} {f}")]),
                ]);
                ink = [x - 1, y - 1, x + w + 1, y + h + 1];
                for p in self.ports() {
                    ink = [
                        ink[0].min(p.x - 4),
                        ink[1].min(p.y - 4),
                        ink[2].max(p.x + 4),
                        ink[3].max(p.y + 4),
                    ];
                }
            }
            Kind::Gate(g) => self.gate(&mut ops, g, levels),
            Kind::Clock => {
                let a = if value == Some("0") { 4 } else { -4 };
                ops.extend([
                    json!(["C", "#ffffff"]),
                    json!(["q", x, y, w, h, 10, 10]),
                    json!(["C", "#000000"]),
                    json!(["W", 2, 1, 1]),
                    json!(["Q", x, y, w, h, 10, 10]),
                    json!(["C", value.map_or("#000000", color)]),
                    json!([
                        "Y",
                        [
                            x + 4,
                            y + 10,
                            x + 4,
                            y + 10 + a,
                            x + 10,
                            y + 10 + a,
                            x + 10,
                            y + 10 - a,
                            x + 16,
                            y + 10 - a,
                            x + 16,
                            y + 10
                        ]
                    ]),
                ]);
            }
            Kind::Tunnel => self.tunnel(&mut ops, value),
            Kind::Power | Kind::Ground => {
                let [a, b] = self.xy(5, 0);
                ops.extend([
                    json!(["C", value.map_or("#000000", color)]),
                    json!(["W", 3, 1, 1]),
                    json!(["L", 0, 0, a, b]),
                    json!(["W", 1, 1, 1]),
                ]);
                if self.spec.kind == Kind::Power {
                    ops.push(json!(["G", self.line(&[(6, -8), (14, 0), (6, 8)])]));
                } else {
                    for (u, v) in [(6, 8), (9, 5), (12, 2)] {
                        let [a, b] = self.xy(u, -v);
                        let [c, d] = self.xy(u, v);
                        ops.push(json!(["L", a, b, c, d]));
                    }
                }
            }
            Kind::Constant => {
                let value_text = format!(
                    "{:0digits$x}",
                    self.spec.constant,
                    digits = usize::from(self.spec.bits.div_ceil(4))
                );
                if self.spec.bits > 1 && value.is_some() {
                    ops.extend([json!(["C", "#e6e6e6"]), json!(["q", x, y, w, h, 3, 3])]);
                }
                ops.extend([
                    json!(["C", value.map_or("#000000", color)]),
                    json!(["F", "Dialog", 0, 12]),
                    json!([
                        "T",
                        value_text,
                        x + w / 2 - text_width(&value_text) / 2,
                        y + h / 2 + 5
                    ]),
                ]);
            }
            _ => unreachable!(),
        }
        for (i, p) in self.ports().iter().enumerate() {
            if self.spec.kind == Kind::Tunnel
                || (levels.is_empty() && matches!(self.spec.kind, Kind::Gate(g) if !g.unary()))
            {
                continue;
            }
            let fill = levels.get(i).map_or("#000000", |s| color(s));
            let op = if self.direction(i) == "input" {
                "r"
            } else {
                "o"
            };
            ops.extend([json!(["C", fill]), json!([op, p.x - 3, p.y - 3, 6, 6])]);
        }
        if self.spec.kind != Kind::Tunnel
            && let Some([a, b, c, d]) = self.label_bounds()
        {
            ops.extend([
                json!(["C", "#000000"]),
                json!(["F", "Dialog", 0, 12]),
                json!(["T", self.spec.label, a, b + 13]),
            ]);
            ink = [
                ink[0].min(a - 3),
                ink[1].min(b - 2),
                ink[2].max(a + c + 3),
                ink[3].max(b + d + 2),
            ];
        }
        ink[2] -= ink[0];
        ink[3] -= ink[1];
        // The compatibility renderer keeps a single active paint color.
        let mut current = None;
        ops.retain(|op| {
            if op[0] != "C" {
                return true;
            }
            if current.as_ref() == Some(&op[1]) {
                return false;
            }
            current = Some(op[1].clone());
            true
        });
        (ops, ink)
    }
}
