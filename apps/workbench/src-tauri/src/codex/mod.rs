//! Readers and submissions use the original Codex history and queue.
//! Only a conversation created here may also run here, in its original workspace.
mod bindings;
mod choice;
mod discovery;
mod models;
pub mod pictures;
mod queue;
mod reply;
mod search;
mod server;
mod writer;
use discovery::Availability;
use queue::QueuedMessage;
use search::ThreadPage;
use serde::Serialize;
use serde_json::Value;
use std::{path::PathBuf, sync::Arc, time::Duration};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    sync::Mutex,
    time::{Instant, sleep_until, timeout},
};
use uuid::Uuid;
use vibe_workbench_host::Host;
use writer::WriterStatus;

pub struct LocalThreads {
    bindings: bindings::Bindings,
    writers: writer::WriterPool,
}

impl LocalThreads {
    pub fn new(state: &std::path::Path) -> Self {
        Self {
            bindings: bindings::Bindings::new(state),
            writers: writer::WriterPool::default(),
        }
    }
}

const PREFIX: &str = "codex://threads/";
const INVALID: &str = "请从 Codex 复制对话链接。";
const VERSION: &str = "无法读取对话记录。请检查 Codex CLI 版本。";
const IDLE: Duration = Duration::from_secs(30);
const TIMEOUT: Duration = Duration::from_secs(10);

fn thread_id(link: &str) -> Result<Uuid, &'static str> {
    let raw = link.trim().strip_prefix(PREFIX).ok_or(INVALID)?;
    let id = Uuid::try_parse(raw).map_err(|_| INVALID)?;
    if !id.to_string().eq_ignore_ascii_case(raw) || id.is_nil() {
        return Err(INVALID);
    }
    Ok(id)
}

// Legacy histories renumber items on read. Only in that format, give each
// visible assistant paragraph a stable position within its original turn.
// Never use text as an identity: two steps can say exactly the same thing.
#[derive(Clone, Copy, Default)]
enum MessageIds {
    #[default]
    Native,
    Legacy,
}

impl MessageIds {
    fn for_thread(thread: &Value) -> Self {
        if thread["historyMode"] == "legacy" {
            Self::Legacy
        } else {
            Self::Native
        }
    }

    fn assistant(self, turn: &str, id: &str, position: usize) -> String {
        match self {
            Self::Legacy => format!("assistant:{turn}:{position}"),
            Self::Native => id.to_owned(),
        }
    }
}

#[derive(Serialize)]
struct Message {
    id: String,
    #[serde(rename = "turnId", skip_serializing_if = "Option::is_none")]
    turn_id: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    commentary: bool,
    role: &'static str,
    text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    images: Vec<pictures::Picture>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    #[serde(skip_serializing_if = "Option::is_none")]
    settings: Option<choice::Choice>,
    title: String,
    messages: Vec<Message>,
    next_cursor: Option<String>,
}

fn omitted_turn(title: String, page: Value) -> Result<Transcript, &'static str> {
    let [turn] = page["data"].as_array().ok_or(VERSION)?.as_slice() else {
        return Err(VERSION);
    };
    let id = turn["id"].as_str().ok_or(VERSION)?;
    queue::check_id(id).map_err(|_| VERSION)?;
    Ok(Transcript {
        settings: None,
        title,
        messages: vec![Message {
            id: format!("omitted:{id}"),
            turn_id: Some(id.to_owned()),
            commentary: false,
            role: "notice",
            text: "这轮内容过大，请在 Codex 中查看。".into(),
            images: vec![],
        }],
        next_cursor: page["nextCursor"].as_str().map(str::to_owned),
    })
}

fn user_text(content: &Value) -> Option<String> {
    let mut parts = Vec::new();
    let mut attachment = None;
    for part in content.as_array()? {
        match part["type"].as_str()? {
            "text" => parts.push(part["text"].as_str()?),
            "image" | "localImage" => attachment = Some("〔图片〕"),
            "audio" | "localAudio" => attachment = Some("〔音频〕"),
            _ => {}
        }
    }
    let text = parts.join("\n");
    if text.trim().is_empty() {
        return attachment.map(str::to_owned);
    }
    Some(text)
}

