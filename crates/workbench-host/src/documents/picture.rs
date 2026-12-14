//! A native two-row dot matrix is a passive display with two real bus inputs.
//! The workbench renderer reads its per-instance artwork. Never pass the extra
//! attribute to native factory validation or infer a device from its name.
use crate::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use std::collections::BTreeMap;
use vibe_circuit_document::Revision;

pub(crate) const KEY: &str = "vibePicture";
type Attributes = BTreeMap<String, String>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Picture {
    version: u8,
    label: String,
    #[serde(rename = "screenId")]
    screen_id: Option<String>,
    image: Option<String>,
    background: Option<String>,
    x: Axis,
    y: Axis,
    size: u8,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Axis {
    offset: i16,
    step: i16,
}

fn valid_png(value: &str) -> bool {
    let Some(data) = value.strip_prefix("data:image/png;base64,") else {
        return false;
    };
    if data.len() > 1024 * 1024 {
        return false;
    }
    let Ok(bytes) = STANDARD.decode(data) else {
        return false;
    };
    bytes.len() >= 33
        && bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        && bytes[16..24]
            .chunks_exact(4)
            .all(|v| (1..=2048).contains(&u32::from_be_bytes(v.try_into().unwrap())))
}
fn check(raw: &str) -> Result<Picture> {
    if raw.len() > 2 * 1024 * 1024 {
        return Err("图片显示器素材总大小超出限制".into());
    }
    let data: Picture = serde_json::from_str(raw).map_err(|_| "图片显示器属性无效")?;
    if data.version != 1
        || data
            .screen_id
            .as_ref()
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_err())
        || data.label.chars().count() > 80
        || data.label.chars().any(char::is_control)
        || !(4..=160).contains(&data.size)
        || [&data.x, &data.y]
            .iter()
            .any(|a| !(-4096..=4096).contains(&a.offset) || !(-320..=320).contains(&a.step))
        || data
            .image
            .iter()
            .chain(data.background.iter())
            .any(|s| !valid_png(s))
    {
        return Err("请检查图片、名称和坐标属性".into());
    }
    Ok(data)
}

pub(crate) fn take(
    source: &Revision,
    library: Option<&str>,
    name: &str,
    attributes: &mut Attributes,
) -> Result<Option<String>> {
    let Some(raw) = attributes.remove(KEY) else {
        return Ok(None);
    };
    if name != "DotMatrix"
        || !source
            .libraries()
            .iter()
            .any(|(id, desc)| Some(id.as_str()) == library && desc == "#I/O")
        || attributes.get("inputtype").map(String::as_str) != Some("row")
        || attributes.get("matrixrows").map(String::as_str) != Some("2")
    {
        return Err("图片显示器需要两行原生点阵输入".into());
    }
    check(&raw)?;
    Ok(Some(raw))
}

/// Native attribute names are deliberately separate from the JSON used in
/// the workbench. Each is declared by the exported factory and survives save.
pub(super) fn standalone(raw: &str, width: &str) -> Result<Attributes> {
    let data = check(raw)?;
    if !matches!(width.parse::<u8>(), Ok(1..=32)) {
        return Err("图片显示器位宽无效".into());
    }
    let mut values = Attributes::from([
        ("width".into(), width.into()),
        ("caption".into(), data.label),
        ("size".into(), data.size.to_string()),
        ("originX".into(), data.x.offset.to_string()),
        ("originY".into(), data.y.offset.to_string()),
        ("stepX".into(), data.x.step.to_string()),
        ("stepY".into(), data.y.step.to_string()),
    ]);
    for (name, image) in [("png", data.image), ("background", data.background)] {
        if let Some(image) = image {
            values.insert(
                name.into(),
                image.trim_start_matches("data:image/png;base64,").into(),
            );
        }
    }
    Ok(values)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picture_accepts_coordinates_but_not_signal_bindings_or_paths() {
        let mut data = serde_json::json!({
            "version":1,"label":"M","size":40,
            "x":{"offset":10,"step":-2},"y":{"offset":20,"step":0}
        });
        check(&data.to_string()).unwrap();
        data["image"] = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=".into();
        check(&data.to_string()).unwrap();
        for (key, value) in [
            ("background", serde_json::json!("file:picture.png")),
            ("image", serde_json::json!("data:image/png;base64,broken")),
            (
                "x",
                serde_json::json!({"offset":0,"step":2,"signal":"other"}),
            ),
            ("y", serde_json::json!({"offset":0,"step":321})),
            ("held", serde_json::json!(true)),
        ] {
            let mut invalid = data.clone();
            invalid[key] = value;
            assert!(check(&invalid.to_string()).is_err(), "{key}");
        }
    }
}
