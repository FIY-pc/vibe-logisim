use super::{Effect::*, Meta};
use crate::{
    ErrorCode, Host, HostError, Result,
    app::diagnostics::Stage,
    documents::history::Action,
    folder::{ImportChoice, file_history, file_references, recent},
    value,
};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};

/// A boolean preserves the original all-or-none request. The desktop names
/// the drafts and disconnected copies actually shown in the confirmation.
/// A source lost while the dialog was open still blocks the entire close.
#[derive(Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(untagged)]
pub enum FolderDiscard {
    All(bool),
    Selected(Vec<String>),
}
impl Default for FolderDiscard {
    fn default() -> Self {
        Self::All(false)
    }
}
impl FolderDiscard {
    fn includes(&self, id: &String) -> bool {
        match self {
            Self::All(value) => *value,
            Self::Selected(ids) => ids.contains(id),
        }
    }
}

#[derive(Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum ReferenceRead {
    Revision,
    Content,
}

fn preview_mime(path: &str) -> Option<&'static str> {
    let extension = std::path::Path::new(path)
        .extension()?
        .to_str()?
        .to_ascii_lowercase();
    Some(match extension.as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => return None,
    })
}

fn with_content(mut result: Value, bytes: Vec<u8>, mime: Option<&str>) -> Result<Value> {
    if let Some(mime) = mime {
        result["data"] = json!(B64.encode(bytes));
        result["mime"] = json!(mime);
    } else {
        // Match attachment and file-history handling. A binary archive can
        // contain valid UTF-8 sequences and still be unsuitable as plain text.
        if bytes.contains(&0) {
            return Err("文件不是 UTF-8 文本".into());
        }
        result["text"] = json!(String::from_utf8(bytes).map_err(|_| "文件不是 UTF-8 文本")?);
    }
    Ok(result)
}

#[derive(Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum FolderRequest {
    FolderRecent,
    FolderForget {
        path: PathBuf,
    },
    FolderOpen {
        path: PathBuf,
    },
    FolderClose {
        folder_id: String,
        documents: BTreeMap<String, String>,
        #[serde(default)]
        discard: FolderDiscard,
    },
    FolderList {
        #[serde(default)]
        path: String,
    },
    /// Resolve a user-selected file for a path-only quotation. This is not
    /// a snapshot or a versioned reader link and never reads the file body.
    FolderFilePath {
        folder_id: String,
        path: String,
    },
    FolderRead {
        path: String,
        #[serde(default)]
        #[ts(optional)]
        folder_id: Option<String>,
    },
    FolderPreview {
        path: String,
        #[serde(default)]
        #[ts(optional)]
        folder_id: Option<String>,
    },
    FolderResolve {
        folder_id: String,
        path: String,
        #[serde(default)]
        #[ts(optional)]
        path_version: Option<u32>,
        // Read the actual file behind the reference, optionally with bytes.
        // An omitted mode preserves the original path-only response.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        read: Option<ReferenceRead>,
    },
    /// Creates an empty file (a `.circ` gets an empty circuit) or directory.
    /// Recorded as its own folder history entry unless `checkpoint` is
    /// false: then the caller's next `folderCheckpoint` includes it (the AI
    /// keeps a whole turn in one entry).
    FolderCreate {
        folder_id: String,
        path: String,
        #[serde(default)]
        directory: bool,
        #[serde(default)]
        #[ts(optional)]
        checkpoint: Option<bool>,
    },
    FolderRename {
        folder_id: String,
        from: String,
        to: String,
    },
    FolderTrash {
        folder_id: String,
        path: String,
    },
    FolderImportPrepare {
        folder_id: String,
        sources: Vec<PathBuf>,
        destination: String,
    },
    FolderImportApply {
        folder_id: String,
        plan_id: String,
        choices: Vec<ImportChoice>,
    },
    FolderImportCancel {
        folder_id: String,
        plan_id: String,
    },
    /// Records the files changed since the last checkpoint as one entry of
    /// the folder history, titled as given. Nothing changed: no entry.
    FolderCheckpoint {
        folder_id: String,
        title: String,
    },
    FolderHistory {
        folder_id: String,
        // Read existing entries without ending a group of edits in progress.
        #[serde(default)]
        #[ts(optional)]
        recorded_only: Option<bool>,
    },
    FolderHistoryDetail {
        folder_id: String,
        id: String,
        path: String,
    },
    FolderHistoryUndo {
        folder_id: String,
        id: String,
    },
    /// Validates a `.circ` file on disk with both document rules and the native
    /// Logisim loader, without mutating any open document.
    FolderValidateCirc {
        path: String,
        #[serde(default)]
        #[ts(optional)]
        folder_id: Option<String>,
    },
}

