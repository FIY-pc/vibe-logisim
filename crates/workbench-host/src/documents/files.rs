//! The open documents follow their files. Before every document and folder
//! request the host looks at the file of each open document: a `stat`, and a
//! read and digest only when its file stamp changed. A
//! document without unsaved changes whose file changed is read again in place
//! (the previous content stays in undo history) and the change is broadcast
//! like any other; anything else (unsaved changes, a missing or unreadable
//! file, a new content that does not load) is broadcast as the document's
//! source state. After the host writes a file itself it records the file as
//! it left it, so its own saves are never taken for outside changes.
use crate::{Event, Host, HostError, Result, documents::history::Action, timing, value};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};
use vibe_circuit_document::{DocumentSummary, FileStamp, SourceStatus, Workspace, digest};

/// What the host last saw of an open document's file.
#[derive(Clone)]
pub(crate) struct Stamp {
    path: PathBuf,
    /// Identity and change times when the contents were last checked.
    seen: Option<FileStamp>,
    /// The document's saved digest at that time.
    saved: Option<String>,
    /// The state last broadcast for the document.
    status: SourceStatus,
    /// Why the file's newer content was not taken, when it was not.
    problem: Option<String>,
}
pub(crate) type Stamps = HashMap<String, Stamp>;

/// The `source` event: an open document's file state changed.
#[derive(Clone, Serialize)]
pub struct SourceChange {
    pub id: String,
    pub status: SourceStatus,
}
/// The `workspace` event: documents opened or closed by the AI or by the
/// host itself (the window knows about its own), with the active one.
#[derive(Clone, Serialize)]
pub struct WorkspaceChange {
    pub documents: Vec<DocumentSummary>,
    pub active: Option<String>,
}

fn seen(path: &Path) -> Option<FileStamp> {
    FileStamp::at(path).ok()
}

