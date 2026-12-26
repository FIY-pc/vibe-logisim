//! Pictures are project files. Only their references are part of a circuit
//! revision. A pending import must survive undo/redo but cannot grant access
//! to a file selected by another document.
use crate::{Host, Result};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
use vibe_circuit_document::{Document, Workspace, digest};
pub use vibe_circuit_services::package::images::MAX_DISPLAY_IMAGE_BYTES;
pub(crate) use vibe_circuit_services::package::images::check_path;
use vibe_circuit_services::package::images::{
    self, BAD_IMAGE, Image, TOO_LARGE, read_file, references,
};
#[cfg(test)]
use {
    image::{DynamicImage, ImageFormat},
    std::io::{Cursor, Read},
};

#[derive(Default)]
pub(crate) struct Imports {
    documents: BTreeMap<String, Pending>,
    recorded: BTreeSet<(String, String)>,
}

#[derive(Default, Clone)]
pub(crate) struct Pending(pub(super) BTreeMap<String, Image>);

impl Imports {
    fn stage(&mut self, id: &str, image: Image) -> Result<String> {
        Ok(images::stage(
            &mut self.documents.entry(id.into()).or_default().0,
            image,
        )?)
    }
}
impl Pending {
    pub(crate) fn read(&self, source: Option<&Path>, name: &str) -> Result<Image> {
        Ok(images::resolve(&self.0, source, name)?)
    }
}

impl Host {
    pub(crate) fn pending_images(&self, id: &str) -> Pending {
        self.display_images
            .lock()
            .unwrap()
            .documents
            .get(id)
            .cloned()
            .unwrap_or_default()
    }

    pub(crate) async fn import_display_image(
        &self,
        id: &str,
        revision: &str,
        data: &str,
    ) -> Result<Value> {
        let instance = {
            let workspace = self.workspace.lock().await;
            let doc = workspace.get(id)?;
            doc.check(revision)?;
            doc.instance()
        };
        if data.len() > MAX_DISPLAY_IMAGE_BYTES.div_ceil(3) * 4 {
            return Err(TOO_LARGE.into());
        }
        let bytes = BASE64.decode(data).map_err(|_| BAD_IMAGE)?;
        let image = tokio::task::spawn_blocking(move || Image::parse(bytes))
            .await
            .map_err(|_| BAD_IMAGE)??;
        let workspace = self.workspace.lock().await;
        let doc = workspace.get(id)?;
        doc.check(revision)?;
        if doc.instance() != instance {
            return Err("导入期间电路已切换，请重试".into());
        }
        let path = self.display_images.lock().unwrap().stage(id, image)?;
        Ok(json!({"path":path}))
    }

    pub(crate) async fn read_display_image(
        &self,
        id: &str,
        revision: &str,
        path: &str,
    ) -> Result<Value> {
        let (doc, pending) = {
            let workspace = self.workspace.lock().await;
            let doc = workspace.get(id)?;
            doc.check(revision)?;
            (doc.clone(), self.pending_images(id))
        };
        let name = path.to_string();
        let instance = doc.instance();
        let data = tokio::task::spawn_blocking(move || -> Result<String> {
            if !references(&doc)?.contains(&name) {
                return Err("当前电路未使用这张图片".into());
            }
            let image = pending
                .read(doc.path.as_deref(), &name)
                .map_err(|e| format!("无法读取图片 {name} · {e}"))?;
            Ok(format!(
                "data:{};base64,{}",
                image.format.to_mime_type(),
                BASE64.encode(&image.bytes)
            ))
        })
        .await
        .map_err(|_| BAD_IMAGE)??;
        let workspace = self.workspace.lock().await;
        let doc = workspace.get(id)?;
        doc.check(revision)?;
        if doc.instance() != instance {
            return Err("读取期间电路已切换，请重试".into());
        }
        Ok(json!({"data":data}))
    }
}

mod recovery;
mod saving;
#[cfg(test)]
mod tests;
