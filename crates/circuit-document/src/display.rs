//! Passive displays use a regular subcircuit with input pins. The artwork
//! belongs to the occurrence, so changing it cannot affect a second copy.
use crate::{Component, Error, Result, splice::Tree};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

pub const KEY: &str = "displayDefinition";
pub const LEGACY_KEY: &str = "vibeDisplay";
pub const MAX_DISPLAY_DEFINITION_BYTES: usize = 2 * 1024 * 1024;

/// A validated display occurrence has exactly one definition. Keep its actual
/// key in document views so reading and undo preserve the original file.
pub fn definition(attributes: &BTreeMap<String, String>) -> Option<&str> {
    attributes
        .get(KEY)
        .or_else(|| attributes.get(LEGACY_KEY))
        .map(String::as_str)
}

pub fn is_placement(
    name: &str,
    library: Option<&str>,
    attributes: &BTreeMap<String, String>,
) -> bool {
    library.is_none() && name.starts_with("VibeDisplay_") && definition(attributes).is_some()
}

pub(crate) fn duplicate() -> String {
    format!("自定义面板的画面定义重复，请仅保留一个 {KEY} 或 {LEGACY_KEY} 属性")
}

/// Check the XML before projecting attributes to a map. Never guess which
/// drawing to load or silently leave a second one behind when editing.
pub(crate) fn attribute(tree: &Tree, part: usize) -> Result<Option<usize>> {
    if tree.attr(part, "lib").is_some() || !tree.get(part, "name").starts_with("VibeDisplay_") {
        return Ok(None);
    }
    let mut attrs = tree
        .named(part, "a")
        .filter(|&a| matches!(tree.get(a, "name").as_ref(), KEY | LEGACY_KEY));
    let first = attrs.next();
    if attrs.next().is_some() {
        return Err(Error::InvalidDocument(format!(
            "{} {}",
            tree.get(part, "loc"),
            duplicate()
        )));
    }
    Ok(first)
}

pub(crate) fn valid_screen_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

#[derive(Deserialize)]
struct Definition {
    #[serde(
        rename = "screenId",
        default,
        deserialize_with = "crate::mouse::present"
    )]
    screen_id: Option<String>,
    version: u8,
    size: [u16; 2],
    inputs: Vec<Input>,
    update: Update,
    layers: Vec<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
struct Input {
    name: String,
    width: u8,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Update {
    Live(String),
    Change {
        #[serde(rename = "onChange")]
        on_change: String,
    },
}

pub struct Display {
    pub widths: Vec<u8>,
    pub trigger: Option<usize>,
}

impl Display {
    pub fn parse(raw: &str) -> Result<Self> {
        let invalid =
            || Error::InvalidCommand("请检查自定义面板的画幅、输入名称、位宽和更新条件".into());
        if raw.len() > MAX_DISPLAY_DEFINITION_BYTES {
            return Err(Error::InvalidCommand(
                "自定义面板的画面定义超过 2 MiB".into(),
            ));
        }
        let Definition {
            screen_id,
            version,
            size,
            inputs,
            update,
            layers: _layers,
        } = serde_json::from_str(raw).map_err(|_| invalid())?;
        let mut names = BTreeSet::new();
        if version != 1
            || screen_id.is_some_and(|id| !valid_screen_id(&id))
            || size.contains(&0)
            || inputs.len() > 64
            || inputs.iter().any(|p| {
                !(1..=32).contains(&p.width)
                    || p.name.trim().is_empty()
                    || p.name.chars().any(char::is_control)
                    || !names.insert(&p.name)
            })
        {
            return Err(invalid());
        }
        let trigger = match update {
            Update::Live(s) if s == "live" => None,
            Update::Change { on_change } => Some(
                inputs
                    .iter()
                    .position(|p| p.name == on_change)
                    .ok_or_else(invalid)?,
            ),
            _ => return Err(invalid()),
        };
        Ok(Self {
            widths: inputs.iter().map(|p| p.width).collect(),
            trigger,
        })
    }

    pub fn carrier(&self) -> String {
        let suffix = if self.widths.is_empty() {
            "0".into()
        } else {
            self.widths
                .iter()
                .map(u8::to_string)
                .collect::<Vec<_>>()
                .join("_")
        };
        format!("VibeDisplay_{suffix}")
    }

