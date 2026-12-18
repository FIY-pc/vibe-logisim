//! Pictures are project files. Only their references are part of a circuit
//! revision. A pending import must survive undo/redo but cannot grant access
//! to a file selected by another document.
use super::project_info::filename;
use crate::{Host, Result};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use image::{
    DynamicImage, ImageDecoder, ImageFormat, Limits,
    codecs::{jpeg::JpegDecoder, png::PngDecoder, webp::WebPDecoder},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Cursor, Read},
    path::Path,
    sync::Arc,
};
use vibe_circuit_document::{Document, FileStamp, Workspace, digest};

pub const MAX_DISPLAY_IMAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_IMPORTS: usize = 128 * 1024 * 1024;
const TOO_LARGE: &str = "图片不能超过 16 MiB";
const BAD_IMAGE: &str = "请使用有效的 PNG、JPEG 或 WebP 静态图片";

#[derive(Clone)]
pub(crate) struct Image {
    pub bytes: Arc<[u8]>,
    format: ImageFormat,
}

impl Image {
    fn parse(bytes: Vec<u8>) -> Result<Self> {
        if bytes.len() > MAX_DISPLAY_IMAGE_BYTES {
            return Err(TOO_LARGE.into());
        }
        let format = image::guess_format(&bytes).map_err(|_| BAD_IMAGE)?;
        let mut limits = Limits::default();
        limits.max_image_width = Some(8192);
        limits.max_image_height = Some(8192);
        limits.max_alloc = Some(128 * 1024 * 1024);
        let input = Cursor::new(bytes.as_slice());
        let mut decoder: Box<dyn ImageDecoder + '_> = match format {
            ImageFormat::Png => {
                let decoder =
                    PngDecoder::with_limits(input, limits.clone()).map_err(|_| BAD_IMAGE)?;
                if decoder.is_apng().map_err(|_| BAD_IMAGE)? {
                    return Err(BAD_IMAGE.into());
                }
                Box::new(decoder)
            }
            ImageFormat::WebP => {
                let decoder = WebPDecoder::new(input).map_err(|_| BAD_IMAGE)?;
                if decoder.has_animation() {
                    return Err(BAD_IMAGE.into());
                }
                Box::new(decoder)
            }
            ImageFormat::Jpeg => Box::new(JpegDecoder::new(input).map_err(|_| BAD_IMAGE)?),
            _ => return Err(BAD_IMAGE.into()),
        };
        let (w, h) = decoder.dimensions();
        if u64::from(w) * u64::from(h) > 4096 * 4096 || decoder.set_limits(limits).is_err() {
            return Err("请使用不超过 16777216 像素、单边不超过 8192 的图片".into());
        }
        // Reject truncated files before publishing a circuit or sharing it.
        DynamicImage::from_decoder(decoder).map_err(|_| BAD_IMAGE)?;
        Ok(Self {
            bytes: bytes.into(),
            format,
        })
    }
}

// Check segments before Path can normalize them, including names which
// would alias another file after extraction on Windows.
pub(crate) fn check_path(name: &str) -> Result<ImageFormat> {
    if name.contains(['\\', ':'])
        || name
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == ".." || filename(p, "") != p)
    {
        return Err("图片需要使用工程内的相对路径".into());
    }
    ImageFormat::from_path(name)
        .ok()
        .filter(|f| matches!(f, ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP))
        .ok_or_else(|| BAD_IMAGE.into())
}

fn read_file(root: &Path, name: &str) -> Result<Vec<u8>> {
    // Canonicalize the base as well: Windows returns verbatim paths.
    let path = root.canonicalize()?.join(name);
    if path.canonicalize()? != path || !path.symlink_metadata()?.is_file() {
        return Err("图片应是工程内的普通文件，不能使用链接".into());
    }
    let file = File::open(&path)?;
    let stamp = FileStamp::of(&file)?;
    if !file.metadata()?.is_file() || stamp != FileStamp::entry(&path)? {
        return Err("图片已变更，请重试".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_DISPLAY_IMAGE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_DISPLAY_IMAGE_BYTES {
        return Err(TOO_LARGE.into());
    }
    if stamp != FileStamp::entry(&path)? || path.canonicalize()? != path {
        return Err("图片已变更，请重试".into());
    }
    Ok(bytes)
}

// Include every frame, even when hidden or inactive. Unused dictionary
// entries must never authorize reading or exporting another file.
pub(crate) fn references(doc: &Document) -> Result<BTreeSet<String>> {
    let mut paths = doc
        .button_icons()
        .collect::<vibe_circuit_document::Result<BTreeSet<_>>>()?;
    for raw in doc.display_definitions() {
        let definition: Value = serde_json::from_str(&raw?).map_err(|_| "显示器定义无效")?;
        let layers = definition["layers"].as_array().ok_or("显示器图层无效")?;
        let mut add = |key: &str| -> Result<()> {
            let path = definition["assets"]
                .get(key)
                .and_then(Value::as_str)
                .ok_or_else(|| format!("显示器图片缺少路径 · {key}"))?;
            paths.insert(path.to_owned());
            Ok(())
        };
        for layer in layers {
            let children = if layer["kind"] == "group" {
                layer["children"]
                    .as_array()
                    .ok_or("组合内缺少画面对象")?
                    .as_slice()
            } else {
                std::slice::from_ref(layer)
            };
            for part in children.iter().filter(|part| part["kind"] == "image") {
                match &part["source"] {
                    Value::String(key) => add(key)?,
                    source => {
                        for key in source["frames"].as_object().ok_or("缺少图号列表")?.values()
                        {
                            if !key.is_null() {
                                add(key.as_str().ok_or("图片引用无效")?)?;
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(paths)
}

#[derive(Default)]
pub(crate) struct Imports {
    documents: BTreeMap<String, Pending>,
    recorded: BTreeSet<(String, String)>,
}

#[derive(Default, Clone)]
pub(crate) struct Pending(BTreeMap<String, Image>);

impl Imports {
    fn stage(&mut self, id: &str, image: Image) -> Result<String> {
        let path = format!(
            "display-assets/{}.{}",
            digest(&image.bytes),
            image.format.extensions_str()[0]
        );
        let pending = &mut self.documents.entry(id.into()).or_default().0;
        if !pending.contains_key(&path) {
            if pending.values().map(|i| i.bytes.len()).sum::<usize>() + image.bytes.len()
                > MAX_IMPORTS
            {
                return Err("待保存图片累计超过 128 MiB，请先保存工程".into());
            }
            pending.insert(path.clone(), image);
        }
        Ok(path)
    }
}

impl Pending {
    pub(crate) fn read(&self, source: Option<&Path>, name: &str) -> Result<Image> {
        let format = check_path(name)?;
        if let Some(image) = self.0.get(name) {
            return Ok(image.clone());
        }
        let root = source
            .and_then(Path::parent)
            .ok_or("未保存的电路找不到图片，请重新导入")?;
        let image = Image::parse(read_file(root, name)?)?;
        if image.format != format {
            return Err("图片格式和文件扩展名不一致".into());
        }
        Ok(image)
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