fn transcript(title: String, page: Value, ids: MessageIds) -> Result<Transcript, &'static str> {
    let mut messages = Vec::new();
    // Turns arrive newest first. Items within a turn already run forwards.
    for turn in page["data"].as_array().ok_or(VERSION)?.iter().rev() {
        let mut position = 0;
        let turn_id = turn["id"].as_str();
        for item in turn["items"].as_array().ok_or(VERSION)? {
            let (role, text) = match item["type"].as_str() {
                Some("userMessage") => ("user", user_text(&item["content"])),
                Some("agentMessage") => ("assistant", item["text"].as_str().map(str::to_owned)),
                _ => continue,
            };
            if let Some(text) = text.filter(|s| !s.trim().is_empty()) {
                let raw = item["id"].as_str().ok_or(VERSION)?;
                let id = if role == "assistant"
                    && let Some(turn) = turn_id
                {
                    let id = ids.assistant(turn, raw, position);
                    position += 1;
                    id
                } else {
                    raw.to_owned()
                };
                messages.push(Message {
                    id,
                    turn_id: turn_id.map(str::to_owned),
                    commentary: role == "assistant" && item["phase"] == "commentary",
                    role,
                    text,
                    images: if role == "user" {
                        pictures::pictures(turn, item)
                    } else {
                        vec![]
                    },
                });
            }
        }
    }
    Ok(Transcript {
        settings: None,
        title,
        messages,
        next_cursor: page["nextCursor"].as_str().map(str::to_owned),
    })
}

// Serialize refreshes and edits on one private client. Stop it when idle.
// Taking it out during I/O discards a partial frame on cancellation or timeout.
#[derive(Default)]
pub struct ClientPool(Arc<Mutex<Slot>>);

#[derive(Default)]
struct Slot {
    program: Option<PathBuf>,
    client: Option<(server::Client, Instant)>,
    reaping: bool,
}

impl Slot {
    async fn connect(&mut self) -> Result<server::Client, &'static str> {
        if let Some(program) = &self.program {
            return server::Client::open(program).await;
        }
        let client = server::Client::discover(discovery::programs())
            .await
            .map_err(|issue| match issue {
                Availability::Missing => discovery::MISSING,
                _ => discovery::UNAVAILABLE,
            })?;
        self.program = Some(client.program.clone());
        Ok(client)
    }
}

impl ClientPool {
    // A running app-server can retain the pre-login account. A recheck
    // starts from scratch, even if a history read just filled the pool.
    async fn check(&self, programs: Vec<PathBuf>) -> Availability {
        let mut slot = self.0.lock().await;
        slot.client = None;
        slot.program = None;
        match server::Client::discover(programs).await {
            Ok(mut client) => {
                let state = client.availability().await;
                slot.program = Some(client.program.clone());
                if state == Availability::Ready {
                    self.park(&mut slot, client);
                }
                state
            }
            Err(issue) => issue,
        }
    }

    async fn fresh_client(&self) -> Result<server::Client, &'static str> {
        self.0.lock().await.connect().await
    }

    async fn run<T>(
        &self,
        timed_out: &'static str,
        operation: impl AsyncFnOnce(&mut server::Client) -> Result<T, &'static str>,
    ) -> Result<T, &'static str> {
        timeout(TIMEOUT, self.with_client(operation))
            .await
            .map_err(|_| timed_out)?
    }

    async fn with_client<T>(
        &self,
        operation: impl AsyncFnOnce(&mut server::Client) -> Result<T, &'static str>,
    ) -> Result<T, &'static str> {
        let mut slot = self.0.lock().await;
        let mut client = match slot.client.take() {
            Some((r, _)) => r,
            None => slot.connect().await?,
        };
        let result = operation(&mut client).await?;
        self.park(&mut slot, client);
        Ok(result)
    }

    fn park(&self, slot: &mut Slot, client: server::Client) {
        let mut deadline = Instant::now() + IDLE;
        slot.client = Some((client, deadline));
        if !slot.reaping {
            slot.reaping = true;
            let pool = Arc::downgrade(&self.0);
            tokio::spawn(async move {
                loop {
                    sleep_until(deadline).await;
                    let Some(pool) = pool.upgrade() else { break };
                    let mut slot = pool.lock().await;
                    if let Some((_, expires)) = &slot.client
                        && *expires > Instant::now()
                    {
                        deadline = *expires;
                    } else {
                        slot.client = None;
                        slot.reaping = false;
                        break;
                    }
                }
            });
        }
    }
}

#[tauri::command]
pub async fn codex_availability(
    window: tauri::Window,
    pool: tauri::State<'_, ClientPool>,
) -> Result<Availability, &'static str> {
    if window.label() != "main" {
        return Err(discovery::UNAVAILABLE);
    }
    Ok(timeout(TIMEOUT, pool.check(discovery::programs()))
        .await
        .unwrap_or(Availability::Unavailable))
}

