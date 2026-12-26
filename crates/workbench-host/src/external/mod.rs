//! A desktop-only capability for one open circuit file. This is deliberately
//! outside Request: neither the development server nor the built-in assistant
//! can grant access, and a peer cannot issue arbitrary host operations.
mod destination;
pub use destination::Destination;
mod program;
mod reference;
pub use program::Program;
pub(crate) use program::Programs;
pub use vibe_circuit_services::Error as ProgramError;
mod connections;
mod experiment;
mod location;
mod ports;
pub use experiment::Experiment;
pub use location::{Location, PointTo};
pub use ports::Ports;
pub use vibe_circuit_document::MAX_CIRCUIT_BYTES;
mod proposals;
mod read;
pub use proposals::{Applied, FinishPreview, Propose, Review};
use proposals::{Progress, Suggestions};
mod timing;
mod vectors;
use crate::{Host, documents::interfaces::source_ready};
pub use connections::Connections;
pub use read::{Inspect, Signals};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
};
pub use timing::Timing;
use tokio::{
    sync::{Semaphore, watch},
    time::{Duration, Instant},
};
use uuid::Uuid;
pub use vectors::{Vector, Vectors};
use vibe_circuit_document::{Document, FileStamp, Folder, RevisionIdentity, Workspace};
use vibe_logisim_runtime::LibrarySnapshot;

type Result<T> = std::result::Result<T, &'static str>;
pub const INVITATION_EXPIRED: &str = "连接请求已过期，请重新连接。";
const CLOSED: &str = "连接已关闭，请从工作台重新连接。";
const CHANGED: &str = "文件、工程或依赖已改变，连接已关闭。";
const STALE: &str = "电路或视图已改变，请重新调用 inspect_circuit。";
const PENDING: &str = "请先在工作台的外部连接中确认本次请求。";

/// The only messages a connected peer may send.
#[derive(Deserialize, Serialize)]
#[serde(tag = "tool", content = "args", deny_unknown_fields)]
pub enum Call {
    Inspect(Inspect),
    Signals(Signals),
    #[serde(skip)]
    Sample(Signals),
    Connections(Connections),
    Vectors(Vectors),
    Timing(Timing),
    Experiment(Experiment),
    Ports(Ports),
    PointTo(PointTo),
    Propose(Propose),
    FinishPreview(FinishPreview),
}

// Only omission selects the original. A missing/invalid preview handle
// supplied as null must not turn a failed private read into a live one.
fn candidate_id<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(de).map(Some)
}

/// Supplied by the window only. Never serialized to a peer.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct View {
    id: String,
    path: Option<PathBuf>,
    folder_id: Option<String>,
    revision: String,
    circuit: String,
    instance: Vec<String>,
    selection: Vec<String>,
    sequence: u64,
    /// A gesture or field edit is still owned by the window. This is not
    /// part of the public target and does not affect private reads.
    #[serde(default)]
    editing: bool,
}

#[derive(Clone, Serialize)]
#[serde(tag = "phase", rename_all = "camelCase")]
pub enum Status {
    Waiting,
    Pairing,
    Pending {
        client: String,
    },
    Connected {
        client: String,
        proposals: bool,
        preview: Option<Uuid>,
        location: Option<Location>,
    },
    Closed {
        reason: &'static str,
    },
}

