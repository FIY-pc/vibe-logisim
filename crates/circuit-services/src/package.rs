//! Freeze an editable source package from one revision. File SDK and desktop
//! share dependency selection, path rewriting and asset validation here.
pub mod guide;
pub mod images;
mod ita;
pub use ita::Companion;
use vibe_logisim_runtime::Launcher;
mod verification;
use crate::{err, invalid};
use images::Image;
pub use verification::{Archive, Trial, Verification};
use vibe_circuit_document::{FileStamp, library_file_path};
type Result<T> = std::result::Result<T, String>;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
use vibe_circuit_document::{Document, digest};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};
const FILE_LIMIT: u64 = 32 * 1024 * 1024;
pub const PACKAGE_LIMIT: usize = 256 * 1024 * 1024;
pub struct Package {
    pub entries: BTreeMap<String, Vec<u8>>,
    pub known: BTreeMap<PathBuf, String>,
    pub libraries: Vec<Value>,
    pub issues: Vec<String>,
    total: usize,
    next: usize,
    depth: usize,
    pub main: String,
    revision: String,
}
pub fn filename(name: &str, fallback: &str) -> String {
    let name = name.rsplit(['/', '\\']).next().unwrap_or(fallback);
    let mut safe: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*#".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    safe = safe.trim_end_matches([' ', '.']).to_owned();
    if safe.len() > 180 {
        let extension = Path::new(&safe)
            .extension()
            .and_then(|s| s.to_str())
            .filter(|s| s.len() <= 10)
            .map(|s| format!(".{s}"));
        while safe.len() > 168 {
            safe.pop();
        }
        if let Some(extension) = extension {
            safe.push_str(&extension);
        }
    }
    let stem = safe.split('.').next().unwrap_or("").to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
    {
        safe.insert(0, '_');
    }
    if safe.is_empty() || safe == "." || safe == ".." {
        fallback.into()
    } else {
        safe
    }
}
pub(crate) fn read_library(path: &Path) -> Result<Vec<u8>> {
    let file = std::fs::File::open(path).map_err(|_| "无法读取组件库")?;
    let stamp = FileStamp::of(&file).map_err(|_| "无法检查组件库")?;
    let meta = file.metadata().map_err(|_| "无法检查组件库")?;
    if !meta.is_file() || meta.len() > FILE_LIMIT {
        return Err("组件库不是普通文件或超过 32 MB".into());
    }
    let mut bytes = Vec::new();
    file.take(FILE_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取组件库")?;
    if bytes.len() as u64 > FILE_LIMIT {
        return Err("组件库超过 32 MB".into());
    }
    if FileStamp::at(path).as_ref().ok() != Some(&stamp) {
        return Err("组件库已改变，请重新核对".into());
    }
    Ok(bytes)
}
impl Package {
    pub fn new(doc: &Document, pending: &BTreeMap<String, Image>) -> Result<Self> {
        let mut name = filename(doc.name(), "circuit.circ");
        if !name.to_ascii_lowercase().ends_with(".circ") {
            name.push_str(".circ");
        }
        let main = format!("project/{name}");
        let mut package = Self {
            entries: BTreeMap::new(),
            known: BTreeMap::new(),
            libraries: vec![],
            issues: vec![],
            total: doc.bytes().len(),
            next: 0,
            depth: 0,
            main: main.clone(),
            revision: doc.revision(),
        };
        if let Some(path) = &doc.path {
            package.known.insert(path.clone(), main.clone());
        }
        let bytes = package.circuit(doc, &main)?;
        package.add_entry(main.clone(), bytes)?;
        if let Err(error) = package.include_images(doc, pending, &main) {
            package.issues.push(error.to_string());
        }
        Ok(package)
    }

    fn include_images(
        &mut self,
        doc: &Document,
        pending: &BTreeMap<String, Image>,
        entry: &str,
    ) -> Result<()> {
        let (directory, _) = entry.rsplit_once('/').ok_or("工程包路径无效")?;
        for path in images::export_references(doc)? {
            let image = images::resolve(pending, doc.path.as_deref(), &path)
                .map_err(|e| format!("无法打包图片 {path} · {e}"))?;
            let name = format!("{directory}/{path}");
            if self
                .entries
                .get(&name)
                .is_some_and(|data| data.as_slice() == image.bytes.as_ref())
            {
                continue;
            }
            if self
                .entries
                .keys()
                .any(|old| old.to_lowercase() == name.to_lowercase())
            {
                return Err(format!("工程包内存在同名图片 · {name}"));
            }
            self.total = self.total.saturating_add(image.bytes.len());
            if self.total > PACKAGE_LIMIT {
                return Err("工程包超过 256 MB".into());
            }
            self.add_entry(name, image.bytes.to_vec())?;
        }
        Ok(())
    }
    pub fn add_entry(&mut self, name: String, bytes: Vec<u8>) -> Result<()> {
        if bytes.len() as u64 > FILE_LIMIT {
            return Err("单份工程记录超过 32 MB".into());
        }
        let size = self.entries.values().map(Vec::len).sum::<usize>();
        if size.saturating_add(bytes.len()) > PACKAGE_LIMIT {
            return Err("工程包超过 256 MB".into());
        }
        let key = name.to_lowercase();
        if name
            .split('/')
            .any(|part| part.is_empty() || filename(part, "") != part)
            || self.entries.keys().any(|entry| {
                let other = entry.to_lowercase();
                key == other
                    || key.starts_with(&format!("{other}/"))
                    || other.starts_with(&format!("{key}/"))
            })
        {
            return Err("工程记录路径不安全或重复，未导出".into());
        }
        self.entries.insert(name, bytes);
        Ok(())
    }
    fn circuit(&mut self, doc: &Document, entry: &str) -> Result<Vec<u8>> {
        if self.depth >= 32 {
            return Err("组件库嵌套超过 32 层".into());
        }
        self.depth += 1;
        let base = doc.path.as_deref().and_then(Path::parent);
        let result = doc.portable_bytes(|desc| match self.dependency(desc, base, entry) {
            Ok((rewritten, info)) => {
                if let Some(info) = info {
                    self.libraries.push(info)
                }
                Some(rewritten)
            }
            Err(error) => {
                let name = filename(desc.split('#').nth(1).unwrap_or(desc), "组件库");
                self.issues.push(format!("{name}：{error}"));
                self.libraries
                    .push(json!({"name":name,"kind":"external","available":false,"error":error}));
                None
            }
        });
        self.depth -= 1;
        result.map_err(|error| error.to_string())
    }
    fn dependency(
        &mut self,
        desc: &str,
        base: Option<&Path>,
        entry: &str,
    ) -> Result<(String, Option<Value>)> {
        let (kind, rest) = desc.split_once('#').ok_or("无法识别组件库引用")?;
        if !matches!(kind, "jar" | "file") {
            return Err("无法打包这种组件库引用".into());
        }
        let (source, suffix) = if kind == "jar" {
            let (file, class) = rest.split_once('#').ok_or("组件库缺少入口类")?;
            if class.is_empty()
                || class.contains(['#', '/', '\\', ':'])
                || class.chars().any(char::is_control)
            {
                return Err("组件库入口类无效".into());
            }
            (file, format!("#{class}"))
        } else {
            (rest, String::new())
        };
        let expected = if kind == "jar" { "jar" } else { "circ" };
        let name = filename(source, "library");
        if Path::new(&name)
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case(expected))
        {
            return Err(format!("需要 .{expected} 组件库"));
        }
        // Match the loader's basename fallback. A symlink's dependencies
        // are relative to its opened name, not to its final target.
        let candidate = base.map_or_else(
            || PathBuf::from(source),
            |base| library_file_path(base, source),
        );
        if !candidate.is_absolute() {
            return Err("先保存电路以定位相对组件库".into());
        }
        let path = candidate
            .parent()
            .ok_or("组件库地址无效")?
            .canonicalize()
            .map_err(|_| "组件库文件不存在")?
            .join(candidate.file_name().ok_or("组件库地址无效")?);
        if !path.is_file() {
            return Err("组件库文件不存在".into());
        }
        let (target, info) = if let Some(existing) = self.known.get(&path) {
            (existing.clone(), None)
        } else {
            if self.next >= 1000 {
                return Err("组件库数量超过限制".into());
            }
            let bytes = read_library(&path)?;
            self.total = self
                .total
                .checked_add(bytes.len())
                .ok_or("工程包超过大小限制")?;
            if self.total > PACKAGE_LIMIT {
                return Err("工程包超过 256 MB".into());
            }
            self.next += 1;
            let prefix = format!("{}-", self.next);
            let basename = name.strip_prefix(&prefix).unwrap_or(&name);
            let basename = filename(&format!("{prefix}{basename}"), "library");
            let target = format!("project/libraries/{basename}");
            self.known.insert(path.clone(), target.clone());
            let content = if kind == "file" {
                let library = Document::from_bytes(name.clone(), Some(path.clone()), bytes, true)
                    .map_err(|error| error.to_string())?;
                self.include_images(&library, &BTreeMap::new(), &target)?;
                self.circuit(&library, &target)?
            } else {
                bytes
            };
            self.add_entry(target.clone(), content)?;
            (
                target,
                Some(json!({"name":name,"kind":kind,"available":true})),
            )
        };
        let parent = Path::new(entry).parent().ok_or("工程包路径无效")?;
        // The archive layout has only project/ and project/libraries/; references remain relative.
        let reference = if parent == Path::new("project") {
            target.strip_prefix("project/").unwrap().to_owned()
        } else if let Some(name) = target.strip_prefix("project/libraries/") {
            name.to_owned()
        } else {
            format!("../{}", target.strip_prefix("project/").unwrap())
        };
        Ok((format!("{kind}#{reference}{suffix}"), info))
    }
    pub fn archive(&self) -> Result<Archive> {
        self.archive_for(None)
    }

    fn archive_for(&self, output_dir: Option<&Path>) -> Result<Archive> {
        if !self.issues.is_empty() {
            return Err(self.issues.join("\n"));
        }
        let record = self.record()?;
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);
        for (name, bytes) in self.contents(&record) {
            zip.start_file(name, options)
                .map_err(|_| "无法创建工程包")?;
            zip.write_all(bytes).map_err(|_| "无法写入工程包")?;
        }
        let bytes = zip.finish().map_err(|_| "无法完成工程包")?.into_inner();
        let scratch = verification::scratch(&tempfile::env::temp_dir(), output_dir)?;
        let verification = self.verify(&bytes, &record, scratch)?;
        Ok(Archive {
            bytes,
            verification,
        })
    }
}

