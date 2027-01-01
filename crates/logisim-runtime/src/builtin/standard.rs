//! Standard SDK components in the absence of an original reader.
//! The document stores only explicit attributes. Derive the effective
//! defaults of the file's reader before asking the clocked model for pins.
use super::{Attrs, Kind, Library, Part, Result};
use crate::{evaluation::clocked, xml};
use logisim_core::Arithmetic;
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

const FLAG: &[&str] = &["true", "false"];
const EDGE: Field = field("trigger", "rising", &["rising", "falling"]);
const WIDTH: Field = field("width", "8", BITS);
const POLARITY: &[&str] = &["high", "low"];

fn fields(kind: Kind, classic: bool, legacy: bool) -> Vec<Field> {
    let mut result = vec![];
    if !matches!(kind, Kind::Arithmetic(_)) {
        result.extend([field("label", "", &[]), LABEL_FONT, LABEL_COLOR]);
    }
    match kind {
        Kind::Button => result.extend([
            field("color", "#ffffff", &[]),
            field("facing", "east", &["north", "south", "east", "west"]),
            field(
                "labelloc",
                "north",
                &["center", "north", "south", "east", "west"],
            ),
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
            "width" | "dataWidth" | "addrWidth" | "inputs" => {
                value.parse::<u8>().map_err(|_| invalid())?.to_string()
            }
            "max" => format!("0x{:x}", unsigned(value).ok_or_else(invalid)?),
            "color" | "labelcolor" => {
                if value.len() != 7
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
            "label" if !super::valid_label(value) => {
                return Err(invalid());
            }
            "label" => value.replace('\t', " "),
            "labelfont" if !valid_font(value) => return Err(invalid()),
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
        for (key, value) in attrs {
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
        Ok(Part {
            spec,
            editor_ports,
            attrs: effective,
            child_pins: vec![],
            legacy: self.legacy,
        })
    }
}

impl Part {
    pub(super) fn standard_fields(&self, classic: bool) -> Vec<Element> {
        let kind = self.spec.kind;
        fields(kind, classic, self.legacy)
            .into_iter()
            .map(|f| {
                let choices = f
                    .choices
                    .iter()
                    .copied()
                    .filter(|&v| !classic || !forced_in_classic(kind, f.name) || v == f.default)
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
                        ("name", f.name.into()),
                        ("value", self.attrs[f.name].clone()),
                        ("label", f.name.into()),
                        ("editable", "true".into()),
                    ],
                    choices,
                )
            })
            .collect()
    }
}
