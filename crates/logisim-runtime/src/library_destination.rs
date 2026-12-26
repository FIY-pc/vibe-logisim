//! Decide before saving if a library would start resolving to the circuit
//! being written. This includes nested basename fallbacks and dangling links.
use super::{LibrarySnapshot, Result, Revision, library_descriptors, library_reference};
use std::{
    collections::BTreeSet,
    ffi::{OsStr, OsString},
    io::ErrorKind,
    path::{Path, PathBuf},
};

const CONFLICT: &str = "该位置会覆盖电路库或改变库引用，请换一个文件名或目录。";
const UNKNOWN: &str = "无法核对保存位置与电路库的关系，请检查文件路径。";

fn same_name(a: &OsStr, b: &OsStr) -> bool {
    #[cfg(any(windows, target_os = "macos"))]
    if let (Some(a), Some(b)) = (a.to_str(), b.to_str()) {
        return a.to_lowercase() == b.to_lowercase();
    }
    a == b
}

// Resolve existing parents, including ".." after a symbolic link. The
// destination itself does not yet exist, so canonicalize() alone cannot
// identify a dangling final link that publication would make live.
fn would_resolve_to(path: &Path, target: &Path) -> Result<bool> {
    let mut path = path.to_owned();
    for _ in 0..40 {
        let Some(parent) = path.parent() else {
            return Ok(false);
        };
        let directory = match parent.canonicalize() {
            Ok(dir) => dir,
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
                return Ok(false);
            }
            Err(_) => return Err(UNKNOWN.into()),
        };
        let Some(name) = path.file_name() else {
            return Ok(false);
        };
        let entry = directory.join(name);
        if same_name(entry.as_os_str(), target.as_os_str()) {
            return Ok(true);
        }
        match std::fs::symlink_metadata(&entry) {
            Ok(meta) if meta.is_symlink() => {
                let link = std::fs::read_link(&entry).map_err(|_| UNKNOWN)?;
                path = directory.join(link);
            }
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(UNKNOWN.into()),
            _ => return Ok(false),
        }
    }
    Err(UNKNOWN.into())
}

/// The original reference and the path actually loaded both matter. A
/// missing literal can outrank a loaded fallback as soon as a file appears.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LibraryPaths {
    paths: BTreeSet<PathBuf>,
    missing_at_root: BTreeSet<OsString>,
}

impl LibraryPaths {
    pub(super) fn scan(
        directory: Option<&Path>,
        descs: Vec<String>,
        mut load: impl FnMut(&Path, bool, bool) -> Result<Option<Vec<String>>>,
    ) -> Result<Self> {
        let mut paths = Self::default();
        let mut visited = BTreeSet::new();
        let mut pending = vec![(directory.map(Path::to_path_buf), descs, true)];
        while let Some((directory, descs, root)) = pending.pop() {
            for desc in descs {
                let Some((path, circuit, literal)) = library_reference(directory.as_deref(), &desc)
                else {
                    continue;
                };
                let found = path.is_absolute() && path.is_file();
                if !found
                    && root
                    && let Some(name) = path.file_name()
                {
                    paths.missing_at_root.insert(name.to_owned());
                }
                if let Some(nested) = load(&path, circuit, found)?
                    && circuit
                    && visited.insert(path.clone())
                {
                    if visited.len() > 256 {
                        return Err("外部组件库数量超过限制".into());
                    }
                    // Relative descriptors are resolved beside the actual
                    // name opened, even when that name is a symbolic link.
                    pending.push((path.parent().map(Path::to_path_buf), nested, false));
                }
                paths.paths.insert(path);
                paths.paths.insert(literal);
            }
        }
        Ok(paths)
    }

    /// Selecting a circuit rewrites its top-level library descriptors to
    /// resolved paths. Keep the selected originals too, without opening any
    /// library from the discarded definitions.
    pub fn from_selection(source: &Revision, selected: &Revision) -> Self {
        let mut result = Self::default();
        let Some(root) = source.directory() else {
            return result;
        };
        let used: BTreeSet<_> = selected.libraries().into_iter().map(|(id, _)| id).collect();
        for (id, desc) in source.libraries() {
            if used.contains(&id)
                && let Some((path, _)) = super::library_file(None, &desc)
            {
                result.paths.insert(root.join(path));
            }
        }
        result
    }

    /// Reserve even missing or malformed library names without executing
    /// plugins or requiring that the document be ready for simulation.
    pub fn read(revision: &Revision) -> Result<Self> {
        let descs = revision
            .libraries()
            .into_iter()
            .map(|(_, desc)| desc)
            .collect();
        Self::scan(revision.directory(), descs, |path, circuit, found| {
            if !circuit || !found {
                return Ok(None);
            }
            let bytes = std::fs::read(path).map_err(|_| UNKNOWN)?;
            Ok(library_descriptors(&bytes).ok())
        })
    }

    /// Validate a circuit or one of its associated files. Its parent
    /// directory must exist. No destination file needs to be created.
    pub fn check_write(&self, project_root: &Path, target: &Path) -> Result<()> {
        if self.paths.is_empty() {
            return Ok(());
        }
        let name = target.file_name().ok_or(UNKNOWN)?;
        let directory = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .canonicalize()
            .map_err(|_| UNKNOWN)?;
        let destination = directory.join(name);
        // A missing top-level library will also look next to the new file
        // after a move across directories. Nested libraries do not move.
        for path in self
            .paths
            .iter()
            .map(PathBuf::as_path)
            .chain(self.missing_at_root.iter().map(Path::new))
        {
            if would_resolve_to(&project_root.join(path), &destination)? {
                return Err(CONFLICT.into());
            }
        }
        Ok(())
    }

    pub fn check_save_target(&self, target: &Path) -> Result<()> {
        let root = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        self.check_write(root, target)
    }
}

impl LibrarySnapshot {
    /// Check a proposed circuit filename against already resolved libraries.
    pub fn check_save_target(&self, target: &Path) -> Result<()> {
        self.paths.check_save_target(target)
    }
}