pub struct Delivery {
    pub package: Package,
    pub archive: Archive,
    pub logisim: Option<Companion>,
    pub opening_hint: String,
}

pub enum DeliveryMode {
    /// SDK and older host clients keep their automatic companion behavior.
    Automatic {
        always_include_guide: bool,
    },
    Vibe,
    Logisim,
}

#[derive(Debug, serde::Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LogisimPreview {
    Available {
        adjusted_refresh: bool,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        retained_mouse: Vec<String>,
    },
    Unavailable {
        reason: String,
    },
}

async fn peripheral_library(info: &guide::Guide, launcher: &Launcher) -> Option<Result<Vec<u8>>> {
    if let Some(feature) = info.library_feature {
        Some(Err(format!(
            "外部电路库中含{feature}，仅支持转换同一文件内的外设"
        )))
    } else if info.needs_copy() {
        Some(
            launcher
                .peripherals_jar()
                .await
                .map_err(|_| "缺少适用于原版的外设库".to_string()),
        )
    } else {
        None
    }
}

impl Package {
    /// Bind a dialog choice to the actual draft, including pending assets and layout.
    pub fn fingerprint(&self) -> Result<String> {
        Ok(digest(&self.record()?))
    }

    /// Use the real conversion, including its resource and size checks, but
    /// never compress, extract, start a simulation, or write a destination.
    pub async fn preview_logisim(self, launcher: &Launcher) -> Result<Option<LogisimPreview>> {
        let info = guide::Guide::inspect(&self);
        let (source, library) = self.prepare_logisim(launcher, &info).await?;
        let Some(library) = library else {
            return Ok(None);
        };
        let check = tokio::task::spawn_blocking(move || {
            let ready = library?;
            let retained_mouse = ready.retained_mouse();
            let (package, adjusted_refresh) = source.into_logisim(ready)?;
            package.record()?;
            Ok(LogisimPreview::Available {
                adjusted_refresh,
                retained_mouse,
            })
        })
        .await
        .map_err(|_| "未能检查原版兼容性，请重试".to_string())?;
        Ok(Some(match check {
            Ok(preview) => preview,
            Err(reason) => LogisimPreview::Unavailable { reason },
        }))
    }

