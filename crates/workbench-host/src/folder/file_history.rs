//! Content-addressed file history. It lives in application state, never in the project.
use crate::Result;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use vibe_circuit_document::{FileReplacement, FileStamp, Folder, digest};

const FILE_LIMIT: u64 = 32 * 1024 * 1024;
const TREE_LIMIT: u64 = 256 * 1024 * 1024;
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Version {
    pub directory: bool,
    pub digest: String,
    pub stored: bool,
    #[serde(default)]
    pub binding: Option<String>,
    // Do not treat ordinary metadata churn as a content edit. Before
    // removing an addition, also check it is still the recorded file.
    #[serde(default)]
    identity: Option<String>,
}
impl PartialEq for Version {
    fn eq(&self, other: &Self) -> bool {
        self.directory == other.directory
            && self.digest == other.digest
            && self.stored == other.stored
    }
}
impl Eq for Version {}
impl Version {
    fn same_file(&self, other: &Self) -> bool {
        // Old journals still support content comparison. They cannot
        // establish that removing an addition will delete the same file.
        self.identity.is_some() && self.identity == other.identity
    }
}
pub(crate) type Manifest = BTreeMap<String, Version>;
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Change {
    pub id: String,
    pub title: String,
    pub at: u64,
    pub before: Manifest,
    pub after: Manifest,
    #[serde(default)]
    pub movement: Option<(String, String)>,
    #[serde(default)]
    undone: bool,
}
#[derive(Default, Serialize, Deserialize)]
struct Index {
    #[serde(default)]
    root: Option<String>,
    head: Manifest,
    entries: Vec<Change>,
}
pub(crate) struct History {
    directory: PathBuf,
    index: Index,
}

