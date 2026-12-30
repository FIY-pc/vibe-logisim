//! Durable logical file bindings, independent of the bounded content history.
use crate::{Host, HostError, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use vibe_circuit_document::{Document, FileStamp, Folder, digest};
#[derive(Serialize, Deserialize)]
struct Anchor {
    path: String,
    node: String,
}
#[derive(Serialize, Deserialize)]
struct FileIdentity {
    path: String,
    key: String,
    retired: bool,
}
#[derive(Serialize, Deserialize)]
struct Movement {
    version: u32,
    from: String,
    to: Option<String>,
}
#[derive(Default, Serialize, Deserialize)]
struct Journal {
    version: u32,
    anchors: BTreeMap<u32, Anchor>,
    nodes: BTreeMap<String, FileIdentity>,
    movements: Vec<Movement>,
}
pub(crate) struct References {
    file: PathBuf,
    journal: Journal,
}
pub(super) fn file_key(file: &fs::File) -> Result<String> {
    vibe_circuit_document::FileStamp::of(file)
        .map(|stamp| stamp.identity_key())
        .map_err(|e| format!("无法确认文件身份：{e}").into())
}
fn under(path: &str, parent: &str) -> bool {
    path == parent || path.starts_with(&(parent.to_owned() + "/"))
}
pub(crate) fn relative_path(folder: &Folder, path: &Path) -> Result<String> {
    Ok(path
        .strip_prefix(&folder.path)
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .replace('\\', "/"))
}
fn path_key(folder: &Folder, path: &str) -> Result<String> {
    let path = folder.resolve(path, true).map_err(|e| e.to_string())?;
    file_key(&fs::File::open(path).map_err(|e| e.to_string())?)
}
fn reference_url(path: &str, version: u32) -> String {
    let mut encoded = String::new();
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/".contains(&byte) {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    format!("workspace://{encoded}?pathVersion={version}")
}
impl References {
    pub fn open(state: &Path, folder: &Folder) -> Result<Self> {
        let directory = state.join("file-references");
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        let file = directory.join(format!("{}.json", digest(folder.id.as_bytes())));
        let journal = if file.exists() {
            let bytes = fs::read(&file).map_err(|e| e.to_string())?;
            serde_json::from_slice(&bytes).map_err(|e| format!("文件路径记录无法读取：{e}"))?
        } else {
            Journal::default()
        };
        Ok(Self { file, journal })
    }
    fn next(&mut self) -> Result<u32> {
        self.journal.version = self
            .journal
            .version
            .checked_add(1)
            .ok_or("文件路径版本已达到上限")?;
        Ok(self.journal.version)
    }
    fn save(&self) -> Result<()> {
        let mut staged = tempfile::NamedTempFile::new_in(self.file.parent().ok_or("无效状态目录")?)
            .map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut staged, &self.journal).map_err(|e| e.to_string())?;
        staged.as_file().sync_all().map_err(|e| e.to_string())?;
        staged.persist(&self.file).map_err(|e| e.to_string())?;
        Ok(())
    }
    pub fn changed(&mut self, from: &str, to: Option<&str>) -> Result<()> {
        let from = from.replace('\\', "/");
        let to = to.map(|p| p.replace('\\', "/"));
        for node in self
            .journal
            .nodes
            .values_mut()
            .filter(|n| !n.retired && under(&n.path, &from))
        {
            if let Some(to) = &to {
                node.path = to.clone() + &node.path[from.len()..];
            } else {
                node.retired = true;
            }
        }
        let version = self.next()?;
        self.journal.movements.push(Movement { version, from, to });
        self.save()
    }
    pub fn bindings(&self, folder: &Folder) -> BTreeMap<String, String> {
        self.journal
            .nodes
            .iter()
            .filter(|(_, node)| {
                !node.retired && path_key(folder, &node.path).is_ok_and(|key| key == node.key)
            })
            .map(|(id, node)| (node.path.clone(), id.clone()))
            .collect()
    }
    /// Only call after an app-controlled write whose original document/source
    /// revisions were checked. External replacements never pass through this path.
    pub fn refresh_known(&mut self, folder: &Folder, path: &str) -> Result<()> {
        let key = path_key(folder, path)?;
        let mut changed = false;
        for node in self
            .journal
            .nodes
            .values_mut()
            .filter(|n| !n.retired && n.path == path)
        {
            node.key = key.clone();
            changed = true;
        }
        if changed {
            self.save()?;
        }
        Ok(())
    }
    pub fn restore(&mut self, folder: &Folder, path: &str, binding: Option<&str>) -> Result<()> {
        for node in self
            .journal
            .nodes
            .values_mut()
            .filter(|n| !n.retired && n.path == path)
        {
            node.retired = true;
        }
        if let Some(binding) = binding {
            let key = path_key(folder, path)?;
            let node = self
                .journal
                .nodes
                .get_mut(binding)
                .ok_or("原文件的身份记录不存在，无法恢复引用")?;
            node.path = path.into();
            node.key = key;
            node.retired = false;
        }
        self.save()
    }
    pub fn read(
        &mut self,
        folder: &Folder,
        relative: &str,
        limit: u64,
        binding: Option<u32>,
    ) -> Result<(Vec<u8>, Value)> {
        let path = folder.resolve(relative, true).map_err(|e| e.to_string())?;
        // Opening a directory as a file can report permission denied
        // on Windows. Check before opening, then check the handle too.
        if !fs::metadata(&path)?.is_file() {
            return Err("请选择普通文件".into());
        }
        let file = fs::File::open(&path).map_err(|e| e.to_string())?;
        let metadata = file.metadata().map_err(|e| e.to_string())?;
        if !metadata.is_file() {
            return Err("请选择普通文件".into());
        }
        if metadata.len() > limit {
            return Err(format!("文件超过 {} MB，无法预览", limit / 1024 / 1024).into());
        }
        let key = file_key(&file)?;
        let relative = relative_path(folder, &path)?;
        // A path can be replaced outside the app after resolve(). Check the
        // handle used for this read before accepting or registering any bytes.
        let bound = if let Some(version) = binding {
            let anchor = self
                .journal
                .anchors
                .get(&version)
                .ok_or("缺少原文件的路径记录")?;
            let node = self
                .journal
                .nodes
                .get(&anchor.node)
                .ok_or("文件身份记录不存在")?;
            if node.retired || node.key != key || node.path != relative {
                return Err("文件身份已改变，未读取同名的新文件".into());
            }
            Some(anchor.node.clone())
        } else {
            None
        };
        let mut bytes = Vec::new();
        file.take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > limit {
            return Err("文件在读取时增大，请重试".into());
        }
        if file_key(&fs::File::open(&path).map_err(|e| e.to_string())?)? != key {
            return Err("文件在读取时被替换，请重试".into());
        }
        let node = bound.unwrap_or_else(|| {
            self.journal
                .nodes
                .iter()
                .find(|(_, node)| !node.retired && node.path == relative && node.key == key)
                .map(|(id, _)| id.clone())
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())
        });
        let reusable = binding.and_then(|version| {
            let same = |a: &Anchor| a.node == node && a.path == relative;
            if self.journal.anchors.get(&version).is_some_and(same) {
                return Some(version);
            }
            self.journal
                .anchors
                .iter()
                .rev()
                .find(|(_, a)| same(a))
                .map(|(v, _)| *v)
        });
        // Checking the same open file repeatedly must not grow the journal.
        // After a move, a quotation needs an anchor for the current path.
        let version = if let Some(version) = reusable {
            version
        } else {
            for (id, other) in self
                .journal
                .nodes
                .iter_mut()
                .filter(|(_, other)| !other.retired && other.path == relative)
            {
                if id != &node {
                    other.retired = true;
                }
            }
            self.journal.nodes.insert(
                node.clone(),
                FileIdentity {
                    path: relative.clone(),
                    key,
                    retired: false,
                },
            );
            let version = self.next()?;
            self.journal.anchors.insert(
                version,
                Anchor {
                    path: relative.clone(),
                    node: node.clone(),
                },
            );
            self.save()?;
            version
        };
        let result = json!({"path":relative,"relativePath":relative,"folderId":folder.id,"fileId":node,"pathVersion":version,"revision":digest(&bytes),"url":reference_url(&relative,version)});
        Ok((bytes, result))
    }
    pub fn resolve(&self, folder: &Folder, path: &str, version: Option<u32>) -> Result<Value> {
        let version = version.ok_or("此引用缺少路径版本，无法确认原文件")?;
        let anchor = self
            .journal
            .anchors
            .get(&version)
            .filter(|a| a.path == path.replace('\\', "/"))
            .ok_or("此引用的路径记录不存在，无法确认原文件")?;
        let node = self
            .journal
            .nodes
            .get(&anchor.node)
            .ok_or("文件身份记录不存在")?;
        if node.retired {
            return Err("原引用文件已删除或被覆盖".into());
        }
        if path_key(folder, &node.path).map_err(|_| "原引用文件不存在，请从文件树确认当前位置")?
            != node.key
        {
            return Err("文件身份已改变，未打开同名的新文件".into());
        }
        Ok(json!({"path":node.path,"folderId":folder.id,"pathVersion":version}))
    }
}
impl Host {
    // Check the identity of a previously written or reviewed file in addition
    // to the saved digest checked by Document. A metadata-only change is OK.
    fn save_target(
        &self,
        folder: Option<&Folder>,
        doc: &Document,
        path: &Path,
        reviewed: Option<&FileStamp>,
    ) -> Result<(Option<String>, Option<FileStamp>)> {
        let target = || -> Result<_> {
            let relative = if let Some(folder) = folder {
                folder.verified_identity()?;
                let relative = relative_path(folder, path)?;
                if folder.resolve(&relative, true)? != path {
                    return Err("源文件位置已改变，请重新确认保存位置".into());
                }
                Some(relative)
            } else {
                None
            };
            let Some(previous) = reviewed.or_else(|| doc.last_write()) else {
                return Ok((relative, None));
            };
            let current = FileStamp::entry(path)?;
            if current.identity_key() != previous.identity_key() {
                return Err("源文件已被替换，请另存或重新载入".into());
            }
            Ok((relative, Some(reviewed.cloned().unwrap_or(current))))
        };
        target().inspect_err(|_| {
            self.programs.each(|e| e.close_document(&doc.id));
        })
    }