impl FolderRequest {
    pub(crate) const OPS: &[&str] = &[
        "folderRecent",
        "folderForget",
        "folderOpen",
        "folderClose",
        "folderList",
        "folderFilePath",
        "folderRead",
        "folderPreview",
        "folderResolve",
        "folderCreate",
        "folderRename",
        "folderTrash",
        "folderImportPrepare",
        "folderImportApply",
        "folderImportCancel",
        "folderCheckpoint",
        "folderHistory",
        "folderHistoryDetail",
        "folderHistoryUndo",
        "folderValidateCirc",
    ];
    pub(crate) fn meta(&self) -> Meta {
        match self {
            // Opening a folder writes its own pointer file; it changes no document.
            Self::FolderOpen { .. }
            | Self::FolderRecent
            | Self::FolderForget { .. }
            | Self::FolderFilePath { .. }
            | Self::FolderPreview { .. }
            | Self::FolderResolve { .. } => Meta::new(Read).stage(Stage::Files),
            Self::FolderClose { .. } => Meta::new(Write).stage(Stage::Files),
            Self::FolderRead { .. } | Self::FolderValidateCirc { .. } => {
                Meta::new(Read).stage(Stage::Files).agent()
            }
            Self::FolderList { .. } | Self::FolderHistory { .. } => Meta::new(Read).agent(),
            Self::FolderImportPrepare { .. }
            | Self::FolderImportCancel { .. }
            | Self::FolderHistoryDetail { .. } => Meta::new(Read),
            Self::FolderCreate { .. } => Meta::new(Write).agent(),
            Self::FolderCheckpoint { .. } => Meta::new(Write).stage(Stage::Files).agent(),
            Self::FolderTrash { .. } => Meta::new(Write).stage(Stage::Files),
            Self::FolderRename { .. }
            | Self::FolderImportApply { .. }
            | Self::FolderHistoryUndo { .. } => Meta::new(Write)
                .stage(Stage::Files)
                .history(Action::files()),
        }
    }
}

