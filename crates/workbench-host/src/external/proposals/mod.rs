//! A peer can offer one patch. Only the originating desktop can review,
//! discard or commit it. No command accepts a patch from the webview.
mod editor;
pub(super) use editor::check_libraries;
mod change;
mod picture;
mod preview;
use super::{CHANGED, Context, Result, STALE, View, peer};
use crate::{
    Effect, Event, Host, Reply,
    api::{Meta, document::edit_result},
    documents::history::Action,
};
use change::Delta;
pub use change::Propose;
use preview::Candidate;
pub use preview::FinishPreview;
use serde::Serialize;
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use uuid::Uuid;
use vibe_circuit_document::{Document, PreparedEdit};

const FORBIDDEN: &str = "本次连接只允许读取。请让用户在工作台的外部连接中开启修改建议。";
const BUSY: &str = "已有待审建议，请等待用户处理后重新读取电路。";
const EXPIRED: &str = "这份建议已失效，请重新读取并提交。";
const RUNNING: &str = "当前仿真已改变，请重新核对后再应用。";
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
    #[serde(rename = "previewOnly")]
    preview_only: bool,
    enabled: bool,
    pending: Option<Uuid>,
    last: Option<Receipt>,
}

#[derive(Default)]
pub(super) struct Suggestions {
    pub(super) allowed: bool,
    pending: Option<Arc<Proposal>>,
    private: Option<Candidate>,
    last: Option<Receipt>,
}

impl Suggestions {
    pub(super) fn id(&self) -> Option<Uuid> {
        self.pending.as_ref().map(|p| p.review.id)
    }
    pub(super) fn progress(&self) -> Progress {
        Progress {
            preview_only: true,
            enabled: self.allowed,
            pending: self.id(),
            last: self.last.clone(),
        }
    }
    pub(super) fn save_changed(&self, doc: &Document) -> bool {
        self.pending
            .as_ref()
            .or_else(|| self.private.as_ref().map(|c| &c.proposal))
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
        self.private = None;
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
    #[serde(skip)]
    entry: Option<vibe_circuit_document::history::HistoryEntry>,
}

/// Page-relative commands depend on the original sheet and can be
/// cancelled by the embedded client. A private SDK branch instead targets
/// the particular document occurrence it forked from.
#[derive(Clone, Copy)]
pub(super) enum Direct<'a> {
    Page(&'a AtomicBool),
    Program,
}

impl Direct<'_> {
    fn stopped(self) -> bool {
        matches!(self, Self::Page(stopped) if stopped.load(Ordering::Acquire))
    }
}