    /// A successful structural edit remains a success even if writing its source fails.
    /// `result` is the document's view; saving in place changes only `dirty`.
    pub(crate) async fn auto_save_edit(&self, result: &mut Value, source: Option<&FileStamp>) {
        let (Some(id), Some(revision)) = (result["id"].as_str(), result["revision"].as_str())
        else {
            return;
        };
        let (id, revision) = (id.to_owned(), revision.to_owned());
        let guard = self.folder.lock().await;
        let mut workspace = self.workspace.lock().await;
        let Ok(document) = workspace.get(&id) else {
            return;
        };
        let Some(path) = document.path.as_deref() else {
            return;
        };
        let folder = guard
            .as_ref()
            .filter(|folder| path.starts_with(&folder.path));
        if !self.auto_save_mode().applies(Some(path), folder.is_some()) {
            return;
        }
        let check = self.save_target(folder, document, path, source);
        let saved = check.and_then(|(relative, expected)| {
            let images = self.prepare_images(workspace.get(&id)?, &revision, None)?;
            match expected.as_ref() {
                Some(stamp) => workspace.get_mut(&id)?.save_to_source(&revision, stamp),
                None => workspace.save_in_place(&id, &revision),
            }
            .map(|()| {
                images.commit(self, &id);
                relative
            })
            .map_err(HostError::from)
        });
        drop(workspace);
        match saved {
            Ok(relative) => {
                result["dirty"] = json!(false);
                if let (Some(folder), Some(relative)) = (folder, relative)
                    && let Err(error) = References::open(&self.state, folder)
                        .and_then(|mut references| references.refresh_known(folder, &relative))
                {
                    result["referenceWarning"] = json!(error.to_string());
                }
            }
            Err(error) => {
                result["saveError"] = json!(error.to_string());
            }
        }
    }
    pub(crate) async fn save_with_references(
        &self,
        id: &str,
        revision: &str,
        path: Option<&Path>,
        target_revision: Option<&str>,
    ) -> Result<Value> {
        // All file operations acquire folder before workspace. Holding the folder
        // guard also prevents a read from rebinding the new inode midway through save.
        let guard = self.folder.lock().await;
        let mut workspace = self.workspace.lock().await;
        let doc = workspace.get(id)?;
        let original = doc.path.clone();
        let expected = if let Some(original) = original.as_deref()
            && let Some(folder) = guard.as_ref().filter(|f| original.starts_with(&f.path))
            && path.is_none_or(|target| {
                target == original
                    || target
                        .canonicalize()
                        .is_ok_and(|resolved| resolved == original)
            }) {
            self.save_target(Some(folder), doc, original, None)?.1
        } else {
            None
        };
        if let Some(target) = path.filter(|p| Some(*p) != original.as_deref()) {
            doc.check(revision)?;
            // Saving a partial document does not require every library to
            // load. Only prevent this file from becoming one of the libraries.
            vibe_logisim_runtime::LibraryPaths::read(&doc.snapshot())?.check_save_target(target)?;
        }
        let images = self.prepare_images(doc, revision, path)?;
        let saved = if let Some(stamp) = expected
            && (path.is_none() || path == original.as_deref())
        {
            let doc = workspace.get_mut(id)?;
            doc.save_to_source(revision, &stamp)?;
            doc.view()?
        } else {
            workspace.save_checked(id, revision, path, target_revision)?
        };
        images.commit(self, id);
        let mut result = serde_json::to_value(&saved).map_err(|e| e.to_string())?;
        if guard.is_none()
            && original.is_none()
            && let Some(path) = saved.path.as_deref()
            && self
                .bind_first_save(id, path, target_revision.is_some())
                .is_err()
        {
            result["referenceWarning"] = json!("电路已保存，但未能保留原对话的工作目录。");
        }
        drop(workspace);
        if let Some(path) = saved
            .path
            .as_ref()
            .filter(|path| Some(*path) == original.as_ref())
            && let Some(folder) = guard.as_ref().filter(|f| path.starts_with(&f.path))
        {
            let relative = relative_path(folder, path)?;
            if let Err(error) = References::open(&self.state, folder)
                .and_then(|mut references| references.refresh_known(folder, &relative))
            {
                result["referenceWarning"] = json!(error.to_string());
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
mod reference_tests {
    use super::*;

    #[test]
    fn bound_handle_does_not_read_a_replacement_after_resolution() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("project");
        fs::create_dir(&dir).unwrap();
        let folder = Folder::open(&dir).unwrap();
        let original = dir.join("notes.txt");
        fs::write(&original, "same text").unwrap();
        let mut refs = References::open(temp.path(), &folder).unwrap();
        let (_, file) = refs.read(&folder, "notes.txt", 128, None).unwrap();
        let version = Some(file["pathVersion"].as_u64().unwrap() as u32);
        let before = fs::read(&refs.file).unwrap();
        assert!(refs.resolve(&folder, "notes.txt", version).is_ok());
        fs::rename(&original, dir.join("old.txt")).unwrap();
        fs::write(&original, "same text").unwrap();
        assert!(
            refs.read(&folder, "notes.txt", 128, version)
                .unwrap_err()
                .to_string()
                .contains("文件身份已改变")
        );
        assert_eq!(fs::read(&refs.file).unwrap(), before);
        fs::remove_file(&original).unwrap();
        fs::rename(dir.join("old.txt"), &original).unwrap();
        let (bytes, checked) = refs.read(&folder, "notes.txt", 128, version).unwrap();
        assert_eq!(bytes, b"same text");
        assert_eq!(checked, file);
        assert_eq!(fs::read(&refs.file).unwrap(), before);
    }
}

#[cfg(test)]
mod autosave_tests {
    use crate::{DocumentRequest, FolderRequest, Host};
    use serde_json::Value;
    use vibe_circuit_document::{EMPTY_CIRCUIT, Edit};
    /// Renames the main circuit; the answer is the edit result with the view nested.
    async fn rename(host: &Host, doc: &Value, name: &str) -> Value {
        host.dispatch(DocumentRequest::Edit {
            id: doc["id"].as_str().unwrap().into(),
            revision: doc["revision"].as_str().unwrap().into(),
            circuit: doc["main"].as_str().unwrap().into(),
            edit: Edit::RenameCircuit { name: name.into() },
        })
        .await
        .unwrap()
    }
    #[tokio::test]
    async fn switching_auto_save_never_flushes_an_existing_draft() {
        use crate::{AppRequest, AutoSaveMode};
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let state = temp.path().join("state");
        let source = project.join("main.circ");
        std::fs::write(&source, EMPTY_CIRCUIT).unwrap();
        let host = Host::new(temp.path().into(), state.clone(), None).unwrap();
        let change_mode = |mode| host.dispatch(AppRequest::SetAutoSave { mode });
        host.dispatch(FolderRequest::FolderOpen { path: project })
            .await
            .unwrap();
        let original = host
            .dispatch(DocumentRequest::Open {
                path: source.clone(),
            })
            .await
            .unwrap();
        assert_eq!(host.auto_save_mode(), AutoSaveMode::Project);
        change_mode(AutoSaveMode::Off).await.unwrap();
        let draft = rename(&host, &original, "draft").await;
        assert_eq!(draft["change"]["dirty"], true);
        change_mode(AutoSaveMode::All).await.unwrap();
        assert_eq!(std::fs::read_to_string(&source).unwrap(), EMPTY_CIRCUIT);
        let saved = rename(&host, &draft["change"], "final").await;
        assert_eq!(saved["change"]["dirty"], false);
        assert!(std::fs::read_to_string(&source).unwrap().contains("final"));

        let file = temp.path().join("alone.circ");
        std::fs::write(&file, EMPTY_CIRCUIT).unwrap();
        let single = host
            .dispatch(DocumentRequest::Open { path: file.clone() })
            .await
            .unwrap();
        let saved = rename(&host, &single, "outside").await;
        assert_eq!(saved["change"]["dirty"], false);
        assert!(std::fs::read_to_string(&file).unwrap().contains("outside"));
        // Once a dirty draft exists a newer file must win, even in All mode.
        change_mode(AutoSaveMode::Off).await.unwrap();
        let draft = rename(&host, &saved["change"], "working").await;
        std::fs::write(&file, EMPTY_CIRCUIT).unwrap();
        change_mode(AutoSaveMode::All).await.unwrap();
        let conflict = rename(&host, &draft["change"], "conflict").await;
        assert_eq!(conflict["change"]["dirty"], true);
        assert!(conflict["saveError"].is_string());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), EMPTY_CIRCUIT);
        let unnamed = host
            .dispatch(DocumentRequest::New {
                name: "test.circ".into(),
            })
            .await
            .unwrap();
        let fresh = rename(&host, &unnamed, "untitled").await;
        assert!(fresh["change"]["path"].is_null());
        assert!(fresh["saveError"].is_null());
        assert_eq!(fresh["change"]["dirty"], true);
        assert_eq!(AutoSaveMode::load(&state), AutoSaveMode::All);
    }

    #[tokio::test]
    async fn structural_edits_save_only_project_sources_and_conflicts_keep_drafts() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let source = project.join("main.circ");
        std::fs::write(&source, EMPTY_CIRCUIT).unwrap();
        let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
        let folder = host
            .dispatch(FolderRequest::FolderOpen {
                path: project.clone(),
            })
            .await
            .unwrap();
        let original = host
            .dispatch(DocumentRequest::Open {
                path: source.clone(),
            })
            .await
            .unwrap();
        let reference = host
            .dispatch(FolderRequest::FolderRead {
                path: "main.circ".into(),
                folder_id: Some(folder["id"].as_str().unwrap().into()),
            })
            .await
            .unwrap();
        let saved = rename(&host, &original, "changed").await;
        assert_eq!(saved["change"]["dirty"], false);
        assert!(saved["saveError"].is_null());
        assert!(
            std::fs::read_to_string(&source)
                .unwrap()
                .contains("changed")
        );
        host.dispatch(FolderRequest::FolderResolve {
            folder_id: folder["id"].as_str().unwrap().into(),
            path: "main.circ".into(),
            path_version: Some(reference["pathVersion"].as_u64().unwrap() as u32),
            read: None,
        })
        .await
        .unwrap();
        let undone = host
            .dispatch(DocumentRequest::Undo {
                id: saved["change"]["id"].as_str().unwrap().into(),
                revision: saved["revision"].as_str().unwrap().into(),
            })
            .await
            .unwrap();
        let undone = undone.get("change").cloned().unwrap_or(undone);
        assert_eq!(undone["dirty"], false);
        assert_eq!(undone["main"], original["main"]);
        let prior = std::fs::read(&source).unwrap();
        std::fs::write(&source, b"external user content").unwrap();
        let draft = rename(&host, &undone, "preserved").await;
        assert!(draft["saveError"].is_string());
        let draft = &draft["change"];
        assert_eq!(draft["dirty"], true);
        assert_eq!(draft["main"], "preserved");
        assert_eq!(std::fs::read(&source).unwrap(), b"external user content");
        assert!(host.state.join("session").join("index.json").exists());
        std::fs::write(&source, prior).unwrap();
        let retry = host
            .dispatch(DocumentRequest::Save {
                id: draft["id"].as_str().unwrap().into(),
                revision: draft["revision"].as_str().unwrap().into(),
                path: None,
                target_revision: None,
            })
            .await
            .unwrap();
        assert_eq!(retry["dirty"], false);
        let outside = temp.path().join("outside.circ");
        std::fs::write(&outside, EMPTY_CIRCUIT).unwrap();
        let external = host
            .dispatch(DocumentRequest::Open {
                path: outside.clone(),
            })
            .await
            .unwrap();
        let external = rename(&host, &external, "outsideDraft").await;
        assert_eq!(external["change"]["dirty"], true);
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), EMPTY_CIRCUIT);
        let untitled = host
            .dispatch(DocumentRequest::New {
                name: "untitled.circ".into(),
            })
            .await
            .unwrap();
        let untitled = rename(&host, &untitled, "untitledDraft").await;
        assert_eq!(untitled["change"]["dirty"], true);
        assert!(untitled["saveError"].is_null());
        let report = host.diagnostics().await;
        assert!(
            report["failures"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["stage"] == "save")
        );
        assert!(!report.to_string().contains(temp.path().to_str().unwrap()));
    }
}

#[cfg(test)]
mod save_libraries;
