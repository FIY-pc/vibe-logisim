//! Component serialization and conflicts within one batch of placements.
use super::{Point, Result, Value};
use std::collections::{BTreeMap, BTreeSet};

/// Attribute name/value pairs of the first serialized `<comp>` in a native reply.
pub fn component_attributes(component: &Value) -> Option<BTreeMap<String, String>> {
    component["children"].as_array().map(|all| {
        all.iter()
            .filter_map(|n| {
                Some((
                    n["attributes"]["name"].as_str()?.to_string(),
                    n["attributes"]["val"]
                        .as_str()
                        .or_else(|| n["text"].as_str())
                        .unwrap_or("")
                        .to_string(),
                ))
            })
            .collect()
    })
}

pub fn serialized_component(reply: &Value) -> Result<&Value> {
    Ok(reply["children"]
        .as_array()
        .and_then(|all| all.iter().find(|n| n["tag"] == "comp"))
        .ok_or("元件序列化失败")?)
}

/// Canonical values from a native placement or attribute request.
pub fn component_values(reply: &Value) -> Result<BTreeMap<String, String>> {
    Ok(component_attributes(serialized_component(reply)?).unwrap_or_default())
}

/// Native templates check each part against the original revision. Check
/// simultaneous placements against each other before publishing the batch.
#[derive(Default)]
pub struct Placements {
    anchors: BTreeSet<(String, i32, i32)>,
    exclusive: BTreeSet<(i32, i32)>,
}
impl Placements {
    pub fn add(&mut self, name: &str, location: Point, template: &Value) -> Result<()> {
        if !self
            .anchors
            .insert((name.to_owned(), location.x, location.y))
        {
            return Err("此位置已有相同元件".into());
        }
        let mut ports = BTreeSet::new();
        for n in template["children"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|n| n["tag"] == "port" && n["attributes"]["exclusive"] == "true")
        {
            let at = |key: &str, origin: i32| {
                n["attributes"][key]
                    .as_str()
                    .and_then(|s| s.parse::<i32>().ok())
                    .and_then(|n| origin.checked_add(n))
                    .ok_or("元件端口坐标越界")
            };
            let port = (at("x", location.x)?, at("y", location.y)?);
            if self.exclusive.contains(&port) {
                return Err("此位置与同一批放置的元件冲突，请换一个位置".into());
            }
            ports.insert(port);
        }
        self.exclusive.extend(ports);
        Ok(())
    }
}
