//! Standard SDK components in the absence of an original reader.
//! The document stores only explicit attributes. Derive the effective
//! defaults of the file's reader before asking the clocked model for pins.
use super::{Attrs, Kind, Library, Part, Result};
use crate::{evaluation::clocked, xml};
use logisim_core::{Arithmetic, Plexer};
use xmltree::Element;

mod ports;

struct Field {
    name: &'static str,
    default: &'static str,
    choices: &'static [&'static str],
}

const fn field(
    name: &'static str,
    default: &'static str,
    choices: &'static [&'static str],
) -> Field {
    Field {
        name,
        default,
        choices,
    }
}

pub(super) const BITS: &[&str] = &[
    "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17",
    "18", "19", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29", "30", "31", "32",
];
const LABEL_FONT: Field = field("labelfont", "Dialog plain 12", &[]);
const LABEL_COLOR: Field = field("labelcolor", "#000000", &[]);

pub(super) fn valid_style(key: &str, value: &str) -> bool {
    [LABEL_FONT, LABEL_COLOR]
        .iter()
        .any(|f| f.name == key && f.normalize(value).is_ok())
}

const DIRECTIONS: &[&str] = &["north", "south", "east", "west"];
const FACING: Field = field("facing", "east", DIRECTIONS);
const LABELED_SIDE: Field = field(
    "labelloc",
    "north",
    &["center", "north", "south", "east", "west"],
);
const FLAG: &[&str] = &["true", "false"];
const EDGE: Field = field("trigger", "rising", &["rising", "falling"]);
const WIDTH: Field = field("width", "8", BITS);
const POLARITY: &[&str] = &["high", "low"];

