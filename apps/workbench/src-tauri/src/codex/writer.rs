//! The queue is the only submission path. An executor may wake a conversation
//! created by this workbench, but never submits a prompt or forks a thread.
use super::{ClientPool, MessageIds, TIMEOUT, discovery::Availability, server::Client};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::{
    sync::mpsc,
    time::{Instant, sleep_until, timeout},
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, &'static str>;
const LOGIN: &str = "请先在本机登录 Codex。";
const CREATE: &str = "无法新建对话，请检查本机 Codex。";
const CONNECT: &str = "无法继续回答，请在 Codex 中查看原对话。";
const UNSUPPORTED: &str = "此操作需要在 Codex 中继续。";
const FAILED: &str = "Codex 未完成回答，请在原对话中查看。";
const STALE: &str = "此请求已失效。";
const STOPPED: &str = "当前没有正在回答的内容。";

pub(super) fn same_workspace(thread: &Value, id: Uuid, cwd: &Path) -> bool {
    thread["id"] == id.to_string()
        && thread["cwd"].as_str().is_some_and(|s| {
            let path = Path::new(s);
            path.is_absolute() && (path == cwd || path.canonicalize().is_ok_and(|p| p == cwd))
        })
}

// Only the creation response is authoritative here. A later read may
// lag behind settings changed by the desktop owner.
fn initial_settings(id: Uuid, created: &Value) -> Option<Value> {
    let model = created["model"].as_str()?;
    let effort = created["reasoningEffort"].as_str()?;
    Some(json!({"threadId":id, "model":model, "effort":effort}))
}

pub(super) async fn verify_workspace(
    client: &mut Client,
    id: Uuid,
    cwd: &Path,
) -> Result<MessageIds> {
    let meta = client
        .request("thread/read", json!({"threadId":id,"includeTurns":false}))
        .await
        .map_err(|_| "无法确认原工作目录，请在 Codex 中查看原对话。")?;
    if !same_workspace(&meta["thread"], id, cwd) {
        return Err("对话的工作目录已改变，请在 Codex 中继续。");
    }
    Ok(MessageIds::for_thread(&meta["thread"]))
}

pub(super) async fn create(
    pool: &ClientPool,
    cwd: &Path,
    title: &str,
    choice: Option<super::choice::Choice>,
) -> Result<(Uuid, Option<&'static str>)> {
    let (mut client, id, settings) = timeout(TIMEOUT, async {
        let mut client = pool.fresh_client().await?;
        match client.availability().await {
            Availability::Ready => (),
            Availability::Login => return Err(LOGIN),
            _ => return Err(CREATE),
        }
        if let Some(selection) = &choice {
            selection.validate(&mut client, cwd).await?;
        }
        // A bare thread/start is not durable until the first write. Give
        // the new thread its title before letting the queue address it.
        let created = client
            .request(
                "thread/start",
                json!({"ephemeral":false,"cwd":cwd.to_str().ok_or(CREATE)?,"historyMode":"paginated"}),
            )
            .await
            .map_err(|_| CREATE)?;
        let thread = &created["thread"];
        let id = Uuid::try_parse(thread["id"].as_str().ok_or(CREATE)?).map_err(|_| CREATE)?;
        if id.is_nil() || !same_workspace(thread, id, cwd) {
            return Err(CREATE);
        }
        client
            .request("thread/name/set", json!({"threadId":id,"name":title}))
            .await
            .map_err(|_| CREATE)?;
        let settings = choice
            .map(|c| c.params(id))
            .or_else(|| initial_settings(id, &created));
        Ok((client, id, settings))
    })
    .await
    .map_err(|_| "新建 Codex 对话超时。")??;
    // The title materializes the thread. An earlier settings write can
    // succeed and then be lost on close. From here on, keep the thread
    // even on failure so a retry cannot create another empty conversation.
    let mut issue = None;
    if let Some(settings) = settings
        && !matches!(
            timeout(TIMEOUT, super::choice::apply(&mut client, id, settings)).await,
            Ok(Ok(_))
        )
    {
        issue = Some("消息未发送。请先在 Codex 中确认模型和思考深度。");
    }
    client.close().await;
    Ok((id, issue))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Approval {
    id: String,
    action: Action,
    cwd: String,
    reason: Option<String>,
    environment: Option<String>,
    cancel_on_refusal: bool,
}

// The card and the reply use the same action. In particular, additional
// permissions on an individual command never become a turn-wide grant.
#[derive(Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Action {
    Command {
        command: Option<String>,
        stdin: bool,
        network: Value,
        permissions: Value,
    },
    FileChange {
        changes: Vec<Value>,
        grant_root: Option<String>,
    },
    Permissions {
        permissions: Value,
    },
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriterStatus {
    pub(super) running: bool,
    pub(super) can_resume: bool,
    stream: Option<Uuid>,
    error: Option<&'static str>,
    approval: Option<Approval>,
}

enum Control {
    Answer(String, bool),
    Stop,
}

type Receipts = HashMap<String, Option<String>>;
struct Job {
    reply: super::reply::Reply,
    pending: Receipts,
    status: WriterStatus,
    tx: mpsc::Sender<Control>,
}

#[derive(Clone, Default)]
pub struct WriterPool(Arc<Mutex<HashMap<Uuid, Job>>>);

impl WriterPool {
    pub(super) fn status(&self, thread: Uuid) -> WriterStatus {
        self.0
            .lock()
            .unwrap()
            .get(&thread)
            .map(|j| j.status.clone())
            .unwrap_or_default()
    }

    pub(super) fn follow(
        &self,
        thread: Uuid,
        stream: Uuid,
        panel: tauri::ipc::Channel<super::reply::Update>,
    ) {
        if let Some(job) = self.0.lock().unwrap().get_mut(&thread)
            && job.status.stream == Some(stream)
        {
            job.reply.follow(panel);
        }
    }

    pub(super) fn answer(&self, thread: Uuid, id: &str, allow: bool) -> Result<()> {
        let mut jobs = self.0.lock().unwrap();
        let job = jobs.get_mut(&thread).ok_or(STALE)?;
        if !job.status.approval.as_ref().is_some_and(|a| a.id == id) {
            return Err(STALE);
        }
        job.tx
            .try_send(Control::Answer(id.to_owned(), allow))
            .map_err(|_| STALE)?;
        job.status.approval = None;
        Ok(())
    }

    pub(super) fn stop(&self, thread: Uuid) -> Result<()> {
        let mut jobs = self.0.lock().unwrap();
        let job = jobs.get_mut(&thread).ok_or(STOPPED)?;
        job.tx.try_send(Control::Stop).map_err(|_| STOPPED)?;
        job.status.approval = None;
        Ok(())
    }

    pub(super) fn start(
        &self,
        program: PathBuf,
        thread: Uuid,
        cwd: PathBuf,
        receipt: Option<(String, Option<String>)>,
        mut prepared: Option<(Client, MessageIds)>,
    ) {
        let mut jobs = self.0.lock().unwrap();
        if let Some(job) = jobs.get_mut(&thread).filter(|job| job.status.running) {
            job.pending.extend(receipt);
            return;
        }
        let (tx, mut rx) = mpsc::channel(4);
        jobs.insert(
            thread,
            Job {
                reply: Default::default(),
                pending: receipt.into_iter().collect(),
                status: WriterStatus {
                    running: true,
                    stream: Some(Uuid::new_v4()),
                    ..Default::default()
                },
                tx,
            },
        );
        let pool = self.clone();
        tokio::spawn(async move {
            loop {
                let receipts =
                    std::mem::take(&mut pool.0.lock().unwrap().get_mut(&thread).unwrap().pending);
                let result = pool
                    .run(&program, thread, &cwd, receipts, &mut rx, prepared.take())
                    .await;
                let mut jobs = pool.0.lock().unwrap();
                let job = jobs.get_mut(&thread).unwrap();
                if let Err(message) = result {
                    job.status.error = Some(message);
                }
                // A receipt can arrive as we are releasing the process. Only
                // check these new receipts, never retry a failed submission.
                if result.is_ok() && !job.pending.is_empty() {
                    continue;
                }
                if job.status.error.is_some() {
                    job.reply.clear();
                    job.reply = Default::default();
                    job.status.stream = None;
                    job.status.running = false;
                    job.status.approval = None;
                    job.pending.clear();
                } else {
                    jobs.remove(&thread);
                }
                break;
            }
        });
    }

    fn update(&self, id: Uuid, f: impl FnOnce(&mut Job)) {
        f(self.0.lock().unwrap().get_mut(&id).unwrap());
    }

    async fn run(
        &self,
        program: &Path,
        id: Uuid,
        cwd: &Path,
        mut receipts: Receipts,
        rx: &mut mpsc::Receiver<Control>,
        owner: Option<(Client, MessageIds)>,
    ) -> Result<()> {
        let mut following = HashSet::new();
        let prepared = timeout(TIMEOUT, async {
            if let Some((client, ids)) = owner {
                return Ok(Some((client, None, ids)));
            }
            let mut client = Client::open(program).await?;
            let ids = verify_workspace(&mut client, id, cwd).await?;
            let queue = client.queue_list(id).await?.ok_or(UNSUPPORTED)?;
            receipts.retain(|key, client_id| {
                queue
                    .iter()
                    .any(|item| &item.id == key && client_id == &item.client_id)
            });
            // Sending behind a paused queue must not start the new item ahead
            // of the existing head. Only a deliberate continue targets it.
            let Some(head) = queue.first().filter(|head| receipts.contains_key(&head.id)) else {
                return Result::Ok(None);
            };
            // Queue cursors can be offsets. A withdrawal while paging could
            // otherwise turn a deliberate continue into a different send.
            if queue.len() > 1
                && !client
                    .queue_head(id)
                    .await?
                    .is_some_and(|now| now.id == head.id && now.client_id == head.client_id)
            {
                return Result::Ok(None);
            }
            // Continuing one paused head also resumes native draining of
            // its successors. Observe them without granting queue/start
            // permission for any of them, even if the head is withdrawn.
            following.extend(queue.into_iter().skip(1).filter_map(|item| item.client_id));
            let resume = client
                .begin("thread/resume", json!({"threadId":id,"excludeTurns":true}))
                .await
                .map_err(|_| CONNECT)?;
            Ok(Some((client, Some(resume), ids)))
        })
        .await
        .map_err(|_| CONNECT)??;
        let Some((mut client, resume, ids)) = prepared else {
            return Ok(());
        };
        self.update(id, |job| job.reply.ids = ids);
        let mut owner = Owner {
            id,
            cwd,
            pool: self,
            receipts,
            following,
            requests: VecDeque::new(),
            files: HashMap::new(),
        };
        let result = owner.serve(&mut client, resume, rx).await;
        client.close().await;
        result
    }
}

struct Owner<'a> {
    id: Uuid,
    cwd: &'a Path,
    pool: &'a WriterPool,
    receipts: Receipts,
    following: HashSet<String>,
    requests: VecDeque<Request>,
    files: HashMap<String, Vec<Value>>,
}

// A resumed writer normally dequeues by itself. After an interrupt it can
// instead stay idle indefinitely, including on a later, brand-new submission.
// Only start the exact receipt still at the head. Never re-add its contents.
fn resumable_head<'a>(items: &'a Value, receipts: &Receipts) -> Option<&'a str> {
    let head = items.as_array()?.first()?;
    let id = head["id"].as_str()?;
    let client_id = receipts.get(id)?;
    (client_id.as_deref() == head["clientUserMessageId"].as_str()).then_some(id)
}