enum Commit<'a> {
    Reviewed {
        proposal: &'a Proposal,
        run: Option<&'a str>,
    },
    Direct {
        edit: &'a PreparedEdit,
        target: Direct<'a>,
        title: &'a str,
    },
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
        self.external_apply_reviewed(id, token, view, None).await
    }

    /// Only the originating desktop can consent to editing a simulated
    /// document. Its view must still refer to the very same run at commit.
    pub async fn external_apply_reviewed(
        &self,
        id: Uuid,
        token: Uuid,
        view: View,
        reviewed_run: Option<&str>,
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
        self.publish(
            id,
            &ctx,
            Commit::Reviewed {
                proposal: &proposal,
                run: reviewed_run,
            },
        )
        .await
    }

    async fn publish(&self, id: Uuid, ctx: &Context, commit: Commit<'_>) -> crate::Result<Applied> {
        // A start may already have read this revision but not yet published
        // the run. Never let a confirmation slip into that gap.
        let _start = self
            .simulation_start
            .try_lock()
            .map_err(|_| "正在启动仿真，请稍后再试。")?;
        let _gate = self.history_gate.lock().await;
        let title = match commit {
            Commit::Reviewed { .. } => TITLE,
            Commit::Direct { title, .. } => title,
        };
        let action = Action::document("edit", title, &ctx.doc.id);
        let meta = Meta::new(Effect::AutoSave).history(action);
        let (reply, entry) = self
            .run_gated(
                &meta,
                false,
                ctx.dependencies.file.as_ref(),
                self.commit_edit(id, ctx, &commit),
            )
            .await?;
        let reply = reply.into_value()?;
        // This Tauri command returns only a receipt. Deliver the actual
        // change through the same ordered stream as other external edits.
        self.emit(Event::Change(reply["change"].clone()));
        // run_gated is also used outside dispatch here. Reconcile as for a
        // user edit, so the normal live edit policy handles both engines.
        self.reconcile().await;
        let dirty = reply["change"]["dirty"] != false;
        let saved = ctx.auto_save && !dirty && reply["saveError"].is_null();
        let warning = ["saveError", "historyWarning", "referenceWarning"]
            .iter()
            .find_map(|k| reply[*k].as_str().map(str::to_owned));
        let mut slot = self.external.lock();
        if let Ok(session) = peer(&mut slot, id) {
            let revision = reply["revision"].as_str().map(str::to_owned);
            match commit {
                Commit::Reviewed { proposal, .. } => {
                    session.suggestions.last = Some(Receipt {
                        id: proposal.review.id,
                        state: "applied",
                        revision,
                        saved: Some(saved),
                    })
                }
                // A second tool in the same turn needn't wait for a React render.
                Commit::Direct { target, .. } if session.view.revision == ctx.view.revision => {
                    if let Some(revision) = revision {
                        session.view.revision = revision;
                        // IDs on a changed sheet can be reused. Leave its
                        // selection to the window, which can compare objects.
                        let page = session.view.circuit.as_str();
                        let remains = reply["change"]["order"].as_array().is_some_and(|order| {
                            order.iter().any(|name| name.as_str() == Some(page))
                        });
                        let changed = reply["change"]["circuits"]
                            .as_array()
                            .is_none_or(|sheets| sheets.iter().any(|sheet| sheet["name"] == page));
                        if !matches!(target, Direct::Program) || !remains || changed {
                            session.view.selection.clear();
                        }
                    }
                }
                _ => {}
            }
            session.refresh();
        }
        Ok(Applied {
            entry,
            saved,
            dirty,
            warning,
        })
    }

    /// history_gate and the simulation start guard are already held.
    /// Check again after preparing the change, including a concurrent
    /// disconnect or decline. The last lock never spans a file operation.
    async fn commit_edit(
        &self,
        id: Uuid,
        ctx: &Context,
        commit: &Commit<'_>,
    ) -> crate::Result<Reply> {
        let folder = self.folder.lock().await;
        let mut workspace = self.workspace.lock().await;
        let doc = workspace.get(&ctx.doc.id)?;
        let (edit, saved) = match commit {
            Commit::Reviewed { proposal, .. } => (&proposal.edit, proposal.saved.as_deref()),
            Commit::Direct { edit, .. } => (*edit, ctx.doc.saved_revision()),
        };
        if doc.instance() != ctx.doc.instance()
            || doc.path != ctx.doc.path
            || doc.saved_revision() != saved
            || !edit.matches(doc)
            || doc.revision() != ctx.view.revision
            || folder.as_ref().map(|f| &f.id) != ctx.view.folder_id.as_ref()
            || workspace.active.as_ref() != Some(&doc.id)
        {
            return Err(EXPIRED.into());
        }
        let mut next = doc.clone();
        let outcome = next.apply_prepared(edit)?;
        let mut change = next.view_change(&ctx.view.revision, &outcome.changed_circuits)?;
        if let Commit::Reviewed { proposal: p, .. } = commit {
            change.width_errors = Some(std::collections::BTreeMap::from([(
                p.review.circuit.clone(),
                p.review.pictures.width_after.clone(),
            )]));
        }
        let reply = Reply::Value(json!(edit_result(&outcome, change, false)));
        if !self.external.sources_match(id, ctx).await? {
            self.external_disconnect(id, CHANGED);
            return Err(CHANGED.into());
        }
        let mut slot = self.external.lock();
        let session = peer(&mut slot, id)?;
        let program = matches!(
            commit,
            Commit::Direct {
                target: Direct::Program,
                ..
            }
        );
        if !session.connected()
            || !Arc::ptr_eq(&session.lab, &ctx.lab)
            || (program && (session.view.editing || session.view.revision != ctx.view.revision))
            || (!program
                && (session.snapshot != ctx.snapshot || session.view.circuit != ctx.view.circuit))
            || (matches!(commit, Commit::Reviewed { .. })
                && session.view.sequence != ctx.view.sequence)
        {
            return Err(STALE.into());
        }
        let target = workspace.get_mut(&ctx.doc.id)?;
        match commit {
            Commit::Reviewed { proposal, run } => {
                session.suggestions.get(proposal.review.id)?;
                let running = self.simulation.run().filter(|r| r.document_id == target.id);
                if running
                    .as_ref()
                    .is_some_and(|r| r.revision != ctx.view.revision)
                    || running.as_ref().map(|r| r.run_id.as_str()) != *run
                {
                    return Err(RUNNING.into());
                }
                session.suggestions.pending.take();
            }
            Commit::Direct { target, .. } => {
                if session.origin != super::Origin::Editor || target.stopped() {
                    return Err("已停止，未修改电路。".into());
                }
            }
        }
        *target = next;
        Ok(reply)
    }
}
