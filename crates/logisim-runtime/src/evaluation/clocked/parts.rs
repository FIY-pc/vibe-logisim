//! Decode only the electrical subset admitted by the clocked runner.
//! Tool defaults affect placement. Existing parts use their own attributes.
use super::{Device, Terminal};
use crate::Result;
use logisim_core::{
    Arithmetic, Component, Extension, Facing, Gate, GateSize, Kind, MatrixInput, Plexer, Point,
    Shift, SplitAppearance, Trigger,
};
use vibe_circuit_document::Component as Placed;

fn facing(value: &str) -> Result<Facing> {
    Facing::ALL
        .into_iter()
        .find(|f| f.name().eq_ignore_ascii_case(value))
        .ok_or("无法确定元件方向".into())
}

fn rom(text: &str, address: u8, data: u8) -> Result<logisim_core::MemoryContents> {
    let mut tokens = text.split_whitespace();
    if tokens.next() != Some("addr/data:")
        || tokens.next().and_then(|s| s.parse().ok()) != Some(address)
        || tokens.next().and_then(|s| s.parse().ok()) != Some(data)
    {
        return Err("ROM 内容与位宽不一致".into());
    }
    let mut words = vec![];
    for token in tokens {
        let (count, value) = match token.split_once('*') {
            Some((n, v)) => (n.parse::<usize>().map_err(|_| "无效 ROM 重复次数")?, v),
            None => (1, token),
        };
        if count == 0 || count > (1usize << address) - words.len() {
            return Err("ROM 内容超出容量".into());
        }
        words.resize(
            words.len() + count,
            u32::from_str_radix(value, 16).map_err(|_| "无效 ROM 字")?,
        );
    }
    super::super::model::memory_image(&words, data)
}

