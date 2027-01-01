//! Normal workbench edits for trusted local programs and the embedded client.
use super::{Commit, Context, Direct, Host, Propose, STALE};
use crate::external::Origin;
use serde_json::{Value, json};
use std::sync::atomic::AtomicBool;
use uuid::Uuid;
use vibe_circuit_document::{Edit, PreparedEdit};
use vibe_circuit_services::picture;

const RELOAD: &str = "电路已改变。请读取最新图面，在新副本上继续，保留用户的修改。";
impl Host {
    pub(in crate::external) async fn editor_context(&self, id: Uuid) -> Result<Context, String> {
        let ctx = self.external_context(id, true).await?;
        self.checked_scope(id, &ctx, false, |s| {
            if ctx.snapshot != s.snapshot {
                return Err(STALE);
            }
            if s.origin != Origin::Editor {
                return Err("当前连接无权直接编辑。");
            }
            Ok(())
        })
        .await?;
        Ok(ctx)
    }

    /// Includes unsaved changes. The opaque key expires even on undo back to
    /// byte-identical content. Nothing here reads a client-supplied file path.
    pub async fn editor_source(&self, id: Uuid) -> Result<(String, Vec<u8>), String> {
        let ctx = self.editor_context(id).await?;
        Ok((ctx.token(&ctx.view.circuit), ctx.doc.bytes().to_vec()))
    }

    /// Render the actual current sheet using the workbench's own component
    /// library. Return the PNG separately from the model's textual context.
    pub async fn editor_picture(
        &self,
        id: Uuid,
        circuit: Option<&str>,
    ) -> Result<(Value, Vec<u8>), String> {
        self.draw_editor_picture(id, circuit, None).await
    }

    pub(in crate::external) async fn draw_editor_picture(
        &self,
        id: Uuid,
        circuit: Option<&str>,
        trial: Option<&picture::Trial>,
    ) -> Result<(Value, Vec<u8>), String> {
        let ctx = self.editor_context(id).await?;
        let sheet = circuit.unwrap_or(&ctx.view.circuit);
        let revision = ctx.doc.snapshot();
        let mut native = self.native.lock().await;
        if native.refresh_snapshot(&revision)? != ctx.dependencies.libraries {
            return Err(RELOAD.into());
        }
        let picture = picture::render(&mut native, &revision, sheet, trial).await?;
        drop(native);
        // Selecting an object or clearing a selection after an edit does
        // not change a static picture. Validate the actual sheet and source.
        self.checked_scope(id, &ctx, false, |s| {
            if ctx.snapshot != s.snapshot {
                return Err(STALE);
            }
            Ok(())
        })
        .await?;
        Ok(picture)
    }

    pub async fn editor_replace(
        &self,
        id: Uuid,
        snapshot: &str,
        xml: String,
        stopped: &AtomicBool,
    ) -> Result<Value, String> {
        let ctx = self.editor_context(id).await?;
        if snapshot != ctx.token(&ctx.view.circuit) {
            return Err(RELOAD.into());
        }
        let (next, edit) = ctx
            .doc
            .prepare_edit(
                &ctx.view.revision,
                &ctx.view.circuit,
                Edit::Replace { xml, title: None },
                "修改电路",
            )
            .map_err(|e| e.to_string())?;
        if next.bytes() == ctx.doc.bytes() {
            return Ok(json!({"state":"unchanged"}));
        }
        check_libraries(&ctx.doc, &next)?;
        self.check_mouse_changes(
            &ctx.doc.snapshot(),
            &next.snapshot(),
            &next.changed_circuits_since(&ctx.doc),
        )
        .await
        .map_err(|e| e.message)?;
        self.editor_publish(id, &ctx, &edit, Direct::Page(stopped), json!({}), None)
            .await
    }

    pub async fn editor_edit(
        &self,
        id: Uuid,
        request: Propose,
        stopped: &AtomicBool,
    ) -> Result<Value, String> {
        let ctx = self.editor_context(id).await?;
        let (patch, _) = ctx.prepare(self, request).await?;
        let r = &patch.review;
        let mut result = json!({"circuit":r.circuit,"checks":r.checks,"timing":r.timing,
            "widthConflictsBefore":r.pictures.width_before,
            "widthConflictsAfter":r.pictures.width_after.len()});
        // A failed trial goes back to the caller for another attempt. A test
        // suite is not a prerequisite for a normal edit.
        if r.checks.as_ref().is_some_and(|v| v["after"]["failed"] != 0)
            || r.timing.as_ref().is_some_and(|v| {
                v["after"]["completed"] != true
                    || v["after"]["checks"]
                        .as_array()
                        .is_none_or(|rows| rows.iter().any(|row| row["status"] != "passed"))
            })
        {
            result["state"] = json!("failedChecks");
            return Ok(result);
        }
        self.editor_publish(id, &ctx, &patch.edit, Direct::Page(stopped), result, None)
            .await
    }

    pub(in crate::external) async fn editor_publish(
        &self,
        id: Uuid,
        ctx: &Context,
        edit: &PreparedEdit,
        target: Direct<'_>,
        mut result: Value,
        program: Option<(Uuid, &str)>,
    ) -> Result<Value, String> {
        if target.stopped() {
            return Err("已停止。".into());
        }
        let receipt = self
            .publish(
                id,
                ctx,
                Commit::Direct {
                    edit,
                    target,
                    title: program.map_or("修改电路", |(_, title)| title),
                },
            )
            .await
            .map_err(|e| {
                if e.message == STALE || e.message == super::EXPIRED {
                    RELOAD.to_owned()
                } else {
                    e.message
                }
            })?;
        if let (Some((reader, _)), Some(entry)) = (program, receipt.entry) {
            let key = self.quote_change(&ctx.doc, &entry, &entry.title, vec![reader]);
            result["change"] = json!(format!("VL#{key}"));
        }
        result["state"] = json!("applied");
        result["saved"] = json!(receipt.saved);
        result["dirty"] = json!(receipt.dirty);
        if let Some(warning) = receipt.warning {
            result["warning"] = json!(warning);
        }
        Ok(result)
    }
}

pub(in crate::external) fn check_libraries(
    current: &vibe_circuit_document::Document,
    next: &vibe_circuit_document::Document,
) -> Result<(), String> {
    // Adding an executable dependency is a separate workspace operation.
    let external = |d: &vibe_circuit_document::Document| {
        d.library_descriptors()
            .into_iter()
            .filter(|desc| !desc.starts_with('#'))
            .collect::<Vec<_>>()
    };
    if external(next) != external(current) {
        return Err("请保留项目原有外部库引用。".into());
    }
    Ok(())
}
