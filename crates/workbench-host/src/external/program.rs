//! Live programs fork the workbench's exact document for private experiments.
//! Only publishing crosses back into its normal history and simulation.
use super::{Access, Call, Context, Host, Signals, View};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex, Weak};
use uuid::Uuid;
use vibe_circuit_document::Edit;
use vibe_circuit_services::{Error, Result, Workspace, invalid, picture};

#[derive(Default)]
pub(crate) struct Programs {
    // One shared registry per workspace. A program publishes using its own
    // Access, but must also invalidate any invitation or embedded session.
    pub(crate) primary: Arc<Access>,
    state: Mutex<State>,
    editing: tokio::sync::watch::Sender<bool>,
}

#[derive(Default)]
pub(super) struct State {
    pub(super) references: super::reference::References,
    pub(super) view: Option<View>,
    editors: Vec<Weak<Access>>,
}

fn changed(reason: impl ToString) -> Error {
    Error {
        code: "STALE_WORKSPACE".into(),
        message: reason.to_string(),
    }
}
const RELOAD: &str = "工作区已变化，请重新连接并保留最新改动。";

impl Programs {
    pub(super) fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub(crate) fn each(&self, mut action: impl FnMut(&Access)) {
        action(&self.primary);
        self.lock().editors.retain(|weak| match weak.upgrade() {
            None => false,
            Some(editor) => {
                action(&editor);
                true
            }
        });
    }
    pub(crate) fn clear(&self) {
        let mut state = self.lock();
        state.view = None;
        for editor in state.editors.drain(..).filter_map(|v| v.upgrade()) {
            editor.close();
        }
        self.editing.send_replace(false);
    }
}

impl Host {
    /// Only called from the owning window. A missing view revokes existing
    /// handles, even when the next document has byte-identical contents.
    pub fn program_view(&self, view: Option<View>) {
        let Some(view) = view else {
            return self.programs.clear();
        };
        let mut state = self.programs.lock();
        if state
            .view
            .as_ref()
            .is_some_and(|v| v.sequence >= view.sequence)
        {
            return;
        }
        state.editors.retain(|entry| {
            let Some(access) = entry.upgrade() else {
                return false;
            };
            let mut slot = access.lock();
            let Some(session) = slot.as_mut() else {
                return false;
            };
            if session.view.id != view.id
                || session.view.path != view.path
                || session.view.folder_id != view.folder_id
            {
                slot.take().unwrap().close(super::CHANGED);
                return false;
            }
            session.update_view(view.clone());
            true
        });
        self.programs.editing.send_replace(view.editing);
        state.view = Some(view);
    }

    /// Wait outside the history and workspace locks. The desktop rechecks
    /// the grant after this returns, and the transaction checks the view
    /// once more in case another gesture has already started.
    pub async fn program_idle(&self) {
        let mut input = self.programs.editing.subscribe();
        let _ = input.wait_for(|editing| !*editing).await;
    }

    /// Used for discovery. Do not load libraries, create a runtime or expose
    /// a document by name alone.
    pub async fn program_target(&self) -> Option<Value> {
        let workspace = self.workspace.lock().await;
        let state = self.programs.lock();
        let v = state.view.as_ref()?;
        let doc = workspace.get(&v.id).ok()?;
        (workspace.active.as_ref() == Some(&v.id)
            && v.path == doc.path
            && v.revision == doc.revision())
        .then(|| {
            json!({"document":doc.instance(), "path":doc.path, "name":doc.name(),
                "revision":v.revision, "dirty":doc.dirty(), "circuit":v.circuit,
                "selection":v.selection, "instance":v.instance})
        })
    }

    pub async fn attach_program(&self, target: &Value, reader: Uuid) -> Result<Program> {
        let view = self
            .programs
            .lock()
            .view
            .clone()
            .ok_or_else(|| changed(RELOAD))?;
        // Only the grant is per client. The document, history, simulation,
        // event stream and ordering of writes all remain owned by this host.
        let host = Host {
            external: Arc::default(),
            ..self.clone()
        };
        let ticket = host.editor_open(view.clone()).await.map_err(changed)?;
        let id = ticket.id;
        let context = host.editor_context(id).await.map_err(changed)?;
        let observed = self.program_target().await.ok_or_else(|| changed(RELOAD))?;
        if observed != *target
            || target["document"] != context.document_id
            || target["revision"] != context.doc.revision()
        {
            return Err(changed(RELOAD));
        }
        let service = branch(&host, &context).await?;
        let mut state = self.programs.lock();
        if state
            .view
            .as_ref()
            .is_none_or(|v| v.sequence != view.sequence || v.id != view.id)
        {
            return Err(changed(RELOAD));
        }
        state.editors.retain(|v| v.strong_count() > 0);
        state.editors.push(Arc::downgrade(&host.external));
        Ok(Program {
            reader,
            host,
            id,
            service,
            context,
        })
    }
}