impl Host {
    pub(crate) async fn folder_request(&self, request: FolderRequest) -> Result<Value> {
        match request {
            FolderRequest::FolderRecent => {
                let _current = self.folder.lock().await;
                value(recent::list(&self.state)?)
            }
            FolderRequest::FolderForget { path } => {
                let _current = self.folder.lock().await;
                recent::forget(&self.state, &path)?;
                value(recent::list(&self.state)?)
            }
            FolderRequest::FolderOpen { path } => {
                let mut current = self.folder.lock().await;
                let folder = vibe_circuit_document::Folder::open(&path)?;
                let previous = recent::load(&self.state);
                std::fs::create_dir_all(&self.state)?;
                std::fs::write(
                    self.state.join("folder.json"),
                    serde_json::to_vec(&folder).map_err(|e| e.to_string())?,
                )?;
                let history_warning = file_history::History::open(&self.state, &folder)
                    .err()
                    .map(|error| error.to_string());
                let mut result = value(&folder)?;
                if let Err(warning) =
                    previous.and_then(|paths| recent::remember(&self.state, paths, &folder.path))
                {
                    result["recentWarning"] = json!(warning.to_string());
                }
                if let Some(warning) = history_warning {
                    result["historyWarning"] = json!(warning);
                }
                self.external_close_all();
                *current = Some(folder);
                Ok(result)
            }
            FolderRequest::FolderClose {
                folder_id,
                documents,
                discard,
            } => {
                let mut current = self.folder.lock().await;
                if current.as_ref().map(|folder| folder.id.as_str()) != Some(folder_id.as_str()) {
                    return Err("文件夹已改变，请刷新后重试".into());
                }
                let mut workspace = self.workspace.lock().await;
                // Check the entire confirmation snapshot before closing even one document.
                if workspace.documents.len() != documents.len()
                    || workspace
                        .documents
                        .keys()
                        .any(|id| !documents.contains_key(id))
                {
                    return Err(HostError::new(
                        ErrorCode::StaleRevision,
                        "打开的文档已改变，请刷新后重试",
                    ));
                }
                for (id, revision) in &documents {
                    let document = workspace.get(id)?;
                    document.check(revision)?;
                    if !discard.includes(id) {
                        document.check_close()?;
                    }
                }
                recent::preserve_legacy(&self.state)?;
                match std::fs::remove_file(self.state.join("folder.json")) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error.into()),
                }
                // No await or remaining fallible validation between the checks and removal.
                for id in documents.keys() {
                    workspace
                        .close(id, true)
                        .expect("validated while holding workspace lock");
                }
                *current = None;
                Ok(json!({"closed": true}))
            }
            FolderRequest::FolderList { path } => {
                let guard = self.folder.lock().await;
                let folder = guard.as_ref().ok_or("请先打开工程文件夹")?;
                let history_warning = file_history::History::open(&self.state, folder)
                    .err()
                    .map(|error| error.to_string());
                Ok(
                    json!({"folder":folder,"entries":folder.list(&path)?,"historyWarning":history_warning}),
                )
            }
            FolderRequest::FolderResolve {
                folder_id,
                path,
                path_version,
                read,
            } => {
                let guard = self.folder.lock().await;
                let folder = guard
                    .as_ref()
                    .filter(|f| f.id == folder_id)
                    .ok_or("工程文件夹已改变，请先打开引用所属文件夹")?;
                let mut references = file_references::References::open(&self.state, folder)?;
                let resolved = references.resolve(folder, &path, path_version)?;
                let Some(mode) = read else {
                    return Ok(resolved);
                };
                let current = resolved["path"].as_str().ok_or("文件位置不可用")?;
                let mime = preview_mime(current);
                let limit = if mime.is_some() { 24 } else { 2 } * 1024 * 1024;
                let (bytes, result) = references.read(folder, current, limit, path_version)?;
                match mode {
                    ReferenceRead::Revision => Ok(result),
                    ReferenceRead::Content => with_content(result, bytes, mime),
                }
            }
            FolderRequest::FolderFilePath { folder_id, path } => {
                let guard = self.folder.lock().await;
                let folder = guard
                    .as_ref()
                    .filter(|f| f.id == folder_id)
                    .ok_or("工程文件夹已改变，请重新选择文件")?;
                folder.verified_identity()?;
                let location = folder.resolve(&path, true)?;
                if !std::fs::metadata(&location)?.is_file() {
                    return Err("请选择普通文件".into());
                }
                let relative = file_references::relative_path(folder, &location)?;
                Ok(json!({"folderId":folder.id, "path":relative, "location":location}))
            }
            FolderRequest::FolderRead { path, folder_id } => {
                let guard = self.folder.lock().await;
                let folder = guard.as_ref().ok_or("请先打开工程文件夹")?;
                if folder_id.as_ref().is_some_and(|id| id != &folder.id) {
                    return Err("工程文件夹已改变，未读取同名文件".into());
                }
                let (bytes, result) = file_references::References::open(&self.state, folder)?
                    .read(folder, &path, 2 * 1024 * 1024, None)?;
                with_content(result, bytes, None)
            }
            FolderRequest::FolderPreview { path, folder_id } => {
                let guard = self.folder.lock().await;
                let folder = guard.as_ref().ok_or("请先打开工程文件夹")?;
                if folder_id.as_ref().is_some_and(|id| id != &folder.id) {
                    return Err("工程文件夹已改变，未读取同名文件".into());
                }
                let mime = preview_mime(&path).ok_or("不支持这个文件的预览")?;
                let (bytes, result) = file_references::References::open(&self.state, folder)?
                    .read(folder, &path, 24 * 1024 * 1024, None)?;
                with_content(result, bytes, Some(mime))
            }
            FolderRequest::FolderCreate {
                folder_id,
                path,
                directory,
                checkpoint,
            } => {
                self.create_project_entry(&folder_id, &path, directory, checkpoint != Some(false))
                    .await
            }
            FolderRequest::FolderImportPrepare {
                folder_id,
                sources,
                destination,
            } => {
                self.prepare_file_import(&folder_id, sources, &destination)
                    .await
            }
            FolderRequest::FolderImportApply {
                folder_id,
                plan_id,
                choices,
            } => self.apply_file_import(&folder_id, &plan_id, choices).await,
            FolderRequest::FolderImportCancel { folder_id, plan_id } => {
                self.cancel_file_import(&folder_id, &plan_id).await
            }
            FolderRequest::FolderCheckpoint { folder_id, title } => {
                self.checkpoint_folder(&folder_id, &title).await
            }
            FolderRequest::FolderHistory {
                folder_id,
                recorded_only,
            } => {
                self.file_history(&folder_id, recorded_only == Some(true))
                    .await
            }
            FolderRequest::FolderHistoryDetail {
                folder_id,
                id,
                path,
            } => self.file_history_detail(&folder_id, &id, &path).await,
            FolderRequest::FolderHistoryUndo { folder_id, id } => {
                self.undo_file_history(&folder_id, &id).await
            }
            FolderRequest::FolderRename {
                folder_id,
                from,
                to,
            } => self.move_project_entry(&folder_id, &from, &to).await,
            FolderRequest::FolderTrash { folder_id, path } => {
                self.trash_project_entry(&folder_id, &path).await
            }
            FolderRequest::FolderValidateCirc { path, folder_id } => {
                let target = {
                    let guard = self.folder.lock().await;
                    let folder = guard.as_ref().ok_or("请先打开工程文件夹")?;
                    if folder_id.as_ref().is_some_and(|id| id != &folder.id) {
                        return Err("工程文件夹已改变，未校验同名文件".into());
                    }
                    folder.resolve(&path, true)?
                };
                let bytes = std::fs::read(&target)?;
                self.validate_circ_bytes(&target, bytes).await?;
                Ok(json!({"valid": true}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DocumentRequest, Event};
    use vibe_circuit_document::{Document, Edit, Point};

    async fn documents(host: &Host) -> BTreeMap<String, String> {
        host.workspace
            .lock()
            .await
            .documents
            .iter()
            .map(|(id, document)| (id.clone(), document.revision()))
            .collect()
    }

    async fn open_folder(host: &Host, project: &std::path::Path) -> String {
        host.dispatch(FolderRequest::FolderOpen {
            path: project.into(),
        })
        .await
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    fn changed_document(name: &str, path: &std::path::Path) -> Document {
        let mut document = Document::new(name.into());
        document.id = name.into();
        document.save(&document.revision(), Some(path)).unwrap();
        document
            .edit(
                &document.revision(),
                "main",
                Edit::Wire {
                    points: vec![Point { x: 10, y: 10 }, Point { x: 40, y: 10 }],
                },
            )
            .unwrap();
        document
    }

    #[tokio::test]
    async fn path_quotations_require_a_live_regular_project_file_but_no_preview() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        std::fs::create_dir_all(project.join("资料")).unwrap();
        let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
        let folder_id = open_folder(&host, &project).await;
        let name = "资料/first draft.PPTX";
        let file = project.join(name);
        std::fs::File::create(&file)
            .unwrap()
            .set_len(25 * 1024 * 1024)
            .unwrap();
        let quote = |id: &str, path: &str| FolderRequest::FolderFilePath {
            folder_id: id.into(),
            path: path.into(),
        };
        let result = host.dispatch(quote(&folder_id, name)).await.unwrap();
        assert_eq!(
            result,
            json!({"folderId":folder_id, "path":name, "location":file.canonicalize().unwrap()})
        );
        assert!(host.dispatch(quote("different", name)).await.is_err());
        for path in ["资料", "missing", "../outside"] {
            assert!(host.dispatch(quote(&folder_id, path)).await.is_err());
        }
        #[cfg(unix)]
        {
            let outside = temp.path().join("outside");
            std::fs::write(&outside, b"not in project").unwrap();
            std::os::unix::fs::symlink(outside, project.join("alias")).unwrap();
            assert!(host.dispatch(quote(&folder_id, "alias")).await.is_err());
        }
        std::fs::rename(&project, temp.path().join("moved")).unwrap();
        std::fs::create_dir_all(project.join("资料")).unwrap();
        std::fs::write(&file, b"same path, different project").unwrap();
        assert!(host.dispatch(quote(&folder_id, name)).await.is_err());
    }

    #[tokio::test]
    async fn pdf_preview_preserves_bytes_revisions_and_file_boundaries() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
        let folder_id = open_folder(&host, &project).await;
        let path = project.join("notes.PDF");
        // The host transports opaque bytes. The renderer validates the format.
        let original = b"%PDF-1.7\n\x00\xff";
        std::fs::write(&path, original).unwrap();
        let preview = |path: &str| FolderRequest::FolderPreview {
            path: path.into(),
            folder_id: Some(folder_id.clone()),
        };
        let listed = host
            .dispatch(FolderRequest::FolderList { path: "".into() })
            .await
            .unwrap();
        assert!(listed["entries"].as_array().unwrap().iter().any(|entry| {
            entry["path"] == "notes.PDF"
                && entry["directory"] == false
                && entry["size"] == original.len()
        }));
        let first = host.dispatch(preview("notes.PDF")).await.unwrap();
        assert_eq!(first["mime"], "application/pdf");
        assert_eq!(
            B64.decode(first["data"].as_str().unwrap()).unwrap(),
            original
        );
        assert_eq!(first["revision"], vibe_circuit_document::digest(original));
        assert_eq!(first["folderId"], folder_id);
        assert_eq!(first["path"], "notes.PDF");
        assert_eq!(first["relativePath"], "notes.PDF");
        let version = first["pathVersion"].as_u64().unwrap() as u32;
        assert_eq!(
            first["url"],
            format!("workspace://notes.PDF?pathVersion={version}")
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);

        // An in-place change keeps the file identity but gets a new content revision.
        let changed = b"%PDF-1.7\n\x00\xfe";
        std::fs::write(&path, changed).unwrap();
        let next = host.dispatch(preview("notes.PDF")).await.unwrap();
        assert_eq!(B64.decode(next["data"].as_str().unwrap()).unwrap(), changed);
        assert_eq!(next["revision"], vibe_circuit_document::digest(changed));
        assert_ne!(next["revision"], first["revision"]);
        let resolve = || FolderRequest::FolderResolve {
            folder_id: folder_id.clone(),
            path: "notes.PDF".into(),
            path_version: Some(version),
            read: None,
        };
        assert_eq!(host.dispatch(resolve()).await.unwrap()["path"], "notes.PDF");
        let bound = |read| FolderRequest::FolderResolve {
            folder_id: folder_id.clone(),
            path: "notes.PDF".into(),
            path_version: Some(version),
            read: Some(read),
        };
        let status = host.dispatch(bound(ReferenceRead::Revision)).await.unwrap();
        assert_eq!(status["fileId"], first["fileId"]);
        assert!(status["fileId"].is_string());
        assert_eq!(status["revision"], next["revision"]);
        assert!(status.get("data").is_none());
        let checked = host.dispatch(bound(ReferenceRead::Content)).await.unwrap();
        assert_eq!(checked["data"], next["data"]);
        assert_eq!(checked["mime"], first["mime"]);
        // A replacement at the same path must not take over an earlier reference.
        std::fs::rename(&path, project.join("original.PDF")).unwrap();
        std::fs::write(&path, original).unwrap();
        assert!(
            host.dispatch(resolve())
                .await
                .unwrap_err()
                .to_string()
                .contains("文件身份已改变")
        );

        assert!(host.dispatch(bound(ReferenceRead::Content)).await.is_err());
        let oversized = std::fs::File::create(project.join("large.pdf")).unwrap();
        oversized.set_len(24 * 1024 * 1024 + 1).unwrap();
        std::fs::create_dir(project.join("directory.pdf")).unwrap();
        std::fs::write(temp.path().join("outside.pdf"), original).unwrap();
        for (request, message) in [
            (preview("large.pdf"), "文件超过 24 MB"),
            (preview("directory.pdf"), "请选择普通文件"),
            (preview("../outside.pdf"), "路径不在当前工程内"),
            (preview("slides.ppt"), "不支持这个文件的预览"),
            (
                FolderRequest::FolderPreview {
                    path: "notes.PDF".into(),
                    folder_id: Some("other".into()),
                },
                "工程文件夹已改变",
            ),
        ] {
            let error = host.dispatch(request).await.unwrap_err().to_string();
            assert!(error.contains(message), "{error}");
        }
        assert!(host.dispatch(preview("missing.pdf")).await.is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path().join("outside.pdf"), project.join("link.pdf"))
                .unwrap();
            assert!(
                host.dispatch(preview("link.pdf"))
                    .await
                    .unwrap_err()
                    .to_string()
                    .contains("链接指向当前工程之外")
            );
        }
    }

