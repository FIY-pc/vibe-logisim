//! Read the actual storage, including registers that are not currently
//! selected by either read port. Word zero is the hardwired constant.
use crate::builtin::color;
use logisim_core::Value as Word;
use serde_json::{Value, json};

fn cell(i: i32) -> (i32, i32) {
    (-135 + 75 * (i / 16), -88 + 10 * (i % 16))
}

pub(super) fn draw(words: &[Option<Word>], ports: &[String]) -> Vec<Value> {
    if words.len() != 32 || ports.len() != 8 {
        return vec![];
    }
    let mut ops = vec![
        json!(["C", "#ffffff"]),
        json!(["q", -160, -90, 160, 180, 10, 10]),
        json!(["C", "#000000"]),
        json!(["W", 2, 1, 1]),
        json!(["Q", -160, -90, 160, 180, 10, 10]),
        json!(["L", -159, 77, -156, 80]),
        json!(["L", -159, 83, -156, 80]),
    ];
    // The clock triangle is the only terminal without an additional dot.
    for (port, shape, x, y) in [
        (5, "r", -90, 90),
        (0, "r", -160, -10),
        (3, "r", -120, 90),
        (6, "r", -50, 90),
        (1, "o", 0, -50),
        (7, "r", -30, 90),
        (2, "o", 0, 50),
    ] {
        ops.push(json!(["C", color(&ports[port])]));
        ops.push(json!([shape, x - 3, y - 3, 6, 6]));
    }
    ops.extend([
        json!(["C", "#000000"]),
        json!(["F", "Dialog", 0, 9]),
        json!(["T", "W", -158, -5]),
        json!(["T", "A", -8, -45]),
        json!(["T", "B", -8, 55]),
        json!(["F", "Dialog", 0, 12]),
        json!(["T", "WE", -129, 85]),
        json!(["T", "rW", -98, 85]),
        json!(["T", "rA", -56, 85]),
        json!(["T", "rB", -36, 85]),
        json!(["C", "#808080"]),
        json!(["W", 1, 1, 1]),
    ]);
    for i in 0..32 {
        let (x, y) = cell(i);
        ops.push(json!(["R", x, y, 50, 10]));
    }
    ops.extend([json!(["C", "#000000"]), json!(["F", "Dialog", 0, 9])]);
    for i in 0..32 {
        let (x, y) = cell(i);
        let offset = if i < 10 { 11 } else { 16 };
        ops.push(json!(["T", format!("${i}"), x - offset, y + 9]));
    }
    ops.extend([
        json!(["C", "#c0c0c0"]),
        json!(["r", -134, -87, 49, 9]),
        json!(["C", "#000000"]),
    ]);
    for (i, word) in words.iter().enumerate() {
        let (x, y) = cell(i as i32);
        let label = word
            .and_then(Word::number)
            .map_or_else(|| "xxxxxxxx".into(), |v| format!("{v:08x}"));
        ops.push(json!(["T", label, x + 5, y + 9]));
    }
    ops
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_columns_show_storage_at_full_width() {
        let mut words = [Some(Word::known(32, 0)); 32];
        words[31] = Some(Word::known(32, 0x8000abcd));
        let ops = draw(&words, &vec!["0".into(); 8]);
        assert!(ops.contains(&json!(["T", "00000000", -130, -79])));
        assert!(ops.contains(&json!(["T", "8000abcd", -55, 71])));
        assert!(ops.contains(&json!(["T", "$31", -76, 71])));
    }
}
