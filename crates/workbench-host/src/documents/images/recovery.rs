//! Keep applied imports beside the private session journal, including images
//! an undo temporarily hides. Never recover a staged file by its basename
//! alone: both its document ID and content digest must match.
use super::{Image, Imports, Result, Workspace, digest, read_file, references};
use std::{fs, io::Write, path::Path};

fn record_name(id: &str, path: &str) -> String {
    let file = path
        .strip_prefix("display-assets/")
        .expect("generated path");
    format!("{id}.{file}.display")
}

impl Imports {
    pub(crate) fn restore(&mut self, dir: &Path, workspace: &Workspace) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(file) = name.to_str() else { continue };
            let Some((id, rest)) = file
                .strip_suffix(".display")
                .and_then(|s| s.split_once('.'))
            else {
                continue;
            };
            let Some((hash, ext)) = rest.split_once('.') else {
                continue;
            };
            if uuid::Uuid::parse_str(id).is_err()
                || hash.len() != 64
                || !hash.bytes().all(|c| c.is_ascii_hexdigit())
                || !matches!(ext, "png" | "jpg" | "jpeg" | "webp")
            {
                continue;
            }
            if !workspace.documents.contains_key(id) {
                let _ = fs::remove_file(entry.path());
                continue;
            }
            let Ok(bytes) = read_file(dir, file) else {
                continue;
            };
            if digest(&bytes) != hash {
                continue;
            }
            let Ok(image) = Image::parse(bytes) else {
                continue;
            };
            if image.format.extensions_str()[0] == ext
                && let Ok(path) = self.stage(id, image)
            {
                self.recorded.insert((id.to_owned(), path));
            }
        }
    }

    pub(crate) fn record(&mut self, dir: &Path, workspace: &Workspace) -> Result<()> {
        self.documents
            .retain(|id, _| workspace.documents.contains_key(id));
        for (id, pending) in &self.documents {
            let mut unrecorded = pending
                .0
                .iter()
                .filter(|(name, _)| !self.recorded.contains(&(id.clone(), (*name).clone())))
                .map(|(name, image)| (name.clone(), image))
                .collect::<Vec<_>>();
            if unrecorded.is_empty() {
                continue;
            }
            let used = references(workspace.get(id)?)?;
            let id = uuid::Uuid::parse_str(id)
                .map_err(|_| "文档标识无效")?
                .to_string();
            for (name, image) in unrecorded.drain(..).filter(|(name, _)| used.contains(name)) {
                fs::create_dir_all(dir)?;
                let target = dir.join(record_name(&id, &name));
                let mut temp = tempfile::NamedTempFile::new_in(dir)?;
                temp.write_all(&image.bytes)?;
                temp.as_file().sync_all()?;
                temp.persist(target).map_err(|e| e.error)?;
                self.recorded.insert((id.clone(), name));
            }
        }
        Ok(())
    }

    // A successful save publishes a project file. A successful close
    // discards its session. Only then may the old recovery copy go away.
    pub(crate) fn retire(&mut self, dir: &Path, workspace: &Workspace) {
        self.recorded.retain(|(id, name)| {
            if workspace.documents.contains_key(id)
                && self
                    .documents
                    .get(id)
                    .is_some_and(|p| p.0.contains_key(name))
            {
                return true;
            }
            match fs::remove_file(dir.join(record_name(id, name))) {
                Ok(()) => false,
                Err(error) => error.kind() != std::io::ErrorKind::NotFound,
            }
        });
    }
}