    #[tokio::test]
    async fn unsupported_archive_stays_in_project_without_a_binary_or_text_preview() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
        let folder_id = open_folder(&host, &project).await;
        let name = "slides.PPTX";
        let bytes = b"PK\x03\x04\x00\x00";
        std::fs::write(project.join(name), bytes).unwrap();

        // A previous version bound a quotation to this file.
        let folder = vibe_circuit_document::Folder::open(&project).unwrap();
        let (_, old) = file_references::References::open(&host.state, &folder)
            .unwrap()
            .read(&folder, name, 24 * 1024 * 1024, None)
            .unwrap();
        let linked = |read| FolderRequest::FolderResolve {
            folder_id: folder_id.clone(),
            path: name.into(),
            path_version: Some(old["pathVersion"].as_u64().unwrap() as u32),
            read: Some(read),
        };
        let status = host
            .dispatch(linked(ReferenceRead::Revision))
            .await
            .unwrap();
        assert_eq!(status["fileId"], old["fileId"]);
        assert_eq!(status["revision"], old["revision"]);
        let preview = FolderRequest::FolderPreview {
            folder_id: Some(folder_id.clone()),
            path: name.into(),
        };
        assert!(
            host.dispatch(preview)
                .await
                .unwrap_err()
                .to_string()
                .contains("不支持这个文件的预览")
        );
        let text = FolderRequest::FolderRead {
            folder_id: Some(folder_id.clone()),
            path: name.into(),
        };
        for request in [text, linked(ReferenceRead::Content)] {
            assert!(
                host.dispatch(request)
                    .await
                    .unwrap_err()
                    .to_string()
                    .contains("UTF-8")
            );
        }
        let list = host
            .dispatch(FolderRequest::FolderList { path: "".into() })
            .await
            .unwrap();
        assert!(
            list["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["path"] == name)
        );
        assert_eq!(std::fs::read(project.join(name)).unwrap(), bytes);
    }