fn fields(kind: Kind, classic: bool, legacy: bool) -> Vec<Field> {
    let mut result = vec![];
    if matches!(
        kind,
        Kind::Register
            | Kind::Counter
            | Kind::Ram
            | Kind::Rom
            | Kind::FlipFlop(_)
            | Kind::Button
            | Kind::Led
            | Kind::Probe
            | Kind::ControlledBuffer
            | Kind::ControlledInverter
            | Kind::Parity(_)
    ) {
        result.extend([field("label", "", &[]), LABEL_FONT, LABEL_COLOR]);
    }
    match kind {
        Kind::Splitter => {
            let n = if classic { "2" } else { "4" };
            result.extend([
                FACING,
                field("fanout", n, BITS),
                field("incoming", n, BITS),
                field("appear", "left", &["left", "right", "center", "legacy"]),
            ]);
            if !legacy {
                result.push(field("order", "ascending", &["ascending", "descending"]));
            }
        }
        Kind::Probe => result.extend([
            FACING,
            field("labelloc", "north", DIRECTIONS),
            field("radix", "2", &["2", "8", "10signed", "10unsigned", "16"]),
        ]),
        Kind::BitExtender => result.extend([
            field("in_width", "8", BITS),
            field("out_width", "16", BITS),
            field("type", "zero", &["zero", "one", "sign", "input"]),
        ]),
        Kind::ControlledBuffer | Kind::ControlledInverter => {
            result.extend([
                FACING,
                field("width", "1", BITS),
                field("control", "right", &["right", "left"]),
                field("negatecontrol", "false", FLAG),
            ]);
            if kind == Kind::ControlledInverter {
                result.push(field("size", "20", &["20", "30"]));
            }
        }
        Kind::Parity(_) => result.extend([
            FACING,
            field("width", "1", BITS),
            field("inputs", "2", &BITS[1..]),
            field("size", "30", &["30", "50", "70"]),
            field("out", "01", &["01", "0Z", "Z1"]),
        ]),
        Kind::Plexer(p) => {
            let select_side = field("selloc", "bl", &["bl", "tr"]);
            let disabled = field("disabled", "Z", &["Z", "0"]);
            result.push(FACING);
            match p {
                Plexer::BitSelector => {
                    result.extend([WIDTH, field("group", "1", BITS), select_side])
                }
                Plexer::PriorityEncoder => {
                    result.extend([field("select", "3", &BITS[..5]), disabled]);
                    if !legacy {
                        result.push(field("noInputState", "Z", &["Z", "0"]));
                    }
                }
                Plexer::Multiplexer | Plexer::Demultiplexer | Plexer::Decoder => {
                    result.extend([
                        field("select", "1", &BITS[..5]),
                        select_side,
                        field("enable", "true", FLAG),
                        disabled,
                    ]);
                    if p != Plexer::Decoder {
                        result.push(field("width", "1", BITS));
                    }
                    if p != Plexer::Multiplexer {
                        result.push(field("tristate", "false", FLAG));
                    }
                }
                Plexer::DisplayDecoder => unreachable!(),
            }
        }
        Kind::Button => result.extend([field("color", "#ffffff", &[]), FACING, LABELED_SIDE]),
        Kind::Led => result.extend([
            field("color", "#f00000", &[]),
            field("offcolor", "#404040", &[]),
            field("active", "true", FLAG),
            field("facing", "west", DIRECTIONS),
            LABELED_SIDE,
        ]),
        Kind::SevenSegment | Kind::HexDisplay => {
            result.extend([
                field("color", "#f00000", &[]),
                field("offcolor", "#dcdcdc", &[]),
                field("bg", "#ffffff", &[]),
            ]);
            if kind == Kind::SevenSegment {
                result.push(field("active", "true", FLAG));
            }
        }
        Kind::DotMatrix => result.extend([
            field("matrixcols", "5", BITS),
            field("matrixrows", "7", BITS),
            field("inputtype", "column", &["column", "row", "select"]),
            field("dotshape", "square", &["circle", "square"]),
            field("persist", "0", &[]),
            field("color", "#00ff00", &[]),
            field("offcolor", "#404040", &[]),
        ]),
        Kind::Text => result.extend([
            field("text", "", &[]),
            field("font", "Dialog plain 12", &[]),
            field("color", "#000000", &[]),
            field("halign", "center", &["left", "right", "center"]),
            field("valign", "base", &["top", "base", "bottom", "center"]),
        ]),
        Kind::Register => result.extend([WIDTH, EDGE, field("Select", "low", POLARITY)]),
        Kind::Counter => result.extend([
            WIDTH,
            EDGE,
            field("max", "0xff", &[]),
            field("ongoal", "wrap", &["wrap", "stay", "continue", "load"]),
            field(
                "behavior",
                if classic { "old" } else { "new" },
                &["new", "old"],
            ),
        ]),
        Kind::FlipFlop(_) => {
            result.extend([
                EDGE,
                field("NewFFLayout", if classic { "false" } else { "true" }, FLAG),
                field("NegatePresetClear", "false", FLAG),
                field(
                    "Pre/Clr Positions",
                    if classic { "LEGACY" } else { "ABOVE_BELOW" },
                    &["ABOVE_BELOW", "BELOW_ABOVE", "LEGACY"],
                ),
            ]);
            if legacy {
                result.push(field("enable", "false", &["false"]));
            }
        }
        Kind::Ram | Kind::Rom => {
            result.extend([
                field("addrWidth", "8", &BITS[1..16]),
                field("dataWidth", "8", BITS),
                field("Select", if classic { "high" } else { "low" }, POLARITY),
            ]);
            if !legacy {
                result.push(field(
                    "simpleMode",
                    if classic && kind == Kind::Ram {
                        "false"
                    } else {
                        "true"
                    },
                    FLAG,
                ));
            }
            if kind == Kind::Ram {
                // Never interpret a missing bus attribute as separate.
                result.push(field("bus", "combined", &["separate"]));
            } else {
                // The original reader supplies an empty 8 x 8 image when
                // contents are absent, even for a different address width.
                result.push(field("contents", "addr/data: 8 8\n0\n", &[]));
            }
        }
        Kind::Arithmetic(a) => {
            result.push(WIDTH);
            match a {
                Arithmetic::Comparator => result.push(field(
                    "mode",
                    "twosComplement",
                    &["twosComplement", "unsigned"],
                )),
                Arithmetic::Shifter => {
                    result.push(field("shift", "ll", &["ll", "lr", "ar", "rl", "rr"]))
                }
                Arithmetic::BitAdder => result.push(field("inputs", "1", BITS)),
                Arithmetic::BitFinder => {
                    result.push(field("type", "low1", &["low1", "high1", "low0", "high0"]))
                }
                _ => {}
            }
        }
        _ => unreachable!(),
    }
    result
}

fn forced_in_classic(kind: Kind, name: &str) -> bool {
    matches!(
        name,
        "behavior" | "NewFFLayout" | "NegatePresetClear" | "Pre/Clr Positions"
    ) || (name == "Select" && matches!(kind, Kind::Rom | Kind::Ram))
}

fn unsigned(value: &str) -> Option<u32> {
    if let Some(hex) = value
        .strip_prefix("0x")
        .or_else(|| value.strip_prefix("0X"))
    {
        u32::from_str_radix(hex, 16).ok()
    } else {
        value.parse().ok()
    }
}

fn valid_font(value: &str) -> bool {
    let mut parts = value.rsplitn(3, ' ');
    parts
        .next()
        .is_some_and(|s| s.parse::<u8>().is_ok_and(|n| n > 0 && n.to_string() == s))
        && matches!(
            parts.next(),
            Some("plain" | "bold" | "italic" | "bolditalic")
        )
        && matches!(
            parts.next(),
            Some("Dialog" | "DialogInput" | "Monospaced" | "Serif" | "SansSerif")
        )
}

