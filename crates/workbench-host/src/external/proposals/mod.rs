//! A peer can offer one patch. Only the originating desktop can review,
//! discard or commit it. No command accepts a patch from the webview.
mod change;
mod picture;
use super::{CHANGED, Context, Result, STALE, View, dependencies, peer};
use crate::{
    Effect, Event, Host, Reply,
    api::{Meta, document::edit_result},
    documents::history::Action,
};
use change::Delta;
pub use change::Propose;
use serde::Serialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;
use vibe_circuit_document::{Document, PreparedEdit};

const FORBIDDEN: &str = "本次连接只允许读取。请让用户在工作台的外部连接中开启修改建议。";
const BUSY: &str = "已有待审建议，请等待用户处理后重新读取电路。";
const EXPIRED: &str = "这份建议已失效，请重新读取并提交。";
const RUNNING: &str = "此文件正在仿真，请先在工作台停止仿真。退出子实例后需重新提交建议。";
const TITLE: &str = "应用外部修改建议";

#[derive(Clone, Serialize)]
struct Receipt {
    id: Uuid,
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    saved: Option<bool>,
}

#[derive(Serialize)]
pub(super) struct Progress {
    enabled: bool,
    pending: Option<Uuid>,
    last: Option<Receipt>,
}

#[derive(Default)]
pub(super) struct Suggestions {
    pub(super) allowed: bool,
    pending: Option<Arc<Proposal>>,
    last: Option<Receipt>,
}

impl Suggestions {
    pub(super) fn id(&self) -> Option<Uuid> {
        self.pending.as_ref().map(|p| p.review.id)
    }
    pub(super) fn progress(&self) -> Progress {
        Progress {
            enabled: self.allowed,
            pending: self.id(),
            last: self.last.clone(),
        }
    }
    pub(super) fn save_changed(&self, doc: &Document) -> bool {
        self.pending
            .as_ref()
            .is_some_and(|p| p.saved.as_deref() != doc.saved_revision())
    }
    fn take(&mut self, state: &'static str) -> bool {
        let Some(proposal) = self.pending.take() else {
            return false;
        };
        self.last = Some(Receipt {
            id: proposal.review.id,
            state,
            revision: None,
            saved: None,
        });
        true
    }
    pub(super) fn expire(&mut self) -> bool {
        self.take("expired")
    }
    fn get(&self, token: Uuid) -> Result<&Arc<Proposal>> {
        self.pending
            .as_ref()
            .filter(|p| self.allowed && p.review.id == token)
            .ok_or(EXPIRED)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    id: Uuid,
    circuit: String,
    reason: String,
    auto_save: bool,
    had_unsaved_changes: bool,
    delta: Delta,
    pictures: picture::Pictures,
    checks: Option<Value>,
    timing: Option<Value>,
}

struct Proposal {
    edit: PreparedEdit,
    saved: Option<String>,
    review: Arc<Review>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub saved: bool,
    pub dirty: bool,
    pub warning: Option<String>,
}

impl Host {
    pub fn external_allow_proposals(&self, id: Uuid, enabled: bool) -> Result<()> {
        let mut slot = self.external.lock();
        let session = peer(&mut slot, id)?;
        if !session.connected() {
            return Err(FORBIDDEN);
        }
        if session.suggestions.allowed != enabled {
            session.suggestions.allowed = enabled;
            if !enabled {
                session.invalidate();
            }
            session.refresh();
        }
        Ok(())
    }

    pub(super) async fn external_propose(
        &self,
        id: Uuid,
        ctx: &Context,
        request: Propose,
    ) -> Result<Value> {
        if !ctx.proposals.enabled {
            return Err(FORBIDDEN);
        }
        if ctx.proposals.pending.is_some() {
            return Err(BUSY);
        }
        self.external_validate(id, ctx).await?;
        let prepared = ctx.prepare(self, request).await;
        if matches!(&prepared, Err(reason) if *reason == CHANGED) {
            self.external_disconnect(id, CHANGED);
            return Err(CHANGED);
        }
        self.external_checked(id, ctx, |session| {
            let proposal = prepared?;
            if !session.suggestions.allowed {
                return Err(FORBIDDEN);
            }
            if session.suggestions.pending.is_some() {
                return Err(BUSY);
            }
            let r = &proposal.review;
            // The rendered file, patch and source paths stay on the desktop.
            let result = json!({"id":r.id, "state":"pending","circuit":r.circuit,
                "autoSaveOnApproval":r.auto_save,
                "hadUnsavedChanges":r.had_unsaved_changes,
                "removedSegments":r.delta.removed.len(),"addedSegments":r.delta.added.len(),
                "attributes":r.delta.attributes.len(),"checks":r.checks,"timing":r.timing,
                "widthConflictsBefore":r.pictures.width_before,
                "widthConflictsAfter":r.pictures.width_after.len()});
            if result.to_string().len() > 64 * 1024 {
                return Err("核对结果过长，请减少输入或预期的数量。");
            }
            session.suggestions.pending = Some(Arc::new(proposal));
            session.refresh();
            Ok(result)
        })
        .await
    }