    #[tokio::test]
    async fn a_displaced_source_survives_folder_operations_and_restart() {
        let temp = tempfile::tempdir().unwrap();
        let state = temp.path().join("state");
        let project = temp.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let file = project.join("old.circ");
        let bytes = vibe_circuit_document::EMPTY_CIRCUIT.as_bytes();
        std::fs::write(&file, bytes).unwrap();
        let host = Host::new(temp.path().into(), state.clone(), None).unwrap();
        let folder_id = open_folder(&host, &project).await;
        let opened = host
            .dispatch(DocumentRequest::Open { path: file.clone() })
            .await
            .unwrap();
        let id = opened["id"].as_str().unwrap().to_owned();
        std::fs::remove_file(&file).unwrap();
        for checkpoint in [None, Some(false)] {
            assert!(
                host.dispatch(FolderRequest::FolderCreate {
                    folder_id: folder_id.clone(),
                    path: "old.circ".into(),
                    directory: false,
                    checkpoint
                })
                .await
                .unwrap_err()
                .to_string()
                .contains("已有打开")
            );
            assert!(!file.exists());
        }
        let incoming = temp.path().join("old.circ");
        std::fs::write(&incoming, bytes).unwrap();
        let plan = host
            .dispatch(FolderRequest::FolderImportPrepare {
                folder_id: folder_id.clone(),
                sources: vec![incoming],
                destination: String::new(),
            })
            .await
            .unwrap();
        let imported = host
            .dispatch(FolderRequest::FolderImportApply {
                folder_id: folder_id.clone(),
                plan_id: plan["id"].as_str().unwrap().into(),
                choices: vec![ImportChoice {
                    index: 0,
                    action: crate::folder::ImportAction::KeepBoth,
                }],
            })
            .await
            .unwrap();
        assert_eq!(imported["imported"][0], "old (2).circ");
        assert!(!file.exists());
        let create = || FolderRequest::FolderCreate {
            folder_id: folder_id.clone(),
            path: "new.circ".into(),
            directory: false,
            checkpoint: None,
        };
        host.dispatch(create()).await.unwrap();
        assert!(host.dispatch(create()).await.is_err());
        let new_file = project.join("new.circ");
        let other = host
            .dispatch(DocumentRequest::Open {
                path: new_file.clone(),
            })
            .await
            .unwrap();
        assert_eq!(documents(&host).await.len(), 2);
        let history = host
            .dispatch(FolderRequest::FolderHistory {
                folder_id: folder_id.clone(),
                recorded_only: None,
            })
            .await
            .unwrap();
        host.dispatch(FolderRequest::FolderHistoryUndo {
            folder_id: folder_id.clone(),
            id: history[0]["id"].as_str().unwrap().into(),
        })
        .await
        .unwrap();
        assert!(!new_file.exists());
        let open = documents(&host).await;
        assert!(open.contains_key(&id));
        assert!(!open.contains_key(other["id"].as_str().unwrap()));
        assert!(
            host.dispatch(FolderRequest::FolderClose {
                folder_id,
                documents: open,
                discard: FolderDiscard::default()
            })
            .await
            .is_err()
        );
        drop(host);
        let host = Host::new(temp.path().into(), state, None).unwrap();
        assert_eq!(host.workspace.lock().await.get(&id).unwrap().bytes(), bytes);
        let copy = temp.path().join("copy.circ");
        host.dispatch(DocumentRequest::Save {
            id,
            revision: opened["revision"].as_str().unwrap().into(),
            path: Some(copy.clone()),
            target_revision: None,
        })
        .await
        .unwrap();
        assert_eq!(std::fs::read(copy).unwrap(), bytes);
        assert!(!file.exists());
    }