impl Field {
    fn normalize(&self, value: &str) -> Result<String> {
        let invalid = || format!("无法确认属性 {}", self.name);
        let canonical = match self.name {
            "width" | "dataWidth" | "addrWidth" | "inputs" | "incoming" | "fanout" | "in_width"
            | "out_width" | "select" | "matrixcols" | "matrixrows" | "group" => {
                value.parse::<u8>().map_err(|_| invalid())?.to_string()
            }
            "max" => format!("0x{:x}", unsigned(value).ok_or_else(invalid)?),
            "persist" => value
                .parse::<u32>()
                .ok()
                .filter(|n| *n <= i32::MAX as u32)
                .ok_or_else(invalid)?
                .to_string(),
            "color" | "labelcolor" | "offcolor" | "bg" => {
                if !(value.len() == 7 || (value.len() == 9 && !value.ends_with("ff")))
                    || !value.starts_with('#')
                    || !value[1..].bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err(invalid());
                }
                if value.bytes().any(|b| b.is_ascii_uppercase()) {
                    return Err(format!("请使用小写颜色值 {}", value.to_ascii_lowercase()));
                }
                value.into()
            }
            "label" | "text" => {
                if value.chars().any(|c| {
                    (c < ' ' && !matches!(c, '\n' | '\t' | '\r'))
                        || matches!(c, '\u{fffe}' | '\u{ffff}')
                }) || value.len() > 65536
                    || (self.name == "label" && value.chars().count() > 256)
                {
                    return Err(invalid());
                }
                // XML attribute text containing a line break and only
                // whitespace is discarded on loading. A bare CR survives.
                if value.contains('\n') && value.trim_matches(['\n', '\t', ' ', '\r']).is_empty() {
                    String::new()
                } else {
                    value.replace('\t', " ")
                }
            }
            "labelfont" | "font" if !valid_font(value) => return Err(invalid()),
            _ => value.into(),
        };
        if !self.choices.is_empty() && !self.choices.contains(&canonical.as_str()) {
            return Err(format!(
                "不支持 {}={}，可用值为 {}",
                self.name,
                value,
                self.choices.join(", ")
            ));
        }
        Ok(canonical)
    }
}