    /// An explicit target produces exactly one version. Never publish an
    /// editable archive in place of a failed conversion.
    pub async fn deliver(self, launcher: &Launcher, mode: DeliveryMode) -> Result<Delivery> {
        self.deliver_to(launcher, mode, None).await
    }

    async fn deliver_to(
        self,
        launcher: &Launcher,
        mode: DeliveryMode,
        output_dir: Option<PathBuf>,
    ) -> Result<Delivery> {
        let info = guide::Guide::inspect(&self);
        let (mut source, library) = if matches!(mode, DeliveryMode::Vibe) {
            (self, None)
        } else {
            self.prepare_logisim(launcher, &info).await?
        };
        tokio::task::spawn_blocking(move || {
            let (package, logisim, opening_hint) = match mode {
                DeliveryMode::Logisim => {
                    let ready = library.ok_or("当前工程没有需要转换的交互外设，请重新检查")??;
                    let retained_mouse = ready.retained_mouse();
                    let (package, _) = source.into_logisim(ready)?;
                    let entry = package.main.clone();
                    let hint = format!(
                        "完整解压后用原版 Logisim-ITA 2.16 打开 {entry}，请保留 libraries 文件夹。"
                    );
                    (
                        package,
                        Some(Companion::Included {
                            entry,
                            retained_mouse,
                        }),
                        hint,
                    )
                }
                DeliveryMode::Vibe => {
                    let hint = source.add_guide(&info, None)?;
                    (source, None, hint)
                }
                DeliveryMode::Automatic {
                    always_include_guide,
                } => {
                    let copy = library.map(|lib| source.companion(lib));
                    let hint = if always_include_guide || copy.is_some() {
                        source.add_guide(&info, copy.as_ref())?
                    } else {
                        String::new()
                    };
                    (source, copy, hint)
                }
            };
            let archive = package.archive_for(output_dir.as_deref())?;
            Ok(Delivery {
                package,
                archive,
                logisim,
                opening_hint,
            })
        })
        .await
        .map_err(|_| "未能检查工程包，请重试")?
    }
}

