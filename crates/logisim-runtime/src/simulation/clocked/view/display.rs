//! Dynamic I/O symbols in component-local coordinates. These are reached
//! only when their inputs change or a canvas requests a full picture.
use super::{Component, attr};
use crate::builtin::color;
use serde_json::{Value, json};

pub(super) fn draw(part: &Component, name: &str, ports: &[String]) -> Vec<Value> {
    let mut ops = vec![];
    let Some(level) = ports.first() else {
        return ops;
    };
    match name {
        "DotMatrix" => matrix(&mut ops, part, ports),
        "Hex Digit Display" => {
            let dp = ports.get(1).is_some_and(|p| p == "1");
            digit(&mut ops, part, hex(level) | (u8::from(dp) << 7), -10, -60);
        }
        "7-Segment Display" if ports.len() == 8 => {
            // Inputs a..g and the decimal point surround the symbol. Only a
            // true signal is encoded as one, then the active level is applied.
            let mut mask = 0u8;
            for (i, level) in ports.iter().enumerate() {
                mask |= u8::from(level == "1") << i;
            }
            if attr(part, "active") == Some("false") {
                mask = !mask;
            }
            digit(&mut ops, part, mask, 0, 0);
            for (i, (x, y)) in [
                (20, 0),
                (30, 0),
                (20, 60),
                (10, 60),
                (0, 60),
                (10, 0),
                (0, 0),
                (30, 60),
            ]
            .into_iter()
            .enumerate()
            {
                super::instruments::port(&mut ops, ports, i, x, y, false);
            }
            return ops;
        }
        "Button" | "LED" => indicator(&mut ops, part, name == "Button", level),
        _ => return ops,
    }
    for (i, port) in ports.iter().enumerate() {
        let shape = if name == "Button" { "o" } else { "r" };
        ops.extend([
            json!(["C", color(port)]),
            json!([shape, i as i32 * 10 - 3, -3, 6, 6]),
        ]);
    }
    ops
}

fn matrix(ops: &mut Vec<Value>, part: &Component, columns: &[String]) {
    // The compiler admits columns with no persistence. The most significant
    // bit of each input is the top cell. Draw square backgrounds in one pass
    // so an almost empty display costs only its lit runs and port marks.
    let rows = attr(part, "matrixrows")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(7)
        .clamp(1, 32);
    let width = columns.len() as i32 * 10;
    let height = rows as i32 * 10;
    let square = attr(part, "dotshape").unwrap_or("square") == "square";
    let on = attr(part, "color").unwrap_or("#00ff00");
    let off = attr(part, "offcolor").unwrap_or("#404040");
    if square {
        ops.extend([json!(["C", off]), json!(["r", -5, -height, width, height])]);
    }
    for state in *b"01E" {
        if square && state == b'0' {
            continue;
        }
        let mut started = false;
        for (i, column) in columns.iter().enumerate() {
            let x = i as i32 * 10 - 5;
            let cell = |row| match column.as_bytes().get(row) {
                Some(b'0') => b'0',
                Some(b'1') => b'1',
                _ => b'E',
            };
            let mut row = 0;
            while row < rows {
                let start = row;
                row += 1;
                if cell(start) != state {
                    continue;
                }
                if !started {
                    let fill = match state {
                        b'0' => off,
                        b'1' => on,
                        _ => "#c00000",
                    };
                    ops.push(json!(["C", fill]));
                    started = true;
                }
                let y = start as i32 * 10 - height;
                if square {
                    while row < rows && cell(row) == state {
                        row += 1;
                    }
                    ops.push(json!(["r", x, y, 10, (row - start) * 10]));
                } else {
                    ops.push(json!(["o", x + 1, y + 1, 8, 8]));
                }
            }
        }
    }
    ops.extend([json!(["C", "#000000"]), json!(["W", 2, 1, 1])]);
    ops.push(if square {
        json!(["R", -5, -height, width, height])
    } else {
        json!(["Q", -5, -height, width, height, 10, 10])
    });
}