fn ignored(name: &str) -> bool {
    [".git", "node_modules", "target", ".workbench-state", ".ssh"].contains(&name)
        || name.starts_with(".vibe-file-")
}
// A Windows junction can redirect a directory without being a symlink.
// Keep ordinary cloud files eligible when their canonical path is unchanged.
fn redirected(path: &Path, metadata: &fs::Metadata) -> bool {
    if metadata.is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return !path.canonicalize().is_ok_and(|actual| actual == path);
        }
    }
    #[cfg(not(windows))]
    let _ = path;
    false
}
pub(crate) fn version(path: &Path) -> Result<Option<Version>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if redirected(path, &metadata) {
        return Err("符号链接不能用于覆盖或历史恢复".into());
    }
    if metadata.is_dir() {
        return Ok(Some(Version {
            directory: true,
            digest: String::new(),
            stored: true,
            binding: None,
            identity: FileStamp::entry(path)
                .ok()
                .map(|stamp| stamp.identity_key()),
        }));
    }
    if !metadata.is_file() {
        return Err("只支持普通文件和文件夹".into());
    }
    let stored = metadata.len() <= FILE_LIMIT;
    let mut file = fs::File::open(path)?;
    let identity = super::file_references::file_key(&file).ok();
    let signature = if stored {
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        digest(&bytes)
    } else {
        format!(
            "large:{}:{:?}",
            metadata.len(),
            metadata.modified().map_err(|e| e.to_string())?
        )
    };
    Ok(Some(Version {
        directory: false,
        digest: signature,
        stored,
        binding: None,
        identity,
    }))
}
fn scan(
    root: &Path,
    path: &Path,
    blobs: &Path,
    result: &mut Manifest,
    total: &mut u64,
) -> Result<()> {
    for entry in fs::read_dir(path).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if ignored(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
        if redirected(&entry.path(), &metadata) || (!metadata.is_dir() && !metadata.is_file()) {
            continue;
        }
        if result.len() >= 20_000 {
            return Err("工程文件过多，无法记录文件历史".into());
        }
        let relative = entry
            .path()
            .strip_prefix(root)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        let mut value = version(&entry.path())?.ok_or("文件在扫描时已删除，请重试")?;
        if !value.directory && value.stored {
            *total += metadata.len();
            value.stored = *total <= TREE_LIMIT;
            if value.stored {
                let bytes = fs::read(entry.path()).map_err(|e| e.to_string())?;
                if digest(&bytes) != value.digest {
                    return Err("文件正在被其他程序修改，请重试".into());
                }
                let blob = blobs.join(&value.digest);
                if !blob.exists() {
                    write_blob(&blob, &bytes)?;
                }
            }
        }
        result.insert(relative, value);
        if metadata.is_dir() {
            scan(root, &entry.path(), blobs, result, total)?;
        }
    }
    Ok(())
}
/// Publishes `bytes` as a new file of the user's folder (`path` must not exist),
/// with `permissions` when it takes the place of a file.
pub(crate) fn write_new(
    path: &Path,
    bytes: &[u8],
    permissions: Option<fs::Permissions>,
) -> Result<()> {
    let staged = stage(path, bytes, true)?;
    #[cfg(unix)]
    if let Some(permissions) = permissions {
        staged
            .as_file()
            .set_permissions(permissions)
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = permissions;
    publish(staged, path)
}
/// Stores a history blob (`path` must not exist).
fn write_blob(path: &Path, bytes: &[u8]) -> Result<()> {
    publish(stage(path, bytes, false)?, path)
}
/// The bytes in a temporary file next to `path`: private to the user (0600), or
/// with a new file's permissions for a file of the user's folder.
fn stage(path: &Path, bytes: &[u8], user_file: bool) -> Result<tempfile::NamedTempFile> {
    let parent = path.parent().ok_or("无效文件路径")?;
    let mut staged = if user_file {
        crate::staged_user_file(parent)
    } else {
        tempfile::Builder::new()
            .prefix(".vibe-file-")
            .tempfile_in(parent)
    }
    .map_err(|e| e.to_string())?;
    staged.write_all(bytes).map_err(|e| e.to_string())?;
    Ok(staged)
}
fn publish(staged: tempfile::NamedTempFile, path: &Path) -> Result<()> {
    staged.as_file().sync_all().map_err(|e| e.to_string())?;
    staged.persist_noclobber(path).map_err(|e| e.to_string())?;
    Ok(())
}
/// Never overwrite an entry that changed after the user's review. Even the final
/// publish is exclusive, so a concurrent writer keeps its newly-created file.
pub(crate) fn replace_checked(
    path: &Path,
    expected: Option<&Version>,
    bytes: Option<&[u8]>,
) -> Result<()> {
    // Take the same lock as an open document before reading the version.
    // An atomic save in another window must not fit between that read and
    // moving the file. The exclusive publish then protects the vacant path.
    let lock = if expected.is_some_and(|v| !v.directory) {
        if !fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
            return Err("文件在此之后又有改动，未覆盖当前内容".into());
        }
        Some(FileReplacement::lock(path).map_err(|_| "文件正在被其他程序修改，请重试")?)
    } else {
        None
    };
    let current = version(path)?;
    // An explicit content replacement compares the reviewed bytes. A
    // save followed by Undo can rewrite those bytes into a fresh file.
    // Deletion must additionally match the original item on disk.
    if current.as_ref().is_some_and(|v| v.identity.is_none()) {
        return Err("无法确认当前文件身份，未改动文件".into());
    }
    if current.as_ref() != expected
        || bytes.is_none()
            && expected
                .zip(current.as_ref())
                .is_some_and(|(old, now)| !old.same_file(now))
    {
        return Err("文件在此之后又有改动，未覆盖当前内容".into());
    }
    let permissions = fs::metadata(path).ok().map(|m| m.permissions());
    let backup = if expected.is_some() {
        let directory = tempfile::Builder::new()
            .prefix(".vibe-file-")
            .tempdir_in(path.parent().ok_or("无效路径")?)
            .map_err(|e| e.to_string())?;
        let saved = directory.path().join("previous");
        if let Some(writer) = lock.as_ref() {
            writer
                .verify(path)
                .map_err(|_| "文件正在被其他程序修改，请重试")?;
        }
        fs::rename(path, &saved).map_err(|e| e.to_string())?;
        drop(lock);
        let moved = version(&saved).ok().flatten();
        if moved.as_ref() != expected
            || current
                .as_ref()
                .zip(moved.as_ref())
                .is_some_and(|(old, now)| !old.same_file(now))
        {
            if let Ok(bytes) = fs::read(&saved)
                && write_new(path, &bytes, permissions.clone()).is_ok()
            {
                let _ = fs::remove_file(&saved);
            }
            // Preserve the unexpected content if another writer also recreated the path.
            if saved.exists() {
                let retained = directory.keep();
                return Err(format!(
                    "文件正在被其他程序修改；原内容保留在 {}",
                    retained.display()
                )
                .into());
            }
            return Err("文件正在被其他程序修改，请重试".into());
        }
        Some((directory, saved))
    } else {
        None
    };
    if let Some(bytes) = bytes
        && let Err(error) = write_new(path, bytes, permissions.clone())
    {
        if let Some((directory, saved)) = backup {
            if let Ok(bytes) = fs::read(&saved)
                && write_new(path, &bytes, permissions.clone()).is_ok()
            {
                let _ = fs::remove_file(&saved);
            }
            if saved.exists() {
                let retained = directory.keep();
                return Err(format!("{error}；原内容保留在 {}", retained.display()).into());
            }
        }
        return Err(error);
    }
    Ok(())
}
/// Resolve without accepting a symlink at any level, including internal aliases.
/// The caller checks that any missing parents will be restored by this change.
fn restore_path(folder: &Folder, relative: &str) -> Result<PathBuf> {
    folder.verified_identity()?;
    let mut path = folder.path.clone();
    for component in Path::new(relative).components() {
        let std::path::Component::Normal(name) = component else {
            return Err("无效的历史路径".into());
        };
        path.push(name);
        match fs::symlink_metadata(&path) {
            Ok(metadata) if redirected(&path, &metadata) => {
                return Err("历史路径现为符号链接，未恢复文件".into());
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(path)
}
impl History {
    pub fn open(state: &Path, folder: &Folder) -> Result<Self> {
        let root = folder.verified_identity()?;
        let base = state.join("file-history");
        // Keep existing journals at the original location. A new project
        // placed at the same path starts separately. Moving the first one
        // back restores access to its log without modifying the other one.
        let original = digest(folder.id.as_bytes());
        let alternate = digest(format!("{}:{root}", folder.id).as_bytes());
        for key in [original, alternate] {
            let directory = base.join(key);
            let index_path = directory.join("index.json");
            let existing = index_path.try_exists()?;
            let index: Index = if existing {
                serde_json::from_slice(&fs::read(&index_path)?)
                    .map_err(|e| format!("文件历史无法读取：{e}"))?
            } else {
                Index::default()
            };
            if index.root.as_deref().is_some_and(|prior| prior != root) {
                continue;
            }
            fs::create_dir_all(directory.join("blobs"))?;
            let mut history = Self { directory, index };
            if history.index.root.is_none() {
                history.index.root = Some(root.to_owned());
                if !existing {
                    history.index.head = history.snapshot(folder)?;
                }
                history.save()?;
            }
            return Ok(history);
        }
        Err("文件历史属于另一个工程文件夹".into())
    }
    pub fn snapshot(&self, folder: &Folder) -> Result<Manifest> {
        if self.index.root.as_deref() != Some(folder.verified_identity()?) {
            return Err("文件历史属于另一个工程文件夹".into());
        }
        let mut result = BTreeMap::new();
        scan(
            &folder.path,
            &folder.path,
            &self.directory.join("blobs"),
            &mut result,
            &mut 0,
        )?;
        let state = self
            .directory
            .parent()
            .and_then(Path::parent)
            .ok_or("无效历史目录")?;
        folder.verified_identity()?;
        let bindings = super::file_references::References::open(state, folder)?.bindings(folder);
        for (path, version) in &mut result {
            version.binding = bindings.get(path).cloned();
        }
        Ok(result)
    }
    fn save(&self) -> Result<()> {
        let mut file =
            tempfile::NamedTempFile::new_in(&self.directory).map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut file, &self.index).map_err(|e| e.to_string())?;
        file.as_file().sync_all().map_err(|e| e.to_string())?;
        file.persist(self.directory.join("index.json"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    /// Records what changed since the last checkpoint. The entry comes back
    /// when a difference was recorded; an unchanged folder records nothing.
    pub fn checkpoint(
        &mut self,
        folder: &Folder,
        title: &str,
        movement: Option<(String, String)>,
    ) -> Result<Option<Change>> {
        let current = self.snapshot(folder)?;
        if current == self.index.head && movement.is_none() {
            self.index.head = current;
            self.save()?;
            return Ok(None);
        }
        let mut before = Manifest::new();
        let mut after = Manifest::new();
        for path in self.index.head.keys().chain(current.keys()) {
            if self.index.head.get(path) != current.get(path) {
                if let Some(value) = self.index.head.get(path) {
                    before.insert(path.clone(), value.clone());
                }
                if let Some(value) = current.get(path) {
                    after.insert(path.clone(), value.clone());
                }
            }
        }
        let record = |title: &str, before, after, movement| Change {
            id: uuid::Uuid::new_v4().to_string(),
            title: title.into(),
            at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            before,
            after,
            movement,
            undone: false,
        };
        // Only the rename is reversed by a movement undo. Separate
        // other writes observed between the two scans, including siblings
        // whose names happen to share the same prefix.
        if let Some((from, to)) = &movement {
            let from = from.replace('\\', "/");
            let to = to.replace('\\', "/");
            let (moved_before, other_before): (Manifest, Manifest) = before
                .into_iter()
                .partition(|(path, _)| Path::new(path).starts_with(&from));
            let (moved_after, other_after): (Manifest, Manifest) = after
                .into_iter()
                .partition(|(path, _)| Path::new(path).starts_with(&to));
            if !other_before.is_empty() || !other_after.is_empty() {
                self.index
                    .entries
                    .insert(0, record("文件改动", other_before, other_after, None));
            }
            before = moved_before;
            after = moved_after;
        }
        let change = record(title, before, after, movement);
        self.index.entries.insert(0, change.clone());
        self.index.entries.truncate(100);
        self.index.head = current;
        self.save()?;
        // Bound retained history by references, rather than leaking abandoned blobs.
        let used: std::collections::BTreeSet<&str> = self
            .index
            .head
            .values()
            .chain(
                self.index
                    .entries
                    .iter()
                    .flat_map(|c| c.before.values().chain(c.after.values())),
            )
            .filter(|v| v.stored && !v.directory)
            .map(|v| v.digest.as_str())
            .collect();
        for blob in fs::read_dir(self.directory.join("blobs")).map_err(|e| e.to_string())? {
            let blob = blob.map_err(|e| e.to_string())?;
            if !used.contains(blob.file_name().to_string_lossy().as_ref()) {
                fs::remove_file(blob.path()).map_err(|e| e.to_string())?;
            }
        }
        Ok(Some(change))
    }
    /// The disk change already succeeded. Retire the original action
    /// even if a later scan cannot build the inverse history entry.
    pub fn finish_undo(&mut self, folder: &Folder, change: &Change) -> Result<()> {
        let original = self
            .index
            .entries
            .iter_mut()
            .find(|entry| entry.id == change.id)
            .ok_or("原记录已不在文件历史中")?;
        original.undone = true;
        self.save()?;
        let movement = change
            .movement
            .as_ref()
            .map(|(from, to)| (to.clone(), from.clone()));
        self.checkpoint(folder, &format!("撤销：{}", change.title), movement)?;
        Ok(())
    }
    pub fn change(&self, id: &str) -> Result<Change> {
        self.index
            .entries
            .iter()
            .find(|e| e.id == id)
            .cloned()
            .ok_or("文件历史已更新，请刷新".into())
    }
    pub fn paths(change: &Change) -> Vec<String> {
        change
            .before
            .keys()
            .chain(change.after.keys())
            .cloned()
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect()
    }
    pub fn undoable(change: &Change) -> bool {
        if change.undone {
            return false;
        }
        if change.movement.is_some() {
            // A move uses the current file, not a retained content copy.
            return !change.before.is_empty() && !change.after.is_empty();
        }
        change
            .before
            .values()
            .chain(change.after.values())
            .all(|value| value.stored)
    }
    pub fn entry(change: &Change) -> serde_json::Value {
        let files = Self::paths(change)
            .into_iter()
            .map(|path| {
                let kind = if !change.before.contains_key(&path) {
                    "added"
                } else if !change.after.contains_key(&path) {
                    "deleted"
                } else {
                    "modified"
                };
                serde_json::json!({"path":path, "kind":kind})
            })
            .collect::<Vec<_>>();
        let mut entry = serde_json::json!({
            "id":change.id, "title":change.title, "at":change.at,
            "undoable":Self::undoable(change), "files":files,
        });
        if let Some((from, to)) = &change.movement {
            entry["movement"] = serde_json::json!({"from":from, "to":to});
        }
        if change.undone {
            entry["undone"] = true.into();
        }
        entry
    }
    pub fn list(&self) -> serde_json::Value {
        serde_json::json!(
            self.index
                .entries
                .iter()
                .map(Self::entry)
                .collect::<Vec<_>>()
        )
    }
    pub fn bytes(&self, value: &Version) -> Result<Vec<u8>> {
        if !value.stored || value.directory {
            return Err("此项没有可恢复的文件内容".into());
        }
        let bytes = fs::read(self.directory.join("blobs").join(&value.digest))
            .map_err(|e| e.to_string())?;
        if digest(&bytes) != value.digest {
            return Err("文件历史内容损坏，未改动当前文件".into());
        }
        Ok(bytes)
    }
    pub fn detail(&self, id: &str, path: &str) -> Result<serde_json::Value> {
        let change = self.change(id)?;
        if !Self::paths(&change).iter().any(|p| p == path) {
            return Err("此文件不属于所选改动".into());
        }
        let preview = |v: Option<&Version>| -> Result<serde_json::Value> {
            let Some(v) = v else {
                return Ok(serde_json::Value::Null);
            };
            if v.directory {
                return Ok(serde_json::json!({"kind":"directory"}));
            }
            if !v.stored {
                return Ok(serde_json::json!({"kind":"large"}));
            }
            let bytes = self.bytes(v)?;
            if bytes.contains(&0) {
                return Ok(serde_json::json!({"kind":"binary"}));
            }
            let Ok(text) = String::from_utf8(bytes) else {
                return Ok(serde_json::json!({"kind":"binary"}));
            };
            let clipped: String = text.chars().take(200_000).collect();
            Ok(
                serde_json::json!({"kind":"text","truncated":clipped.len()!=text.len(),"text":clipped}),
            )
        };
        Ok(
            serde_json::json!({"before":preview(change.before.get(path))?,"after":preview(change.after.get(path))?}),
        )
    }
    pub fn validate_undo(&self, folder: &Folder, change: &Change) -> Result<()> {
        if change.undone {
            return Err("这组改动已撤销，请查看最新的文件改动".into());
        }
        if !Self::undoable(change) {
            return Err(if change.movement.is_some() {
                "没有记录完整的移动路径，无法撤销"
            } else {
                "此改动包含未保留内容的大文件，无法撤销"
            }
            .into());
        }
        let current = self.snapshot(folder)?;
        for relative in Self::paths(change) {
            restore_path(folder, &relative)?;
            let before = change.before.get(&relative);
            let after = change.after.get(&relative);
            if current.get(&relative) != after {
                return Err(format!("“{relative}”在此之后又有改动，未覆盖当前内容").into());
            }
            if let (Some(expected), Some(actual)) = (after, current.get(&relative))
                && before.is_none_or(|old| old.directory != expected.directory)
                && !expected.same_file(actual)
            {
                if expected.identity.is_none() || actual.identity.is_none() {
                    return Err(format!("无法核对“{relative}”的文件身份，未移除当前文件").into());
                }
                return Err(format!("“{relative}”已被同名文件替换，未移除当前文件").into());
            }
            if before.is_some()
                && let Some((parent, _)) = relative.rsplit_once('/')
                && !current.get(parent).is_some_and(|v| v.directory)
                && !change.before.get(parent).is_some_and(|v| v.directory)
            {
                return Err(
                    format!("“{relative}”的上级文件夹“{parent}”已不存在，未改动工程").into(),
                );
            }
            if change.movement.is_none() {
                // A failure must also be able to restore the starting bytes.
                for version in [before, after]
                    .into_iter()
                    .flatten()
                    .filter(|v| !v.directory)
                {
                    self.bytes(version)?;
                }
            }
            // A newly added directory may now contain unrelated files, including
            // ignored entries. Never remove it recursively while undoing an import.
            if change.after.get(&relative).is_some_and(|v| v.directory)
                && !change.before.contains_key(&relative)
            {
                // read_dir also sees ignored and symlink entries omitted by snapshots.
                for child in fs::read_dir(folder.path.join(&relative)).map_err(|e| e.to_string())? {
                    let child = child.map_err(|e| e.to_string())?;
                    let path = format!("{relative}/{}", child.file_name().to_string_lossy());
                    if !change.after.contains_key(&path) {
                        return Err(format!("“{relative}”含有后续新增文件，无法撤销").into());
                    }
                }
            }
        }
        Ok(())
    }
    /// The steps that change the kind of an entry are split (remove,
    /// then create). This also gives a failed batch a safe reverse order.
    fn restore_step(&self, folder: &Folder, step: &RestoreStep) -> Result<()> {
        let path = restore_path(folder, &step.relative)?;
        match (step.expected.as_ref(), step.target.as_ref()) {
            (Some(current), None) if current.directory => {
                if version(&path)?
                    .as_ref()
                    .is_none_or(|v| !v.directory || !current.same_file(v))
                {
                    return Err("文件夹在撤销期间发生了变化".into());
                }
                fs::remove_dir(&path).map_err(|e| format!("文件夹已有其他内容或正在使用：{e}"))?;
            }
            (None, Some(value)) if value.directory => {
                fs::create_dir(&path)?;
                if let Some(permissions) = &step.permissions {
                    fs::set_permissions(&path, permissions.clone())?;
                }
            }
            (None, Some(value)) => write_new(&path, &self.bytes(value)?, step.permissions.clone())?,
            (current, target) => {
                let bytes = target.map(|v| self.bytes(v)).transpose()?;
                replace_checked(&path, current, bytes.as_deref())?;
            }
        }
        Ok(())
    }

    pub fn restore(&self, folder: &Folder, change: &Change) -> Result<()> {
        self.validate_undo(folder, change)?;
        let paths = Self::paths(change);
        let mut steps = Vec::new();
        // Children go first on removal. A later mkdir/write must never
        // overwrite something another program placed there in the meantime.
        for relative in paths.iter().rev() {
            let before = change.before.get(relative);
            if let Some(after) = change.after.get(relative)
                && before.is_none_or(|v| v.directory != after.directory)
            {
                steps.push(RestoreStep {
                    relative: relative.clone(),
                    expected: Some(after.clone()),
                    target: None,
                    permissions: None,
                });
            }
        }
        for (relative, before) in &change.before {
            steps.push(RestoreStep {
                relative: relative.clone(),
                expected: change
                    .after
                    .get(relative)
                    .filter(|v| v.directory == before.directory)
                    .cloned(),
                target: Some(before.clone()),
                permissions: None,
            });
        }
        // When no path changes kind we can write the replacement files
        // first. A failed write then leaves all additions in place.
        if !change.before.iter().any(|(path, value)| {
            change
                .after
                .get(path)
                .is_some_and(|other| value.directory != other.directory)
        }) {
            steps.sort_by_key(|step| step.target.is_none());
        }
        self.apply_steps(folder, steps)
    }
    fn apply_steps(&self, folder: &Folder, steps: Vec<RestoreStep>) -> Result<()> {
        let mut rollback: Vec<RestoreStep> = Vec::new();
        for step in steps {
            let path = folder.path.join(&step.relative);
            let permissions = fs::symlink_metadata(&path)
                .ok()
                .map(|meta| meta.permissions());
            if let Err(error) = self.restore_step(folder, &step) {
                let mut failures = Vec::new();
                for previous in rollback.iter().rev() {
                    if let Err(e) = self.restore_step(folder, previous) {
                        failures.push(format!("“{}” {e}", previous.relative));
                    }
                }
                let outcome = if rollback.is_empty() {
                    "尚未写入其他项目".to_string()
                } else if failures.is_empty() {
                    "已退回本次撤销的其他写入".to_string()
                } else {
                    format!("请核查这些未能退回的项目：{}", failures.join("、"))
                };
                return Err(format!("撤销“{}”失败，{outcome}。{error}", step.relative).into());
            }
            let mut expected = step.target;
            if let Some(value) = &mut expected {
                // The recreated item has a fresh identity. Do not accept a
                // second replacement by another writer as part of rollback.
                value.identity = version(&path).ok().flatten().and_then(|v| v.identity);
            }
            rollback.push(RestoreStep {
                relative: step.relative,
                expected,
                target: step.expected,
                permissions,
            });
        }
        Ok(())
    }
}
struct RestoreStep {
    relative: String,
    expected: Option<Version>,
    target: Option<Version>,
    permissions: Option<fs::Permissions>,
}

#[cfg(test)]
mod tests;
