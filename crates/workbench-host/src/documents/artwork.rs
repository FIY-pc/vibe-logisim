//! A portable view is data beside the circuit. It neither grants access
//! to a running simulation nor becomes part of the native circuit.
use crate::{Host, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use vibe_circuit_document::{Document, FileStamp, digest};
const MAX: usize = 2 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Artwork {
    version: u8,
    revision: String,
    views: BTreeMap<String, View>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct View {
    items: Vec<String>,
    layout: Layout,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Layout {
    positions: BTreeMap<String, Position>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    hidden: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    widths: BTreeMap<String, u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    picture: Option<Picture>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Position {
    x: u8,
    y: u16,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Picture {
    image: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    background: Option<String>,
    x: Axis,
    y: Axis,
    size: u8,
    below: bool,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Axis {
    signal: String,
    offset: i16,
    step: i16,
}

pub(crate) fn encode(doc: &Document, raw: &str, revision: &str) -> Result<Vec<u8>> {
    if raw.len() > MAX {
        return Err("作品大小超过 2 MiB".into());
    }
    let mut data: Artwork = serde_json::from_str(raw).map_err(|_| "作品数据无效")?;
    if data.version != 1 || data.revision != doc.revision() || data.views.is_empty() {
        return Err("作品和电路版本不一致".into());
    }
    let document = doc.view()?;
    for (root, view) in &data.views {
        let parts = &document
            .circuits
            .iter()
            .find(|c| c.name == *root)
            .ok_or("作品中的电路不存在")?
            .components;
        if view.layout.hidden.len() > view.items.len()
            || view.layout.hidden.iter().any(|id| !view.items.contains(id))
            || view
                .layout
                .widths
                .iter()
                .any(|(id, w)| !view.items.contains(id) || !(48..=100).contains(w))
            || view.items.is_empty()
            || view.items.len() > 32
            || view
                .items
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != view.items.len()
            || view
                .items
                .iter()
                .any(|id| !parts.iter().any(|p| p.id == *id))
            || view
                .layout
                .positions
                .iter()
                .any(|(id, p)| !view.items.contains(id) || p.x > 100 || p.y > 4096)
        {
            return Err("作品中的元件或位置无效".into());
        }
        if let Some(p) = &view.layout.picture {
            if !(4..=96).contains(&p.size)
                || [&p.x, &p.y].iter().any(|a| {
                    !(-4096..=4096).contains(&a.offset)
                        || !(-320..=320).contains(&a.step)
                        || (!a.signal.is_empty() && !view.items.contains(&a.signal))
                })
                || std::iter::once(&p.image)
                    .chain(p.background.iter())
                    .any(|s| !s.starts_with("data:image/png;base64,iVBORw0KGgo"))
            {
                return Err("图片或坐标无效".into());
            }
        }
    }
    // ZIP export may have rewritten external library paths.
    data.revision = revision.into();
    Ok(serde_json::to_vec(&data).map_err(|_| "作品编码失败")?)
}

fn path_for(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".view.json");
    name.into()
}

pub(crate) fn read(path: &Path) -> Result<Option<String>> {
    let path = path_for(path);
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() && meta.len() <= MAX as u64 => {}
        _ => return Err("作品须为不超过 2 MiB 的普通文件".into()),
    }
    let mut raw = String::new();
    std::fs::File::open(path)?
        .take(MAX as u64 + 1)
        .read_to_string(&mut raw)?;
    if raw.len() > MAX {
        return Err("作品过大".into());
    }
    Ok(Some(raw))
}

impl Host {
    pub(crate) async fn write_artwork(
        &self,
        id: &str,
        revision: &str,
        stamp: &str,
        expected: Option<&str>,
        raw: &str,
    ) -> Result<Value> {
        let workspace = self.workspace.lock().await;
        let doc = workspace.get(id)?;
        doc.check(revision)?;
        let path = doc.path.as_deref().ok_or("请先保存电路")?;
        if doc.dirty() {
            return Err("请先保存电路".into());
        }
        let check = || -> Result<()> {
            super::interfaces::source_ready(doc)?;
            if digest(format!("{:?}", FileStamp::at(path)?).as_bytes()) != stamp
                || read(path)?.map(|s| digest(s.as_bytes())).as_deref() != expected
            {
                return Err("电路或作品已在磁盘上改变，未覆盖".into());
            }
            Ok(())
        };
        check()?;
        let bytes = encode(doc, raw, revision)?;
        let target = path_for(path);
        let mut temp = crate::staged_user_file(path.parent().ok_or("找不到工程目录")?)?;
        temp.write_all(&bytes)?;
        temp.as_file().sync_all()?;
        check()?;
        if expected.is_some() {
            temp.persist(target).map_err(|_| "无法替换作品文件")?;
        } else {
            temp.persist_noclobber(target)
                .map_err(|_| "目标文件已存在，未覆盖")?;
        }
        Ok(json!({"key":digest(&bytes)}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn artwork_follows_a_saved_circuit_and_rejects_stale_or_privileged_data() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("view.circ");
        let xml = r##"<project source="2.7.1" version="1.0"><lib name="0" desc="#Wiring"/><main name="main"/><circuit name="main"><comp name="Pin" loc="(20,30)" lib="0"/></circuit></project>"##;
        std::fs::write(&path, xml).unwrap();
        let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
        let doc = host
            .dispatch(crate::DocumentRequest::Open { path: path.clone() })
            .await
            .unwrap();
        let id = doc["id"].as_str().unwrap();
        let rev = doc["revision"].as_str().unwrap();
        let pin = doc["circuits"][0]["components"][0]["id"].as_str().unwrap();
        let stamp = digest(format!("{:?}", FileStamp::at(&path).unwrap()).as_bytes());
        let data = json!({"version":1,"revision": rev, "views":{"main":{
            "items":[pin], "layout":{"positions":{(pin):{"x":45,"y":90}}}
        }}});
        let raw = data.to_string();
        for (key, value) in [
            ("hidden", json!(["missing"])),
            ("widths", json!({(pin): 101})),
            ("widths", json!({"missing": 48})),
        ] {
            let mut invalid = data.clone();
            invalid["views"]["main"]["layout"][key] = value;
            assert!(
                host.write_artwork(id, rev, &stamp, None, &invalid.to_string())
                    .await
                    .is_err()
            );
        }
        let mut invalid = data.clone();
        invalid["views"]["main"]["permission"] = json!(true);
        assert!(
            host.write_artwork(id, rev, &stamp, None, &invalid.to_string())
                .await
                .is_err()
        );
        invalid = data.clone();
        invalid["views"]["main"]["items"] = json!([pin, pin]);
        assert!(
            host.write_artwork(id, rev, &stamp, None, &invalid.to_string())
                .await
                .is_err()
        );
        assert!(
            host.write_artwork(id, rev, "stale", None, &raw)
                .await
                .is_err()
        );
        assert!(!path_for(&path).exists());
        let result = host
            .write_artwork(id, rev, &stamp, None, &raw)
            .await
            .unwrap();
        let key = result["key"].as_str();
        assert!(key.is_some());
        assert!(
            host.write_artwork(id, rev, &stamp, None, &raw)
                .await
                .is_err()
        );
        host.write_artwork(id, rev, &stamp, key, &raw)
            .await
            .unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), xml);
        std::fs::write(path_for(&path), "external").unwrap();
        assert!(
            host.write_artwork(id, rev, &stamp, key, &raw)
                .await
                .is_err()
        );
        assert_eq!(read(&path).unwrap().as_deref(), Some("external"));
        #[cfg(unix)]
        {
            std::fs::remove_file(path_for(&path)).unwrap();
            std::os::unix::fs::symlink(&path, path_for(&path)).unwrap();
            assert!(read(&path).is_err());
            assert!(
                host.write_artwork(id, rev, &stamp, None, &raw)
                    .await
                    .is_err()
            );
        }
    }
}
