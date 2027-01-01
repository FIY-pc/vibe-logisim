//! Decode only the electrical subset admitted by the clocked runner.
//! Tool defaults affect placement. Existing parts use their own attributes.
use super::{Device, Terminal};
use crate::Result;
use logisim_core::{
    Arithmetic, BitSearch, Component, ControlPosition, CounterOverflow, Extension, Facing,
    FlipFlop, Gate, GateSize, Kind, MatrixInput, Parity, Plexer, Point, Shift, SplitAppearance,
    Trigger,
};
use vibe_circuit_document::{Component as Placed, Revision};

/// The ITA importers migrate a 2.7.1 file on load. Several of those
/// conversions take precedence over an explicit newer attribute.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Reader {
    Classic,
    Legacy,
    Current,
}

impl Reader {
    pub(super) fn of(source: &Revision) -> Result<Self> {
        match source.source_version().as_deref() {
            Some("2.7.1") => Ok(Self::Classic),
            Some(v) if v.starts_with("2.15.") => Ok(Self::Legacy),
            Some(v) if v.starts_with("2.16.") => Ok(Self::Current),
            _ => Err("此文件的 Logisim 版本需要原版兼容运行时确认".into()),
        }
    }
}

pub(super) fn facing(value: &str) -> Result<Facing> {
    Facing::ALL
        .into_iter()
        .find(|f| f.name().eq_ignore_ascii_case(value))
        .ok_or("无法确定元件方向".into())
}

fn rom(text: &str, address: u8, data: u8) -> Result<logisim_core::MemoryContents> {
    let words = crate::rom_words(text, address, data)?;
    super::super::model::memory_image(&words, data)
}

/// These factories have both a clocked solver model and an SDK edit schema.
/// Adding a new solver model alone must not opt it into editing.
pub(crate) fn standard_tools(group: &str) -> &'static [Kind] {
    match group {
        "#Memory" => &[
            Kind::Register,
            Kind::Counter,
            Kind::Rom,
            Kind::Ram,
            Kind::FlipFlop(FlipFlop::D),
            Kind::FlipFlop(FlipFlop::T),
            Kind::FlipFlop(FlipFlop::Jk),
            Kind::FlipFlop(FlipFlop::Sr),
        ],
        "#Arithmetic" => &[
            Kind::Arithmetic(Arithmetic::Adder),
            Kind::Arithmetic(Arithmetic::Subtractor),
            Kind::Arithmetic(Arithmetic::Multiplier),
            Kind::Arithmetic(Arithmetic::Divider),
            Kind::Arithmetic(Arithmetic::Negator),
            Kind::Arithmetic(Arithmetic::Comparator),
            Kind::Arithmetic(Arithmetic::Shifter),
            Kind::Arithmetic(Arithmetic::BitAdder),
            Kind::Arithmetic(Arithmetic::BitFinder),
        ],
        "#Wiring" => &[Kind::Splitter, Kind::Probe, Kind::BitExtender],
        "#Gates" => &[
            Kind::ControlledBuffer,
            Kind::ControlledInverter,
            Kind::Parity(Parity::Odd),
            Kind::Parity(Parity::Even),
        ],
        "#Plexers" => &[
            Kind::Plexer(Plexer::Multiplexer),
            Kind::Plexer(Plexer::Demultiplexer),
            Kind::Plexer(Plexer::Decoder),
            Kind::Plexer(Plexer::PriorityEncoder),
            Kind::Plexer(Plexer::BitSelector),
        ],
        "#I/O" => &[
            Kind::Button,
            Kind::Led,
            Kind::HexDisplay,
            Kind::SevenSegment,
            Kind::DotMatrix,
        ],
        "#Base" => &[Kind::Text],
        _ => &[],
    }
}

pub(crate) fn factory_name(k: Kind) -> &'static str {
    match k {
        Kind::Arithmetic(a) => a.file_name(),
        Kind::Plexer(p) => p.file_name(),
        Kind::DotMatrix => "DotMatrix",
        _ => k.name(),
    }
}

pub(crate) fn standard_kind(group: &str, name: &str) -> Option<Kind> {
    standard_tools(group)
        .iter()
        .copied()
        .find(|&k| factory_name(k) == name)
}