impl Host {
    /// Brings the open documents in line with their files (see the module).
    /// With `close_missing` a document without unsaved changes whose file is
    /// gone closes, as after a folder operation removed it; otherwise it stays
    /// open and is reported `missing`.
    pub(crate) async fn follow_files(&self, close_missing: bool) {
        let _follow = timing::span("follow");
        let open: Vec<(String, PathBuf, Option<String>, bool)> = {
            let workspace = self.workspace.lock().await;
            workspace
                .documents
                .values()
                .filter_map(|d| {
                    Some((
                        d.id.clone(),
                        d.path.clone()?,
                        d.saved_revision().map(str::to_owned),
                        d.dirty(),
                    ))
                })
                .collect()
        };
        self.stamps()
            .retain(|id, _| open.iter().any(|(open, ..)| open == id));
        let mut closed = false;
        for (id, path, saved, dirty) in open {
            let now = seen(&path);
            let known = self.stamps().get(&id).cloned().filter(|stamp| {
                now.is_some() && stamp.path == path && stamp.saved == saved && stamp.seen == now
            });
            // Some editors preserve size and mtime when repairing a file. Once
            // rejected, compare the actual digest before skipping another load.
            if known.as_ref().is_some_and(|stamp| stamp.problem.is_none()) {
                continue;
            }
            let mut saved = saved;
            let mut problem = None;
            let status = match std::fs::read(&path) {
                Ok(bytes) => {
                    let revision = digest(&bytes);
                    if known.as_ref().is_some_and(|stamp| matches!(
                        &stamp.status, SourceStatus::Modified { revision: old } if old == &revision
                    )) {
                        continue;
                    }
                    if saved.as_deref() != Some(&revision)
                        && !dirty
                        && self.recovery_error.is_none()
                    {
                        match self
                            .reload_from_file(&id, &path, saved.as_deref(), &revision, bytes)
                            .await
                        {
                            Ok(()) => saved = Some(revision.clone()),
                            Err(error) => problem = Some(error.message),
                        }
                    }
                    if saved.as_deref() == Some(&revision) {
                        SourceStatus::Unchanged { revision }
                    } else {
                        SourceStatus::Modified { revision }
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    if close_missing && !dirty && self.close_clean(&id).await {
                        closed = true;
                        continue;
                    }
                    SourceStatus::Missing
                }
                Err(e) => SourceStatus::Unreadable {
                    message: e.to_string(),
                },
            };
            self.record(
                &id,
                Stamp {
                    path,
                    seen: now,
                    saved,
                    status,
                    problem,
                },
            );
        }
        if closed {
            self.emit_workspace(&*self.workspace.lock().await);
        }
    }
    /// Validates `.circ` bytes with both XML/document rules and the native
    /// Logisim loader, without mutating any open document.
    pub(crate) async fn validate_circ_bytes(&self, path: &Path, bytes: Vec<u8>) -> Result<()> {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("circuit.circ")
            .to_string();
        let doc = vibe_circuit_document::Document::from_bytes(
            name,
            Some(path.to_path_buf()),
            bytes,
            false,
        )?;
        let view = doc.view()?;
        let circuit = if !view.main.is_empty() {
            view.main
        } else {
            view.circuits
                .first()
                .map(|c| c.name.clone())
                .ok_or_else(|| HostError::from("工程中不包含任何电路"))?
        };
        let revision = doc.snapshot();
        self.native
            .lock()
            .await
            .interface(&revision, &circuit)
            .await?;
        Ok(())
    }
    /// Reads a clean document's changed file into it, as `reload` does, with
    /// the same history entry, and broadcasts the change.
    async fn reload_from_file(
        &self,
        id: &str,
        path: &Path,
        saved: Option<&str>,
        revision: &str,
        bytes: Vec<u8>,
    ) -> Result<()> {
        self.validate_circ_bytes(path, bytes).await?;
        let _gate = self.history_gate.lock().await;
        let action = Action::document("reload", "读取磁盘版本", id);
        let before = self.history_before(&action).await?;
        let change = {
            let mut workspace = self.workspace.lock().await;
            let document = workspace.get_mut(id)?;
            if document.path.as_deref() != Some(path) {
                return Err(vibe_circuit_document::Error::ExternalChange.into());
            }
            if document.saved_revision() == Some(revision) {
                return Ok(());
            }
            if document.saved_revision() != saved {
                return Err(vibe_circuit_document::Error::ExternalChange.into());
            }
            // reload checks for new drafts and verifies the source digest again.
            let base = document.revision();
            let changed = document.reload(&base, revision, false)?;
            document.view_change(&base, &changed)?
        };
        if let Err(error) = self.history_after(&action, before).await {
            self.emit(Event::Warning(crate::Warning {
                message: format!("已读取磁盘版本，但工程历史未能记录：{error}"),
            }));
        }
        self.persist(&mut *self.workspace.lock().await).await;
        self.emit(Event::Change(value(change)?));
        Ok(())
    }
    /// Closes a document whose file is gone, unless it gained unsaved changes meanwhile.
    async fn close_clean(&self, id: &str) -> bool {
        let _gate = self.history_gate.lock().await;
        let mut workspace = self.workspace.lock().await;
        if !workspace.get(id).is_ok_and(|d| !d.dirty()) || workspace.close(id, false).is_err() {
            return false;
        }
        self.persist(&mut workspace).await;
        true
    }
    /// Records the files the host itself just wrote or took (a save, a
    /// reload, a move, an opened file), so the next look does not read them
    /// again and does not take them for outside changes.
    pub(crate) fn restamp(&self, workspace: &Workspace) {
        for document in workspace.documents.values() {
            let Some(path) = &document.path else {
                continue;
            };
            let saved = document.saved_revision().map(str::to_owned);
            let stale = self
                .stamps()
                .get(&document.id)
                .is_none_or(|s| s.path != *path || s.saved != saved);
            if !stale || document.dirty() {
                continue;
            }
            let Some(revision) = saved.clone() else {
                continue;
            };
            // Another window can write after our save but before we
            // finish recording history. Never stamp their file as ours.
            let now = seen(path);
            if now.is_none()
                || (document.last_write() != now.as_ref()
                    && !matches!(document.source_status(), SourceStatus::Unchanged { .. }))
            {
                self.stamps().remove(&document.id);
                continue;
            }
            self.record(
                &document.id,
                Stamp {
                    path: path.clone(),
                    seen: now,
                    saved,
                    status: SourceStatus::Unchanged { revision },
                    problem: None,
                },
            );
        }
    }
    /// Keeps a stamp and broadcasts the document's source state when it changed.
    fn record(&self, id: &str, stamp: Stamp) {
        let previous = self.stamps().insert(id.to_owned(), stamp.clone());
        let changed = match previous {
            Some(previous) => previous.status != stamp.status,
            None => !matches!(stamp.status, SourceStatus::Unchanged { .. }),
        };
        if changed {
            self.emit(Event::Source(SourceChange {
                id: id.to_owned(),
                status: stamp.status,
            }));
        }
    }
    /// The state of an open document's file as last looked at.
    pub(crate) fn source_state(&self, id: &str) -> Option<SourceStatus> {
        self.stamps().get(id).map(|s| s.status.clone())
    }
    /// The AI's refusal for a document whose file changed but did not load:
    /// its tools must not go on with the content the file no longer has.
    pub(crate) async fn unloaded_file(&self, id: &str) -> Option<HostError> {
        self.follow_files(false).await;
        let problem = self.stamps().get(id)?.problem.clone()?;
        let name = self.workspace.lock().await.get(id).ok()?.name().to_owned();
        Some(HostError::new(
            crate::ErrorCode::InvalidDocument,
            format!(
                "“{name}”在磁盘上的新内容无法载入：{problem}。改好文件后，电路工具会读到新内容"
            ),
        ))
    }
    pub(crate) fn emit_workspace(&self, workspace: &Workspace) {
        self.emit(Event::Workspace(WorkspaceChange {
            documents: workspace.documents.values().map(|d| d.summary()).collect(),
            active: workspace.active.clone(),
        }));
    }
    fn stamps(&self) -> std::sync::MutexGuard<'_, Stamps> {
        self.stamps.lock().unwrap_or_else(|e| e.into_inner())
    }
}
