//! Shared display asset validation, decoding and path rules.
use super::{Result, filename};
use image::{
    DynamicImage, ImageDecoder, ImageFormat, Limits,
    codecs::{jpeg::JpegDecoder, png::PngDecoder, webp::WebPDecoder},
};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Cursor, Read},
    path::Path,
    sync::Arc,
};
use vibe_circuit_document::{Document, FileStamp, digest};
mod saving;
pub use saving::Publication;
pub type Imports = BTreeMap<String, Image>;
const MAX_IMPORTS: usize = 128 * 1024 * 1024;

pub const MAX_DISPLAY_IMAGE_BYTES: usize = 16 * 1024 * 1024;
pub const TOO_LARGE: &str = "图片不能超过 16 MiB";
pub const BAD_IMAGE: &str = "请使用有效的 PNG、JPEG 或 WebP 静态图片";

#[derive(Clone)]
pub struct Image {
    pub bytes: Arc<[u8]>,
    pub format: ImageFormat,
}

impl Image {
    pub fn parse(bytes: Vec<u8>) -> Result<Self> {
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
pub fn check_path(name: &str) -> Result<ImageFormat> {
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

pub fn read_file(root: &Path, name: &str) -> Result<Vec<u8>> {
    // Canonicalize the base as well: Windows returns verbatim paths.
    let path = root.canonicalize().map_err(|e| e.to_string())?.join(name);
    if path.canonicalize().map_err(|e| e.to_string())? != path
        || !path
            .symlink_metadata()
            .map_err(|e| e.to_string())?
            .is_file()
    {
        return Err("图片应是工程内的普通文件，不能使用链接".into());
    }
    let file = File::open(&path).map_err(|e| e.to_string())?;
    let stamp = FileStamp::of(&file).map_err(|e| e.to_string())?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file()
        || stamp != FileStamp::entry(&path).map_err(|e| e.to_string())?
    {
        return Err("图片已变更，请重试".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_DISPLAY_IMAGE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > MAX_DISPLAY_IMAGE_BYTES {
        return Err(TOO_LARGE.into());
    }
    if stamp != FileStamp::entry(&path).map_err(|e| e.to_string())?
        || path.canonicalize().map_err(|e| e.to_string())? != path
    {
        return Err("图片已变更，请重试".into());
    }
    Ok(bytes)
}

// Include every frame, even when hidden or inactive. Unused dictionary
// entries must never authorize reading or exporting another file.
pub fn references(doc: &Document) -> Result<BTreeSet<String>> {
    collect(doc, false)
}

pub(super) fn export_references(doc: &Document) -> Result<BTreeSet<String>> {
    collect(doc, true)
}

fn collect(doc: &Document, exporting: bool) -> Result<BTreeSet<String>> {
    let mut paths = doc
        .button_icons()
        .collect::<vibe_circuit_document::Result<BTreeSet<_>>>()
        .map_err(|e| e.to_string())?;
    for raw in doc.display_definitions() {
        let definition: Value = serde_json::from_str(&raw.map_err(|e| e.to_string())?)
            .map_err(|_| "自定义面板的画面定义无效")?;
        // Unused entries are still present in the editable XML. Refuse to
        // disclose an absolute path, but never read a file solely on this basis.
        if exporting && let Some(assets) = definition.get("assets") {
            for path in assets.as_object().ok_or("自定义面板素材表无效")?.values() {
                check_path(path.as_str().ok_or("自定义面板图片缺少路径")?)?;
            }
        }
        for key in referenced_keys(&definition)? {
            let path = definition["assets"]
                .get(key)
                .and_then(Value::as_str)
                .ok_or_else(|| format!("自定义面板图片缺少路径 · {key}"))?;
            paths.insert(path.to_owned());
        }
    }
    Ok(paths)
}

pub(super) fn referenced_keys(definition: &Value) -> Result<BTreeSet<&str>> {
    let layers = definition["layers"]
        .as_array()
        .ok_or("自定义面板图层无效")?;
    let mut keys = BTreeSet::new();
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
                Value::String(key) => {
                    keys.insert(key.as_str());
                }
                source => {
                    for key in source["frames"].as_object().ok_or("缺少图号列表")?.values() {
                        if !key.is_null() {
                            keys.insert(key.as_str().ok_or("图片引用无效")?);
                        }
                    }
                }
            }
        }
    }
    Ok(keys)
}

/// Read only an authorized, validated display or button asset.
pub fn read(source: Option<&Path>, name: &str) -> Result<Image> {
    let format = check_path(name)?;
    let root = source
        .and_then(Path::parent)
        .ok_or("未保存的电路找不到图片，请重新导入")?;
    let bytes = read_file(root, name)?;
    // Imported files are content-addressed. A valid, differently painted
    // PNG under a stale generated name must not silently replace a frame.
    // Ordinary named artwork remains editable outside the application.
    if let Some((directory, file)) = name.split_once('/')
        && directory.eq_ignore_ascii_case("display-assets")
        && let Some((hash, _)) = file.rsplit_once('.')
        && hash.len() == 64
        && hash.bytes().all(|b| b.is_ascii_hexdigit())
        && !digest(&bytes).eq_ignore_ascii_case(hash)
    {
        return Err("导入的图片内容已改变，请恢复原图或重新导入".into());
    }
    let image = Image::parse(bytes)?;
    if image.format != format {
        return Err("图片格式和文件扩展名不一致".into());
    }
    Ok(image)
}

/// Imports are scoped to one open document, including its undo and redo states.
pub fn stage(pending: &mut Imports, image: Image) -> Result<String> {
    let path = format!(
        "display-assets/{}.{}",
        digest(&image.bytes),
        image.format.extensions_str()[0]
    );
    if !pending.contains_key(&path) {
        if pending.values().map(|i| i.bytes.len()).sum::<usize>() + image.bytes.len() > MAX_IMPORTS
        {
            return Err("待保存图片累计超过 128 MiB，请先保存工程".into());
        }
        pending.insert(path.clone(), image);
    }
    Ok(path)
}

pub fn resolve(pending: &Imports, source: Option<&Path>, name: &str) -> Result<Image> {
    if let Some(image) = pending.get(name) {
        if check_path(name)? != image.format {
            return Err(BAD_IMAGE.into());
        }
        return Ok(image.clone());
    }
    read(source, name)
}