pub(super) fn read(p: &Placed, library: &str, bank: Option<&str>) -> Result<Device> {
    let attr = |name: &str| p.attributes.get(name).map(String::as_str);
    let width = |name: &str| {
        attr(name)
            .and_then(|s| s.parse::<u8>().ok())
            .filter(|v| (1..=32).contains(v))
            .ok_or_else(|| format!("无效位宽 {name}"))
    };
    let level = || match attr("Select") {
        Some("low") => Ok(false),
        Some("high") => Ok(true),
        _ => Err("未知片选极性"),
    };
    let kind = match (library, p.name.as_str()) {
        ("#Wiring", "Pin") => Kind::Pin,
        ("#Wiring", "Tunnel") => Kind::Tunnel,
        ("#Wiring", "Probe") => Kind::Probe,
        ("#Wiring", "Clock") => Kind::Clock,
        ("#Wiring", "Ground") => Kind::Ground,
        ("#Wiring", "Power") => Kind::Power,
        ("#Wiring", "Constant") => Kind::Constant,
        ("#Wiring", "Splitter") => Kind::Splitter,
        ("#Wiring", "Bit Extender") => Kind::BitExtender,
        ("#Memory", "Register") => Kind::Register,
        ("#Memory", "Counter") => Kind::Counter,
        ("#Memory", "ROM") => Kind::Rom,
        ("#Memory", "RAM") => Kind::Ram,
        ("#Arithmetic", name) => Kind::Arithmetic(match name {
            "Comparator" => Arithmetic::Comparator,
            "Shifter" => Arithmetic::Shifter,
            "Adder" => Arithmetic::Adder,
            "Subtractor" => Arithmetic::Subtractor,
            "Multiplier" => Arithmetic::Multiplier,
            "Divider" => Arithmetic::Divider,
            _ => return Err("不支持的算术元件".into()),
        }),
        ("#Gates", name) => Kind::Gate(
            Gate::ALL
                .into_iter()
                .find(|g| g.name() == name)
                .ok_or("不支持的逻辑门")?,
        ),
        ("#Plexers", "Multiplexer") => Kind::Plexer(Plexer::Multiplexer),
        ("#Plexers", "Demultiplexer") => Kind::Plexer(Plexer::Demultiplexer),
        ("#I/O", "DotMatrix") => Kind::DotMatrix,
        ("#I/O", "Button") => Kind::Button,
        ("#I/O", "LED") => Kind::Led,
        ("#I/O", "Hex Digit Display") => Kind::HexDisplay,
        ("#Base", "Text") => Kind::Text,
        (desc, "RegisterFile")
            if Some(desc) == bank
                && desc.starts_with("jar#")
                && attr("trigger") == Some("rising") =>
        {
            return Ok(Device::Bank);
        }
        _ => return Err(format!("不支持的元件 {}", p.name)),
    };
    let mut c = Component::new(kind, Point::ZERO);
    c.label = attr("label").unwrap_or("").into();
    c.facing = facing(attr("facing").unwrap_or("east"))?;
    c.bits = if attr("width").is_some() {
        width("width")?
    } else {
        1
    };
    match kind {
        Kind::Pin => {
            if attr("pull").unwrap_or("none") != "none" {
                return Err("不支持带拉电阻的引脚".into());
            }
            c.output = attr("output") == Some("true");
            c.pin.three_state = attr("tristate") != Some("false");
        }
        Kind::DotMatrix => {
            if attr("inputtype") != Some("column") || attr("persist") != Some("0") {
                return Err("仅支持无余辉的按列输入点阵".into());
            }
            c.io.matrix_input = MatrixInput::Columns;
            c.io.matrix_columns = width("matrixcols")?;
            c.io.matrix_rows = width("matrixrows")?;
        }
        Kind::Constant => {
            let value = attr("value").unwrap_or("0x1");
            c.constant =
                u32::from_str_radix(value.strip_prefix("0x").ok_or("需要十六进制常量")?, 16)
                    .map_err(|_| "无效常量")?;
        }
        Kind::Clock => {
            for (key, dst) in [
                ("highDuration", &mut c.sequential.high_ticks),
                ("lowDuration", &mut c.sequential.low_ticks),
            ] {
                *dst = attr(key)
                    .unwrap_or("1")
                    .parse()
                    .ok()
                    .filter(|n| (1..=1_000_000).contains(n))
                    .ok_or("无效时钟周期")?;
            }
        }
        Kind::BitExtender => {
            c.bits = width("out_width")?;
            c.input_bits = width("in_width")?;
            c.extension = match attr("type") {
                Some("zero") => Extension::Zero,
                Some("sign") => Extension::Sign,
                _ => return Err("不支持的位扩展".into()),
            };
        }
        Kind::Splitter => {
            c.bits = width("incoming")?;
            c.splitter.fanout = width("fanout")?;
            c.splitter.appearance = match attr("appear") {
                Some("center") => SplitAppearance::Center,
                Some("right") => SplitAppearance::Right,
                Some("left") => SplitAppearance::Left,
                _ => return Err("无法确定分线器外观".into()),
            };
            for i in 0..c.bits {
                c.splitter.mapping[i as usize] = match attr(&format!("bit{i}")) {
                    Some("none") => None,
                    Some(v) => Some(
                        v.parse()
                            .ok()
                            .filter(|&n| n < c.splitter.fanout)
                            .ok_or("分线器支路越界")?,
                    ),
                    None => return Err("缺少分线器位映射".into()),
                };
            }
        }
        Kind::Gate(g) => {
            if attr("out").unwrap_or("01") != "01" {
                return Err("不支持三态门".into());
            }
            c.gate_options.size = match (g.unary(), attr("size")) {
                (true, Some("20")) | (false, Some("30")) => GateSize::Narrow,
                (false, Some("50")) => GateSize::Medium,
                _ => return Err("未支持的门尺寸".into()),
            };
            if !g.unary() {
                let count = width("inputs")?;
                let mut mask = 0u32;
                for i in 0..count {
                    if attr(&format!("negate{i}")) == Some("true") {
                        mask |= 1 << i;
                    }
                }
                if count > Gate::MAX_INPUTS
                    && g == Gate::Or
                    && mask == 0
                    && c.facing == Facing::East
                    && c.gate_options.size == GateSize::Narrow
                {
                    return Ok(Device::WideOr(c.bits, count));
                }
                if !(2..=Gate::MAX_INPUTS).contains(&count) {
                    return Err("逻辑门输入数超出范围".into());
                }
                c.gate_options.inputs = count;
                c.gate_options.negated = mask as u8;
                c.gate_options.xor_odd = attr("xor").unwrap_or("odd") == "odd";
            }
        }
        Kind::Plexer(plexer) => {
            if plexer == Plexer::Demultiplexer && attr("tristate") != Some("false") {
                return Err("不支持三态解复用器".into());
            }
            if attr("enable") != Some("false") {
                return Err("仅支持无使能的选择器".into());
            }
            c.plexing.select_bits = width("select")?;
            if c.plexing.select_bits > 5 {
                return Err("选择位宽超出范围".into());
            }
            c.plexing.top_right = match attr("selloc") {
                Some("bl") => false,
                Some("tr") => true,
                _ => return Err("选择端位置未知".into()),
            };
        }
        Kind::Arithmetic(Arithmetic::Comparator) => {
            c.arithmetic.signed = match attr("mode") {
                Some("twosComplement") => true,
                Some("unsigned") => false,
                _ => return Err("比较器模式未知".into()),
            };
        }
        Kind::Arithmetic(Arithmetic::Shifter) => {
            c.arithmetic.shift = match attr("shift") {
                Some("ll") => Shift::LogicalLeft,
                Some("lr") => Shift::LogicalRight,
                Some("ar") => Shift::ArithmeticRight,
                _ => return Err("移位器模式未知".into()),
            };
        }
        Kind::Register | Kind::Counter => {
            c.sequential.trigger = match attr("trigger") {
                Some("rising") => Trigger::Rising,
                Some("falling") => Trigger::Falling,
                _ => return Err("不支持该触发方式".into()),
            };
            if kind == Kind::Counter {
                if attr("behavior") != Some("old") || attr("ongoal") != Some("wrap") {
                    return Err("计数器模式未知".into());
                }
                c.sequential.counter_old = true;
                c.sequential.counter_max = attr("max")
                    .and_then(|s| s.strip_prefix("0x"))
                    .and_then(|s| u32::from_str_radix(s, 16).ok())
                    .ok_or("计数上限未知")?;
            } else {
                c.sequential.select_high = level()?;
            }
        }
        Kind::Rom | Kind::Ram => {
            c.bits = width("dataWidth")?;
            c.memory.address_bits = width("addrWidth")?;
            if !(2..=16).contains(&c.memory.address_bits) {
                return Err("存储器容量超限".into());
            }
            c.memory.select_high = level()?;
            if kind == Kind::Rom {
                c.memory.contents = rom(
                    attr("contents").ok_or("未提供 ROM 镜像")?,
                    c.memory.address_bits,
                    c.bits,
                )?;
            } else {
                if attr("bus") != Some("separate") {
                    return Err("仅支持读写数据分离的 RAM".into());
                }
                c.memory.interface = logisim_core::MemoryInterface::Separate;
                c.memory.simple = false;
            }
        }
        _ => {}
    }
    Ok(Device::Part(Box::new(c)))
}

