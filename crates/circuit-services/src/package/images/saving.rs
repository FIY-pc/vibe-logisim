//! Publish images first, then let the existing conditional circuit save
//! run. On failure only remove new entries still belonging to this write.
use super::{Document, FileStamp, Imports, Result, check_path, read_file, references, resolve};
use std::{
    collections::BTreeSet,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};
use vibe_logisim_runtime::LibraryPaths;

#[derive(Default)]
pub struct Publication {
    files: Vec<(PathBuf, FileStamp)>,
    directories: Vec<PathBuf>,
    published: BTreeSet<String>,
}

impl Publication {
    fn write(
        &mut self,
        root: &Path,
        name: &str,
        bytes: &[u8],
        libraries: &[&LibraryPaths],
    ) -> std::io::Result<()> {
        check_path(name).map_err(std::io::Error::other)?;
        let path = root.join(name);
        let mut directory = root.to_owned();
        for segment in name
            .rsplit_once('/')
            .into_iter()
            .flat_map(|(parent, _)| parent.split('/'))
        {
            directory.push(segment);
            match fs::create_dir(&directory) {
                Ok(()) => self.directories.push(directory.clone()),
                Err(error) if error.kind() == ErrorKind::AlreadyExists => (),
                Err(error) => return Err(error),
            }
            if !directory.symlink_metadata()?.is_dir() || directory.canonicalize()? != directory {
                return Err(std::io::Error::other("图片文件夹不能包含链接"));
            }
        }
        if path.try_exists()? {
            if read_file(root, name).map_err(std::io::Error::other)? != bytes {
                return Err(std::io::Error::other(
                    "目标已有不同内容的图片，请更换保存目录或更改图片路径",
                ));
            }
        } else {
            for references in libraries {
                references
                    .check_write(root, &path)
                    .map_err(std::io::Error::other)?;
            }
            let mut builder = tempfile::Builder::new();
            builder.prefix(".vibe-file-");
            #[cfg(unix)]
            builder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o666));
            let mut temp = builder.tempfile_in(&directory)?;
            temp.write_all(bytes)?;
            temp.as_file().sync_all()?;
            // A concurrent writer may replace the new file before we
            // record it for rollback. Remember the staged identity first.
            let identity = FileStamp::of(temp.as_file())?.identity_key();
            let written = temp.persist_noclobber(&path).map_err(|e| e.error)?;
            drop(written);
            let published = FileStamp::entry(&path)?;
            if published.identity_key() != identity || path.canonicalize()? != path {
                return Err(std::io::Error::other("图片已变更，请重试"));
            }
            self.files.push((path, published));
        }
        self.published.insert(name.to_owned());
        Ok(())
    }

    pub fn commit(mut self, pending: &mut Imports) {
        self.files.clear();
        self.directories.clear();
        // Unreferenced imports can still become active on redo.
        pending.retain(|name, _| !self.published.contains(name));
    }
    pub fn prepare(doc: &Document, destination: Option<&Path>, pending: &Imports) -> Result<Self> {
        Self::prepare_with_origin(doc, destination, pending, &LibraryPaths::default())
    }
    pub(crate) fn prepare_with_origin(
        doc: &Document,
        destination: Option<&Path>,
        pending: &Imports,
        origin: &LibraryPaths,
    ) -> Result<Self> {
        let mut output = Publication::default();
        // Do not rescan every source, or rewrite any external files, on
        // ordinary saves. A missing image must not prevent a repair edit.
        if destination.is_none() && pending.is_empty() {
            return Ok(output);
        }
        let target = destination
            .or(doc.path.as_deref())
            .ok_or("请先选择保存位置")?;
        let root = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."))
            .canonicalize()
            .map_err(|e| e.to_string())?;
        let move_to_directory = doc.path.as_deref().and_then(Path::parent) != Some(root.as_path());
        let mut names = references(doc)?;
        names.retain(|name| move_to_directory || pending.contains_key(name));
        if names.is_empty() {
            return Ok(output);
        }
        let libraries = LibraryPaths::read(&doc.snapshot())?;
        for path in names {
            let image = resolve(pending, doc.path.as_deref().or(Some(target)), &path)
                .map_err(|e| format!("无法读取图片 {path} · {e}"))?;
            output
                .write(&root, &path, &image.bytes, &[&libraries, origin])
                .map_err(|e| format!("无法保存图片 {path} · {e}"))?;
        }
        Ok(output)
    }
}
impl Drop for Publication {
    fn drop(&mut self) {
        for (path, stamp) in &self.files {
            if FileStamp::entry(path).is_ok_and(|current| current == *stamp) {
                let _ = fs::remove_file(path);
            }
        }
        for path in self.directories.iter().rev() {
            let _ = fs::remove_dir(path);
        }
    }
}
