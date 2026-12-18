//! A keycap and its keyboard binding belong to one native I/O Button.
//! The electrical state stays entirely in the running circuit.
use crate::{Document, Error, Result, editing, mouse::present, splice::Tree};
use serde::Deserialize;

pub const KEY: &str = "buttonDefinition";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Definition {
    version: u8,
    width: u16,
    height: u16,
    radius: f64,
    color: String,
    label: String,
    #[serde(default, deserialize_with = "present")]
    key: Option<String>,
    #[serde(default, deserialize_with = "present")]
    icon: Option<String>,
}

fn key_code(key: &str) -> bool {
    matches!(
        key,
        "Space" | "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown"
    ) || key
        .strip_prefix("Key")
        .is_some_and(|s| matches!(s.as_bytes(), [b'A'..=b'Z']))
        || key
            .strip_prefix("Digit")
            .is_some_and(|s| matches!(s.as_bytes(), [b'0'..=b'9']))
}

/// Only a complete, supported definition can authorize an icon reference.
/// The host checks the image path and contents before accessing it.
pub fn icon(raw: &str) -> Result<Option<String>> {
    let invalid = || Error::InvalidCommand("请检查按钮的尺寸、圆角、颜色、文字和按键".into());
    if !raw.trim_start().starts_with('{') {
        return Err(invalid());
    }
    let d: Definition = serde_json::from_str(raw).map_err(|_| invalid())?;
    if d.version != 1
        || !(60..=1000).contains(&d.width)
        || !d.width.is_multiple_of(10)
        || !(40..=1000).contains(&d.height)
        || !d.height.is_multiple_of(20)
        || !(0.0..=1.0).contains(&d.radius)
        || d.color.len() != 7
        || !d.color.starts_with('#')
        || !d.color[1..].bytes().all(|b| b.is_ascii_hexdigit())
        || d.label.chars().count() > 18
        || d.label.chars().any(char::is_control)
        || d.key.is_some_and(|s| !key_code(&s))
    {
        return Err(invalid());
    }
    Ok(d.icon)
}

pub(crate) fn attribute(tree: &Tree, part: usize) -> Result<Option<usize>> {
    if tree.get(part, "name") != "Button" {
        return Ok(None);
    }
    let Some(library) = tree.attr(part, "lib") else {
        return Ok(None);
    };
    let mut fields = tree
        .named(part, "a")
        .filter(|&a| tree.get(a, "name") == KEY);
    let Some(field) = fields.next() else {
        return Ok(None);
    };
    if Some(library.as_ref()) != editing::builtin_id(tree, "#I/O")?.as_deref() {
        return Ok(None);
    }
    if fields.next().is_some() {
        return Err(Error::InvalidDocument("按钮定义重复".into()));
    }
    Ok(Some(field))
}

impl Document {
    /// Scan occurrences without materializing a view of unrelated circuits.
    pub fn button_icons(&self) -> impl Iterator<Item = Result<String>> + '_ {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .flat_map(|sheet| tree.named(sheet, "comp"))
            .filter_map(|part| {
                let attr = attribute(tree, part).transpose()?;
                attr.and_then(|a| icon(&tree.property(a))).transpose()
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_complete_keycaps_can_refer_to_images() {
        let mut data = json!({
            "version":1, "width":60, "height":40, "radius":1,
            "color":"#C0ffee", "label":"开始", "icon":"static/play.png"
        });
        for code in ["Space", "ArrowRight", "Digit9", "KeyA"] {
            data["key"] = json!(code);
            assert_eq!(icon(&data.to_string()).unwrap().unwrap(), "static/play.png");
        }
        for (field, value) in [
            ("version", json!(2)),
            ("width", json!(61)),
            ("height", json!(50)),
            ("radius", json!(1.1)),
            ("label", json!("bad\nname")),
            ("color", json!("#fff")),
            ("key", json!("Escape")),
            ("key", json!("Keya")),
            ("key", json!(null)),
            ("icon", json!(null)),
            ("pressed", json!(true)),
        ] {
            let mut invalid = data.clone();
            invalid[field] = value;
            assert!(icon(&invalid.to_string()).is_err(), "{field}");
        }
    }
}