fn start_accepted(frame: &Value, id: &str) -> bool {
    let error = &frame["error"];
    if error.is_null() {
        return frame["result"]["turn"]["id"].is_string();
    }
    // The queue can advance between list and start. In that case the
    // notification for the running turn can arrive *after* this response.
    frame.get("result").is_none()
        && error["code"] == -32600
        && (error["message"] == format!("queued submission not found: {id}")
            || error["message"] == "thread already has an active or pending turn")
}

fn resumed(frame: &Value, id: Uuid, cwd: &Path) -> Result<bool> {
    let error = &frame["error"];
    if error.is_null() && same_workspace(&frame["result"]["thread"], id, cwd) {
        Ok(true)
    } else if frame.get("result").is_none()
        && error["code"] == -32600
        && error["message"] == format!("thread {id} already has an active writer")
    {
        Ok(false)
    } else {
        Err(CONNECT)
    }
}

struct Request {
    rpc_id: Value,
    approval: Approval,
}

impl Request {
    fn parse(frame: &Value, files: &HashMap<String, Vec<Value>>, cwd: &Path) -> Option<Self> {
        let params = &frame["params"];
        let mut cancel_on_refusal = false;
        let action = match frame["method"].as_str()? {
            "item/commandExecution/requestApproval" => {
                if !params["availableDecisions"].is_null() {
                    let choices = params["availableDecisions"].as_array()?;
                    if !choices.iter().any(|v| v == "accept") {
                        return None;
                    }
                    cancel_on_refusal = !choices.iter().any(|v| v == "decline");
                    if cancel_on_refusal && !choices.iter().any(|v| v == "cancel") {
                        return None;
                    }
                }
                let stdin = match params.get("kind").and_then(Value::as_str) {
                    Some("writeStdin") => true,
                    Some("command" | "humanCommand") | None => false,
                    _ => return None,
                };
                let command = params["command"].as_str().filter(|s| !s.trim().is_empty());
                let network = &params["networkApprovalContext"];
                if command.is_none() && (stdin || network.is_null()) {
                    return None;
                }
                if !network.is_null() {
                    network["host"].as_str().filter(|s| !s.trim().is_empty())?;
                    network["protocol"].as_str()?;
                }
                Action::Command {
                    command: command.map(str::to_owned),
                    stdin,
                    network: network.clone(),
                    permissions: params["additionalPermissions"].clone(),
                }
            }
            "item/fileChange/requestApproval" => {
                let changes = files.get(params["itemId"].as_str()?)?;
                if changes.is_empty()
                    || !changes.iter().all(|c| {
                        c["path"]
                            .as_str()
                            .is_some_and(|path| !path.trim().is_empty())
                            && c["kind"]["type"].is_string()
                            && c["diff"].is_string()
                    })
                {
                    return None;
                }
                Action::FileChange {
                    changes: changes.clone(),
                    grant_root: params["grantRoot"].as_str().map(str::to_owned),
                }
            }
            "item/permissions/requestApproval" if params["permissions"].is_object() => {
                Action::Permissions {
                    permissions: params["permissions"].clone(),
                }
            }
            _ => return None,
        };
        Some(Self {
            rpc_id: frame["id"].clone(),
            approval: Approval {
                // Server request IDs can be reused when the process restarts.
                id: Uuid::new_v4().to_string(),
                action,
                cwd: params["cwd"].as_str().or_else(|| cwd.to_str())?.to_owned(),
                reason: params["reason"].as_str().map(str::to_owned),
                environment: params["environmentId"]
                    .as_str()
                    .filter(|s| *s != "local")
                    .map(str::to_owned),
                cancel_on_refusal,
            },
        })
    }