pub struct Ticket {
    pub id: Uuid,
    pub updates: watch::Receiver<Status>,
    pub deadline: Instant,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Origin {
    ReplacePeer,
    Peer,
    Editor,
}

struct Session {
    origin: Origin,
    id: Uuid,
    document: Uuid,
    last_write: Option<FileStamp>,
    dependencies: Dependencies,
    view: View,
    snapshot: Uuid,
    source: RevisionIdentity,
    status: watch::Sender<Status>,
    deadline: Instant,
    suggestions: Suggestions,
    location: Option<Location>,
    lab: Arc<experiment::Lab>,
}

impl Session {
    fn current<'a>(&self, workspace: &'a Workspace) -> Option<&'a Document> {
        let doc = workspace.get(&self.view.id).ok()?;
        (workspace.active.as_ref() == Some(&doc.id)
            && doc.instance() == self.document
            && doc.path == self.view.path)
            .then_some(doc)
    }

    fn refresh(&self) {
        let client = match &*self.status.borrow() {
            Status::Connected { client, .. } => client.clone(),
            _ => return,
        };
        self.status.send_replace(Status::Connected {
            client,
            proposals: self.suggestions.allowed,
            preview: self.suggestions.id(),
            location: self.location.clone(),
        });
    }

    fn invalidate(&mut self) {
        self.snapshot = Uuid::new_v4();
        self.lab = Arc::default();
        if self.suggestions.expire() | self.location.take().is_some() {
            self.refresh();
        }
    }

    fn update_view(&mut self, view: View) {
        if view.circuit != self.view.circuit || view.instance != self.view.instance {
            // Navigating changes the selection and the meaning of a page-relative edit.
            // It does not edit the design or interrupt an independent experiment.
            self.snapshot = Uuid::new_v4();
            if self.suggestions.expire() {
                self.refresh();
            }
        }
        self.view = view;
    }

    fn connected(&self) -> bool {
        matches!(*self.status.borrow(), Status::Connected { .. })
    }

    fn close(self, reason: &'static str) {
        self.status.send_replace(Status::Closed { reason });
    }
}

/// Acquired last, after folder and workspace. No I/O or await under this lock.
pub(crate) struct Access {
    session: Mutex<Option<Session>>,
    opening: Arc<tokio::sync::Mutex<()>>,
    checks: Arc<Semaphore>,
}

const CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const CHECK_SLOW: &str = "核对超时。请检查源文件和组件库是否可访问，再重试。";
const CHECK_BUSY: &str = "上一次文件核对尚未结束，请稍后重试。";

impl Default for Access {
    fn default() -> Self {
        Self {
            session: Mutex::default(),
            opening: Arc::default(),
            // The serialized tool stream and the user reviewing a
            // suggestion can both need a check at the same time.
            checks: Arc::new(Semaphore::new(2)),
        }
    }
}

impl Access {
    /// A filesystem read cannot always be interrupted. Retain its slot
    /// inside the worker even after the requesting connection is gone.
    async fn check(
        &self,
        id: Uuid,
        limit: Duration,
        scan: impl FnOnce() -> bool + Send + 'static,
    ) -> Result<bool> {
        let mut status = peer(&mut self.lock(), id)?.status.subscribe();
        let permit = self
            .checks
            .clone()
            .try_acquire_owned()
            .map_err(|_| CHECK_BUSY)?;
        let worker = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            scan()
        });
        tokio::select! {
            biased;
            _ = status.wait_for(|s| matches!(s, Status::Closed { .. })) => Err(CLOSED),
            result = tokio::time::timeout(limit, worker) => {
                result.map_err(|_| CHECK_SLOW)?.map_err(|_| CHANGED)
            }
        }
    }

    async fn sources_match(&self, id: Uuid, context: &Context) -> Result<bool> {
        let doc = context.doc.clone();
        let expected = context.dependencies.clone();
        self.check(id, CHECK_TIMEOUT, move || {
            dependencies(&doc, expected.project.as_ref()).as_ref() == Ok(&expected)
        })
        .await
    }

    fn lock(&self) -> MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub(crate) fn close(&self) {
        if let Some(peer) = self.lock().take() {
            peer.close(CHANGED);
        }
    }
    pub(crate) fn close_document(&self, id: &str) {
        let mut slot = self.lock();
        if slot.as_ref().is_some_and(|peer| peer.view.id == id) {
            slot.take().unwrap().close(CHANGED);
        }
    }

    pub(crate) fn invalidate_previews(&self) {
        if let Some(session) = self.lock().as_mut() {
            session.invalidate();
        }
    }

    pub(crate) fn reconcile(&self, workspace: &Workspace) {
        let mut slot = self.lock();
        let Some(peer) = slot.as_mut() else { return };
        let Some(doc) = peer.current(workspace) else {
            slot.take().unwrap().close(CHANGED);
            return;
        };
        let saved = peer.last_write.as_ref() != doc.last_write();
        if saved {
            // Preserve a grant only across a continuous chain of our
            // own saves. A foreign replacement may have identical bytes.
            if doc.replaced_file() != peer.dependencies.file.as_ref() || doc.last_write().is_none()
            {
                slot.take().unwrap().close(CHANGED);
                return;
            }
            peer.last_write = doc.last_write().cloned();
            peer.dependencies.file = peer.last_write.clone();
        }
        if saved || !peer.source.matches(doc) || peer.suggestions.save_changed(doc) {
            peer.source = doc.revision_identity();
            peer.invalidate();
        }
    }
}