impl Library {
    pub(super) fn standard_part(
        &self,
        group: &str,
        kind: Kind,
        name: &str,
        attrs: &Attrs,
        requested: &Attrs,
    ) -> Result<Part> {
        if self.revision.custom_component_tools() {
            return Err("使用了自定义工具默认值".into());
        }
        if kind == Kind::Ram && attrs.get("bus").map(String::as_str) != Some("separate") {
            return Err("仅支持读写分离总线，请明确指定 bus=\"separate\"，其他总线需要原版".into());
        }
        let schema = fields(kind, self.classic, self.legacy);
        let mut effective: Attrs = schema
            .iter()
            .map(|f| (f.name.into(), f.default.into()))
            .collect();
        // Width-dependent keys are validated only once the base schema is
        // known. XML attribute order must not change an assignment.
        let indexed = match kind {
            Kind::Splitter => Some("bit"),
            Kind::Parity(_) => Some("negate"),
            _ => None,
        };
        let mut assignments = vec![];
        for (key, value) in attrs {
            if let Some(suffix) = indexed.and_then(|prefix| key.strip_prefix(prefix)) {
                let index = suffix
                    .parse::<u8>()
                    .ok()
                    .filter(|i| i.to_string() == suffix)
                    .ok_or_else(|| format!("无效属性 {key}"))?;
                assignments.push((key, value, index));
                continue;
            }
            let f = schema
                .iter()
                .find(|f| f.name == key)
                .ok_or_else(|| format!("无法确认属性 {key}"))?;
            let value = f.normalize(value)?;
            // ITA migrates these in a classic file even when the XML says
            // otherwise. Refuse edits that would change meaning on reload.
            if self.classic && value != f.default && forced_in_classic(kind, key) {
                return Err(format!(
                    "旧格式会覆盖属性 {key}，请使用 {} 或另存为 2.16 格式",
                    f.default
                ));
            }
            effective.insert(key.clone(), value);
        }
        match kind {
            Kind::Splitter => {
                let fanout: u8 = effective["fanout"].parse().map_err(|_| "无效分支数")?;
                let incoming: u8 = effective["incoming"].parse().map_err(|_| "无效输入位宽")?;
                // A previous fanout can leave assignments which no longer fit.
                // For those entries ITA keeps the initial distribution. Omitting
                // them entirely would instead apply the XML reader's bit defaults.
                let mut defaults = logisim_core::Splitter {
                    fanout,
                    ..Default::default()
                };
                defaults.distribute(
                    incoming,
                    effective.get("order").is_some_and(|v| v == "descending"),
                );
                for (key, value, i) in assignments {
                    let stored = !requested.contains_key(key) && i < 32;
                    if i >= incoming {
                        if stored {
                            continue;
                        }
                        return Err(format!("分线器 {key} 超出位宽"));
                    }
                    let target = match value.as_str() {
                        "none" => "none".to_string(),
                        _ => match value.parse::<u8>() {
                            Ok(n) if n < fanout => n.to_string(),
                            Ok(n) if n < 32 && stored => defaults.mapping[usize::from(i)]
                                .ok_or("无效位映射")?
                                .to_string(),
                            _ => return Err(format!("分线器 {key} 超出分支范围")),
                        },
                    };
                    effective.insert(key.clone(), target);
                }
            }
            Kind::Parity(_) => {
                let inputs: u8 = effective["inputs"].parse().map_err(|_| "无效输入数")?;
                for i in 0..inputs {
                    effective.insert(format!("negate{i}"), "false".into());
                }
                for (key, value, i) in assignments {
                    if i >= inputs && i < 32 && !requested.contains_key(key) {
                        continue;
                    }
                    if i >= inputs || !FLAG.contains(&value.as_str()) {
                        return Err(format!("无效输入反相属性 {key}"));
                    }
                    effective.insert(key.clone(), value.clone());
                }
            }
            _ => {}
        }
        if kind == Kind::Counter {
            let width = unsigned(&effective["width"]).ok_or("无效位宽")?;
            let max = unsigned(&effective["max"]).ok_or("无效计数上限")?;
            // An omitted limit always reads as 0xff. Oversized explicit
            // limits depend on the order in which ITA sets max and width.
            if attrs.contains_key("max") && max > u32::MAX >> (32 - width) {
                return Err("计数上限超出位宽".into());
            }
        }
        let mut part = vibe_circuit_document::Component {
            id: String::new(),
            name: name.into(),
            library: None,
            location: crate::Point { x: 0, y: 0 },
            attributes: effective.clone(),
        };
        if kind == Kind::Rom {
            if let Some(image) = attrs.get("contents") {
                let address = effective["addrWidth"].parse().map_err(|_| "无效地址位宽")?;
                let width = effective["dataWidth"].parse().map_err(|_| "无效数据位宽")?;
                let words = crate::rom_words(image, address, width)?;
                effective.insert("contents".into(), crate::encode_rom(&words, address, width));
            } else {
                part.attributes.remove("contents");
            }
        }
        let (spec, editor_ports) = clocked::editor_layout(&self.revision, &part, group)?;
        if kind == Kind::Splitter {
            for i in 0..spec.bits {
                let value = spec.splitter.mapping[i as usize]
                    .map_or_else(|| "none".into(), |n| n.to_string());
                effective.insert(format!("bit{i}"), value);
            }
        }
        Ok(Part {
            spec,
            editor_ports,
            attrs: effective,
            child_pins: vec![],
            legacy: self.legacy,
        })
    }
}

fn attribute<'a>(name: &str, value: &str, options: impl IntoIterator<Item = &'a str>) -> Element {
    let choices = options
        .into_iter()
        .map(|v| {
            xml(
                "option",
                &[("value", v.into()), ("label", v.into())],
                vec![],
            )
        })
        .collect();
    xml(
        "attribute",
        &[
            ("name", name.into()),
            ("value", value.into()),
            ("label", name.into()),
            ("editable", "true".into()),
        ],
        choices,
    )
}

impl Part {
    pub(super) fn standard_fields(&self, classic: bool) -> Vec<Element> {
        let kind = self.spec.kind;
        let mut result: Vec<_> = fields(kind, classic, self.legacy)
            .into_iter()
            .map(|f| {
                let choices =
                    f.choices.iter().copied().filter(|&v| {
                        !classic || !forced_in_classic(kind, f.name) || v == f.default
                    });
                attribute(f.name, &self.attrs[f.name], choices)
            })
            .collect();
        if kind == Kind::Splitter {
            let choices: Vec<_> = std::iter::once("none".to_string())
                .chain((0..self.spec.splitter.fanout).map(|v| v.to_string()))
                .collect();
            for i in 0..self.spec.bits {
                let name = format!("bit{i}");
                result.push(attribute(
                    &name,
                    &self.attrs[&name],
                    choices.iter().map(String::as_str),
                ));
            }
        }
        if matches!(kind, Kind::Parity(_)) {
            for i in 0..self.spec.parity.inputs {
                let name = format!("negate{i}");
                result.push(attribute(&name, &self.attrs[&name], FLAG.iter().copied()));
            }
        }
        result
    }
}