    pub async fn external_review(&self, id: Uuid, token: Uuid) -> Result<Arc<Review>> {
        let ctx = self.external_context(id, true).await?;
        self.external_checked(id, &ctx, |session| {
            Ok(session.suggestions.get(token)?.review.clone())
        })
        .await
    }

    pub fn external_decline(&self, id: Uuid, token: Uuid) -> Result<()> {
        let mut slot = self.external.lock();
        let session = peer(&mut slot, id)?;
        session.suggestions.get(token)?;
        session.suggestions.take("declined");
        session.refresh();
        Ok(())
    }

    pub async fn external_apply(
        &self,
        id: Uuid,
        token: Uuid,
        view: View,
    ) -> crate::Result<Applied> {
        self.external_view(id, view.clone())?;
        let ctx = self.external_context(id, true).await?;
        if ctx.view.sequence != view.sequence || ctx.proposals.pending != Some(token) {
            return Err(EXPIRED.into());
        }
        let proposal = self
            .external_checked(id, &ctx, |session| {
                Ok(session.suggestions.get(token)?.clone())
            })
            .await?;
        // A start may already have read this revision but not yet published
        // the run. Never let a confirmation slip into that gap.
        let _start = self
            .simulation_start
            .try_lock()
            .map_err(|_| "正在启动仿真，请稍后再试。")?;
        let _gate = self.history_gate.lock().await;
        let action = Action::document("edit", TITLE, &ctx.doc.id);
        let meta = Meta::new(Effect::AutoSave).history(action);
        let reply = self
            .run_gated(
                &meta,
                false,
                ctx.dependencies.file.as_ref(),
                self.commit_proposal(id, &ctx, &proposal),
            )
            .await?
            .into_value()?;
        // This Tauri command returns only a receipt. Deliver the actual
        // change through the same ordered stream as other external edits.
        self.emit(Event::Change(reply["change"].clone()));
        let dirty = reply["change"]["dirty"] != false;
        let saved = proposal.review.auto_save && !dirty && reply["saveError"].is_null();
        let warning = ["saveError", "historyWarning", "referenceWarning"]
            .iter()
            .find_map(|k| reply[*k].as_str().map(str::to_owned));
        let mut slot = self.external.lock();
        if let Ok(session) = peer(&mut slot, id) {
            session.suggestions.last = Some(Receipt {
                id: token,
                state: "applied",
                revision: reply["revision"].as_str().map(str::to_owned),
                saved: Some(saved),
            });
            session.refresh();
        }
        Ok(Applied {
            saved,
            dirty,
            warning,
        })
    }

    /// history_gate and the simulation start guard are already held.
    /// Check again after preparing the change, including a concurrent
    /// disconnect or decline. The last lock never spans a file operation.
    async fn commit_proposal(&self, id: Uuid, ctx: &Context, p: &Proposal) -> crate::Result<Reply> {
        let folder = self.folder.lock().await;
        let mut workspace = self.workspace.lock().await;
        let doc = workspace.get(&ctx.doc.id)?;
        if doc.instance() != ctx.doc.instance()
            || doc.path != ctx.doc.path
            || doc.saved_revision() != p.saved.as_deref()
            || !p.edit.matches(doc)
            || doc.revision() != ctx.view.revision
            || folder.as_ref().map(|f| &f.id) != ctx.view.folder_id.as_ref()
            || workspace.active.as_ref() != Some(&doc.id)
        {
            return Err(EXPIRED.into());
        }
        if self
            .simulation
            .run()
            .is_some_and(|run| run.document_id == doc.id)
        {
            return Err(RUNNING.into());
        }
        let mut next = doc.clone();
        let outcome = next.apply_prepared(&p.edit)?;
        let mut change = next.view_change(&ctx.view.revision, &outcome.changed_circuits)?;
        change.width_errors = Some(std::collections::BTreeMap::from([(
            p.review.circuit.clone(),
            p.review.pictures.width_after.clone(),
        )]));
        let reply = Reply::Value(json!(edit_result(&outcome, change, false)));
        if dependencies(doc).as_ref() != Ok(&ctx.dependencies) {
            self.external_disconnect(id, CHANGED);
            return Err(CHANGED.into());
        }
        let mut slot = self.external.lock();
        let session = peer(&mut slot, id)?;
        if !session.connected()
            || session.snapshot != ctx.snapshot
            || session.view.sequence != ctx.view.sequence
            || session.view.circuit != p.review.circuit
        {
            return Err(STALE.into());
        }
        session.suggestions.get(p.review.id)?;
        let target = workspace.get_mut(&ctx.doc.id)?;
        session.suggestions.pending.take();
        *target = next;
        Ok(reply)
    }
}
