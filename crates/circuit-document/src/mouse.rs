//! Mouse metadata belongs to a bank of four Wiring sources. Only X carries the
//! mapping for the pair, so validate Y against the final, atomic edit.
//!
//! Version 2 uses east-facing zero constants spaced 30 circuit units apart.
//! Version 1 keeps its original Pin interface to avoid moving parent wires.
//! X and Y use their widths (1–32). Buttons and valid use 5 and 1.
//! On X, minX/maxX and minY/maxY are the inclusive start/end pairs from
//! left to right and top to bottom. Defaults are 0 and 255. Either pair
//! can be reversed. A negative endpoint selects two’s complement.
//! A pad rectangle is relative to X in circuit units. An attachment uses
//! a display's screenId and a rectangle in logical screen pixels.
use crate::{Edit, Error, Point, Result, display::valid_screen_id, editing, splice::Tree};
use serde::{Deserialize, Deserializer};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const KEY: &str = "vibeMouse";
type Attributes = BTreeMap<String, String>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pad {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Attachment {
    screen_id: String,
    x: u16,
    y: u16,
    width: u16,
    height: u16,
}

// An absent field uses its default. An explicit null is not an integer,
// string or rectangle and would disable recognition in the editor.
pub(crate) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

// Serde also accepts positional arrays for structs, but the editor only
// recognises named rectangles. Require a JSON object on the wire.
fn rectangle<'de, D: Deserializer<'de>, T: serde::de::DeserializeOwned>(
    deserializer: D,
) -> std::result::Result<Option<T>, D::Error> {
    let fields = serde_json::Map::deserialize(deserializer)?;
    serde_json::from_value(serde_json::Value::Object(fields))
        .map(Some)
        .map_err(serde::de::Error::custom)
}

fn default_max() -> i64 {
    255
}

#[derive(Deserialize)]
#[serde(
    deny_unknown_fields,
    tag = "role",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum Port {
    X {
        version: u8,
        #[serde(default, deserialize_with = "present")]
        label: Option<String>,
        #[serde(default, deserialize_with = "present")]
        target: Option<String>,
        #[serde(default)]
        min_x: i64,
        #[serde(default)]
        min_y: i64,
        #[serde(default = "default_max")]
        max_x: i64,
        #[serde(default = "default_max")]
        max_y: i64,
        #[serde(default, deserialize_with = "rectangle")]
        pad: Option<Pad>,
        #[serde(default, deserialize_with = "rectangle")]
        attachment: Option<Attachment>,
    },
    Y {
        version: u8,
    },
    Buttons {
        version: u8,
    },
    Valid {
        version: u8,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum Role {
    X,
    Y,
    Buttons,
    Valid,
}

fn invalid() -> Error {
    Error::InvalidCommand("鼠标输入的端口或属性无效".into())
}

fn width(attrs: &Attributes) -> Result<u8> {
    let text = attrs.get("width").map_or("1", String::as_str);
    match text.parse::<u8>() {
        Ok(n @ 1..=32) if n.to_string() == text => Ok(n),
        _ => Err(invalid()),
    }
}

// A negative endpoint selects two's complement for the entire axis.
// i64 also holds both ends of the unsigned 32-bit range without truncation.
fn fits(left: i64, right: i64, bits: u8) -> bool {
    let low = left.min(right);
    let high = left.max(right);
    if low < 0 {
        let sign = 1i64 << (bits - 1);
        low >= -sign && high < sign
    } else {
        high < 1i64 << bits
    }
}

fn parse(name: &str, raw: &str, attrs: &Attributes) -> Result<Port> {
    if raw.len() > 1024 || attrs.get("facing").is_some_and(|v| v != "east") {
        return Err(invalid());
    }
    let expected = match name {
        "Pin"
            if attrs.get("output").is_none_or(|v| v == "false")
                && attrs.get("tristate").is_some_and(|v| v == "false") =>
        {
            1
        }
        "Constant"
            if !attrs.contains_key("tristate")
                && !attrs.contains_key("output")
                && attrs.get("value").is_some_and(|s| {
                    let digits = s.strip_prefix("0x").unwrap_or(s);
                    !digits.is_empty() && digits.bytes().all(|b| b == b'0')
                }) =>
        {
            2
        }
        _ => return Err(invalid()),
    };
    let bits = width(attrs)?;
    let port = serde_json::from_str(raw).map_err(|_| invalid())?;
    let valid = match &port {
        Port::X {
            version,
            label,
            target,
            min_x,
            min_y,
            max_x,
            max_y,
            pad,
            attachment,
        } => {
            *version == expected
                && fits(*min_x, *max_x, bits)
                && fits(*min_y, *max_y, 32)
                && label
                    .as_ref()
                    .is_none_or(|s| s.chars().count() <= 80 && !s.chars().any(char::is_control))
                && target.as_ref().is_none_or(|s| valid_screen_id(s))
                && pad.as_ref().is_none_or(|a| {
                    a.width > 0
                        && a.height > 0
                        && a.x.checked_add(a.width).is_some()
                        && a.y.checked_add(a.height).is_some()
                })
                && attachment.as_ref().is_none_or(|a| {
                    valid_screen_id(&a.screen_id)
                        && a.width > 0
                        && a.height > 0
                        && a.x.checked_add(a.width).is_some()
                        && a.y.checked_add(a.height).is_some()
                })
        }
        Port::Y { version } => *version == expected,
        Port::Buttons { version } => *version == expected && bits == 5,
        Port::Valid { version } => *version == expected && bits == 1,
    };
    valid.then_some(port).ok_or_else(invalid)
}

/// Check one native source before asking the runtime to create it without
/// metadata. The width of an omitted native width attribute is one.
pub fn role(raw: &str, attrs: &Attributes) -> Result<Role> {
    role_for("Pin", raw, attrs)
}

pub fn role_for(name: &str, raw: &str, attrs: &Attributes) -> Result<Role> {
    Ok(match parse(name, raw, attrs)? {
        Port::X { .. } => Role::X,
        Port::Y { .. } => Role::Y,
        Port::Buttons { .. } => Role::Buttons,
        Port::Valid { .. } => Role::Valid,
    })
}

/// A complete bank in X, Y, buttons, valid order.
pub struct Device<'a> {
    pub indices: [usize; 4],
    pub ports: [&'a crate::Component; 4],
    pub widths: [u8; 4],
}

/// Only v2 banks are private sources. Real v1 Pins still belong to the
/// public circuit interface and must be driven by the enclosing circuit.
pub fn devices(parts: &[crate::Component], is_wiring: impl Fn(&str) -> bool) -> Vec<Device<'_>> {
    banks(parts, is_wiring, false)
}

/// Share recognition between the two simulators and the standalone exporter.
/// A fragment, a stack of ambiguous sources or a foreign library stays inert.
pub fn banks(
    parts: &[crate::Component],
    is_wiring: impl Fn(&str) -> bool,
    include_legacy: bool,
) -> Vec<Device<'_>> {
    let candidate = |part: &crate::Component| {
        (part.name == "Constant" || include_legacy && part.name == "Pin")
            && part.attributes.contains_key(KEY)
    };
    if !parts.iter().any(candidate) {
        return vec![];
    }
    let mut at = HashMap::new();
    for (i, part) in parts
        .iter()
        .enumerate()
        .filter(|(_, p)| matches!(p.name.as_str(), "Pin" | "Constant"))
    {
        at.entry(part.location)
            .and_modify(|entry| *entry = None)
            .or_insert(Some(i));
    }
    parts
        .iter()
        .filter_map(|first| {
            let lib = first.library.as_deref()?;
            if !candidate(first) || !is_wiring(lib) {
                return None;
            }
            let source = |dy| {
                let point = first.location.translated(Point { x: 0, y: dy }).ok()?;
                let index = (*at.get(&point)?)?;
                let part = &parts[index];
                if part.name != first.name || part.library.as_deref()? != lib {
                    return None;
                }
                let attrs = &part.attributes;
                Some((
                    index,
                    parse(&part.name, attrs.get(KEY)?, attrs).ok()?,
                    width(attrs).ok()?,
                ))
            };
            let (x, Port::X { min_y, max_y, .. }, wx) = source(0)? else {
                return None;
            };
            let (y, Port::Y { .. }, wy) = source(30)? else {
                return None;
            };
            let (buttons, Port::Buttons { .. }, _) = source(60)? else {
                return None;
            };
            let (valid, Port::Valid { .. }, _) = source(90)? else {
                return None;
            };
            fits(min_y, max_y, wy).then_some(Device {
                indices: [x, y, buttons, valid],
                ports: [x, y, buttons, valid].map(|i| &parts[i]),
                widths: [wx, wy, 5, 1],
            })
        })
        .collect()
}

fn pin_attributes(tree: &Tree, node: usize) -> Result<Attributes> {
    let mut attrs = Attributes::new();
    for a in tree.named(node, "a") {
        if attrs
            .insert(tree.get(a, "name").into_owned(), tree.property(a))
            .is_some()
        {
            return Err(invalid());
        }
    }
    Ok(attrs)
}

/// A change in the pointer mapping is electrically inert only on a
/// native source. The caller compares all other properties byte for byte.
pub(crate) fn mapping(tree: &Tree, node: usize) -> Option<()> {
    if !matches!(tree.get(node, "name").as_ref(), "Pin" | "Constant")
        || tree.attr(node, "lib")?.as_ref() != editing::builtin_id(tree, "#Wiring").ok()??
    {
        return None;
    }
    let attrs = pin_attributes(tree, node).ok()?;
    (role_for(&tree.get(node, "name"), attrs.get(KEY)?, &attrs).ok()? == Role::X).then_some(())
}

/// Apply this check only to new or edited mouse metadata. Unrecognised pins
/// from other editors must still open, move and save as ordinary pins.
pub(crate) fn check_edit(tree: &Tree, circuit: &str, edit: &Edit) -> Result<()> {
    let edits = match edit {
        Edit::Batch { edits } => edits.as_slice(),
        one => std::slice::from_ref(one),
    };
    let mut ids = HashSet::new();
    let mut placed = HashSet::new();
    for edit in edits {
        match edit {
            Edit::Attributes { id, values } if values.contains_key(KEY) => {
                ids.insert(id.as_str());
            }
            Edit::Place {
                location,
                attributes,
                ..
            } if attributes.contains_key(KEY) => {
                placed.insert(location);
            }
            _ => {}
        }
    }
    if ids.is_empty() && placed.is_empty() {
        return Ok(());
    }
    // Index only the relevant pins. A sheet may contain megabytes of
    // unrelated display or ROM data, which need no new projection here.
    let sheet = editing::Sheet::new(tree, editing::find(tree, circuit)?)?;
    let mut pins = HashMap::new();
    for (node, id) in sheet.components() {
        if !matches!(tree.get(node, "name").as_ref(), "Pin" | "Constant")
            || !tree.named(node, "a").any(|a| tree.get(a, "name") == KEY)
        {
            continue;
        }
        let point = Point::parse(&tree.get(node, "loc"))?;
        let touched = ids.contains(id) || placed.contains(&point);
        let attrs = pin_attributes(tree, node);
        let port = attrs.and_then(|attrs| {
            Ok((
                parse(&tree.get(node, "name"), &attrs[KEY], &attrs)?,
                width(&attrs)?,
            ))
        });
        let port = match port {
            Ok(p) => p,
            Err(e) if touched => return Err(e),
            Err(_) => continue,
        };
        pins.insert(
            (tree.get(node, "lib"), tree.get(node, "name"), point),
            (touched, port),
        );
    }
    for ((lib, name, point), (touched, (port, _))) in &pins {
        let Port::X { min_y, max_y, .. } = port else {
            continue;
        };
        let Ok(other) = point.translated(Point { x: 0, y: 30 }) else {
            continue;
        };
        if let Some((y_changed, (Port::Y { .. }, bits))) =
            pins.get(&(lib.clone(), name.clone(), other))
            && (*touched || *y_changed)
            && !fits(*min_y, *max_y, *bits)
        {
            return Err(Error::InvalidCommand("鼠标 Y 坐标超出引脚位宽".into()));
        }
    }
    Ok(())
}

// History describes a workbench object even though the edit operates
// on several native pins and sometimes the display as well.
pub(crate) fn batch_title(edits: &[Edit]) -> Option<&'static str> {
    if edits.len() == 4
        && edits.iter().all(|e| {
            matches!(e,
                Edit::Place { attributes, .. } if attributes.contains_key(KEY)
            )
        })
    {
        return Some("放置鼠标");
    }
    let [
        Edit::Attributes { values: a, .. },
        Edit::Attributes { values: b, .. },
    ] = edits
    else {
        return None;
    };
    let (mouse, other) = if a.contains_key(KEY) {
        (a, b)
    } else if b.contains_key(KEY) {
        (b, a)
    } else {
        return None;
    };
    if other.contains_key(KEY) && (mouse.contains_key("width") || other.contains_key("width")) {
        Some("调整鼠标输出位宽")
    } else if crate::display::definition(other).is_some() {
        Some("调整鼠标操作区")
    } else {
        None
    }
}