fn peer(slot: &mut Option<Session>, id: Uuid) -> Result<&mut Session> {
    slot.as_mut().filter(|s| s.id == id).ok_or(CLOSED)
}

#[derive(Clone, PartialEq, Eq)]
struct Dependencies {
    project: Option<Folder>,
    file: Option<FileStamp>,
    libraries: LibrarySnapshot,
}

const OPEN_CHANGED: &str = "文件或工程已改变，请重新生成连接命令。";
const SOURCE_UNAVAILABLE: &str = "无法核对源文件，请检查磁盘版本或另存为后重试。";
const LIBRARY_UNAVAILABLE: &str = "无法核对组件库，请检查工程引用的库文件后重试。";

fn dependencies(doc: &Document, project: Option<&Folder>) -> Result<Dependencies> {
    if let Some(folder) = project {
        folder.verified_identity().map_err(|_| OPEN_CHANGED)?;
    }
    let file = doc
        .path
        .as_deref()
        .map(FileStamp::entry)
        .transpose()
        .map_err(|_| SOURCE_UNAVAILABLE)?;
    source_ready(doc).map_err(|_| SOURCE_UNAVAILABLE)?;
    let libraries = LibrarySnapshot::read(&doc.snapshot()).map_err(|_| LIBRARY_UNAVAILABLE)?;
    if !libraries.complete() {
        return Err(LIBRARY_UNAVAILABLE);
    }
    Ok(Dependencies {
        project: project.cloned(),
        file,
        libraries,
    })
}

/// Owned data for one tool call. Reads never run the host's file follower,
/// switch the active tab, navigate an instance or start a simulation.
struct Context {
    direct: bool,
    document_id: String,
    doc: Document,
    view: View,
    snapshot: Uuid,
    dependencies: Dependencies,
    proposals: Progress,
    auto_save: bool,
    lab: Arc<experiment::Lab>,
}

impl Context {
    fn definition<'a>(
        &'a self,
        circuit: Option<&'a str>,
        snapshot: &str,
    ) -> Result<(&'a str, vibe_circuit_document::Circuit)> {
        let name = circuit.unwrap_or(&self.view.circuit);
        if snapshot != self.token(name) {
            return Err(STALE);
        }
        let page = self
            .doc
            .circuit_view(name)
            .map_err(|_| STALE)?
            .ok_or(STALE)?;
        Ok((name, page))
    }

    /// Object IDs are local to one definition. The same w0 can exist on
    /// every page. Even reads of a non-visible page need their own scope.
    fn token(&self, circuit: &str) -> String {
        vibe_circuit_document::digest(format!("{}:{}", self.snapshot, circuit).as_bytes())
    }
}

impl Host {
    pub async fn external_open(&self, view: View) -> Result<Ticket> {
        tokio::time::timeout(
            CHECK_TIMEOUT,
            self.open_with(view, Origin::ReplacePeer, dependencies),
        )
        .await
        .map_err(|_| CHECK_SLOW)?
    }