    fn reply(self, allow: bool) -> Value {
        let result = match self.approval.action {
            Action::Permissions { permissions } => {
                json!({"permissions":if allow {permissions} else {json!({})},"scope":"turn"})
            }
            _ => {
                let refusal = if self.approval.cancel_on_refusal {
                    "cancel"
                } else {
                    "decline"
                };
                json!({"decision":if allow {"accept"} else {refusal}})
            }
        };
        json!({"id":self.rpc_id,"result":result})
    }
}

impl Owner<'_> {
    fn show_next(&self) {
        let next = self
            .requests
            .front()
            .map(|request| request.approval.clone());
        self.pool.update(self.id, |job| job.status.approval = next);
    }

    fn user_message(&mut self, id: &str) {
        self.following.remove(id);
        self.receipts
            .retain(|_, candidate| candidate.as_deref() != Some(id));
        self.pool.update(self.id, |job| {
            job.pending
                .retain(|_, candidate| candidate.as_deref() != Some(id));
        });
    }

    fn awaiting_messages(&self) -> bool {
        let mut pending = !self.receipts.is_empty() || !self.following.is_empty();
        self.pool
            .update(self.id, |job| pending |= !job.pending.is_empty());
        pending
    }

    async fn serve(
        &mut self,
        client: &mut Client,
        resume: Option<u64>,
        rx: &mut mpsc::Receiver<Control>,
    ) -> Result<()> {
        let thread = self.id.to_string();
        let mut active: Option<String> = None;
        let mut stopping = false;
        let mut deadline = Instant::now() + TIMEOUT;
        let mut drained = false;
        let mut check = None;
        let mut wake = None;
        let mut starting: Option<(u64, String)> = None;
        if resume.is_none() && !self.receipts.is_empty() && !client.started(self.id) {
            wake = Some(
                client
                    .begin("thread/queue/list", json!({"threadId":thread,"limit":1}))
                    .await
                    .map_err(|_| CONNECT)?,
            );
        }
        loop {
            let frame = tokio::select! {
                _ = sleep_until(deadline), if active.is_none() || stopping => {
                    return if drained {Ok(())} else {Err(CONNECT)};
                }
                signal = rx.recv() => {
                    match signal.ok_or(CONNECT)? {
                        Control::Answer(id, allow) => {
                            if !stopping && self.requests.front().is_some_and(|r|r.approval.id==id) {
                                let request = self.requests.pop_front().unwrap();
                                if !allow && request.approval.cancel_on_refusal {
                                    // This server offers cancellation instead of decline.
                                    // Its interrupted turn was explicitly requested.
                                    stopping = true;
                                    deadline = Instant::now() + TIMEOUT;
                                    self.requests.clear();
                                }
                                client.send(&request.reply(allow)).await.map_err(|_| CONNECT)?;
                                self.show_next();
                            }
                        }
                        Control::Stop if !stopping => {
                            stopping = true;
                            deadline = Instant::now()+TIMEOUT;
                            if let Some(turn) = &active {
                                interrupt(client, &thread, turn).await?;
                            }
                        }
                        _ => {}
                    }
                    continue
                }
                line = client.receive() => line.map_err(|_| CONNECT)?,
            };
            let params = &frame["params"];
            let Some(method) = frame["method"].as_str() else {
                if resume.is_some_and(|id| frame["id"] == id) {
                    if !resumed(&frame, self.id, self.cwd)? {
                        return Ok(());
                    }
                    if active.is_none() && !self.receipts.is_empty() {
                        wake = Some(
                            client
                                .begin("thread/queue/list", json!({"threadId":thread,"limit":1}))
                                .await
                                .map_err(|_| CONNECT)?,
                        );
                    }
                } else if wake.is_some_and(|id| frame["id"] == id) {
                    wake = None;
                    let items = &frame["result"]["data"];
                    if let Some(id) = resumable_head(items, &self.receipts) {
                        if stopping {
                            self.pool.update(self.id, |job| job.pending.clear());
                            return Ok(());
                        }
                        let request = client
                            .begin(
                                "thread/queue/start",
                                json!({
                                    "threadId":thread, "queuedSubmissionId":id
                                }),
                            )
                            .await
                            .map_err(|_| CONNECT)?;
                        starting = Some((request, id.to_owned()));
                    } else if items.as_array().is_some_and(|list| !list.is_empty()) {
                        // The old head may already be starting. Never start
                        // the new one ourselves or disconnect mid-dequeue.
                        drained = true;
                        deadline = Instant::now() + std::time::Duration::from_secs(2);
                    }
                } else if starting
                    .as_ref()
                    .is_some_and(|(request, _)| frame["id"] == *request)
                {
                    let (_, id) = starting.take().unwrap();
                    if active.is_none() && !start_accepted(&frame, &id) {
                        return Err(UNSUPPORTED);
                    }
                } else if check.is_some_and(|id: u64| frame["id"] == id) {
                    check = None;
                    if frame["result"]["data"]
                        .as_array()
                        .ok_or(CONNECT)?
                        .is_empty()
                    {
                        // Dequeue can precede turn/started, even when thread/read
                        // still says "idle". Wait for outstanding user messages.
                        // A withdrawn message has no such event, hence the bound.
                        drained = true;
                        if !self.awaiting_messages() {
                            return Ok(());
                        }
                        deadline = Instant::now() + std::time::Duration::from_secs(2);
                    }
                }
                continue;
            };
            if frame.get("id").is_some() {
                if !stopping
                    && params["threadId"] == thread
                    && active.as_deref().is_some_and(|id| params["turnId"] == id)
                    && let Some(request) = Request::parse(&frame, &self.files, self.cwd)
                {
                    self.requests.push_back(request);
                    if self.requests.len() == 1 {
                        self.show_next();
                    }
                } else {
                    client.send(&json!({"id":frame["id"], "error":{"code":-32601,"message":"Unsupported request"}})).await.map_err(|_| CONNECT)?;
                    if !stopping {
                        self.pool
                            .update(self.id, |job| job.status.error = Some(UNSUPPORTED));
                    }
                }
                continue;
            }
            if params["threadId"] != thread {
                continue;
            }
            match method {
                "turn/started" => {
                    check = None;
                    wake = None;
                    starting = None;
                    drained = false;
                    let turn = params["turn"]["id"].as_str().ok_or(CONNECT)?;
                    active = Some(turn.to_owned());
                    if stopping {
                        interrupt(client, &thread, turn).await?
                    }
                }
                "serverRequest/resolved" => {
                    if let Some(index) = self
                        .requests
                        .iter()
                        .position(|r| r.rpc_id == params["requestId"])
                    {
                        self.requests.remove(index);
                        if index == 0 {
                            self.show_next();
                        }
                    }
                }
                "item/started" | "item/completed" | "item/agentMessage/delta"
                    if active.as_deref().is_some_and(|id| params["turnId"] == id) =>
                {
                    self.pool
                        .update(self.id, |job| job.reply.observe(method, params));
                    if method != "item/started" {
                        continue;
                    }
                    let item = &params["item"];
                    if item["type"] == "userMessage"
                        && let Some(id) = item["clientId"].as_str()
                    {
                        self.user_message(id);
                    }
                    if item["type"] == "fileChange"
                        && let Some(id) = item["id"].as_str()
                        && let Some(changes) = item["changes"].as_array().filter(|a| !a.is_empty())
                    {
                        self.files.insert(id.to_owned(), changes.clone());
                    }
                }
                "turn/completed"
                    if active
                        .as_deref()
                        .is_some_and(|id| params["turn"]["id"] == id) =>
                {
                    self.requests.clear();
                    self.files.clear();
                    self.pool.update(self.id, |job| job.reply.clear());
                    self.show_next();
                    match params["turn"]["status"].as_str() {
                        Some("completed") => (),
                        Some("interrupted") if stopping => {
                            // Codex keeps the remaining queue paused. Release
                            // this writer, leaving those server entries intact.
                            self.pool.update(self.id, |job| job.pending.clear());
                            return Ok(());
                        }
                        _ => return Err(FAILED),
                    }
                    active = None;
                    stopping = false;
                    deadline = Instant::now() + TIMEOUT;
                    check = Some(
                        client
                            .begin("thread/queue/list", json!({"threadId":thread,"limit":1}))
                            .await
                            .map_err(|_| CONNECT)?,
                    );
                }
                _ => {}
            }
        }
    }
}