/// Publish a new ZIP only. Recheck both the source and the entire dependency
/// snapshot after assembling and writing the temporary file.
pub(super) async fn export(
    file: &crate::Project,
    req: &Value,
    launcher: &Launcher,
) -> crate::Result<Value> {
    let storage = file.storage.as_ref().ok_or_else(crate::host_owned)?;
    let target = Path::new(crate::text(req, "path")?);
    let parent = target
        .parent()
        .filter(|_| {
            target.is_absolute()
                && target
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
        })
        .ok_or_else(|| invalid("Choose an absolute output path ending in .zip."))?;
    let package = Package::new(&file.doc, &storage.images).map_err(|e| err("EXPORT", e))?;
    let Delivery {
        package,
        logisim,
        archive: Archive {
            bytes,
            verification,
        },
        ..
    } = package
        .deliver_to(
            launcher,
            DeliveryMode::Automatic {
                always_include_guide: false,
            },
            Some(parent.to_owned()),
        )
        .await
        .map_err(|e| err("EXPORT", e))?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(|e| err("EXPORT", e))?;
    staged
        .write_all(&bytes)
        .and_then(|_| staged.as_file().sync_all())
        .map_err(|e| err("EXPORT", e))?;
    file.verify()?;
    staged
        .persist_noclobber(target)
        .map_err(|e| match e.error.kind() {
            std::io::ErrorKind::AlreadyExists => err(
                "ALREADY_EXISTS",
                "The ZIP already exists. Choose a new file name.",
            ),
            _ => err("EXPORT", e),
        })?;
    Ok(
        json!({"logisim":logisim,"verification":verification,"entry":package.main,"bytes":bytes.len(),"sourceRevision":file.doc.revision(),"artifactSha256":digest(&package.entries[&package.main])}),
    )
}
