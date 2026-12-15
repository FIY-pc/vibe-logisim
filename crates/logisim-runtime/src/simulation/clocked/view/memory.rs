//! The memory symbol shows up to four rows, scrolling only when the active
//! address leaves the visible range. Read compiled storage, never ROM text.
use super::{
    Clocked, Component, attr,
    instruments::{body, clock, label, port},
};
use crate::builtin::text_width;
use serde_json::{Value as Op, json};

use std::collections::BTreeMap;

// Follow address changes between pictures. The scroll position belongs to
// the memory instance, so switching focus must not move the selected row.
#[derive(Default)]
pub(in crate::simulation::clocked) struct Windows(BTreeMap<Vec<String>, BTreeMap<String, Cursor>>);

struct Cursor {
    first: u32,
    columns: u32,
    disabled: u32,
    selected: Option<u32>,
}

impl Cursor {
    fn follow(&mut self, sim: &Clocked, path: &[String], id: &str) {
        let number = |i| sim.port(path, id, i).and_then(logisim_core::Value::number);
        self.selected = if number(2) == Some(self.disabled) {
            None
        } else {
            number(1)
        };
        if let Some(address) = self.selected {
            let row = address / self.columns;
            self.first =
                (self.first / self.columns).clamp(row.saturating_sub(3), row) * self.columns;
        }
    }
}

impl Windows {
    pub(in crate::simulation::clocked) fn follow(&mut self, sim: &Clocked) {
        for (path, cursors) in &mut self.0 {
            for (id, cursor) in cursors {
                cursor.follow(sim, path, id);
            }
        }
    }
}

pub(super) struct Page {
    first: u32,
    selected: Option<u32>,
    words: Vec<Option<u32>>,
    columns: u32,
    address_digits: usize,
    data_digits: usize,
}

impl Page {
    pub(super) fn new(part: &Component) -> Self {
        // The clocked compiler checks both widths before creating the view.
        let width = |key| {
            attr(part, key)
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(8)
        };
        let address_bits = width("addrWidth").clamp(2, 16);
        let address_digits = address_bits.div_ceil(4);
        let data_digits = width("dataWidth").clamp(1, 32).div_ceil(4);
        // A four-digit address uses part of the space otherwise available
        // for data. Keep the native power-of-two number of words per row.
        let columns = if address_digits > 3 {
            if data_digits <= 2 { 2 } else { 1 }
        } else {
            8 / data_digits.next_power_of_two()
        };
        Self {
            first: 0,
            selected: None,
            words: vec![None; (columns * 4).min(1 << address_bits)],
            columns: columns as u32,
            address_digits,
            data_digits,
        }
    }

    pub(super) fn observe(
        &mut self,
        sim: &Clocked,
        path: &[String],
        part: &Component,
        windows: &mut Windows,
    ) -> bool {
        let cursors = windows.0.entry(path.to_vec()).or_default();
        let cursor = cursors.entry(part.id.clone()).or_insert_with(|| Cursor {
            first: 0,
            columns: self.columns,
            disabled: u32::from(attr(part, "Select") == Some("low")),
            selected: None,
        });
        cursor.follow(sim, path, &part.id);
        let mut changed = self.selected != cursor.selected || self.first != cursor.first;
        self.selected = cursor.selected;
        self.first = cursor.first;
        for (i, word) in self.words.iter_mut().enumerate() {
            let next = sim.memory(path, &part.id, self.first + i as u32);
            changed |= next != *word;
            *word = next;
        }
        changed
    }

    pub(super) fn draw(&self, part: &Component, ports: &[String]) -> Vec<Op> {
        let mut ops = body(-140, -40, 140, 80);
        let (left, width) = if self.address_digits > 3 {
            (-80, 65)
        } else {
            (-100, 80)
        };
        let cell = width / self.columns as i32;
        ops.extend([
            json!(["W", 1, 1, 1]),
            json!(["R", left, -35, width, 60]),
            json!(["F", "Dialog", 0, 12]),
        ]);
        for (i, word) in self.words.iter().enumerate() {
            let address = self.first + i as u32;
            let x = left + (i as u32 % self.columns) as i32 * cell;
            let y = -23 + (i as u32 / self.columns) as i32 * 15;
            if x == left {
                let addr = format!("{address:0digits$x}", digits = self.address_digits);
                ops.extend([
                    json!(["C", "#808080"]),
                    json!(["T", addr, x - 2 - text_width(&addr), y]),
                ]);
            }
            ops.push(json!(["C", "#000000"]));
            if self.selected == Some(address) {
                ops.extend([json!(["r", x, y - 12, cell, 15]), json!(["C", "#ffffff"])]);
            }
            let text = match word {
                Some(value) => format!("{value:0digits$x}", digits = self.data_digits),
                None => "x".repeat(self.data_digits),
            };
            ops.push(json!(["T", text, x + cell / 2 - text_width(&text) / 2, y]));
        }
        port(&mut ops, ports, 0, 0, 0, true);
        port(&mut ops, ports, 1, -140, 0, false);
        ops.extend([
            json!(["C", "#000000"]),
            json!(["T", "D", -13, 5]),
            json!(["T", "A", -136, 5]),
        ]);
        port(&mut ops, ports, 2, -90, 40, false);
        ops.extend([json!(["C", "#808080"]), json!(["T", "sel", -98, 36])]);
        if part.name == "RAM" {
            clock(&mut ops, -70, 40);
            for (index, x, text, u) in [
                (3, -50, "ld", -55),
                (4, -30, "clr", -37),
                (6, -110, "str", -117),
            ] {
                port(&mut ops, ports, index, x, 40, false);
                ops.extend([json!(["C", "#808080"]), json!(["T", text, u, 36])]);
            }
            port(&mut ops, ports, 7, -140, 20, false);
            ops.extend([json!(["C", "#000000"]), json!(["T", "D", -136, 25])]);
        }
        label(&mut ops, part, -70, -47);
        ops
    }
}