    /// The desktop must not implicitly revoke another client's pending review.
    pub async fn external_open_idle(&self, view: View) -> Result<Ticket> {
        tokio::time::timeout(
            CHECK_TIMEOUT,
            self.open_with(view, Origin::Peer, dependencies),
        )
        .await
        .map_err(|_| CHECK_SLOW)?
    }
    /// Open only after the owning desktop has granted editing. Unlike a
    /// single-use invitation this handle has no pending peer handshake.
    pub async fn editor_open(&self, view: View) -> Result<Ticket> {
        tokio::time::timeout(
            CHECK_TIMEOUT,
            self.open_with(view, Origin::Editor, dependencies),
        )
        .await
        .map_err(|_| CHECK_SLOW)?
    }

    async fn open_with(
        &self,
        view: View,
        origin: Origin,
        scan: impl FnOnce(&Document, Option<&Folder>) -> Result<Dependencies> + Send + 'static,
    ) -> Result<Ticket> {
        // A stalled filesystem must neither block editing nor accumulate
        // blocking workers on repeated attempts after a timeout.
        let opening = self
            .external
            .opening
            .clone()
            .try_lock_owned()
            .map_err(|_| CHECK_BUSY)?;
        let (doc, project) = {
            let _gate = self.history_gate.lock().await;
            let folder = self.folder.lock().await;
            let workspace = self.workspace.lock().await;
            let doc = workspace.get(&view.id).map_err(|_| OPEN_CHANGED)?;
            if workspace.active.as_ref() != Some(&view.id)
                || view.path != doc.path
                || folder.as_ref().map(|f| &f.id) != view.folder_id.as_ref()
                || view.revision != doc.revision()
            {
                return Err(OPEN_CHANGED);
            }
            let project = folder.as_ref().filter(|folder| {
                doc.path
                    .as_ref()
                    .is_some_and(|path| path.starts_with(&folder.path))
            });
            (doc.clone(), project.cloned())
        };
        let document = doc.instance();
        let last_write = doc.last_write().cloned();
        let source = doc.revision_identity();
        let (_opening, checked) =
            tokio::task::spawn_blocking(move || (opening, scan(&doc, project.as_ref())))
                .await
                .map_err(|_| SOURCE_UNAVAILABLE)?;
        let dependencies = checked?;
        let _gate = self.history_gate.lock().await;
        let folder = self.folder.lock().await;
        let workspace = self.workspace.lock().await;
        let current = workspace.get(&view.id).map_err(|_| OPEN_CHANGED)?;
        if workspace.active.as_ref() != Some(&view.id)
            || current.instance() != document
            || current.path != view.path
            || !source.matches(current)
            || current.last_write() != last_write.as_ref()
            || folder.as_ref().map(|f| &f.id) != view.folder_id.as_ref()
        {
            return Err(OPEN_CHANGED);
        }
        let id = Uuid::new_v4();
        let (status, updates) = watch::channel(if origin == Origin::Editor {
            Status::Connected {
                client: "SDK".into(),
                proposals: false,
                preview: None,
                location: None,
            }
        } else {
            Status::Waiting
        });
        let deadline = Instant::now() + Duration::from_secs(300);
        let session = Session {
            origin,
            deadline,
            id,
            location: None,
            document,
            last_write,
            dependencies,
            view,
            source,
            snapshot: Uuid::new_v4(),
            status,
            suggestions: Suggestions::default(),
            lab: Arc::default(),
        };
        let mut slot = self.external.lock();
        if origin != Origin::ReplacePeer && slot.is_some() {
            return Err("另一场对话正在使用这张图。请先断开外部连接或结束 Codex 对话。");
        }
        if let Some(previous) = slot.replace(session) {
            previous.close(CLOSED);
        }
        Ok(Ticket {
            id,
            updates,
            deadline,
        })
    }

    /// Accepting the single-use pipe consumes the command. Hide it even if
    /// this client is slow to send its name or never speaks MCP.
    pub fn external_pairing(&self, id: Uuid) -> Result<()> {
        self.advance_handshake(id, Status::Pairing)
    }

