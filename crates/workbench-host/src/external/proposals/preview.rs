//! One unsubmitted edit lives entirely in the originating grant. Its document
//! is read-only. Submitting moves the prepared patch to the existing review.
use super::{
    BUSY, CHANGED, Context, FORBIDDEN, Host, Progress, Proposal, Propose, Result, STALE,
    Suggestions,
};
use crate::external::Session;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;
use vibe_circuit_document::Document;

pub(super) struct Candidate {
    token: String,
    pub(super) proposal: Arc<Proposal>,
    context: Arc<Context>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FinishPreview {
    /// ID of the private edit returned by propose_edits with previewOnly.
    candidate: String,
    action: Finish,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Finish {
    Submit,
    Discard,
}

impl Suggestions {
    fn available(&self) -> Result<()> {
        if !self.allowed {
            return Err(FORBIDDEN);
        }
        if self.pending.is_some() {
            return Err(BUSY);
        }
        if self.private.is_some() {
            return Err("请先提交或丢弃现有候选。");
        }
        Ok(())
    }

    fn private_edit(&self, key: &str) -> Result<&Candidate> {
        self.private
            .as_ref()
            .filter(|p| self.allowed && p.token == key)
            .ok_or(STALE)
    }

    pub(in crate::external) fn candidate(&self, key: &str) -> Result<Arc<Context>> {
        Ok(self.private_edit(key)?.context.clone())
    }
}

impl Session {
    fn store_candidate(&mut self, ctx: &Context, proposal: Arc<Proposal>, doc: Document) -> Value {
        let token = Uuid::new_v4().to_string();
        let lab = ctx.lab.fork();
        // Once approved the bytes can match this candidate exactly. Evidence
        // must still identify its private origin without conveying a handle.
        let document_id = format!("candidate:{}", Uuid::new_v4());
        let revision = doc.revision();
        let result = json!({"id":token,"state":"private","scope":lab.scope,
            "document":document_id,"revision":revision,"circuit":proposal.review.circuit});
        let mut view = ctx.view.clone();
        view.revision = revision;
        view.selection.clear();
        let context = Context {
            direct: ctx.direct,
            document_id,
            doc,
            view,
            snapshot: Uuid::new_v4(),
            dependencies: ctx.dependencies.clone(),
            proposals: Progress {
                preview_only: false,
                enabled: false,
                pending: None,
                last: None,
            },
            auto_save: false,
            lab,
        };
        self.suggestions.private = Some(Candidate {
            token,
            proposal,
            context: Arc::new(context),
        });
        result
    }

    fn offer(&mut self, proposal: Arc<Proposal>) -> Result<Value> {
        let r = &proposal.review;
        // No client-supplied experiment result participates in this receipt.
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
        self.suggestions.private = None;
        self.suggestions.pending = Some(proposal);
        self.refresh();
        Ok(result)
    }
}

impl Host {
    pub(in crate::external) async fn external_propose(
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
        self.external_checked(id, ctx, |s| s.suggestions.available())
            .await?;
        let private = request.preview_only;
        let prepared = ctx.prepare(self, request).await;
        if matches!(&prepared, Err(reason) if *reason == CHANGED) {
            self.external_disconnect(id, CHANGED);
            return Err(CHANGED);
        }
        self.external_checked(id, ctx, |session| {
            let (proposal, doc) = prepared?;
            session.suggestions.available()?;
            if private {
                Ok(session.store_candidate(ctx, Arc::new(proposal), doc))
            } else {
                session.offer(Arc::new(proposal))
            }
        })
        .await
    }

    pub(in crate::external) async fn external_finish_preview(
        &self,
        id: Uuid,
        ctx: &Context,
        query: FinishPreview,
    ) -> Result<Value> {
        // A dropped candidate has no visible side effects, even if a
        // selection event happens to arrive during its final filesystem check.
        self.checked_scope(id, ctx, matches!(query.action, Finish::Submit), |session| {
            let proposal = session
                .suggestions
                .private_edit(&query.candidate)?
                .proposal
                .clone();
            match query.action {
                Finish::Discard => {
                    session.suggestions.private = None;
                    Ok(json!({"state":"discarded"}))
                }
                Finish::Submit => {
                    if !proposal.edit.matches(&ctx.doc)
                        || proposal.review.circuit != ctx.view.circuit
                        || proposal.review.auto_save != ctx.auto_save
                        || proposal.saved.as_deref() != ctx.doc.saved_revision()
                    {
                        return Err(STALE);
                    }
                    session.offer(proposal)
                }
            }
        })
        .await
    }
}