// Terminal order here is the simulator's. The additional RAM load input
// controls the output independently of the store enable.
impl Device {
    pub(super) fn terminals(&self) -> Vec<Terminal> {
        match self {
            Self::Part(c) => {
                let mut ports: Vec<_> = c
                    .ports()
                    .into_iter()
                    .enumerate()
                    .map(|(i, p)| (p, c.port_width(i)))
                    .collect();
                if c.kind == Kind::Ram {
                    ports.push((Point::new(-50, 40), Some(1)));
                }
                ports
            }
            Self::WideOr(bits, count) => {
                let n = i32::from(*count);
                std::iter::once((Point::ZERO, Some(*bits)))
                    .chain((0..n).map(|i| {
                        let slot = i - n / 2;
                        let y = slot + i32::from(n % 2 == 0 && slot >= 0);
                        (Point::new(-30, 10 * y), Some(*bits))
                    }))
                    .collect()
            }
            Self::Bank => [
                (-160, -10, 32),
                (0, -50, 32),
                (0, 50, 32),
                (-120, 90, 1),
                (-160, 80, 1),
                (-90, 90, 5),
                (-50, 90, 5),
                (-30, 90, 5),
            ]
            .map(|(x, y, w)| (Point::new(x, y), Some(w)))
            .into(),
            Self::Instance { pins, .. } => pins
                .iter()
                .map(|(_, at, bits)| (*at, Some(*bits)))
                .collect(),
        }
    }
}