    #[tokio::test]
    async fn close_folder_rejects_the_whole_snapshot_without_partial_close() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let state = temp.path().join("state");
        let host = Host::new(temp.path().into(), state.clone(), None).unwrap();
        // The UI stops before taking its confirmation snapshot. No sidecar
        // is installed under this temporary root; stop must still succeed.
        host.dispatch(crate::AgentRequest::Agent {
            method: "stop".into(),
            args: json!({}),
        })
        .await
        .unwrap();
        assert!(host.agent.lock().await.is_none());
        let folder_id = open_folder(&host, &project).await;
        let clean_path = project.join("clean.circ");
        let mut clean = Document::new("clean.circ".into());
        clean.id = "a".into();
        clean.save(&clean.revision(), Some(&clean_path)).unwrap();
        let dirty_path = temp.path().join("outside.circ");
        let dirty = changed_document("z", &dirty_path);
        let original = std::fs::read(&dirty_path).unwrap();
        {
            let mut workspace = host.workspace.lock().await;
            workspace.insert(clean).unwrap();
            workspace.insert(dirty).unwrap();
            host.persist(&mut workspace).await;
        }
        // The saved document now has no backing file. A refused folder
        // close must keep this copy available for Save As.
        std::fs::remove_file(&clean_path).unwrap();
        let expected = documents(&host).await;
        // The user only saw z in the prompt. Losing a during that
        // prompt does not give us permission to discard a as well.
        let selected = serde_json::from_value::<FolderRequest>(json!({
            "op":"folderClose","folder_id":folder_id,"documents":expected,"discard":["z"]
        }))
        .unwrap();
        assert!(
            host.dispatch(selected)
                .await
                .unwrap_err()
                .to_string()
                .contains("源文件")
        );
        assert_eq!(documents(&host).await, expected);
        let mut missing = expected.clone();
        missing.remove("z");
        let mut extra = expected.clone();
        extra.insert("extra".into(), "revision".into());
        let mut wrong_id = expected.clone();
        let revision = wrong_id.remove("z").unwrap();
        wrong_id.insert("other".into(), revision);
        let mut stale = expected.clone();
        stale.insert("z".into(), "outdated".into());
        for (folder, snapshot, discard) in [
            ("stale".to_owned(), expected.clone(), true),
            (folder_id.clone(), missing, true),
            (folder_id.clone(), extra, true),
            (folder_id.clone(), wrong_id, true),
            (folder_id.clone(), stale, true),
            (folder_id.clone(), expected.clone(), false),
        ] {
            assert!(
                host.dispatch(FolderRequest::FolderClose {
                    folder_id: folder,
                    documents: snapshot,
                    discard: FolderDiscard::All(discard),
                })
                .await
                .is_err()
            );
            assert_eq!(documents(&host).await, expected);
            assert_eq!(host.workspace.lock().await.active.as_deref(), Some("z"));
            assert_eq!(host.folder.lock().await.as_ref().unwrap().id, folder_id);
            assert!(state.join("folder.json").is_file());
            assert_eq!(std::fs::read(&dirty_path).unwrap(), original);
        }
        assert!(
            host.agent.lock().await.is_none(),
            "Closing must not start the sidecar"
        );
        drop(host);
        let restored = Host::new(temp.path().into(), state, None).unwrap();
        assert_eq!(documents(&restored).await, expected);
        assert!(restored.workspace.lock().await.get("z").unwrap().dirty());
    }

    #[tokio::test]
    async fn close_folder_saved_or_discarded_documents_stay_closed_after_restart() {
        for discard in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let project = temp.path().join("project");
            std::fs::create_dir(&project).unwrap();
            let state = temp.path().join("state");
            let host = Host::new(temp.path().into(), state.clone(), None).unwrap();
            let folder_id = open_folder(&host, &project).await;
            let source = project.join("source.circ");
            let changed = changed_document("a", &source);
            let original = std::fs::read(&source).unwrap();
            let mut untitled = Document::new("untitled.circ".into());
            untitled.id = "b".into();
            {
                let mut workspace = host.workspace.lock().await;
                workspace.insert(changed).unwrap();
                workspace.insert(untitled).unwrap();
                host.persist(&mut workspace).await;
            }
            let saved_target = temp.path().join("saved.circ");
            if !discard {
                for (id, revision) in documents(&host).await {
                    host.dispatch(DocumentRequest::Save {
                        path: (id == "b").then(|| saved_target.clone()),
                        id,
                        revision,
                        target_revision: None,
                    })
                    .await
                    .unwrap();
                }
                assert!(saved_target.is_file());
                assert_ne!(std::fs::read(&source).unwrap(), original);
            }
            let source_before_close = std::fs::read(&source).unwrap();
            let mut events = host.events.subscribe();
            let result = host
                .dispatch(FolderRequest::FolderClose {
                    folder_id,
                    documents: documents(&host).await,
                    discard: FolderDiscard::All(discard),
                })
                .await
                .unwrap();
            assert_eq!(result["closed"], true);
            assert!(host.folder.lock().await.is_none());
            assert!(!state.join("folder.json").exists());
            assert!(documents(&host).await.is_empty());
            assert!(host.workspace.lock().await.active.is_none());
            assert_eq!(std::fs::read(&source).unwrap(), source_before_close);
            if discard {
                assert_eq!(source_before_close, original);
                assert!(!saved_target.exists());
            }
            assert!(matches!(events.try_recv(), Ok(Event::Workspace(change))
                if change.documents.is_empty() && change.active.is_none()));
            assert!(host.agent.lock().await.is_none());
            drop(host);
            let restored = Host::new(temp.path().into(), state, None).unwrap();
            assert!(restored.folder.lock().await.is_none());
            assert!(documents(&restored).await.is_empty());
            assert!(restored.workspace.lock().await.active.is_none());
        }
    }

    #[tokio::test]
    async fn close_folder_clears_restore_pointer_and_rejects_stale_id() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        std::fs::create_dir(&project).unwrap();
        std::fs::write(project.join("keep.txt"), "keep").unwrap();
        let state = temp.path().join("state");
        let host = Host::new(temp.path().into(), state.clone(), None).unwrap();
        let folder = host
            .dispatch(FolderRequest::FolderOpen {
                path: project.clone(),
            })
            .await
            .unwrap();
        assert!(
            host.dispatch(FolderRequest::FolderClose {
                folder_id: "stale".into(),
                documents: BTreeMap::new(),
                discard: FolderDiscard::default(),
            })
            .await
            .is_err()
        );
        assert!(state.join("folder.json").exists());
        assert!(host.folder.lock().await.is_some());
        host.dispatch(FolderRequest::FolderClose {
            folder_id: folder["id"].as_str().unwrap().into(),
            documents: BTreeMap::new(),
            discard: FolderDiscard::default(),
        })
        .await
        .unwrap();
        assert!(host.folder.lock().await.is_none());
        assert!(!state.join("folder.json").exists());
        assert_eq!(
            std::fs::read_to_string(project.join("keep.txt")).unwrap(),
            "keep"
        );
        drop(host);
        let restored = Host::new(temp.path().into(), state, None).unwrap();
        assert!(restored.folder.lock().await.is_none());
    }
}