pub(super) fn read(
    p: &Placed,
    library: &str,
    bank: Option<&str>,
    reader: Reader,
) -> Result<Device> {
    // Contact geometry remains editable even if propagation requires ITA.
    let attr = |key: &str| p.attributes.get(key).map(String::as_str);
    let device = read_layout(p, library, bank, reader)?;
    let Device::Part(c) = &device else {
        return Ok(device);
    };
    match c.kind {
        Kind::DotMatrix
            if attr("inputtype").unwrap_or("column") != "column"
                || attr("persist").unwrap_or("0") != "0" =>
        {
            return Err("仅支持无余辉的按列输入点阵".into());
        }
        Kind::Parity(_) if attr("out").unwrap_or("01") != "01" => {
            return Err("不支持三态奇偶校验门".into());
        }
        // A classic file can be opened in its own reader or imported into
        // ITA. Incomplete descending mappings have different meanings.
        Kind::Splitter
            if reader == Reader::Classic
                && attr("order") == Some("descending")
                && (c.splitter.fanout..c.bits).any(|i| attr(&format!("bit{i}")).is_none()) =>
        {
            return Err("此版本的分线器省略了降序位映射".into());
        }
        _ => {}
    }
    Ok(device)
}

pub(super) fn read_layout(
    p: &Placed,
    library: &str,
    bank: Option<&str>,
    reader: Reader,
) -> Result<Device> {
    let classic = reader == Reader::Classic;
    let attr = |name: &str| p.attributes.get(name).map(String::as_str);
    let width = |name: &str, default: u8| {
        attr(name)
            .map_or(Some(default), |s| s.parse::<u8>().ok())
            .filter(|v| (1..=32).contains(v))
            .ok_or_else(|| format!("无效位宽 {name}"))
    };
    let level = || match attr("Select") {
        None | Some("low") => Ok(false),
        Some("high") => Ok(true),
        _ => Err("未知片选极性"),
    };
    let inversions = |count: u8| {
        (0..count).fold(0u32, |mask, i| {
            if attr(&format!("negate{i}")) == Some("true") {
                mask | (1 << i)
            } else {
                mask
            }
        })
    };
    let kind = match (library, p.name.as_str()) {
        ("#Wiring", "Pin") => Kind::Pin,
        ("#Wiring", "Tunnel") => Kind::Tunnel,
        ("#Wiring", "Clock") => Kind::Clock,
        ("#Wiring", "Ground") => Kind::Ground,
        ("#Wiring", "Power") => Kind::Power,
        ("#Wiring", "Constant") => Kind::Constant,
        ("#Arithmetic", _) => standard_kind(library, &p.name).ok_or("不支持的算术元件")?,
        ("#Wiring" | "#Memory" | "#Plexers" | "#Base", _) => {
            standard_kind(library, &p.name).ok_or("高速引擎暂不支持此元件")?
        }
        ("#Gates", name) => standard_kind(library, name)
            .or_else(|| {
                Gate::ALL
                    .into_iter()
                    .find(|g| g.name() == name)
                    .map(Kind::Gate)
            })
            .ok_or("不支持的逻辑门")?,
        (desc, "RegisterFile")
            if Some(desc) == bank
                && desc.starts_with("jar#")
                && attr("trigger") == Some("rising") =>
        {
            return Ok(Device::Bank(Point::new(p.location.x, p.location.y)));
        }
        (desc, "RegisterFile") if Some(desc) == bank => {
            return Err("新版仅支持上升沿写入的寄存器堆".into());
        }
        (desc, _) if desc.starts_with("jar#") || desc.starts_with("file#") => {
            return Err("该扩展库的这个元件需要原版仿真".into());
        }
        ("#I/O", "Keyboard") => return Err("接收键盘文本输入需要原版仿真".into()),
        ("#I/O", name) => standard_kind(library, name).ok_or("高速引擎暂不支持此元件")?,
        _ => return Err("高速引擎暂不支持此元件".into()),
    };
    let mut c = Component::new(kind, Point::new(p.location.x, p.location.y));
    c.label = attr("label")
        .unwrap_or(if kind == Kind::Tunnel { "tunnel" } else { "" })
        .into();
    c.facing = facing(attr("facing").unwrap_or("east"))?;
    c.bits = width(
        "width",
        match kind {
            Kind::Register
            | Kind::Counter
            | Kind::Arithmetic(_)
            | Kind::Plexer(Plexer::BitSelector) => 8,
            _ => 1,
        },
    )?;
    match kind {
        Kind::SevenSegment => c.facing = Facing::East,
        Kind::Pin => {
            if attr("pull").unwrap_or("none") != "none" {
                return Err("不支持带拉电阻的引脚".into());
            }
            c.output = attr("output") == Some("true");
            c.pin.three_state = attr("tristate") != Some("false");
        }
        Kind::DotMatrix => {
            c.io.matrix_input = match attr("inputtype").unwrap_or("column") {
                "column" => MatrixInput::Columns,
                "row" => MatrixInput::Rows,
                "select" => MatrixInput::Select,
                _ => return Err("未知点阵输入方式".into()),
            };
            c.io.matrix_columns = width("matrixcols", 5)?;
            c.io.matrix_rows = width("matrixrows", 7)?;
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
            c.bits = width("out_width", 16)?;
            c.input_bits = width("in_width", 8)?;
            c.extension = match attr("type") {
                None | Some("zero") => Extension::Zero,
                Some("one") => Extension::One,
                Some("input") => Extension::Input,
                Some("sign") => Extension::Sign,
                _ => return Err("不支持的位扩展".into()),
            };
        }
        Kind::Splitter => {
            let default = if classic { 2 } else { 4 };
            c.bits = width("incoming", default)?;
            c.splitter.fanout = width("fanout", default)?;
            c.splitter.appearance = match attr("appear") {
                Some("center") => SplitAppearance::Center,
                Some("legacy") => SplitAppearance::Legacy,
                Some("right") => SplitAppearance::Right,
                None | Some("left") => SplitAppearance::Left,
                _ => return Err("无法确定分线器外观".into()),
            };
            // The factory distributes the bits first. When reading XML it
            // then supplies bit i -> branch i for each omitted assignment
            // that fits. Higher bits keep their factory distribution.
            let descending = match attr("order") {
                None | Some("ascending") => false,
                Some("descending") => reader != Reader::Legacy,
                _ => return Err("无法确定分线器位顺序".into()),
            };
            c.splitter.distribute(c.bits, descending);
            for i in 0..c.bits {
                let branch = &mut c.splitter.mapping[i as usize];
                *branch = match attr(&format!("bit{i}")) {
                    Some("none") => None,
                    Some(v) => Some(
                        v.parse()
                            .ok()
                            .filter(|&n| n < c.splitter.fanout)
                            .ok_or("分线器支路越界")?,
                    ),
                    None if i < c.splitter.fanout => Some(i),
                    None => continue,
                };
            }
        }
        Kind::ControlledBuffer | Kind::ControlledInverter => {
            c.bus.control_left = match attr("control") {
                Some("left") => true,
                None | Some("right") => false,
                _ => return Err("控制端位置未知".into()),
            };
            c.bus.negate_control = attr("negatecontrol") == Some("true");
            if kind == Kind::ControlledInverter {
                c.bus.size = match attr("size") {
                    None | Some("20") => GateSize::Narrow,
                    Some("30") => GateSize::Wide,
                    _ => return Err("不支持此受控反相器尺寸".into()),
                };
            }
        }
        Kind::Parity(_) => {
            c.parity.inputs = width("inputs", 2)?;
            if c.parity.inputs < 2 {
                return Err("奇偶校验门至少需要两个输入".into());
            }
            c.parity.size = match attr("size") {
                None | Some("30") => GateSize::Narrow,
                Some("50") => GateSize::Medium,
                Some("70") => GateSize::Wide,
                _ => return Err("不支持此奇偶校验门尺寸".into()),
            };
            c.parity.negated = inversions(c.parity.inputs);
        }
        Kind::Gate(g) => {
            if attr("out").unwrap_or("01") != "01" {
                return Err("不支持三态门".into());
            }
            c.gate_options.size = match (g.unary(), attr("size")) {
                (true, None) if classic && g == Gate::Not => GateSize::Wide,
                (false, None) if classic => GateSize::Medium,
                (_, None) | (true, Some("20")) | (false, Some("30")) => GateSize::Narrow,
                (false, Some("50")) => GateSize::Medium,
                (true, Some("30")) | (false, Some("70")) => GateSize::Wide,
                _ => return Err("未支持的门尺寸".into()),
            };
            if !g.unary() {
                let count = width("inputs", if classic { 5 } else { 2 })?;
                let mask = inversions(count);
                if count > Gate::MAX_INPUTS && matches!(g, Gate::Or | Gate::And) {
                    // Large gates use one grid step per input. Negation
                    // follows world order, even when the symbol is rotated.
                    let mut offsets = vec![Point::ZERO];
                    for i in 0..count {
                        let slot = i32::from(i) - i32::from(count / 2);
                        let step = slot + i32::from(count.is_multiple_of(2) && slot >= 0);
                        let at = 10 * step;
                        let depth = c.gate_depth() + 10 * i32::from(mask & (1 << i) != 0);
                        offsets.push(match c.facing {
                            Facing::East => Point::new(-depth, at),
                            Facing::West => Point::new(depth, at),
                            Facing::North => Point::new(at, depth),
                            Facing::South => Point::new(at, -depth),
                        });
                    }
                    return Ok(Device::WideGate {
                        gate: g,
                        bits: c.bits,
                        negated: mask,
                        offsets,
                    });
                }
                if !(2..=Gate::MAX_INPUTS).contains(&count) {
                    return Err("逻辑门输入数超出范围".into());
                }
                c.gate_options.inputs = count;
                c.gate_options.negated = mask as u8;
                c.gate_options.xor_odd = match attr("xor") {
                    None => reader == Reader::Legacy,
                    Some("odd") => true,
                    Some("1") => false,
                    _ => return Err("未知的异或模式".into()),
                };
            }
        }
        Kind::Plexer(plexer) => {
            if matches!(plexer, Plexer::Demultiplexer | Plexer::Decoder) {
                c.plexing.three_state = match attr("tristate") {
                    None | Some("false") => false,
                    Some("true") => true,
                    _ => return Err("选择器的三态输出设置未知".into()),
                };
            }
            c.plexing.enable = match plexer {
                Plexer::BitSelector => false,
                Plexer::PriorityEncoder => true,
                _ => match attr("enable") {
                    Some("false") => false,
                    None | Some("true") => true,
                    _ => return Err("选择器使能端设置未知".into()),
                },
            };
            c.plexing.disabled_zero = match attr("disabled") {
                None | Some("Z") => false,
                Some("0") => true,
                _ => return Err("选择器禁用时的输出设置未知".into()),
            };
            if plexer == Plexer::PriorityEncoder && reader != Reader::Legacy {
                c.plexing.no_input_zero = match attr("noInputState") {
                    None | Some("Z") => false,
                    Some("0") => true,
                    _ => return Err("优先编码器无输入时的输出设置未知".into()),
                };
            }
            if plexer == Plexer::BitSelector {
                c.plexing.group_bits = width("group", 1)?;
            }
            c.plexing.select_bits = width(
                "select",
                if plexer == Plexer::PriorityEncoder {
                    3
                } else {
                    1
                },
            )?;
            if c.plexing.select_bits > 5 {
                return Err("选择位宽超出范围".into());
            }
            c.plexing.top_right = match attr("selloc") {
                None | Some("bl") => false,
                Some("tr") => true,
                _ => return Err("选择端位置未知".into()),
            };
        }
        Kind::Arithmetic(Arithmetic::BitAdder) => c.arithmetic.bit_inputs = width("inputs", 1)?,
        Kind::Arithmetic(Arithmetic::BitFinder) => {
            c.arithmetic.search = match attr("type") {
                None | Some("low1") => BitSearch::LowestOne,
                Some("high1") => BitSearch::HighestOne,
                Some("low0") => BitSearch::LowestZero,
                Some("high0") => BitSearch::HighestZero,
                _ => return Err("查找目标位设置未知".into()),
            };
        }
        Kind::Arithmetic(Arithmetic::Comparator) => {
            c.arithmetic.signed = match attr("mode") {
                None | Some("twosComplement") => true,
                Some("unsigned") => false,
                _ => return Err("比较器模式未知".into()),
            };
        }
        Kind::Arithmetic(Arithmetic::Shifter) => {
            c.arithmetic.shift = match attr("shift") {
                None | Some("ll") => Shift::LogicalLeft,
                Some("lr") => Shift::LogicalRight,
                Some("ar") => Shift::ArithmeticRight,
                Some("rl") => Shift::RotateLeft,
                Some("rr") => Shift::RotateRight,
                _ => return Err("移位器模式未知".into()),
            };
        }
        Kind::Register | Kind::Counter | Kind::FlipFlop(_) => {
            c.sequential.trigger = match attr("trigger") {
                None | Some("rising") => Trigger::Rising,
                Some("falling") => Trigger::Falling,
                Some("high") => return Err("高电平触发需要原版仿真".into()),
                Some("low") => return Err("低电平触发需要原版仿真".into()),
                _ => return Err("不支持该触发方式".into()),
            };
            if let Kind::FlipFlop(_) = kind {
                if attr("enable") == Some("true") {
                    return Err("带使能端的触发器需要原版仿真".into());
                }
                c.sequential.new_layout = !classic && attr("NewFFLayout") != Some("false");
                c.sequential.negate_controls =
                    !classic && attr("NegatePresetClear") == Some("true");
                c.sequential.controls = match (classic, attr("Pre/Clr Positions")) {
                    (true, _) | (_, Some("LEGACY")) => ControlPosition::Legacy,
                    (_, None | Some("ABOVE_BELOW")) => ControlPosition::AboveBelow,
                    (_, Some("BELOW_ABOVE")) => ControlPosition::BelowAbove,
                    _ => return Err("触发器的预置和清零端口位置未知".into()),
                };
                // The compact symbol in the core always uses the two
                // bottom pins. ITA can place them above and below it.
                if !c.sequential.new_layout && c.sequential.controls != ControlPosition::Legacy {
                    return Err("高速引擎暂不支持旧式触发器的上下预置和清零端口".into());
                }
            } else if kind == Kind::Counter {
                c.sequential.counter_old = classic
                    || match attr("behavior") {
                        Some("old") => true,
                        None | Some("new") => false,
                        _ => return Err("计数器模式未知".into()),
                    };
                c.sequential.counter_overflow = match attr("ongoal") {
                    None | Some("wrap") => CounterOverflow::Wrap,
                    Some("stay") => CounterOverflow::Stay,
                    Some("continue") => CounterOverflow::Continue,
                    Some("load") => CounterOverflow::Load,
                    _ => return Err("计数器溢出行为未知".into()),
                };
                // Even with a different width the native reader supplies 0xff.
                c.sequential.counter_max = attr("max")
                    .unwrap_or("0xff")
                    .strip_prefix("0x")
                    .and_then(|s| u32::from_str_radix(s, 16).ok())
                    .ok_or("计数上限未知")?;
            } else {
                c.sequential.select_high = level()?;
            }
        }
        Kind::Rom | Kind::Ram => {
            c.bits = width("dataWidth", 8)?;
            c.memory.address_bits = width("addrWidth", 8)?;
            if !(2..=16).contains(&c.memory.address_bits) {
                return Err("存储器容量超限".into());
            }
            c.memory.select_high = classic || level()?;
            if kind == Kind::Rom {
                if let Some(contents) = attr("contents") {
                    c.memory.contents = rom(contents, c.memory.address_bits, c.bits)?;
                }
            } else {
                if attr("bus") != Some("separate") {
                    return Err("高速引擎只支持读写数据分离的 RAM".into());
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
                    .local_ports()
                    .into_iter()
                    .enumerate()
                    .map(|(i, p)| (c.facing.transform(p), c.port_width(i)))
                    .collect();
                if c.kind == Kind::Ram {
                    ports.push((Point::new(-50, 40), Some(1)));
                }
                ports
            }
            Self::WideGate { bits, offsets, .. } => offsets
                .iter()
                .map(|&offset| (offset, Some(*bits)))
                .collect(),
            Self::Bank(_) => [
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