#[derive(Serialize)]
pub struct Choices {
    #[serde(flatten)]
    catalog: models::Catalog,
    editable: bool,
}

#[tauri::command]
pub async fn codex_models(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    local: tauri::State<'_, LocalThreads>,
    pool: tauri::State<'_, ClientPool>,
    scope: String,
    link: Option<String>,
) -> Result<Choices, &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    let context = local.bindings.resolve(&host, &scope).await?;
    let (cwd, editable) = if let Some(link) = link {
        let path = context.resume_directory(thread_id(&link)?)?;
        let editable = path.is_some();
        (path, editable)
    } else {
        (context.existing_directory().ok(), true)
    };
    let catalog = pool
        .run("读取 Codex 模型超时。", async move |client| {
            models::list(client, cwd.as_deref()).await
        })
        .await?;
    Ok(Choices { catalog, editable })
}

#[derive(Serialize)]
pub struct CreatedThread {
    link: String,
    issue: Option<&'static str>,
}

#[tauri::command]
pub async fn codex_thread_create(
    pool: tauri::State<'_, ClientPool>,
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    local: tauri::State<'_, LocalThreads>,
    scope: String,
    text: String,
    settings: Option<choice::Choice>,
) -> Result<CreatedThread, &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    queue::check_text(&text)?;
    let context = local.bindings.prepare(&host, &scope).await?;
    let cwd = context.directory()?;
    let identity = context.identity()?;
    let (id, mut issue) = writer::create(&pool, &cwd, &bindings::title(&text), settings).await?;
    if context.remember(id, &identity).is_err() {
        issue = Some("消息未发送。无法保存对话的工作目录，请在 Codex 中继续。");
    }
    Ok(CreatedThread {
        link: format!("{PREFIX}{id}"),
        issue,
    })
}

#[tauri::command]
pub async fn codex_thread_status(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    local: tauri::State<'_, LocalThreads>,
    link: String,
    scope: String,
) -> Result<WriterStatus, &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    let thread = thread_id(&link)?;
    let mut status = local.writers.status(thread);
    if !status.running {
        status.can_resume = local
            .bindings
            .resolve(&host, &scope)
            .await
            .and_then(|context| context.resume_directory(thread))
            .is_ok_and(|directory| directory.is_some());
    }
    Ok(status)
}

#[tauri::command]
pub fn codex_thread_follow(
    window: tauri::Window,
    local: tauri::State<'_, LocalThreads>,
    link: String,
    stream: Uuid,
    channel: tauri::ipc::Channel<reply::Update>,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    local.writers.follow(thread_id(&link)?, stream, channel);
    Ok(())
}

#[tauri::command]
pub fn codex_thread_approve(
    window: tauri::Window,
    local: tauri::State<'_, LocalThreads>,
    link: String,
    id: String,
    allow: bool,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    local.writers.answer(thread_id(&link)?, &id, allow)
}

#[tauri::command]
pub fn codex_thread_stop(
    window: tauri::Window,
    local: tauri::State<'_, LocalThreads>,
    link: String,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    local.writers.stop(thread_id(&link)?)
}

/// No broad search as a fallback. An empty workspace never starts a reader.
#[tauri::command]
pub async fn codex_workspace_threads(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    local: tauri::State<'_, LocalThreads>,
    pool: tauri::State<'_, ClientPool>,
    scope: String,
) -> Result<ThreadPage, &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    let context = local.bindings.resolve(&host, &scope).await?;
    if !context
        .history
        .try_exists()
        .map_err(|_| search::HISTORY_ERROR)?
    {
        return Ok(ThreadPage::default());
    }
    // The pooled server can outlive a sign-in change. Keep the login check
    // and the restricted metadata requests on the same fresh client.
    let result = timeout(TIMEOUT, async {
        pool.fresh_client()
            .await?
            .workspace_threads(&context.history)
            .await
    })
    .await
    .map_err(|_| search::HISTORY_ERROR)??;
    if local.bindings.resolve(&host, &scope).await?.history != context.history {
        return Err("工作区已改变，请重新打开对话列表。");
    }
    Ok(result)
}

