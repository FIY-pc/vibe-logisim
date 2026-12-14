//! The four outputs are ordinary native input pins. Strip the workbench
//! metadata before asking Logisim to validate the underlying factory.
use crate::Result;
use serde::Deserialize;
use std::collections::BTreeMap;
use vibe_circuit_document::Revision;

pub(crate) const KEY: &str = "vibeMouse";
type Attributes = BTreeMap<String, String>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Mouse {
    version: u8,
    role: String,
    label: Option<String>,
    target: Option<String>,
    max_x: Option<u8>,
    max_y: Option<u8>,
}

fn validate(raw: &str, attrs: &Attributes) -> Result<Mouse> {
    let bad = "鼠标输入的端口或属性无效";
    if raw.len() > 1024 {
        return Err(bad.into());
    }
    let m: Mouse = serde_json::from_str(raw).map_err(|_| bad)?;
    let width = match m.role.as_str() {
        "x" | "y" => "8",
        "buttons" => "5",
        "valid" => "1",
        _ => return Err(bad.into()),
    };
    if m.version != 1
        || attrs.get("width").map_or("1", String::as_str) != width
        || attrs.get("output").is_some_and(|v| v != "false")
        || attrs.get("facing").is_some_and(|v| v != "east")
        || attrs.get("tristate").is_none_or(|v| v != "false")
        || m.label
            .as_ref()
            .is_some_and(|s| s.chars().count() > 80 || s.chars().any(char::is_control))
        || m.target.as_ref().is_some_and(|s| {
            s.is_empty()
                || s.len() > 64
                || !s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
        || m.max_x == Some(0)
        || m.max_y == Some(0)
        || (m.role != "x"
            && (m.label.is_some() || m.target.is_some() || m.max_x.is_some() || m.max_y.is_some()))
    {
        return Err(bad.into());
    }
    Ok(m)
}

pub(crate) fn take(
    source: &Revision,
    library: Option<&str>,
    name: &str,
    attrs: &mut Attributes,
) -> Result<Option<String>> {
    let Some(raw) = attrs.remove(KEY) else {
        return Ok(None);
    };
    if name != "Pin"
        || !source
            .libraries()
            .iter()
            .any(|(id, desc)| Some(id.as_str()) == library && desc == "#Wiring")
    {
        return Err("鼠标输入需要原生输入引脚".into());
    }
    validate(&raw, attrs)?;
    Ok(Some(raw))
}

pub(crate) fn update(
    source: &Revision,
    part: &vibe_circuit_document::Component,
    raw: &str,
) -> Result<()> {
    let mut attrs = part.attributes.clone();
    let old =
        take(source, part.library.as_deref(), &part.name, &mut attrs)?.ok_or("鼠标输入已不存在")?;
    if validate(&old, &attrs)?.role != "x" || validate(raw, &attrs)?.role != "x" {
        return Err("无法更改鼠标端口的用途".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_mouse_pin_contract() {
        let mut attrs = Attributes::from([
            ("width".into(), "8".into()),
            ("tristate".into(), "false".into()),
        ]);
        let x = r#"{"version":1,"role":"x","label":"Pad","maxX":120,"maxY":60}"#;
        assert!(validate(x, &attrs).is_ok());
        for raw in [
            r#"{"version":1,"role":"buttons"}"#,
            r#"{"version":1,"role":"y","label":"pad"}"#,
            r#"{"version":1,"role":"x","maxY":256}"#,
            r#"{"version":1,"role":"x","maxX":0}"#,
            r#"{"version":1,"role":"x","target":"../screen"}"#,
        ] {
            assert!(validate(raw, &attrs).is_err());
        }
        attrs.insert("output".into(), "true".into());
        assert!(validate(x, &attrs).is_err());
    }
}
