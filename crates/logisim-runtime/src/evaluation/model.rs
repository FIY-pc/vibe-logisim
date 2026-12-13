//! The worker sends the effective factory, settings and ordered bit nets
//! after loading the document. The XML may omit defaults and the repaired
//! wires need not match the document's segments one-to-one.
use super::Result;
use logisim_core::{Component, Gate, Kind, Point};
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Sheet {
    pub runtime_version: String,
    pub runtime_jar_sha256: String,
    pub components: Vec<Part>,
}

#[derive(Deserialize)]
pub(super) struct Part {
    pub id: String,
    pub factory: String,
    pub name: String,
    pub attrs: BTreeMap<String, String>,
    pub ends: Vec<End>,
}

#[derive(Deserialize)]
pub(super) struct End {
    pub direction: String,
    pub bits: Vec<u32>,
}

impl Part {
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.get(name).map(String::as_str)
    }

    /// Use class identity, not a user-chosen name such as "Pin".
    pub fn component(&self, position: Point) -> Result<Option<Component>> {
        let kind = match self.factory.strip_prefix("com.cburch.logisim.") {
            Some("std.wiring.Pin") => Kind::Pin,
            Some("std.wiring.Tunnel" | "circuit.Splitter" | "std.base.Text") => return Ok(None),
            Some("std.wiring.Constant") => Kind::Constant,
            Some("std.wiring.Power") => Kind::Power,
            Some("std.wiring.Ground") => Kind::Ground,
            Some("std.gates.NotGate") => Kind::Gate(Gate::Not),
            Some("std.gates.Buffer") => Kind::Gate(Gate::Buffer),
            Some("std.gates.AndGate") => Kind::Gate(Gate::And),
            Some("std.gates.OrGate") => Kind::Gate(Gate::Or),
            Some("std.gates.NandGate") => Kind::Gate(Gate::Nand),
            Some("std.gates.NorGate") => Kind::Gate(Gate::Nor),
            Some("std.gates.XorGate") => Kind::Gate(Gate::Xor),
            Some("std.gates.XnorGate") => Kind::Gate(Gate::Xnor),
            _ => return Err(format!("{} 需要原版仿真", self.name)),
        };
        let mut c = Component::new(kind, position);
        let first = self.ends.first().ok_or("缺少元件端口")?;
        c.bits = u8::try_from(first.bits.len()).map_err(|_| "不支持的位宽")?;
        if !(1..=32).contains(&c.bits) {
            return Err("端口位宽尚未确定".into());
        }
        match kind {
            Kind::Pin => {
                c.label = self.attr("label").unwrap_or_default().into();
                c.output = first.direction == "input";
            }
            Kind::Constant => {
                let raw = self.attr("value").ok_or("缺少常量值")?;
                c.constant = match raw.strip_prefix("0x") {
                    Some(hex) => u32::from_str_radix(hex, 16),
                    None => raw.parse(),
                }
                .map_err(|_| "无法识别常量值")?;
            }
            Kind::Gate(gate) => {
                if self.attr("out") != Some("01") {
                    return Err("三态门需要原版仿真".into());
                }
                let count = self.ends.len() - 1;
                if !gate.unary() {
                    if !(2..=usize::from(Gate::MAX_INPUTS)).contains(&count) {
                        return Err("门输入数超出加速范围".into());
                    }
                    c.gate_options.inputs = count as u8;
                    for i in 0..count {
                        match self.attr(&format!("negate{i}")) {
                            Some("true") => c.gate_options.negated |= 1 << i,
                            Some("false") => (),
                            _ => return Err("无法确定门输入极性".into()),
                        }
                    }
                }
                if matches!(gate, Gate::Xor | Gate::Xnor) {
                    c.gate_options.xor_odd = match self.attr("xor") {
                        Some("1") => false,
                        Some("odd") => true,
                        _ => return Err("无法确定异或模式".into()),
                    };
                }
            }
            _ => (),
        }
        Ok(Some(c))
    }
}