async fn branch(host: &Host, context: &Context) -> Result<Workspace> {
    let launcher = host.native.lock().await.launcher().clone();
    let service = Workspace::from_document_with_launcher(context.doc.fork(), launcher)?;
    if service.libraries()? != &context.dependencies.libraries {
        return Err(changed(RELOAD));
    }
    Ok(service)
}

pub struct Program {
    reader: Uuid,
    host: Host,
    id: Uuid,
    service: Workspace,
    context: Context,
}

impl Program {
    pub fn view(&self) -> Result<Value> {
        let mut view = self.service.view()?;
        let ctx = &self.context;
        view["document"] = json!(ctx.document_id);
        view["desktop"] = json!({"circuit":ctx.view.circuit, "selection":ctx.view.selection,
            "instance":ctx.view.instance,"autoSave":ctx.auto_save});
        Ok(view)
    }

    async fn current(&self) -> Result<Context> {
        let ctx = self.host.editor_context(self.id).await.map_err(changed)?;
        if ctx.snapshot != self.context.snapshot || ctx.document_id != self.context.document_id {
            return Err(changed(RELOAD));
        }
        Ok(ctx)
    }

    // A reader may have navigated to another instance while an explanation
    // was being prepared. Never use that view to infer the intended root.
    async fn check_drawing(&self, request: &Value) -> Result<()> {
        let ctx = self.host.editor_context(self.id).await.map_err(changed)?;
        if !request["draft"].is_null()
            || request["revision"] != self.context.view.revision
            || ctx.document_id != self.context.document_id
            || ctx.view.revision != self.context.view.revision
            || ctx.dependencies != self.context.dependencies
        {
            return Err(changed(RELOAD));
        }
        Ok(())
    }

    pub async fn destination(&self, request: &Value) -> Result<super::Destination> {
        self.check_drawing(request).await?;
        let sheet = request["circuit"]
            .as_str()
            .ok_or_else(|| invalid("请指定电路"))?;
        let doc = &self.context.doc;
        let revision = doc.snapshot();
        let mut native = self.host.native.lock().await;
        if native.refresh_snapshot(&revision).map_err(invalid)?
            != self.context.dependencies.libraries
        {
            return Err(changed(RELOAD));
        }
        let geometry = picture::resolve(&mut native, &revision, sheet, &request["focus"])
            .await
            .map_err(invalid)?;
        drop(native);
        self.check_drawing(request).await?;
        Ok(super::Destination {
            id: self.context.view.id.clone(),
            opening: doc.instance(),
            revision: doc.revision(),
            libraries: self.context.dependencies.libraries.clone(),
            geometry,
        })
    }

