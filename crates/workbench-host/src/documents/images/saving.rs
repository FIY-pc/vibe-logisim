//! Publish images first, then let the existing conditional circuit save
//! run. On failure only remove new entries still belonging to this write.
use super::{Document, FileStamp, Host, Result, check_path, read_file, references};
use std::{
    collections::BTreeSet,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

#[derive(Default)]
pub(crate) struct Publication {
    files: Vec<(PathBuf, FileStamp)>,
    directories: Vec<PathBuf>,
    published: BTreeSet<String>,
}

impl Publication {
    fn write(&mut self, root: &Path, name: &str, bytes: &[u8]) -> Result<()> {
        check_path(name)?;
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
                Err(error) => return Err(error.into()),
            }
            if !directory.symlink_metadata()?.is_dir() || directory.canonicalize()? != directory {
                return Err("图片文件夹不能包含链接".into());
            }
        }
        if path.try_exists()? {
            if read_file(root, name)? != bytes {
                return Err("目标已有不同内容的图片，请更换保存目录或更改图片路径".into());
            }
        } else {
            let mut temp = crate::staged_user_file(&directory)?;
            temp.write_all(bytes)?;
            temp.as_file().sync_all()?;
            // A concurrent writer may replace the new file before we
            // record it for rollback. Remember the staged identity first.
            let identity = FileStamp::of(temp.as_file())?.identity_key();
            let written = temp.persist_noclobber(&path).map_err(|e| e.error)?;
            drop(written);
            let published = FileStamp::entry(&path)?;
            if published.identity_key() != identity || path.canonicalize()? != path {
                return Err("图片已变更，请重试".into());
            }
            self.files.push((path, published));
        }
        self.published.insert(name.to_owned());
        Ok(())
    }

    pub(crate) fn commit(mut self, host: &Host, id: &str) {
        self.files.clear();
        self.directories.clear();
        if !self.published.is_empty()
            && let Some(pending) = host.display_images.lock().unwrap().documents.get_mut(id)
        {
            // Keep imports not yet referenced. Redo can bring them back.
            pending.0.retain(|name, _| !self.published.contains(name));
        }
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

impl Host {
    pub(crate) fn prepare_images(
        &self,
        doc: &Document,
        revision: &str,
        destination: Option<&Path>,
    ) -> Result<Publication> {
        doc.check(revision)?;
        let mut output = Publication::default();
        let pending = self.pending_images(&doc.id);
        // Do not rescan every source, or rewrite any external files, on
        // ordinary saves. A missing image must not prevent a repair edit.
        if destination.is_none() && pending.0.is_empty() {
            return Ok(output);
        }
        let target = destination
            .or(doc.path.as_deref())
            .ok_or("请先选择保存位置")?;
        let root = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."))
            .canonicalize()?;
        let move_to_directory = doc.path.as_deref().and_then(Path::parent) != Some(root.as_path());
        for path in references(doc)? {
            if !move_to_directory && !pending.0.contains_key(&path) {
                continue;
            }
            let image = pending
                .read(doc.path.as_deref().or(Some(target)), &path)
                .map_err(|e| format!("无法读取图片 {path} · {e}"))?;
            output
                .write(&root, &path, &image.bytes)
                .map_err(|e| format!("无法保存图片 {path} · {e}"))?;
        }
        Ok(output)
    }
}
