use crate::{HistoryTarget, Host, Result, api::document::fitted_viewport, value};
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};
use vibe_circuit_document::{
    Document, Edit, SourceStatus,
    history::{DocumentHistory, HistoricalSnapshot, HistoryEntry},
};

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HistoryList {
    entries: Vec<HistoryEntry>,
    current_revision: String,
    saved_revision: Option<String>,
}
/// One history entry with the source before and after it.
#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HistoryReview {
    entry: HistoryEntry,
    original_circuits: Vec<String>,
    revised_circuits: Vec<String>,
    // Changes to circuit definitions, excluding project-wide metadata.
    changed_circuits: Vec<String>,
    mode: String,
    original: String,
    xml: String,
}
#[derive(Clone)]
pub(crate) struct Action {
    pub kind: &'static str,
    pub title: String,
    pub target: Option<String>,
    pub restored: Option<String>,
}
impl Action {
    pub(crate) fn open() -> Self {
        Self {
            kind: "open",
            title: "打开工程".into(),
            target: None,
            restored: None,
        }
    }
    pub(crate) fn files() -> Self {
        Self {
            kind: "files",
            title: "工程文件更新".into(),
            target: None,
            restored: None,
        }
    }
    pub(crate) fn document(kind: &'static str, title: &str, id: &str) -> Self {
        Self {
            kind,
            title: title.into(),
            target: Some(id.to_string()),
            restored: None,
        }
    }
    pub(crate) fn edit(id: &str, edit: &Edit) -> Self {
        let title = match edit {
            Edit::Place { .. } | Edit::PlaceBuiltin { .. } => "放置元件",
            Edit::Wire { .. } => "绘制导线",
            Edit::Move { .. } => "移动对象",
            Edit::Attributes { .. } => "修改元件属性",
            Edit::Replace { .. } => "替换电路内容",
            Edit::AddCircuit { .. } => "添加电路",
            Edit::RenameCircuit { .. } => "重命名电路",
            Edit::DeleteCircuit => "删除电路",
            Edit::SetMain => "设置主电路",
            _ => "编辑电路",
        };
        Self::document("edit", title, id)
    }
    /// The same action under the title the edit or undo reported.
    pub(crate) fn entitled(mut self, title: String) -> Self {
        self.title = title;
        self
    }
    pub(crate) fn restore(id: &str, entry: &HistoryTarget) -> Self {
        Self {
            restored: Some(entry.entry().to_string()),
            ..Self::document("restore", entry.title(), id)
        }
    }
}
impl Host {
    pub(crate) fn history_store(&self) -> &DocumentHistory {
        &self.history
    }
    pub(crate) fn history_snapshot(&self, doc: &Document) -> Result<HistoricalSnapshot> {
        Ok(HistoricalSnapshot {
            name: doc.name().to_string(),
            path: doc.path.clone(),
            revision: doc.revision(),
            dependencies: self.dependencies(doc).ok(),
            bytes: doc.bytes().into(),
        })
    }
    /// Use the same library names and relative directories as native requests.
    pub(crate) fn dependencies(&self, doc: &Document) -> Result<BTreeMap<PathBuf, String>> {
        Ok(self
            .digests
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .scan(&doc.snapshot())?)
    }
    pub(crate) async fn history_before(
        &self,
        action: &Action,
    ) -> Result<BTreeMap<String, (Document, HistoricalSnapshot)>> {
        let documents = self
            .workspace
            .lock()
            .await
            .documents
            .iter()
            .filter(|(id, _)| action.target.as_ref().is_none_or(|target| *id == target))
            .map(|(id, d)| (id.clone(), d.clone()))
            .collect::<Vec<_>>();
        documents
            .into_iter()
            .map(|(id, doc)| {
                let snapshot = self.history_snapshot(&doc)?;
                Ok((id, (doc, snapshot)))
            })
            .collect()
    }
    pub(crate) async fn history_after(
        &self,
        action: &Action,
        before: BTreeMap<String, (Document, HistoricalSnapshot)>,
    ) -> Result<Option<HistoryEntry>> {
        let documents = self
            .workspace
            .lock()
            .await
            .documents
            .iter()
            .filter(|(id, _)| action.target.as_ref().is_none_or(|target| *id == target))
            .map(|(id, d)| (id.clone(), d.clone()))
            .collect::<Vec<_>>();
        let store = self.history_store();
        let mut recorded = None;
        for (id, doc) in documents {
            let previous = before.get(&id);
            let changed = previous
                .is_none_or(|(old, _)| old.revision() != doc.revision() || old.path != doc.path);
            if !changed && action.kind != "save" {
                continue;
            }
            let after = self.history_snapshot(&doc)?;
            let kind = if previous.is_none() {
                "open"
            } else {
                action.kind
            };
            let entry = store
                .append(
                    &id,
                    previous.map(|(_, s)| s),
                    &after,
                    kind,
                    if kind == "open" {
                        "打开工程"
                    } else {
                        &action.title
                    },
                    action.restored.clone(),
                )
                .map_err(|e| e.to_string())?;
            if action.target.as_ref() == Some(&id) {
                recorded = entry;
            }
        }
        Ok(recorded)
    }
    pub(crate) async fn history_list(&self, id: &str) -> Result<Value> {
        let _gate = self.history_gate.lock().await;
        let doc = self
            .workspace
            .lock()
            .await
            .get(id)
            .map_err(|e| e.to_string())?
            .clone();
        let entries = self
            .history_store()
            .entries(id)
            .map_err(|e| e.to_string())?;
        value(HistoryList {
            entries,
            current_revision: doc.revision(),
            saved_revision: doc.saved_revision().map(str::to_string),
        })
    }
    async fn history_pair(
        &self,
        id: &str,
        revision: &str,
        entry: &str,
        mode: &str,
    ) -> Result<(HistoryEntry, HistoricalSnapshot, HistoricalSnapshot)> {
        if !matches!(mode, "change" | "current") {
            return Err("无效对照方式".into());
        }
        let doc = self
            .workspace
            .lock()
            .await
            .get(id)
            .map_err(|e| e.to_string())?
            .clone();
        doc.check(revision).map_err(|e| e.to_string())?;
        let (entry, before, after) = self
            .history_store()
            .resolve(id, entry, mode == "change")
            .map_err(|e| e.to_string())?;
        if mode == "current" {
            Ok((entry, after, self.history_snapshot(&doc)?))
        } else {
            Ok((entry, before.unwrap_or_else(|| after.clone()), after))
        }
    }
    pub(crate) fn historical_native(
        &self,
        id: &str,
        snapshot: &HistoricalSnapshot,
    ) -> Result<Document> {
        let doc = snapshot.document(id).map_err(|e| e.to_string())?;
        let expected = snapshot
            .dependencies
            .as_ref()
            .ok_or("这个历史版本没有冻结的组件库身份，无法精确重放；源码仍可查看和恢复")?;
        if &self.dependencies(&doc)? != expected {
            return Err("此版本引用的组件库已改变，不能用当前库冒充历史运行结果".into());
        }
        Ok(doc)
    }
    pub(crate) async fn history_review(
        &self,
        id: &str,
        revision: &str,
        entry: &str,
        mode: &str,
    ) -> Result<Value> {
        let (entry, before, after) = self.history_pair(id, revision, entry, mode).await?;
        // Use the same XML parser as edits. Names can be escaped and an
        // edit made inside a nested circuit need not touch the main page.
        let original = before.document(id)?;
        let revised = after.document(id)?;
        value(HistoryReview {
            entry,
            original_circuits: original.summary().circuits,
            revised_circuits: revised.summary().circuits,
            changed_circuits: revised.changed_circuits_since(&original),
            mode: mode.into(),
            original: before.xml(),
            xml: after.xml(),
        })
    }
    pub(crate) async fn history_preview(
        &self,
        id: &str,
        revision: &str,
        entry: &str,
        mode: &str,
        circuit: &str,
        candidate: bool,
    ) -> Result<Value> {
        let (_, before, after) = self.history_pair(id, revision, entry, mode).await?;
        let chosen = if candidate { after } else { before };
        let doc = self.historical_native(id, &chosen)?;
        self.preview_document(&doc, circuit).await
    }
    /// A fitted image of one circuit of a document that is not open: a
    /// historical version. Static observation and rendering use the circuit
    /// worker, independently of the live simulation.
    async fn preview_document(&self, doc: &Document, circuit: &str) -> Result<Value> {
        if doc
            .circuit_view(circuit)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Ok(json!({"image":null,"missing":true,"warnings":[]}));
        }
        let revision = doc.snapshot();
        let mut native = self.native.lock().await;
        let observed = native.observe(&revision, circuit).await?;
        let viewport = fitted_viewport(&observed);
        let image = native.render(&revision, circuit, viewport).await?;
        Ok(json!({
            "image":image,
            "missing":false,
            "warnings":observed["project"]["loaderMessages"],
            "bounds":{"x":viewport.x,"y":viewport.y,"width":viewport.width,"height":viewport.height},
        }))
    }
    pub(crate) async fn history_restore(
        &self,
        id: &str,
        revision: &str,
        entry: &HistoryTarget,
    ) -> Result<Value> {
        let (_, before, after) = self
            .history_store()
            .resolve(id, entry.entry(), entry.before())
            .map_err(|e| e.to_string())?;
        let snapshot = if entry.before() {
            before.ok_or("没有这条记录的修改前版本")?
        } else {
            after
        };
        let historical = snapshot.document(id).map_err(|e| e.to_string())?;
        if snapshot.dependencies.is_some() {
            self.historical_native(id, &snapshot)?;
        }
        // The host holds the history gate across this check and auto-save.
        // Save As and opening a folder can change the destination of a
        // restore without changing the document revision.
        let folder = self.folder.lock().await;
        let mut workspace = self.workspace.lock().await;
        let current = workspace.get_mut(id).map_err(|e| e.to_string())?;
        current.check(revision).map_err(|e| e.to_string())?;
        if let HistoryTarget::Reviewed {
            path, automatic, ..
        } = entry
        {
            let writes_file = folder.as_ref().is_some_and(|f| {
                current
                    .path
                    .as_ref()
                    .is_some_and(|p| p.starts_with(&f.path))
            });
            if *path != current.path || *automatic != writes_file {
                return Err("文件位置或自动保存范围已改变，请重新打开历史版本".into());
            }
        }
        if !matches!(
            current.source_status(),
            SourceStatus::Untitled | SourceStatus::Unchanged { .. }
        ) {
            return Err("磁盘源文件已改变，请先处理外部改动".into());
        }
        let xml = String::from_utf8(
            historical
                .bytes_at_path(current.path.as_deref())
                .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let main = current.view().map_err(|e| e.to_string())?.main;
        current
            .edit(
                revision,
                &main,
                Edit::Replace {
                    xml,
                    title: Some(entry.title().into()),
                },
            )
            .map_err(|e| e.to_string())?;
        value(current.view().map_err(|e| e.to_string())?)
    }
}