    pub async fn request(&mut self, request: &Value) -> Result<Value> {
        if self.host.external.lock().is_none() {
            return Err(changed(RELOAD));
        }
        match request["op"].as_str().unwrap_or_default() {
            "outline" => {
                let summary = vibe_circuit_services::outline::from_document(
                    self.service.document()?,
                    request["circuit"].as_str(),
                )?;
                Ok(if request["json"] == true {
                    json!(summary)
                } else {
                    json!(summary.to_string())
                })
            }
            "source" if request["draft"].is_null() => {
                let doc = self.service.document()?;
                let xml =
                    std::str::from_utf8(doc.bytes()).map_err(|_| invalid("原文件不是 UTF-8"))?;
                Ok(json!(xml))
            }
            "picture" if request["draft"].is_null() && request.get("focus").is_some() => {
                self.check_drawing(request).await?;
                let image = self.service.request(request).await?;
                self.check_drawing(request).await?;
                Ok(image)
            }
            "picture" if request["draft"].is_null() => {
                self.current().await?;
                let trial = picture::trial(request)?;
                let (mut info, png) = self
                    .host
                    .draw_editor_picture(self.id, request["circuit"].as_str(), trial.as_ref())
                    .await
                    .map_err(invalid)?;
                self.current().await?;
                info["png"] = json!(STANDARD.encode(png));
                info["revision"] = json!(self.context.doc.revision());
                Ok(info)
            }
            "signals" => {
                let ctx = self.current().await?;
                let read = Signals {
                    snapshot: ctx.token(&ctx.view.circuit),
                    ids: serde_json::from_value(request["ids"].clone())
                        .map_err(|_| invalid("元件 ID 无效"))?,
                    offset: serde_json::from_value(request["offset"].clone())
                        .map_err(|_| invalid("偏移无效"))?,
                    limit: Some(100),
                };
                let call = if request["complete"] == true {
                    Call::Sample(read)
                } else {
                    Call::Signals(read)
                };
                self.host
                    .external_call(self.id, call)
                    .await
                    .map_err(changed)
            }
            "apply" | "replace" => self.publish(request).await,
            "undo" | "redo" | "save" | "export" => Err(invalid("请在桌面工作台保存、导出或撤销。")),
            _ => self.service.request(request).await,
        }
    }

    async fn publish(&mut self, request: &Value) -> Result<Value> {
        // Both a draft and a complete replacement already name a document
        // revision. Keep the original target even if the user has navigated
        // elsewhere. checked_scope still requires the same opening, source
        // occurrence (including undo), save policy, project and dependencies.
        let ctx = &self.context;
        self.host
            .checked_scope(self.id, ctx, false, |session| {
                if !session.connected() || session.view.revision != ctx.view.revision {
                    return Err(super::STALE);
                }
                Ok(())
            })
            .await
            .map_err(|reason| {
                changed(if reason == super::STALE {
                    RELOAD
                } else {
                    reason
                })
            })?;
        let title = request["title"].as_str().unwrap_or("修改电路");
        if title.trim().is_empty() || title.len() > 512 || title.chars().any(char::is_control) {
            return Err(invalid("请提供简短的修改名称。"));
        }
        let (next, edit) = if request["op"] == "apply" {
            self.service.prepared(request)?
        } else {
            let xml = request["xml"]
                .as_str()
                .ok_or_else(|| invalid("缺少电路内容"))?;
            ctx.doc.prepare_edit(
                request["revision"].as_str().unwrap_or(""),
                &ctx.view.circuit,
                Edit::Replace {
                    xml: xml.to_owned(),
                    title: None,
                },
                title,
            )?
        };
        super::proposals::check_libraries(&ctx.doc, &next).map_err(invalid)?;
        if ctx.doc.bytes() == next.bytes() {
            if request["op"] == "apply" {
                self.service.request(request).await?;
            }
            let mut v = self.view()?;
            v["receipt"] = json!({"state":"unchanged","dirty":ctx.doc.dirty(),"saved":false});
            return Ok(v);
        }
        if request["op"] == "replace" {
            self.host
                .check_mouse_changes(
                    &ctx.doc.snapshot(),
                    &next.snapshot(),
                    &next.changed_circuits_since(&ctx.doc),
                )
                .await
                .map_err(|e| invalid(e.message))?;
        }
        let mut receipt = self
            .host
            .editor_publish(
                self.id,
                ctx,
                &edit,
                super::proposals::Direct::Program,
                json!({}),
                Some((self.reader, title)),
            )
            .await
            .map_err(changed)?;
        // Never report a successful transaction as failed if the user edits
        // again immediately, switches tabs, or a subsequent read fails.
        receipt["revision"] = json!(next.revision());
        let refresh: Result<Value> = async {
            let updated = self.host.editor_context(self.id).await.map_err(changed)?;
            if updated.doc.revision() != next.revision() {
                return Err(changed(RELOAD));
            }
            let active = branch(&self.host, &updated).await?;
            self.service.shutdown().await;
            self.service = active;
            self.context = updated;
            self.view()
        }
        .await;
        let mut result = refresh.unwrap_or_else(|_| json!({"detached":true}));
        result["receipt"] = receipt;
        Ok(result)
    }

    pub async fn shutdown(&mut self) {
        self.host.external_disconnect(self.id, super::CLOSED);
        self.service.shutdown().await;
    }
}