    pub fn of(part: &Component) -> Option<Self> {
        if part.library.is_some() || part.attributes.get("facing").is_some_and(|v| v != "east") {
            return None;
        }
        let display = Self::parse(definition(&part.attributes)?).ok()?;
        (display.carrier() == part.name).then_some(display)
    }
}

impl crate::Document {
    /// Read display metadata without building a view of every wire and symbol.
    /// Ordinary subcircuits with the same name have no display metadata.
    pub fn display_definitions(&self) -> impl Iterator<Item = Result<String>> + '_ {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .flat_map(|sheet| tree.named(sheet, "comp"))
            .filter_map(|part| {
                attribute(tree, part).transpose().map(|a| {
                    let raw = tree.property(a?);
                    if Display::parse(&raw)?.carrier() != tree.get(part, "name") {
                        return Err(Error::InvalidCommand("自定义面板的端口定义不匹配".into()));
                    }
                    Ok(raw)
                })
            })
    }
}

/// Skip only complete, corresponding properties. Even the whitespace, comments
/// and unrecognised markup between those properties must be unchanged. A wire
/// or normal component edit exits at the first differing byte, without building
/// circuit views or deserialising any drawings.
pub(crate) fn only_drawings(before: &Tree, after: &Tree) -> bool {
    let (old, new) = (before.text().as_bytes(), after.text().as_bytes());
    let (mut i, mut j) = (0, 0);
    loop {
        let equal = crate::patch::common_prefix(&old[i..], &new[j..]);
        i += equal;
        j += equal;
        if i == old.len() || j == new.len() {
            return i == old.len() && j == new.len();
        }
        let (Some((a, x)), Some((b, y))) =
            (before.plain_property_at(i), after.plain_property_at(j))
        else {
            return false;
        };
        if i - x.start != j - y.start {
            return false;
        }
        let (Some(left), Some(right)) = (interface(before, a), interface(after, b)) else {
            return false;
        };
        if left != right {
            return false;
        }
        (i, j) = (x.end, y.end);
    }
}

#[derive(PartialEq)]
enum Interface {
    Button,
    Mouse,
    Display(serde_json::Value),
}

fn interface(tree: &Tree, attr: usize) -> Option<Interface> {
    let comp = tree.parent(attr)?;
    let sheet = tree.parent(comp)?;
    if tree.tag(comp) != "comp"
        || tree.tag(sheet) != "circuit"
        || tree.parent(sheet) != Some(tree.root())
    {
        return None;
    }
    let key = tree.get(attr, "name");
    if !matches!(
        key.as_ref(),
        KEY | LEGACY_KEY | crate::mouse::KEY | crate::button::KEY
    ) {
        return None;
    }
    let name = tree.get(comp, "name");
    // Equal-name parts stacked at the same anchor get their ids by sorting
    // all attributes, including the drawing. An edit could swap their ids.
    let point = crate::Point::parse(&tree.get(comp, "loc")).ok()?;
    if tree.named(sheet, "comp").any(|n| {
        n != comp
            && tree.get(n, "name") == name
            && crate::Point::parse(&tree.get(n, "loc")).ok() == Some(point)
    }) {
        return None;
    }
    if key == crate::button::KEY {
        if crate::button::attribute(tree, comp).ok()?? != attr {
            return None;
        }
        crate::button::icon(&tree.property(attr)).ok()?;
        return Some(Interface::Button);
    }
    if key == crate::mouse::KEY {
        crate::mouse::mapping(tree, comp)?;
        return Some(Interface::Mouse);
    }
    if attribute(tree, comp).ok()?? != attr
        || tree
            .named(comp, "a")
            .any(|a| tree.get(a, "name") == "facing" && tree.property(a) != "east")
    {
        return None;
    }
    let raw = tree.property(attr);
    let display = Display::parse(&raw).ok()?;
    let receiver = crate::editing::find(tree, &name).ok()?;
    if display.carrier() != name
        || (!crate::editing::display::is_carrier(tree, receiver)
            && crate::editing::display::passive_receiver(tree, receiver, &display).is_none())
    {
        return None;
    }
    // Compare the ordered inputs (names included), the latch condition and
    // any future fields. Ignore only known visual properties.
    let mut value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let fields = value.as_object_mut()?;
    for key in ["size", "layers", "assets", "screen", "screenId"] {
        fields.remove(key);
    }
    Some(Interface::Display(value))
}
