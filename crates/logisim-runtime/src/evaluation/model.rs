//! The worker sends the effective factory, settings and ordered bit nets
//! after loading the document. The XML may omit defaults and the repaired
//! wires need not match the document's segments one-to-one.
use super::Result;
use logisim_core::{
    Arithmetic, BitSearch, Component, Extension, FlipFlop, Gate, Kind, Parity, Plexer, Point,
    Shift, Trigger,
};
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Netlist {
    pub runtime_version: String,
    pub runtime_jar_sha256: String,
    pub circuits: BTreeMap<String, Vec<Part>>,
}

#[derive(Deserialize)]
pub(super) struct Part {
    pub id: String,
    pub child: Option<String>,
    pub factory: String,
    pub name: String,
    pub attrs: BTreeMap<String, String>,
    pub ends: Vec<End>,
}

#[derive(Clone, Deserialize)]
pub(super) struct End {
    pub pin: Option<String>,
    pub direction: String,
    pub bits: Vec<u32>,
}

impl Part {
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.get(name).map(String::as_str)
    }

    fn width(&self, name: &str) -> Result<u8> {
        self.attr(name)
            .and_then(|value| value.parse().ok())
            .filter(|width| (1..=32).contains(width))
            .ok_or_else(|| format!("{} 的位宽超出加速范围", self.name))
    }

    fn inversions(&self, count: usize) -> Result<u32> {
        let mut bits = 0;
        for i in 0..count {
            match self.attr(&format!("negate{i}")) {
                Some("true") => bits |= 1 << i,
                Some("false") => (),
                _ => return Err("无法确定门输入极性".into()),
            }
        }
        Ok(bits)
    }

    /// Use class identity, not a user-chosen name such as "Pin".
    pub fn component(&self, position: Point) -> Result<Option<Component>> {
        let kind = match self.factory.strip_prefix("com.cburch.logisim.") {
            Some("std.wiring.Pin") => Kind::Pin,
            Some(
                "std.wiring.Tunnel" | "std.wiring.Probe" | "circuit.Splitter" | "std.base.Text",
            ) => return Ok(None),
            Some("std.wiring.Clock") => Kind::Clock,
            Some("std.memory.DFlipFlop") => Kind::FlipFlop(FlipFlop::D),
            Some("std.memory.TFlipFlop") => Kind::FlipFlop(FlipFlop::T),
            Some("std.memory.JKFlipFlop") => Kind::FlipFlop(FlipFlop::Jk),
            Some("std.memory.SRFlipFlop") => Kind::FlipFlop(FlipFlop::Sr),
            Some("std.memory.Counter") => Kind::Counter,
            Some("std.memory.Register") => Kind::Register,
            Some("std.wiring.Constant") => Kind::Constant,
            Some("std.wiring.Power") => Kind::Power,
            Some("std.wiring.Ground") => Kind::Ground,
            Some("std.plexers.Multiplexer") => Kind::Plexer(Plexer::Multiplexer),
            Some("std.plexers.Demultiplexer") => Kind::Plexer(Plexer::Demultiplexer),
            Some("std.plexers.Decoder") => Kind::Plexer(Plexer::Decoder),
            Some("std.plexers.BitSelector") => Kind::Plexer(Plexer::BitSelector),
            Some("std.wiring.BitExtender") => Kind::BitExtender,
            Some("std.arith.BitAdder") => Kind::Arithmetic(Arithmetic::BitAdder),
            Some("std.arith.BitFinder") => Kind::Arithmetic(Arithmetic::BitFinder),
            Some("std.arith.Multiplier") => Kind::Arithmetic(Arithmetic::Multiplier),
            Some("std.arith.Divider") => Kind::Arithmetic(Arithmetic::Divider),
            Some("std.arith.Shifter") => Kind::Arithmetic(Arithmetic::Shifter),
            Some("std.arith.Comparator") => Kind::Arithmetic(Arithmetic::Comparator),
            Some("std.arith.Adder") => Kind::Arithmetic(Arithmetic::Adder),
            Some("std.arith.Subtractor") => Kind::Arithmetic(Arithmetic::Subtractor),
            Some("std.arith.Negator") => Kind::Arithmetic(Arithmetic::Negator),
            Some("std.gates.NotGate") => Kind::Gate(Gate::Not),
            Some("std.gates.Buffer") => Kind::Gate(Gate::Buffer),
            // The two native factories share a class. The factory name
            // distinguishes them and is independent of the user's label.
            Some("std.gates.ControlledBuffer") => match self.name.as_str() {
                "Controlled Buffer" => Kind::ControlledBuffer,
                "Controlled Inverter" => Kind::ControlledInverter,
                _ => return Err("无法确认受控门类型".into()),
            },
            Some("std.gates.OddParityGate") => Kind::Parity(Parity::Odd),
            Some("std.gates.EvenParityGate") => Kind::Parity(Parity::Even),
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
            Kind::Clock => {
                let duration = |key| {
                    self.attr(key)
                        .and_then(|v| v.parse().ok())
                        .filter(|v| (1..=1_000_000).contains(v))
                        .ok_or("时钟周期无法确定")
                };
                c.sequential.high_ticks = duration("highDuration")?;
                c.sequential.low_ticks = duration("lowDuration")?;
            }
            Kind::Register | Kind::FlipFlop(_) | Kind::Counter => {
                if kind == Kind::Register {
                    c.sequential.select_high = match self.attr("Select") {
                        Some("high") => true,
                        Some("low") => false,
                        _ => return Err("无法确定寄存器片选极性".into()),
                    };
                } else if kind == Kind::Counter {
                    if self.attr("behavior") != Some("new") || self.attr("ongoal") != Some("wrap") {
                        return Err("此计数器模式需要原版仿真".into());
                    }
                    c.sequential.counter_max = self
                        .attr("max")
                        .and_then(|s| s.strip_prefix("0x"))
                        .and_then(|s| u32::from_str_radix(s, 16).ok())
                        .filter(|&max| max == u32::MAX >> (32 - c.bits))
                        .ok_or("自定义计数上限需要原版仿真")?;
                } else {
                    if self.attr("enable") == Some("true") {
                        return Err("带使能端的触发器需要原版仿真".into());
                    }
                    c.sequential.negate_controls = match self.attr("NegatePresetClear") {
                        Some("true") => true,
                        Some("false") => false,
                        _ => return Err("无法确定异步控制极性".into()),
                    };
                }
                c.sequential.trigger = match self.attr("trigger") {
                    Some("rising") => Trigger::Rising,
                    Some("falling") => Trigger::Falling,
                    _ => return Err("电平触发需要原版仿真".into()),
                };
            }
            Kind::Constant => {
                let raw = self.attr("value").ok_or("缺少常量值")?;
                c.constant = match raw.strip_prefix("0x") {
                    Some(hex) => u32::from_str_radix(hex, 16),
                    None => raw.parse(),
                }
                .map_err(|_| "无法识别常量值")?;
            }
            Kind::BitExtender => {
                c.input_bits = self.width("in_width")?;
                c.extension = match self.attr("type") {
                    Some("zero") => Extension::Zero,
                    Some("one") => Extension::One,
                    Some("sign") => Extension::Sign,
                    Some("input") => Extension::Input,
                    _ => return Err("无法确定位扩展方式".into()),
                };
            }
            Kind::Arithmetic(Arithmetic::Shifter) => {
                c.arithmetic.shift = match self.attr("shift") {
                    Some("ll") => Shift::LogicalLeft,
                    Some("lr") => Shift::LogicalRight,
                    Some("ar") => Shift::ArithmeticRight,
                    Some("rl") => Shift::RotateLeft,
                    Some("rr") => Shift::RotateRight,
                    _ => return Err("无法确定移位方式".into()),
                };
                // For other widths an encoded shift may exceed the word.
                if c.bits == 1 || !c.bits.is_power_of_two() {
                    return Err("此移位器位宽需要原版仿真".into());
                }
            }
            Kind::Arithmetic(Arithmetic::BitAdder) => {
                c.bits = self.width("width")?;
                c.arithmetic.bit_inputs = self.width("inputs")?;
            }
            Kind::Arithmetic(Arithmetic::BitFinder) => {
                c.bits = self.width("width")?;
                c.arithmetic.search = match self.attr("type") {
                    Some("low1") => BitSearch::LowestOne,
                    Some("high1") => BitSearch::HighestOne,
                    Some("low0") => BitSearch::LowestZero,
                    Some("high0") => BitSearch::HighestZero,
                    _ => return Err("无法确定位搜索方式".into()),
                };
            }
            Kind::Plexer(Plexer::BitSelector) => {
                c.bits = self.width("width")?;
                c.plexing.group_bits = self.width("group")?;
            }
            Kind::Arithmetic(Arithmetic::Comparator) => {
                c.arithmetic.signed = match self.attr("mode") {
                    Some("unsigned") => false,
                    Some("twosComplement") => true,
                    _ => return Err("无法确定比较模式".into()),
                };
            }
            Kind::Plexer(_) => {
                c.plexing.select_bits = self
                    .attr("select")
                    .and_then(|v| v.parse().ok())
                    .filter(|v| (1..=5).contains(v))
                    .ok_or("选择位数超出加速范围")?;
                c.plexing.enable = match self.attr("enable") {
                    Some("false") => false,
                    Some("true") => true,
                    _ => return Err("无法确定使能模式".into()),
                };
                c.plexing.disabled_zero = self.attr("disabled") == Some("0");
                if (c.plexing.enable && !c.plexing.disabled_zero)
                    || self.attr("tristate") == Some("true")
                {
                    return Err("三态选择器需要原版仿真".into());
                }
            }
            Kind::ControlledBuffer | Kind::ControlledInverter => {
                c.bus.negate_control = match self.attr("negatecontrol") {
                    Some("true") => true,
                    Some("false") => false,
                    _ => return Err("无法确定三态使能极性".into()),
                };
            }
            Kind::Parity(_) => {
                let count = self.ends.len() - 1;
                if self.attr("out") != Some("01") || !(2..=32).contains(&count) {
                    return Err("奇偶校验门的输出或输入数量需要原版仿真".into());
                }
                c.parity.inputs = count as u8;
                c.parity.negated = self.inversions(count)?;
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
                    c.gate_options.negated = self.inversions(count)? as u8;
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

    /// The native runtime indexes ports by factory, logisim-core by role.
    /// Direction, width and the compiled sources are checked again later.
    pub fn order(&self, c: &Component, ends: &mut [End]) -> Result<()> {
        match c.kind {
            Kind::FlipFlop(ff) => {
                // Data(s), Q, /Q, CLR, PRE, CLK -> Q, /Q, CLK, data(s), PRE, CLR
                let data = 1 + usize::from(ff.paired());
                if ends.len() != data + 5 {
                    return Err("触发器端口数量不同".into());
                }
                ends[..data + 2].rotate_left(data);
                ends[2..].rotate_right(1);
                ends[data + 3..].swap(0, 1);
            }
            Kind::Counter if ends.len() == 9 => {
                // Move CLR after PRE, leaving EN last.
                ends[3..8].rotate_left(1);
            }
            Kind::Register if ends.len() == 7 => {
                // Q, D, CLK, CLR, EN, CS, PRE -> Q, D, CLK, EN, CS, PRE, CLR
                ends[3..].rotate_left(1);
            }
            Kind::Arithmetic(Arithmetic::Comparator) if ends.len() == 5 => {
                // A, B, greater, equal, less -> equal, A, B, greater, less
                ends[..4].rotate_right(1);
            }
            Kind::Arithmetic(
                Arithmetic::Adder
                | Arithmetic::Subtractor
                | Arithmetic::Multiplier
                | Arithmetic::Divider,
            ) if ends.len() == 5 => ends[..3].rotate_right(1),
            Kind::Arithmetic(Arithmetic::Negator) if ends.len() == 2 => ends.swap(0, 1),
            Kind::Arithmetic(Arithmetic::Shifter) if ends.len() == 3 => ends.rotate_right(1),
            Kind::Arithmetic(Arithmetic::BitFinder) if ends.len() == 3 => ends.rotate_left(1),
            Kind::Arithmetic(Arithmetic::BitAdder) | Kind::Plexer(Plexer::BitSelector) => (),
            Kind::Plexer(kind) => {
                let count = 1 << c.plexing.select_bits;
                let control = 1 + usize::from(c.plexing.enable);
                let data = usize::from(kind != Plexer::Decoder);
                if ends.len() != count + control + data {
                    return Err("选择器端口数量不同".into());
                }
                ends.rotate_left(count);
                ends[..control + data].rotate_right(data);
            }
            Kind::Arithmetic(_) => return Err("算术元件端口数量不同".into()),
            _ => (),
        }
        Ok(())
    }
}
