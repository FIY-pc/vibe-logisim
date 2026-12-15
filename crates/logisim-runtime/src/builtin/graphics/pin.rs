//! A pin's digits stay upright in all orientations. The rightmost digit
//! on the bottom row is bit zero. Share this grid with the poke tool.
use super::{Facing, Part, Value, color, json};

impl Part {
    // Distance to the far end, then the half span across the pin.
    pub(super) fn pin_size(&self) -> (i32, i32) {
        let bits = self.spec.bits;
        let w = i32::from(bits.clamp(2, 8)) * 10;
        let h = i32::from(bits.div_ceil(8)) * 20;
        match self.spec.facing {
            Facing::East | Facing::West => (w + 5, h / 2),
            Facing::North | Facing::South => (h + 5, w / 2),
        }
    }

    fn grid(&self, [x, y, w, h]: [i32; 4]) -> [i32; 4] {
        match self.spec.facing {
            Facing::East => [x, y, w - 5, h],
            Facing::West => [x + 5, y, w - 5, h],
            Facing::North => [x, y + 5, w, h - 5],
            Facing::South => [x, y, w, h - 5],
        }
    }

    pub(crate) fn pin_bit(&self, bounds: [i32; 4], x: i32, y: i32) -> Option<usize> {
        if self.spec.bits == 1 {
            return Some(0);
        }
        let [left, top, w, h] = self.grid(bounds);
        let col = (left + w - x) / 10;
        let row = (top + h - y) / 20;
        let bit = usize::try_from(row * 8 + col).ok()?;
        (bit < usize::from(self.spec.bits)).then_some(bit)
    }

    pub(super) fn pin(&self, ops: &mut Vec<Value>, bits: &str, net: Option<&str>) {
        let (length, half) = self.pin_size();
        let side = match self.spec.facing {
            Facing::East | Facing::North => half,
            Facing::West | Facing::South => -half,
        };
        let edge = if self.spec.output {
            10 - length
        } else {
            -length
        };
        let mut vertices = [(edge, -side), (-5, -side), (0, 0), (-5, side), (edge, side)];
        if !self.spec.output {
            vertices.rotate_left(1);
        }
        let points = self.line(&vertices);
        let [x, y, w, h] = self.grid(self.bounds());
        let single = self.spec.bits == 1;
        // A driver keeps its request even if the resolved signal is different.
        ops.push(json!([
            "C",
            if single {
                color(net.unwrap_or(bits))
            } else {
                "#ffffff"
            }
        ]));
        if self.spec.output {
            ops.push(json!(["q", x, y, w, h, 20, 20]));
        }
        ops.extend([
            json!(["g", points]),
            json!(["C", "#000000"]),
            json!(["W", 2, 1, 1]),
        ]);
        if self.spec.output {
            let angle = match self.spec.facing {
                Facing::East => -180,
                Facing::West => 0,
                Facing::North => -90,
                Facing::South => 90,
            };
            let sweep = -90 * side.signum();
            let a = side - 10 * side.signum();
            ops.push(json!(["Y", points]));
            if a != 0 {
                let [x1, y1] = self.xy(-length, -a);
                let [x2, y2] = self.xy(-length, a);
                ops.push(json!(["L", x1, y1, x2, y2]));
            }
            for (offset, arc) in [(-a, sweep), (a, -sweep)] {
                let [cx, cy] = self.xy(edge, offset);
                ops.push(json!(["A", cx - 10, cy - 10, 20, 20, angle, arc]));
            }
        } else {
            ops.push(json!(["G", points]));
        }
        if single {
            ops.push(json!(["C", "#ffffff"]));
        }
        ops.push(json!(["F", "Dialog", 0, 12]));
        for (bit, digit) in bits.bytes().rev().enumerate() {
            let col = bit as i32 % 8;
            let row = bit as i32 / 8;
            let cx = if single {
                x + w / 2
            } else {
                x + w - 5 - 10 * col
            };
            ops.push(json!([
                "T",
                char::from(digit),
                cx - 3,
                y + h - 5 - 20 * row
            ]));
        }
    }
}