    /// A name from the client is just a display hint. Only a window action
    /// can promote this particular pending connection.
    pub fn external_request(&self, id: Uuid, client: &str) -> Result<()> {
        let name: String = client
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || " ._-".contains(*c))
            .take(48)
            .collect();
        let client = if name.trim().is_empty() {
            "MCP".to_owned()
        } else {
            name
        };
        self.advance_handshake(id, Status::Pending { client })
    }

    fn advance_handshake(&self, id: Uuid, next: Status) -> Result<()> {
        let mut slot = self.external.lock();
        let session = peer(&mut slot, id)?;
        if !matches!(
            (&*session.status.borrow(), &next),
            (Status::Waiting, Status::Pairing) | (Status::Pairing, Status::Pending { .. })
        ) {
            return Err(CLOSED);
        }
        if Instant::now() >= session.deadline {
            slot.take().unwrap().close(INVITATION_EXPIRED);
            return Err(INVITATION_EXPIRED);
        }
        session.status.send_replace(next);
        Ok(())
    }

    pub async fn external_approve(&self, id: Uuid, view: View) -> Result<()> {
        let context = self.external_context(id, false).await?;
        self.external_validate(id, &context).await?;
        let workspace = self.workspace.lock().await;
        let mut slot = self.external.lock();
        let session = peer(&mut slot, id)?;
        let doc = session.current(&workspace).ok_or(CHANGED)?;
        if view.id != doc.id
            || view.path != doc.path
            || view.revision != doc.revision()
            || view.folder_id != session.view.folder_id
            || session.snapshot != context.snapshot
        {
            return Err(STALE);
        }
        let Status::Pending { client } = session.status.borrow().clone() else {
            return Err(CLOSED);
        };
        if view.sequence >= session.view.sequence {
            session.update_view(view);
        }
        // Validation may wait for disk or for an edit. Enforce the same
        // deadline here even if the UI timer has not fired yet.
        if Instant::now() >= session.deadline {
            slot.take().unwrap().close(INVITATION_EXPIRED);
            return Err(INVITATION_EXPIRED);
        }
        session.status.send_replace(Status::Connected {
            client,
            proposals: false,
            preview: None,
            location: None,
        });
        Ok(())
    }

    pub fn external_view(&self, id: Uuid, view: View) -> Result<()> {
        let mut slot = self.external.lock();
        let session = peer(&mut slot, id)?;
        if view.sequence <= session.view.sequence {
            return Ok(());
        }
        if session.view.id != view.id
            || session.view.path != view.path
            || session.view.folder_id != view.folder_id
        {
            slot.take().unwrap().close(CHANGED);
            return Err(CHANGED);
        }
        session.update_view(view);
        Ok(())
    }

    pub fn external_disconnect(&self, id: Uuid, reason: &'static str) {
        let mut slot = self.external.lock();
        if slot.as_ref().is_some_and(|s| s.id == id) {
            slot.take().unwrap().close(reason);
        }
    }

    pub fn external_close_all(&self) {
        self.programs.clear();
        self.programs.primary.close();
    }

    async fn external_context(&self, id: Uuid, require_approval: bool) -> Result<Context> {
        let _gate = self.history_gate.lock().await;
        let workspace = self.workspace.lock().await;
        self.external.reconcile(&workspace);
        let mut slot = self.external.lock();
        let session = peer(&mut slot, id)?;
        if require_approval && !session.connected() {
            return Err(PENDING);
        }
        let doc = session.current(&workspace).ok_or(CHANGED)?.clone();
        if session.view.revision != doc.revision() {
            return Err(STALE);
        }
        Ok(Context {
            direct: session.origin == Origin::Editor,
            document_id: doc.instance().to_string(),
            auto_save: self
                .auto_save_mode()
                .applies(doc.path.as_deref(), session.dependencies.project.is_some()),
            doc,
            view: session.view.clone(),
            snapshot: session.snapshot,
            dependencies: session.dependencies.clone(),
            proposals: session.suggestions.progress(),
            lab: session.lab.clone(),
        })
    }

    async fn external_validate(&self, id: Uuid, context: &Context) -> Result<()> {
        self.external_checked(id, context, |_| Ok(())).await
    }

    async fn external_checked<T>(
        &self,
        id: Uuid,
        context: &Context,
        action: impl FnOnce(&mut Session) -> Result<T>,
    ) -> Result<T> {
        self.checked_scope(id, context, true, action).await
    }

    // A selection change can invalidate a review, but it cannot change the
    // inputs of an isolated run. Losing a successful start response here
    // would also strand its handle until the next edit.
    async fn checked_scope<T>(
        &self,
        id: Uuid,
        context: &Context,
        check_selection: bool,
        action: impl FnOnce(&mut Session) -> Result<T>,
    ) -> Result<T> {
        let matches = self.external.sources_match(id, context).await?;
        let _gate = self.history_gate.lock().await;
        let workspace = self.workspace.lock().await;
        self.external.reconcile(&workspace);
        let mut slot = self.external.lock();
        let session = peer(&mut slot, id)?;
        if !Arc::ptr_eq(&context.lab, &session.lab)
            || (check_selection
                && (context.snapshot != session.snapshot
                    || context.view.sequence != session.view.sequence))
            || context.doc.saved_revision()
                != session.current(&workspace).ok_or(CHANGED)?.saved_revision()
        {
            return Err(STALE);
        }
        if !matches {
            slot.take().unwrap().close(CHANGED);
            return Err(CHANGED);
        }
        action(session)
    }

    pub async fn external_call(&self, id: Uuid, call: Call) -> Result<Value> {
        let context = Arc::new(self.external_context(id, true).await?);
        let candidate = match &call {
            Call::Inspect(q) => q.candidate.clone(),
            Call::Ports(q) => q.candidate.clone(),
            Call::Experiment(q) => q.candidate.clone(),
            _ => None,
        };
        let check_selection = !matches!(
            &call,
            Call::Experiment(_) | Call::Ports(_) | Call::PointTo(_)
        );
        let target = if let Some(key) = &candidate {
            self.checked_scope(id, &context, false, |session| {
                session.suggestions.candidate(key)
            })
            .await?
        } else if matches!(
            &call,
            Call::Connections(_)
                | Call::Vectors(_)
                | Call::Timing(_)
                | Call::Experiment(_)
                | Call::Ports(_)
                | Call::PointTo(_)
        ) {
            self.checked_scope(id, &context, check_selection, |_| Ok(()))
                .await?;
            context.clone()
        } else {
            context.clone()
        };
        let mut location = None;
        let result = match call {
            Call::Inspect(query) => target.inspect(query),
            Call::Signals(query) => context.signals(&self.simulation, query, false),
            Call::Sample(query) => context.signals(&self.simulation, query, true),
            Call::Connections(query) => context.connections(self, query).await,
            Call::Vectors(query) => context.vectors(self, query).await,
            Call::Timing(query) => context.timing(self, query).await,
            Call::Ports(query) => target.ports(self, query).await,
            Call::PointTo(query) => context.locate(self, query).await.map(|target| {
                location = Some(target);
                serde_json::json!({"offered": true})
            }),
            Call::Experiment(query) => target.experiment(self, query).await,
            Call::FinishPreview(query) => {
                return self.external_finish_preview(id, &context, query).await;
            }
            Call::Propose(query) => return self.external_propose(id, &context, query).await,
        };
        if matches!(&result, Err(reason) if *reason == CHANGED) {
            self.external_disconnect(id, CHANGED);
            return Err(CHANGED);
        }
        // Nothing may escape after the grant was revoked, even when the
        // document bytes happen to be identical again.
        self.checked_scope(id, &context, check_selection, |session| {
            if let Some(key) = &candidate {
                session.suggestions.candidate(key)?;
            }
            if let Some(location) = location {
                session.location = Some(location);
                session.refresh();
            }
            Ok(())
        })
        .await?;
        let result = result?;
        if result.to_string().len() > 64 * 1024 {
            return Err("结果过长，请减小 limit 或缩小查询范围。");
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
