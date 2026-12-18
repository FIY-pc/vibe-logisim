//! Mouse metadata belongs to ordinary Wiring pins. Only X carries the
//! mapping for the pair, so validate Y against the final, atomic edit.
//!
//! Version 1 uses four east-facing inputs spaced 30 circuit units apart.
//! X and Y use their Pin widths (1–32). Buttons and valid use 5 and 1.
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

fn parse(raw: &str, attrs: &Attributes) -> Result<Port> {
    if raw.len() > 1024
        || attrs.get("output").is_some_and(|v| v != "false")
        || attrs.get("facing").is_some_and(|v| v != "east")
        || attrs.get("tristate").is_none_or(|v| v != "false")
    {
        return Err(invalid());
    }
    let bits = width(attrs)?;
    let port = serde_json::from_str(raw).map_err(|_| invalid())?;
    let valid = match &port {
        Port::X {
            version: 1,
            label,
            target,
            min_x,
            min_y,
            max_x,
            max_y,
            pad,
            attachment,
        } => {
            fits(*min_x, *max_x, bits)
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
        Port::Y { version: 1 } => true,
        Port::Buttons { version: 1 } => bits == 5,
        Port::Valid { version: 1 } => bits == 1,
        _ => false,
    };
    valid.then_some(port).ok_or_else(invalid)
}

/// Check one native Pin before asking the runtime to create it without
/// metadata. The width of an omitted native width attribute is one.
pub fn role(raw: &str, attrs: &Attributes) -> Result<Role> {
    Ok(match parse(raw, attrs)? {
        Port::X { .. } => Role::X,
        Port::Y { .. } => Role::Y,
        Port::Buttons { .. } => Role::Buttons,
        Port::Valid { .. } => Role::Valid,
    })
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
/// native input Pin. The caller compares all other properties byte for byte.
pub(crate) fn mapping(tree: &Tree, node: usize) -> Option<()> {
    if tree.get(node, "name") != "Pin"
        || tree.attr(node, "lib")?.as_ref() != editing::builtin_id(tree, "#Wiring").ok()??
    {
        return None;
    }
    let attrs = pin_attributes(tree, node).ok()?;
    (role(attrs.get(KEY)?, &attrs).ok()? == Role::X).then_some(())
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
        if tree.get(node, "name") != "Pin"
            || !tree.named(node, "a").any(|a| tree.get(a, "name") == KEY)
        {
            continue;
        }
        let point = Point::parse(&tree.get(node, "loc"))?;
        let touched = ids.contains(id) || placed.contains(&point);
        let attrs = pin_attributes(tree, node);
        let port = attrs.and_then(|attrs| Ok((parse(&attrs[KEY], &attrs)?, width(&attrs)?)));
        let port = match port {
            Ok(p) => p,
            Err(e) if touched => return Err(e),
            Err(_) => continue,
        };
        pins.insert((tree.get(node, "lib"), point), (touched, port));
    }
    for ((lib, point), (touched, (port, _))) in &pins {
        let Port::X { min_y, max_y, .. } = port else {
            continue;
        };
        let Ok(other) = point.translated(Point { x: 0, y: 30 }) else {
            continue;
        };
        if let Some((y_changed, (Port::Y { .. }, bits))) = pins.get(&(lib.clone(), other))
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