fn hex(level: &str) -> u8 {
    // Segments clockwise from the top, then the middle bar. Unknown is
    // rendered as a dash. The native glyph for 9 leaves its bottom bar off.
    const MASKS: [u8; 16] = [
        0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x67, 0x77, 0x7c, 0x39, 0x5e, 0x79,
        0x71,
    ];
    usize::from_str_radix(level, 2)
        .ok()
        .and_then(|n| MASKS.get(n))
        .copied()
        .unwrap_or(0x40)
}

fn digit(ops: &mut Vec<Value>, part: &Component, mask: u8, x: i32, y: i32) {
    const SEGMENTS: [[i32; 4]; 7] = [
        [3, 8, 19, 4],
        [23, 10, 4, 19],
        [23, 30, 4, 19],
        [3, 47, 19, 4],
        [-2, 30, 4, 19],
        [-2, 10, 4, 19],
        [3, 28, 19, 4],
    ];
    let on = attr(part, "color").unwrap_or("#f00000");
    let off = attr(part, "offcolor").unwrap_or("#dcdcdc");
    let bg = attr(part, "bg").unwrap_or("#ffffff");
    ops.extend([
        json!(["C", bg]),
        json!(["q", x - 5, y, 40, 60, 10, 10]),
        json!(["C", "#000000"]),
        json!(["W", 2, 1, 1]),
        json!(["Q", x - 5, y, 40, 60, 10, 10]),
    ]);
    for (i, [dx, dy, w, h]) in SEGMENTS.into_iter().enumerate() {
        ops.extend([
            json!(["C", if mask & (1 << i) != 0 { on } else { off }]),
            json!(["r", x + dx, y + dy, w, h]),
        ]);
    }
    ops.extend([
        json!(["C", if mask & 0x80 != 0 { on } else { off }]),
        json!(["o", x + 28, y + 48, 5, 5]),
    ]);
}

fn indicator(ops: &mut Vec<Value>, part: &Component, button: bool, level: &str) {
    let facing = attr(part, "facing").unwrap_or(if button { "east" } else { "west" });
    let (x, y) = match facing {
        "north" => (-10, 0),
        "south" => (-10, -20),
        "west" => (0, -10),
        _ => (-20, -10),
    };
    if button {
        let pressed = level == "1";
        let shift = if pressed { 3 } else { 0 };
        if !pressed {
            let edge = [
                x,
                y,
                x + 17,
                y,
                x + 20,
                y + 3,
                x + 20,
                y + 20,
                x + 3,
                y + 20,
                x,
                y + 17,
            ];
            ops.extend([
                json!(["C", "#808080"]),
                json!(["g", edge]),
                json!(["C", "#000000"]),
                json!(["G", edge]),
            ]);
        }
        ops.extend([
            json!(["C", attr(part, "color").unwrap_or("#ffffff")]),
            json!(["r", x + shift, y + shift, 17, 17]),
            json!(["C", "#000000"]),
            json!(["R", x + shift, y + shift, 17, 17]),
        ]);
    } else {
        let active = attr(part, "active") != Some("false");
        let fill = if level == (if active { "1" } else { "0" }) {
            attr(part, "color").unwrap_or("#f00000")
        } else {
            attr(part, "offcolor").unwrap_or("#404040")
        };
        ops.extend([
            json!(["C", fill]),
            json!(["o", x + 1, y + 1, 18, 18]),
            json!(["C", "#000000"]),
            json!(["W", 2, 1, 1]),
            json!(["O", x + 1, y + 1, 18, 18]),
        ]);
    }
    if let Some(label) = attr(part, "label").filter(|text| !text.is_empty()) {
        let width: i32 = label
            .chars()
            .map(|c| if c.is_ascii() { 7 } else { 12 })
            .sum();
        let (u, v) = match attr(part, "labelloc") {
            Some("center") => (x + 10 - width / 2, y + 15),
            Some("west") => (x - 4 - width, y + 15),
            Some("east") => (x + 24, y + 15),
            Some("south") => (x + 10 - width / 2, y + 35),
            _ => (x + 10 - width / 2, y - 6),
        };
        ops.extend([
            json!(["C", attr(part, "labelcolor").unwrap_or("#000000")]),
            json!(["F", "Dialog", 0, 12]),
            json!(["T", label, u, v]),
        ]);
    }
}