#[tauri::command]
pub async fn codex_thread_list(
    window: tauri::Window,
    pool: tauri::State<'_, ClientPool>,
    query: String,
    cursor: Option<String>,
) -> Result<ThreadPage, &'static str> {
    if window.label() != "main"
        || query.len() > 4096
        || cursor.as_ref().is_some_and(|c| c.len() > 4096)
    {
        return Err("无法查询 Codex 对话。");
    }
    pool.run("查询 Codex 对话超时。", async move |client| {
        client.threads(query.trim(), cursor).await
    })
    .await
}

#[tauri::command]
pub async fn codex_thread_read(
    window: tauri::Window,
    pool: tauri::State<'_, ClientPool>,
    link: String,
    cursor: Option<String>,
) -> Result<Transcript, &'static str> {
    if window.label() != "main" || cursor.as_ref().is_some_and(|c| c.len() > 4096) {
        return Err(INVALID);
    }
    let id = thread_id(&link)?;
    pool.run("读取 Codex 对话超时。", async move |client| {
        client.read(id, cursor).await
    })
    .await
}

#[tauri::command]
pub async fn codex_queue_list(
    window: tauri::Window,
    pool: tauri::State<'_, ClientPool>,
    link: String,
) -> Result<Option<Vec<QueuedMessage>>, &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    let thread = thread_id(&link)?;
    pool.run("读取待发消息超时。", async move |client| {
        client.queue_list(thread).await
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Submission {
    #[serde(flatten)]
    message: QueuedMessage,
    #[serde(skip_serializing_if = "Option::is_none")]
    history_issue: Option<&'static str>,
}

#[tauri::command]
pub async fn codex_thread_queue(
    host: tauri::State<'_, Host>,
    local: tauri::State<'_, LocalThreads>,
    scope: String,
    window: tauri::Window,
    pool: tauri::State<'_, ClientPool>,
    link: String,
    text: String,
    images: Option<Vec<String>>,
    change: Option<choice::Change>,
) -> Result<Submission, &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    let thread = thread_id(&link)?;
    queue::check_text(&text)?;
    let images = images.unwrap_or_default();
    queue::check_images(&images)?;
    // A first save can finish while the submission is in flight. Resolve
    // the same private identity as creation without granting writer rights.
    let context = local.bindings.prepare(&host, &scope).await?;
    let directory = context.resume_directory(thread)?;
    // Register the writer before releasing the submission lock so it can
    // claim a prepared connection before a second send starts.
    let mut audience = None;
    let message = pool
        .run(queue::ADD_UNCERTAIN, async |client| {
            audience = client.history_audience().await.ok();
            if let Some(cwd) = &directory {
                writer::verify_workspace(client, thread, cwd).await?;
            }
            if let Some(change) = change {
                let cwd = directory
                    .as_deref()
                    .ok_or("请在 Codex 中调整这段对话的设置。")?;
                if local.writers.status(thread).running {
                    return Err("请等本轮结束后再更改模型或思考深度。");
                }
                return change
                    .submit(&client.program, thread, cwd, &text, &images, &local.writers)
                    .await;
            }
            let entry = client.queue_add(thread, &text, &images).await?;
            if let Some(cwd) = directory {
                local.writers.start(
                    client.program.clone(),
                    thread,
                    cwd,
                    Some((entry.id.clone(), entry.client_id.clone())),
                    None,
                );
            }
            Ok(entry)
        })
        .await?;
    // A local history write cannot change a queue receipt into a failed
    // send. In particular, never resubmit an unconfirmed message.
    let saved =
        audience.is_some_and(|mode| search::remember(&context.history, mode, thread).is_ok());
    Ok(Submission {
        message,
        history_issue: (!saved).then_some("消息已提交，但没能记住这段对话。下次可从 Codex 打开。"),
    })
}

#[tauri::command]
pub async fn codex_queue_start(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    local: tauri::State<'_, LocalThreads>,
    pool: tauri::State<'_, ClientPool>,
    scope: String,
    link: String,
    id: String,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    let thread = thread_id(&link)?;
    queue::check_id(&id)?;
    let cwd = local
        .bindings
        .resolve(&host, &scope)
        .await?
        .resume_directory(thread)?
        .ok_or("请在 Codex 中继续这段对话。")?;
    // Serialize with edits, withdrawal and send. A stale click must never
    // become permission to run a different queue item or a different project.
    pool.run(
        "无法确认待发消息，请查看对话记录。",
        async |client| {
            if local.writers.status(thread).running {
                return Err("正在回答，请稍候。");
            }
            let head = client
                .queue_list(thread)
                .await?
                .and_then(|items| items.into_iter().next())
                .filter(|item| item.id == id)
                .ok_or("待发消息已变化，请查看队列。")?;
            local.writers.start(
                client.program.clone(),
                thread,
                cwd,
                Some((head.id, head.client_id)),
                None,
            );
            Ok(())
        },
    )
    .await
}

#[tauri::command]
pub async fn codex_queue_update(
    window: tauri::Window,
    pool: tauri::State<'_, ClientPool>,
    link: String,
    id: String,
    original: String,
    text: String,
) -> Result<QueuedMessage, &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    let thread = thread_id(&link)?;
    queue::check_id(&id)?;
    queue::check_text(&original)?;
    queue::check_text(&text)?;
    pool.run(queue::UPDATE_UNCERTAIN, async move |client| {
        client.queue_update(thread, &id, &original, &text).await
    })
    .await
}

