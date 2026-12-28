//! Numbers and controls on the running datapath, in native terminal order.
use super::{Component, Kind, Point, attr, symbol};
use crate::builtin::{color, text_width};
use serde_json::{Value as Op, json};

pub(super) fn draw(part: &Component, ports: &[String]) -> Vec<Op> {
    let Some(bits) = ports.first() else {
        return vec![];
    };
    match part.name.as_str() {
        "Probe" => probe(part, bits),
        "Constant" => {
            let constant = symbol(part, Kind::Constant, bits.len() as u8);
            let [x, y, w, h] = constant.bounds();
            let text = grouped(bits, 4);
            vec![
                json!(["C", "#e6e6e6"]),
                json!(["q", x, y, w, h, 3, 3]),
                json!(["C", color(bits)]),
                json!(["F", "Dialog", 0, 12]),
                json!(["T", text, x + w / 2 - text_width(&text) / 2, y + h / 2 + 5]),
                json!(["o", -3, -3, 6, 6]),
            ]
        }
        _ => register(part, ports, bits),
    }
}

pub(super) fn body(x: i32, y: i32, w: i32, h: i32) -> Vec<Op> {
    vec![
        json!(["C", "#ffffff"]),
        json!(["q", x, y, w, h, 10, 10]),
        json!(["C", "#000000"]),
        json!(["W", 2, 1, 1]),
        json!(["Q", x, y, w, h, 10, 10]),
        json!(["F", "Dialog", 0, 12]),
    ]
}

pub(super) fn label(ops: &mut Vec<Op>, part: &Component, cx: i32, y: i32) {
    if let Some(text) = attr(part, "label").filter(|s| !s.is_empty()) {
        let font = attr(part, "labelfont").unwrap_or("Dialog plain 12");
        let family = font.split_whitespace().next().unwrap_or("Dialog");
        let style = i32::from(font.contains("bold")) + 2 * i32::from(font.contains("italic"));
        let size = font
            .split_whitespace()
            .next_back()
            .and_then(|s| s.parse::<u8>().ok())
            .unwrap_or(12);
        ops.extend([
            json!(["C", attr(part, "labelcolor").unwrap_or("#000000")]),
            json!(["F", family, style, size]),
            json!(["T", text, cx - text_width(text) * i32::from(size) / 24, y]),
        ]);
    }
}

pub(super) fn port(
    ops: &mut Vec<Op>,
    ports: &[String],
    index: usize,
    x: i32,
    y: i32,
    output: bool,
) {
    if let Some(bits) = ports.get(index) {
        ops.extend([
            json!(["C", color(bits)]),
            json!([if output { "o" } else { "r" }, x - 3, y - 3, 6, 6]),
        ]);
    }
}

pub(super) fn clock(ops: &mut Vec<Op>, x: i32, y: i32) {
    ops.extend([
        json!(["C", "#000000"]),
        json!(["W", 2, 1, 1]),
        json!(["L", x - 3, y - 1, x, y - 4]),
        json!(["L", x + 3, y - 1, x, y - 4]),
    ]);
}

fn register(part: &Component, ports: &[String], bits: &str) -> Vec<Op> {
    let mut ops = body(-30, -20, 30, 40);
    let counter = part.name == "Counter";
    port(&mut ops, ports, 1, -30, 0, false);
    port(&mut ops, ports, 0, 0, 0, true);
    if bits.len() <= 16 {
        ops.extend([
            json!(["C", "#000000"]),
            json!(["T", "D", -26, 5]),
            json!(["T", "Q", -13, 5]),
        ]);
    }
    port(&mut ops, ports, 3, -10, 20, false);
    port(
        &mut ops,
        ports,
        if counter { 7 } else { 6 },
        -10,
        -20,
        false,
    );
    port(&mut ops, ports, if counter { 5 } else { 4 }, -30, 10, false);
    port(
        &mut ops,
        ports,
        if counter { 4 } else { 5 },
        -30,
        -10,
        false,
    );
    if counter {
        port(&mut ops, ports, 6, 0, 10, true);
        port(&mut ops, ports, 8, -20, -20, false);
    }
    ops.extend([
        json!(["C", "#808080"]),
        json!(["T", "0", -13, 16]),
        json!([
            "T",
            if !counter {
                "en"
            } else if ports.len() > 8 {
                "↓"
            } else {
                "ct"
            },
            -26,
            15
        ]),
    ]);
    clock(&mut ops, -20, 20);
    let text = grouped(bits, 4);
    let centered = |s: &str, y: i32| json!(["T", s, -15 - text_width(s) / 2, y]);
    if text.len() > 4 {
        let (high, low) = text.split_at(text.len() - 4);
        ops.extend([centered(high, -4), centered(low, 8)]);
    } else {
        ops.push(centered(&text, -3));
    }
    label(&mut ops, part, -15, -27);
    ops
}