async fn interrupt(client: &mut Client, thread: &str, turn: &str) -> Result<()> {
    client
        .begin("turn/interrupt", json!({"threadId":thread,"turnId":turn}))
        .await
        .map_err(|_| CONNECT)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persist_the_actual_creation_settings_without_guessing_a_default() {
        let id = Uuid::new_v4();
        assert_eq!(
            initial_settings(id, &json!({"model":"current", "reasoningEffort":"low"})),
            Some(json!({"threadId":id, "model":"current", "effort":"low"}))
        );
        assert!(
            initial_settings(id, &json!({"model":"current", "reasoningEffort":null})).is_none()
        );
    }

    #[test]
    fn resume_accepts_an_existing_writer_only_for_the_requested_thread() {
        let id = Uuid::new_v4();
        let cwd = std::env::temp_dir();
        let busy = |other: Uuid| json!({"error":{"code":-32600,"message":format!("thread {other} already has an active writer")}});
        assert_eq!(resumed(&busy(id), id, &cwd), Ok(false));
        assert_eq!(resumed(&busy(Uuid::new_v4()), id, &cwd), Err(CONNECT));
        let mut frame = json!({"result":{"thread":{"id":id,"cwd":cwd}}});
        assert_eq!(resumed(&frame, id, &cwd), Ok(true));
        assert_eq!(resumed(&frame, id, &cwd.join("other")), Err(CONNECT));
        assert_eq!(resumed(&frame, Uuid::new_v4(), &cwd), Err(CONNECT));
        frame["error"] = busy(id)["error"].take();
        assert_eq!(resumed(&frame, id, &cwd), Err(CONNECT));
    }

    fn command() -> Request {
        let frame = json!({"id":2, "method":"item/commandExecution/requestApproval","params":{
            "command":"echo 1","availableDecisions":["accept","decline","cancel"]
        }});
        Request::parse(&frame, &HashMap::new(), Path::new(".")).unwrap()
    }

    #[test]
    fn continue_only_starts_the_same_head_and_observes_native_dequeues() {
        let receipts = Receipts::from([("keep".to_owned(), Some("client".to_owned()))]);
        let item = json!({"id":"keep", "clientUserMessageId":"client"});
        assert_eq!(resumable_head(&json!([item]), &receipts), Some("keep"));
        assert_eq!(resumable_head(&json!([]), &receipts), None);
        assert_eq!(
            resumable_head(&json!([{"id":"other"}, item]), &receipts),
            None
        );
        assert_eq!(
            resumable_head(
                &json!([{"id":"keep","clientUserMessageId":"other"}]),
                &receipts
            ),
            None
        );
        assert!(start_accepted(
            &json!({"result":{"turn":{"id":"turn"}}}),
            "keep"
        ));
        let error = |message| json!({"error":{"code":-32600,"message":message}});
        assert!(start_accepted(
            &error("queued submission not found: keep"),
            "keep"
        ));
        assert!(start_accepted(
            &error("thread already has an active or pending turn"),
            "keep"
        ));
        assert!(!start_accepted(
            &error("queued submission not found: other"),
            "keep"
        ));
        assert!(!start_accepted(
            &error("resume the thread before starting a queued message"),
            "keep"
        ));
        assert!(!start_accepted(&json!({"result":{}}), "keep"));
    }

    #[test]
    fn approvals_cannot_be_reused_across_requests_or_processes() {
        let pool = WriterPool::default();
        let id = Uuid::new_v4();
        let old = command();
        let new = command();
        let (tx, mut rx) = mpsc::channel(4);
        let current = new.approval.id.clone();
        pool.0.lock().unwrap().insert(
            id,
            Job {
                reply: Default::default(),
                pending: HashMap::new(),
                status: WriterStatus {
                    approval: Some(new.approval.clone()),
                    running: true,
                    can_resume: false,
                    stream: Some(Uuid::new_v4()),
                    error: None,
                },
                tx,
            },
        );
        assert_eq!(pool.answer(id, &old.approval.id, true), Err(STALE));
        assert_eq!(pool.answer(Uuid::new_v4(), &current, true), Err(STALE));
        assert_eq!(pool.answer(id, &current, false), Ok(()));
        assert_eq!(pool.answer(id, &current, true), Err(STALE));
        assert!(matches!(rx.try_recv(),Ok(Control::Answer(token,false)) if token==current));
        assert_eq!(
            new.reply(false),
            json!({"id":2,"result":{"decision":"decline"}})
        );
        assert_eq!(
            old.reply(true),
            json!({"id":2,"result":{"decision":"accept"}})
        );
    }

    #[test]
    fn no_blind_file_approval_or_session_grant() {
        let cwd = Path::new(".");
        let mut frame =
            json!({"id":1,"method":"item/fileChange/requestApproval","params":{"itemId":"a"}});
        assert!(Request::parse(&frame, &HashMap::new(), cwd).is_none());
        let change =
            json!({"path":"example.circ","kind":{"type":"update","move_path":null},"diff":"+data"});
        let files = HashMap::from([("a".into(), vec![change.clone()])]);
        frame["params"]["grantRoot"] = json!("project");
        let request = Request::parse(&frame, &files, cwd).unwrap();
        let action = json!(request.approval)["action"].take();
        assert_eq!(action["kind"], "fileChange");
        assert_eq!(action["grantRoot"], "project");
        assert_eq!(action["changes"][0], change);
        assert_eq!(request.reply(true)["result"], json!({"decision":"accept"}));
        frame["method"] = json!("item/commandExecution/requestApproval");
        frame["params"] =
            json!({"command":"echo hi","availableDecisions":["acceptForSession","decline"]});
        assert!(Request::parse(&frame, &files, cwd).is_none());
        frame["method"] = json!("item/permissions/requestApproval");
        frame["params"] = json!({"permissions":{"network":{"enabled":true}}});
        let grant = |allow| Request::parse(&frame, &files, cwd).unwrap().reply(allow);
        assert_eq!(
            grant(false)["result"],
            json!({"scope":"turn","permissions":{}})
        );
        assert_eq!(
            grant(true)["result"],
            json!({"scope":"turn","permissions":{"network":{"enabled":true}}})
        );
    }

    #[test]
    fn command_details_and_turn_permissions_have_distinct_decisions() {
        let cwd = Path::new(".");
        let permissions = json!({"network":{"enabled":true},"fileSystem":{"read":["project"]}});
        let input = "echo hi\n";
        let mut frame = json!({"id":3, "method":"item/commandExecution/requestApproval","params":{
            "kind":"writeStdin","command":input,"cwd":"project","environmentId":"remote",
            "additionalPermissions":permissions,"availableDecisions":["accept","cancel"]
        }});
        let parse = |frame: &Value| Request::parse(frame, &HashMap::new(), cwd).unwrap();
        let card = json!(parse(&frame).approval);
        assert_eq!(card["action"]["kind"], "command");
        assert_eq!(card["action"]["command"], input);
        assert_eq!(card["action"]["stdin"], true);
        assert_eq!(card["action"]["permissions"], permissions);
        assert_eq!(card["cwd"], "project");
        assert_eq!(card["environment"], "remote");
        assert_eq!(card["cancelOnRefusal"], true);
        assert_eq!(
            parse(&frame).reply(false)["result"],
            json!({"decision":"cancel"})
        );
        assert_eq!(
            parse(&frame).reply(true)["result"],
            json!({"decision":"accept"})
        );
        frame["params"] =
            json!({"networkApprovalContext":{"host":"example.invalid","protocol":"https"}});
        let card = json!(parse(&frame).approval);
        assert_eq!(card["action"]["network"]["host"], "example.invalid");
        assert!(card["action"]["command"].is_null());
        frame["method"] = json!("item/permissions/requestApproval");
        frame["params"] = json!({"permissions": permissions});
        let card = json!(parse(&frame).approval);
        assert_eq!(card["action"]["kind"], "permissions");
        assert_eq!(card["action"]["permissions"], permissions);
        assert_eq!(
            parse(&frame).reply(true)["result"],
            json!({"permissions":permissions,"scope":"turn"})
        );
    }

    #[test]
    fn a_second_receipt_is_not_a_second_writer() {
        let pool = WriterPool::default();
        let id = Uuid::new_v4();
        let (tx, _rx) = mpsc::channel(4);
        pool.0.lock().unwrap().insert(
            id,
            Job {
                reply: Default::default(),
                pending: HashMap::new(),
                status: WriterStatus {
                    running: true,
                    ..Default::default()
                },
                tx,
            },
        );
        let mut owner = Owner {
            id,
            cwd: Path::new("."),
            pool: &pool,
            receipts: HashMap::from([("q1".into(), Some("m1".into()))]),
            following: HashSet::new(),
            requests: VecDeque::new(),
            files: HashMap::new(),
        };
        pool.start(
            "codex".into(),
            id,
            ".".into(),
            Some(("q2".into(), Some("m2".into()))),
            None,
        );
        owner.user_message("m1");
        assert!(owner.receipts.is_empty());
        assert_eq!(pool.0.lock().unwrap()[&id].pending.len(), 1);
        owner.user_message("q2");
        assert_eq!(pool.0.lock().unwrap()[&id].pending.len(), 1);
        owner.user_message("m2");
        assert!(pool.0.lock().unwrap()[&id].pending.is_empty());
        assert!(!owner.awaiting_messages());
    }

    #[test]
    fn resumed_writer_waits_for_dequeued_successors_without_starting_them() {
        let pool = WriterPool::default();
        let id = Uuid::new_v4();
        let (tx, _rx) = mpsc::channel(4);
        pool.0.lock().unwrap().insert(
            id,
            Job {
                reply: Default::default(),
                pending: HashMap::new(),
                status: Default::default(),
                tx,
            },
        );
        let mut owner = Owner {
            id,
            cwd: Path::new("."),
            pool: &pool,
            receipts: HashMap::from([("q1".into(), Some("first".into()))]),
            following: HashSet::from(["next".into()]),
            requests: VecDeque::new(),
            files: HashMap::new(),
        };
        let next = json!([{"id":"q2","clientUserMessageId":"next"}]);
        assert_eq!(resumable_head(&next, &owner.receipts), None);
        owner.user_message("first");
        // queue/list can now be empty before the second turn starts.
        assert!(owner.awaiting_messages());
        owner.user_message("q2");
        assert!(owner.awaiting_messages());
        owner.user_message("next");
        assert!(!owner.awaiting_messages());
    }
}