#[tauri::command]
pub async fn codex_queue_delete(
    window: tauri::Window,
    pool: tauri::State<'_, ClientPool>,
    link: String,
    id: String,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    let thread = thread_id(&link)?;
    queue::check_id(&id)?;
    pool.run(queue::DELETE_UNCERTAIN, async move |client| {
        client.queue_delete(thread, &id).await
    })
    .await
}

#[tauri::command]
pub async fn codex_thread_open(
    window: tauri::Window,
    local: tauri::State<'_, LocalThreads>,
    link: String,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err(INVALID);
    }
    let id = thread_id(&link)?;
    if local.writers.status(id).running {
        return Err("这轮还在工作台处理，请在结束后打开。");
    }
    window
        .opener()
        .open_url(format!("{PREFIX}{id}"), None::<&str>)
        .map_err(|_| "无法打开 Codex，请检查桌面端是否已安装。")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Keep the writable descriptor out of the test runner. A concurrent
    /// fork can otherwise inherit it and make exec fail with ETXTBSY even
    /// after fs::write has returned. Pass the fixture as data to the writer.
    #[cfg(unix)]
    pub(super) fn write_cli(path: &std::path::Path, script: &str) {
        use std::os::unix::fs::PermissionsExt;
        let status = std::process::Command::new("/bin/sh")
            .args(["-c", r#"umask 077; printf '%s' "$1" > "$0""#])
            .arg(path)
            .arg(script)
            .status()
            .unwrap();
        assert!(status.success());
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn only_a_single_desktop_thread_link_can_be_opened_or_queued() {
        let id = Uuid::new_v4();
        assert_eq!(thread_id(&format!(" {PREFIX}{id}\n")), Ok(id));
        for link in [
            id.to_string(),
            format!("{PREFIX}{}", id.simple()),
            format!("{PREFIX}{}", Uuid::nil()),
            format!("codex://open/{id}"),
            format!("{PREFIX}{id}?resume=1"),
            format!("{PREFIX}{id}/../other"),
            format!("{PREFIX}{id}\n{PREFIX}{id}"),
        ] {
            assert_eq!(thread_id(&link), Err(INVALID));
        }
    }

    #[test]
    fn newest_first_turns_preserve_item_order_and_hide_tool_data() {
        let page = json!({
            "data": [
                {"items": [
                    {"type":"userMessage","id":"c","content":[{"type":"localImage","path":"hidden"}]},
                    {"type":"agentMessage","id":"d","text":"answer"}
                ]},
                {"items": [
                    {"type":"userMessage","id":"a","content":[
                        {"type":"text","text":"one"}, {"type":"image","url":"hidden"},
                        {"type":"text","text":"two"}]},
                    {"type":"commandExecution","aggregatedOutput":"hidden"},
                    {"type":"reasoning","text":"hidden"},
                    {"type":"agentMessage","id":"b","text":"earlier"}
                ]}
            ],
            "nextCursor": "older"
        });
        assert_eq!(
            serde_json::to_value(transcript("topic".into(), page, MessageIds::Native).unwrap())
                .unwrap(),
            json!({
                "title": "topic", "nextCursor":"older",
                "messages":[
                    {"id":"a","role":"user","text":"one\ntwo"},
                    {"id":"b","role":"assistant","text":"earlier"},
                    {"id":"c","role":"user","text":"〔图片〕"},
                    {"id":"d","role":"assistant","text":"answer"}
                ]
            })
        );
        assert!(transcript(String::new(), json!({"data":[{}]}), MessageIds::Native).is_err());
    }
}