/// Live state follows Q. A disconnected or erroneous output must not be
/// presented as a latched zero. Draw into the legacy or extended body using
/// the very same terminal positions that were wired into the engine.
pub(super) fn flip_flop(part: &Component, offsets: &[Point], ports: &[String]) -> Vec<Op> {
    let inputs = match part.name.as_str() {
        "D Flip-Flop" => &["D"][..],
        "T Flip-Flop" => &["T"][..],
        "J-K Flip-Flop" => &["J", "K"][..],
        "S-R Flip-Flop" => &["S", "R"][..],
        _ => return vec![],
    };
    let n = inputs.len();
    if offsets.len() != n + 5 || ports.len() != offsets.len() {
        return vec![];
    }
    let clk = offsets[n + 4];
    let large = clk.x == -60;
    let (left, top, width, height) = if large {
        (-60, -20, 60, 80)
    } else {
        (-40, -10, 40, 40)
    };
    let (cx, cy) = (left + width / 2, top + height / 2);
    let mut ops = body(left, top, width, height);
    label(&mut ops, part, cx, top - 5);
    ops.extend([
        json!(["C", "#000000"]),
        json!(["F", "Dialog", 0, if large { 12 } else { 10 }]),
    ]);
    for (i, name) in inputs.iter().enumerate() {
        ops.push(json!(["T", name, left + 5, offsets[i].y + 4]));
    }
    ops.extend([
        json!(["T", "Q", -14, 4]),
        json!(["O", -10, offsets[n + 1].y - 4, 8, 8]),
    ]);
    let falling = attr(part, "trigger") == Some("falling");
    let x = clk.x + if falling { 9 } else { 1 };
    if falling {
        ops.push(json!(["O", clk.x + 1, clk.y - 4, 8, 8]));
    }
    ops.extend([
        json!(["L", x, clk.y - 4, x + 5, clk.y]),
        json!(["L", x + 5, clk.y, x, clk.y + 4]),
    ]);
    for (i, mark) in [(n + 2, "0"), (n + 3, "1")] {
        let p = offsets[i];
        let dir = if p.y < cy { 1 } else { -1 };
        let negated = attr(part, "NegatePresetClear") == Some("true");
        if negated {
            ops.push(json!(["O", p.x - 4, p.y + dir * 6 - 4, 8, 8]));
        }
        let inset = if negated { 16 } else { 9 };
        ops.push(json!(["T", mark, p.x - 3, p.y + dir * inset + 4]));
    }
    ops.extend([
        json!(["C", color(&ports[n])]),
        json!(["o", cx - 7, cy - 7, 14, 14]),
        json!(["C", "#ffffff"]),
        json!(["F", "Dialog", 1, 10]),
        json!(["T", &ports[n], cx - 3, cy + 4]),
    ]);
    for (i, p) in offsets.iter().enumerate() {
        port(&mut ops, ports, i, p.x, p.y, i == n || i == n + 1);
    }
    ops
}

// Unknown and error apply to one group, not to all digits of the bus.
fn grouped(bits: &str, size: usize) -> String {
    bits.as_bytes()
        .rchunks(size)
        .rev()
        .map(|chunk| {
            if chunk.contains(&b'E') {
                'E'
            } else if chunk.contains(&b'x') {
                'x'
            } else if chunk.contains(&b'-') {
                '-'
            } else {
                let n = chunk
                    .iter()
                    .fold(0usize, |v, &b| v * 2 + usize::from(b == b'1'));
                char::from(b"0123456789abcdef"[n])
            }
        })
        .collect()
}

fn decimal(bits: &str, signed: bool) -> (String, usize) {
    let width = bits.len().clamp(1, 32);
    let digits = if signed {
        (1u64 << (width - 1)).ilog10() as usize + 2
    } else {
        ((1u64 << width) - 1).ilog10() as usize + 1
    };
    let text = match i64::from_str_radix(bits, 2) {
        Ok(n) if signed && bits.starts_with('1') => (n - (1i64 << width)).to_string(),
        Ok(n) => n.to_string(),
        Err(_) => "???".into(),
    };
    (text, digits)
}

fn probe(part: &Component, bits: &str) -> Vec<Op> {
    let radix = attr(part, "radix").unwrap_or("2");
    let (text, digits) = match radix {
        "10unsigned" | "10signed" => decimal(bits, radix == "10signed"),
        "8" => (grouped(bits, 3), bits.len().div_ceil(3)),
        "16" => (grouped(bits, 4), bits.len().div_ceil(4)),
        _ => (bits.to_owned(), bits.len()),
    };
    let w = digits.clamp(2, 8) as i32 * 10;
    let h = digits.div_ceil(8) as i32 * 20;
    let (x, y) = match attr(part, "facing") {
        Some("west") => (0, -h / 2),
        Some("north") => (-w / 2, 0),
        Some("south") => (-w / 2, -h),
        _ => (-w, -h / 2),
    };
    let mut ops = vec![
        json!(["C", "#ffffff"]),
        json!(["r", x + 5, y + 5, w - 10, h - 10]),
        json!(["C", "#808080"]),
        json!(["W", 1, 2, 0]),
        if bits.len() == 1 {
            json!(["O", x, y, w, h])
        } else {
            json!(["Q", x, y, w, h, 10, 10])
        },
        json!(["F", "Dialog", 0, 12]),
    ];
    if bits == "-" {
        ops.extend([
            json!(["W", 2, 1, 1]),
            json!(["L", x + 6, y + 10, x + 14, y + 10]),
        ]);
    } else if radix == "2" {
        for (i, digit) in text.chars().rev().enumerate() {
            let cx = if digits == 1 {
                x + w / 2
            } else {
                x + w - 5 - (i as i32 % 8) * 10
            };
            ops.push(json!(["T", digit, cx - 3, y + h - 5 - (i as i32 / 8) * 20]));
        }
    } else {
        ops.push(json!([
            "T",
            text,
            x + w / 2 - text_width(&text) / 2,
            y + h / 2 + 7
        ]));
    }
    label(&mut ops, part, x + w / 2, y - 6);
    ops.extend([json!(["C", color(bits)]), json!(["r", -3, -3, 6, 6])]);
    ops
}
