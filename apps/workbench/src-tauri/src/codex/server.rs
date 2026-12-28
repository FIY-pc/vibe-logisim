//! Native Codex stdio transport. Pooled readers and per-thread writers have
//! separate processes. Only a writer handles interactive server requests.
use super::{Transcript, VERSION, discovery::UNAVAILABLE, queue::ADD_UNCERTAIN, transcript};
use serde_json::{Value, json};
use std::{
    collections::{HashSet, VecDeque},
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
};
use uuid::Uuid;

const READ_FAILED: &str = "无法读取这段对话。请确认它能在本机 Codex 打开。";
pub(super) const MAX_FRAME: u64 = 8 * 1024 * 1024;

fn command(program: &Path, cwd: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .current_dir(cwd)
        .kill_on_drop(true)
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
}

struct Scratch(PathBuf);
impl Scratch {
    fn create() -> Result<Self, &'static str> {
        let dir = std::env::temp_dir().join(format!("circuit-chat-{}", Uuid::new_v4()));
        let mut create = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            create.mode(0o700);
        }
        create
            .create(&dir)
            .map_err(|_| "无法创建 Codex 临时目录。")?;
        Ok(Self(dir))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn queue_args(id: Uuid, text: &str) -> [String; 4] {
    [
        "queue".into(),
        "--thread".into(),
        id.to_string(),
        format!("--message={text}"),
    ]
}

fn legacy_id(thread: Uuid, output: &[u8]) -> Option<Uuid> {
    let id = std::str::from_utf8(output)
        .ok()?
        .trim()
        .strip_prefix("Queued message ")?
        .strip_suffix(&format!(" for thread {thread}."))?;
    Uuid::try_parse(id).ok().filter(|id| !id.is_nil())
}

// Older app-servers may lack the add method while the CLI already has
// 'queue'. Accept only a real receipt for this thread, never invent an ID.
pub(super) async fn legacy_queue(
    program: &Path,
    id: Uuid,
    text: &str,
) -> Result<Uuid, &'static str> {
    let dir = Scratch::create()?;
    let mut child = command(program, &dir.0)
        .args(queue_args(id, text))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "未能启动 Codex CLI。")?;
    let mut receipt = Vec::new();
    child
        .stdout
        .take()
        .ok_or(ADD_UNCERTAIN)?
        .take(4096)
        .read_to_end(&mut receipt)
        .await
        .map_err(|_| ADD_UNCERTAIN)?;
    if !child.wait().await.is_ok_and(|status| status.success()) {
        return Err(ADD_UNCERTAIN);
    }
    legacy_id(id, &receipt).ok_or(ADD_UNCERTAIN)
}

fn thread_title(thread: &Value, id: Uuid) -> Result<String, &'static str> {
    if thread["id"] != id.to_string() {
        return Err(READ_FAILED);
    }
    Ok(["name", "preview"]
        .iter()
        .filter_map(|field| thread[*field].as_str()?.trim().lines().next())
        .find(|s| !s.is_empty())
        .unwrap_or("Codex")
        .chars()
        .take(80)
        .collect())
}

#[derive(Debug, PartialEq)]
pub(super) enum Failure {
    Unsupported,
    UnsupportedDeferImages,
    MissingSubmission,
    Rejected,
    ReplyTooLarge,
    Interrupted,
}

// Only discard the *requested read result*. A server request can use the
// very same ID. Fail closed on unknown envelopes, notifications and writes.
fn result_prefix(id: u64, bytes: &[u8]) -> bool {
    bytes.starts_with(format!(r#"{{"id":{id},"result":{{"#).as_bytes())
}

fn is_read_result(method: &str, id: u64, bytes: &[u8]) -> bool {
    matches!(
        method,
        "thread/turns/list" | "thread/items/list" | "thread/queue/list" | "thread/images/read"
    ) && result_prefix(id, bytes)
}

// The executor only uses the ID of an echoed user message to acknowledge
// its receipt. The original input stays in Codex. Never project an approval,
// a tool request, a file change, or a write response.
fn is_user_echo(frame: &Value) -> bool {
    frame.get("id").is_none()
        && frame.get("result").is_none()
        && frame.get("error").is_none()
        && matches!(
            frame["method"].as_str(),
            Some("item/started" | "item/completed")
        )
        && frame["params"]["item"]["type"] == "userMessage"
}

fn result(mut frame: Value, method: &str) -> Result<Value, Failure> {
    // Some versions use serde's unknown-method diagnostic rather than -32601.
    // Don't treat bad parameters, incomplete frames or timeouts as safe to retry.
    if let Some(error) = frame.get("error") {
        if frame.get("result").is_some() {
            return Err(Failure::Interrupted);
        }
        let code = error["code"].as_i64();
        let diagnostic = error["message"].as_str().unwrap_or_default();
        if code == Some(-32600) && diagnostic.starts_with("queued submission not found: ") {
            return Err(Failure::MissingSubmission);
        }
        if method == "thread/turns/list"
            && matches!(code, Some(-32600 | -32602))
            && diagnostic.contains("deferImages")
        {
            return Err(Failure::UnsupportedDeferImages);
        }
        let missing = code == Some(-32601)
            || (code == Some(-32600)
                && diagnostic
                    .starts_with(&format!("Invalid request: unknown variant `{method}`,")));
        return Err(if missing {
            Failure::Unsupported
        } else {
            Failure::Rejected
        });
    }
    frame
        .get_mut("result")
        .map(Value::take)
        .ok_or(Failure::Interrupted)
}

// A writer can receive turn notifications and server requests before the
// response to resume, settings verification or queue/add. Keep their order
// until Owner takes over. Ordinary readers never buffer server requests.
#[derive(Default)]
struct WriterEvents {
    frames: VecDeque<Value>,
    bytes: u64,
}

impl WriterEvents {
    fn push(&mut self, mut frame: Value, mut size: u64) -> Result<(), Failure> {
        // The two echoes can each fit the frame budget but exceed it together
        // before the reply to queue/add arrives.
        if is_user_echo(&frame) {
            frame["params"]["item"]["content"] = json!([]);
            size = serde_json::to_vec(&frame)
                .map_err(|_| Failure::Interrupted)?
                .len() as u64;
        }
        if size > MAX_FRAME - self.bytes || self.frames.len() >= 1024 {
            return Err(Failure::Interrupted);
        }
        self.bytes += size;
        self.frames.push_back(frame);
        Ok(())
    }

    fn started(&self, thread: Uuid) -> bool {
        let id = thread.to_string();
        self.frames.iter().any(|frame| {
            let params = &frame["params"];
            params["threadId"] == id
                && match frame["method"].as_str() {
                    Some("thread/queue/changed" | "turn/started") => true,
                    Some("thread/status/changed") => params["status"]["type"] == "active",
                    _ => false,
                }
        })
    }
}

pub(super) struct Client {
    pub(super) program: PathBuf,
    pub(super) scoped_lists: bool,
    pub(super) narrow_queue: Option<Uuid>,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    frame: Vec<u8>,
    omissions: u8,
    previews: HashSet<u64>,
    child: Child,
    _dir: Scratch,
    sequence: u64,
    events: Option<WriterEvents>,
}

impl Client {
    pub(super) async fn open(program: &Path) -> Result<Self, &'static str> {
        let dir = Scratch::create()?;
        let mut child = command(program, &dir.0)
            .args(["app-server", "--listen", "stdio://"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| UNAVAILABLE)?;
        let mut server = Self {
            program: program.to_owned(),
            input: child.stdin.take().ok_or(UNAVAILABLE)?,
            output: BufReader::new(child.stdout.take().ok_or(UNAVAILABLE)?),
            frame: Vec::new(),
            omissions: 0,
            previews: HashSet::new(),
            child,
            _dir: dir,
            sequence: 0,
            scoped_lists: false,
            narrow_queue: None,
            events: None,
        };
        let initialized = server.request("initialize", json!({
            "capabilities": {"experimentalApi":true},
            "clientInfo": {"name":"vibe_logisim","title":"Vibe Logisim","version":env!("CARGO_PKG_VERSION")}
        })).await.map_err(|_| VERSION)?;
        if !initialized.is_object() {
            return Err(VERSION);
        }
        server.scoped_lists = super::search::supports_scoped_lists(&initialized);
        server
            .send(&json!({"method":"initialized"}))
            .await
            .map_err(|_| READ_FAILED)?;
        Ok(server)
    }

    pub(super) async fn send(&mut self, value: &Value) -> Result<(), Failure> {
        if self.frame.len() as u64 > MAX_FRAME {
            return Err(Failure::Interrupted);
        }
        let mut bytes = serde_json::to_vec(value).map_err(|_| Failure::Interrupted)?;
        bytes.push(b'\n');
        self.input
            .write_all(&bytes)
            .await
            .map_err(|_| Failure::Interrupted)
    }

    pub(super) fn defer_writer_events(&mut self) {
        self.events = Some(WriterEvents::default());
    }

    pub(super) fn started(&self, thread: Uuid) -> bool {
        self.events
            .as_ref()
            .is_some_and(|events| events.started(thread))
    }

    pub(super) async fn receive(&mut self) -> Result<Value, Failure> {
        if let Some(frame) = self.events.as_mut().and_then(|e| e.frames.pop_front()) {
            return Ok(frame);
        }
        Ok(self.read_frame().await?.0)
    }

    fn omit_echo_or_preview_image(&mut self) -> bool {
        let bytes = &self.frame;
        if self.omissions >= 16
            || !(bytes.starts_with(br#"{"method":"item/started","params":{"#)
                || bytes.starts_with(br#"{"method":"item/completed","params":{"#)
                || self.previews.iter().any(|id| result_prefix(*id, bytes)))
            || !super::pictures::omit_image_data(&mut self.frame)
        {
            return false;
        }
        self.omissions += 1;
        true
    }

    // read_until keeps partial bytes when a control message wins select!.
    // The omission count must survive that cancellation too. A writer may be
    // checking the queue head concurrently with a native dequeue and stop.
    async fn read_frame(&mut self) -> Result<(Value, u64), Failure> {
        if self.frame.len() as u64 > MAX_FRAME {
            return Err(Failure::Interrupted);
        }
        while self.frame.last() != Some(&b'\n') {
            (&mut self.output)
                .take(MAX_FRAME + 1 - self.frame.len() as u64)
                .read_until(b'\n', &mut self.frame)
                .await
                .map_err(|_| Failure::Interrupted)?;
            if self.frame.len() as u64 > MAX_FRAME {
                // Only strip inline bytes from a single preview or a user
                // message echo. Check the complete envelope again below.
                if !self.omit_echo_or_preview_image() {
                    return Err(Failure::Interrupted);
                }
            } else if self.frame.last() != Some(&b'\n') {
                return Err(Failure::Interrupted);
            }
        }
        let frame: Value = serde_json::from_slice(&self.frame).map_err(|_| Failure::Interrupted)?;
        let preview = frame.get("method").is_none()
            && frame["id"]
                .as_u64()
                .is_some_and(|id| self.previews.remove(&id));
        if self.omissions > 0
            && !is_user_echo(&frame)
            && !(preview && frame["result"].is_object() && frame.get("error").is_none())
        {
            return Err(Failure::Interrupted);
        }
        let size = self.frame.len() as u64;
        self.frame.clear();
        self.omissions = 0;
        Ok((frame, size))
    }

    // Do not allocate the rest of a large page. The caller's deadline
    // includes draining the line. EOF is not a frame boundary.
    async fn finish_line(&mut self) -> Result<(), Failure> {
        if self.frame.last() != Some(&b'\n') {
            loop {
                let bytes = self
                    .output
                    .fill_buf()
                    .await
                    .map_err(|_| Failure::Interrupted)?;
                if bytes.is_empty() {
                    return Err(Failure::Interrupted);
                }
                let end = bytes.iter().position(|byte| *byte == b'\n');
                let count = end.map_or(bytes.len(), |i| i + 1);
                self.output.consume(count);
                if end.is_some() {
                    break;
                }
            }
        }
        self.frame.clear();
        self.omissions = 0;
        Ok(())
    }

    pub(super) async fn close(mut self) {
        drop(self.input);
        drop(self.output);
        if !matches!(
            tokio::time::timeout(std::time::Duration::from_secs(2), self.child.wait()).await,
            Ok(Ok(_))
        ) {
            let _ = self.child.kill().await;
        }
    }

    pub(super) async fn begin(&mut self, method: &str, params: Value) -> Result<u64, Failure> {
        self.sequence += 1;
        // Both request() and the event-driven writer use these reads. Keep
        // their IDs even if turn/started makes a pending head check obsolete.
        if params["limit"] == 1
            && (method == "thread/queue/list"
                || (method == "thread/turns/list" && params["itemsView"] != "notLoaded"))
        {
            if self.previews.len() >= 1024 {
                return Err(Failure::Interrupted);
            }
            self.previews.insert(self.sequence);
        }
        self.send(&json!({"id": self.sequence, "method":method, "params":params}))
            .await?;
        Ok(self.sequence)
    }

    pub(super) async fn request(&mut self, method: &str, params: Value) -> Result<Value, Failure> {
        let request = self.begin(method, params).await?;
        loop {
            let (frame, size) = match self.read_frame().await {
                Err(Failure::Interrupted)
                    if self.frame.len() as u64 > MAX_FRAME
                        && is_read_result(method, request, &self.frame) =>
                {
                    self.finish_line().await?;
                    self.previews.remove(&request);
                    return Err(Failure::ReplyTooLarge);
                }
                result => result?,
            };
            // Server requests have their own ID sequence. Never grant an
            // approval or send an answer to a tool request from a reader.
            if frame.get("method").is_some() {
                if let Some(events) = &mut self.events {
                    events.push(frame, size)?;
                } else if let Some(id) = frame.get("id") {
                    self.send(
                        &json!({"id":id, "error":{"code":-32601,"message":"Unsupported request"}}),
                    )
                    .await?;
                }
            } else if frame["id"] == request {
                // Never expose raw diagnostics, paths or request data to the UI.
                return result(frame, method);
            }
        }
    }

    // A paginated turn summary contains the final answer only. Fetch its
    // items in order, asking Codex to keep image bytes and tool outputs on
    // disk. Deferring outputs requires scoping the request to a single turn.
    async fn load_items(&mut self, id: Uuid, page: &mut Value) -> Result<(), Failure> {
        let mut remaining = MAX_FRAME;
        for turn in page["data"].as_array_mut().ok_or(Failure::Interrupted)? {
            let turn_id = turn["id"].as_str().ok_or(Failure::Interrupted)?;
            let mut params = json!({
                "threadId":id, "turnId":turn_id, "sortDirection":"asc", "limit":100,
                "deferImages":true, "deferOutput":{"commandExecution":true, "mcpToolCall":true}
            });
            let mut items = Vec::new();
            loop {
                let mut result = match self.request("thread/items/list", params.clone()).await {
                    Err(Failure::ReplyTooLarge) if params["limit"] != 1 => {
                        params["limit"] = json!(1);
                        continue;
                    }
                    result => result?,
                };
                let rows = result["data"].as_array_mut().ok_or(Failure::Interrupted)?;
                for entry in rows {
                    if entry["turnId"] != turn_id {
                        return Err(Failure::Interrupted);
                    }
                    if matches!(
                        entry["item"]["type"].as_str(),
                        Some("userMessage" | "agentMessage")
                    ) {
                        let item = entry["item"].take();
                        remaining = remaining
                            .checked_sub(item.to_string().len() as u64)
                            .ok_or(Failure::ReplyTooLarge)?;
                        items.push(item);
                    }
                }
                let Some(cursor) = result["nextCursor"].as_str() else {
                    break;
                };
                if params["cursor"] == cursor {
                    return Err(Failure::Interrupted);
                }
                params["cursor"] = json!(cursor);
            }
            turn["items"] = Value::Array(items);
        }
        Ok(())
    }

    pub(super) async fn read(
        &mut self,
        id: Uuid,
        cursor: Option<String>,
    ) -> Result<Transcript, &'static str> {
        let meta = self
            .request(
                "thread/read",
                json!({"threadId": id, "includeTurns": false}),
            )
            .await
            .map_err(|_| READ_FAILED)?;
        let title = thread_title(&meta["thread"], id)?;
        // Retain turn pagination. Legacy histories have no per-turn item
        // reader and need the full view, which can inline large attachments.
        let ids = super::MessageIds::for_thread(&meta["thread"]);
        let mut separate = meta["thread"]["historyMode"] == "paginated";
        let mut params = json!({
            "threadId": id, "limit": 12, "cursor": cursor,
            "sortDirection": "desc", "itemsView": if separate { "notLoaded" } else { "full" },
            "deferImages":true
        });
        let mut result = loop {
            match self.request("thread/turns/list", params.clone()).await {
                Ok(mut page) if separate => match self.load_items(id, &mut page).await {
                    Ok(()) => break transcript(title, page, ids)?,
                    Err(Failure::ReplyTooLarge) if params["limit"] != 1 => {
                        params["limit"] = json!(1);
                    }
                    Err(Failure::Unsupported | Failure::Rejected | Failure::ReplyTooLarge) => {
                        separate = false;
                        params["itemsView"] = json!("full");
                    }
                    Err(_) => return Err(READ_FAILED),
                },
                Ok(page) if params["itemsView"] == "notLoaded" => {
                    break super::omitted_turn(title, page)?;
                }
                Ok(page) => break transcript(title, page, ids)?,
                Err(Failure::UnsupportedDeferImages) if params.get("deferImages").is_some() => {
                    params.as_object_mut().unwrap().remove("deferImages");
                }
                Err(Failure::ReplyTooLarge) if params["limit"] != 1 => params["limit"] = json!(1),
                Err(Failure::ReplyTooLarge)
                    if params["itemsView"] == "full"
                        && matches!(ids, super::MessageIds::Native) =>
                {
                    // Summaries preserve native IDs. A legacy summary would
                    // renumber the last answer as the first visible step.
                    params["itemsView"] = json!("summary");
                }
                Err(Failure::ReplyTooLarge) if params["itemsView"] != "notLoaded" => {
                    params = json!({
                        "threadId":id, "limit":1, "cursor":cursor,
                        "sortDirection":"desc", "itemsView":"notLoaded"
                    });
                }
                Err(Failure::Unsupported) => return Err(VERSION),
                Err(_) => return Err(READ_FAILED),
            }
        };
        result.settings = super::choice::Choice::read(&meta["thread"]);
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notice_a_racing_dequeue_even_before_the_turn_starts() {
        let id = Uuid::new_v4();
        let mut events = WriterEvents::default();
        for method in ["thread/settings/updated", "thread/status/changed"] {
            events
                .push(
                    json!({"method":method, "params":{"threadId":id,"status":{"type":"idle"}}}),
                    64,
                )
                .unwrap();
        }
        assert!(!events.started(id));
        events
            .push(
                json!({"method":"thread/queue/changed", "params":{"threadId":id}}),
                64,
            )
            .unwrap();
        assert!(events.started(id));
        assert!(!events.started(Uuid::new_v4()));
        assert_eq!(events.push(json!({}), MAX_FRAME), Err(Failure::Interrupted));
    }

    #[cfg(unix)]
    fn scripted_client(script: &str) -> Client {
        let mut child = Command::new("/bin/sh")
            .args(["-c", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        Client {
            program: "/bin/sh".into(),
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            frame: Vec::new(),
            omissions: 0,
            previews: HashSet::new(),
            child,
            _dir: Scratch::create().unwrap(),
            sequence: 0,
            scoped_lists: false,
            narrow_queue: None,
            events: None,
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_approval_can_precede_the_receipt_and_reuse_its_rpc_id() {
        let mut client = scripted_client(
            r#"read -r request
cat <<'END'
{"method":"turn/started","params":{"threadId":"one"}}
{"method":"item/commandExecution/requestApproval","id":1,"params":{"threadId":"one"}}
{"id":1,"result":{"queuedSubmission":{"id":"queued"}}}
{"method":"turn/completed","params":{"threadId":"one"}}
END"#,
        );
        client.defer_writer_events();
        let result = client.request("thread/queue/add", json!({})).await.unwrap();
        assert_eq!(result["queuedSubmission"]["id"], "queued");
        assert_eq!(client.receive().await.unwrap()["method"], "turn/started");
        let approval = client.receive().await.unwrap();
        assert_eq!(approval["method"], "item/commandExecution/requestApproval");
        assert_eq!(approval["id"], 1);
        assert_eq!(client.receive().await.unwrap()["method"], "turn/completed");
        client.close().await;
    }

    #[test]
    fn only_a_matching_read_response_may_be_discarded() {
        let reply = br#"{"id":5,"result":{"data":["#;
        assert!(is_read_result("thread/queue/list", 5, reply));
        assert!(!is_read_result("thread/turns/list", 6, reply));
        for method in [
            "thread/queue/add",
            "thread/queue/delete",
            "thread/queue/update",
            "thread/resume",
        ] {
            assert!(!is_read_result(method, 5, reply));
        }
        assert!(!is_read_result(
            "thread/queue/list",
            5,
            br#"{"id":5,"method":"item/commandExecution/requestApproval"}"#
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn oversized_queue_page_restarts_at_same_cursor_and_drains_before_next_read() {
        let mut client = scripted_client(
            r#"
read -r request
case "$request" in *'"limit":24'*) ;; *) exit 1;; esac
echo '{"id":1,"result":{"data":[{"id":"a","input":[]}],"nextCursor":"page2"}}'
read -r request
case "$request" in *'"cursor":"page2"'*) ;; *) exit 2;; esac
printf '{"id":2,"result":{"data":["%8388608s"]}}\n' ''
read -r request
case "$request" in *'"limit":1,'*) ;; *) exit 3;; esac
case "$request" in *'"cursor":"page2"'*) ;; *) exit 4;; esac
echo '{"id":3,"result":{"data":[{"id":"b","input":[]}],"nextCursor":"page3"}}'
read -r request
case "$request" in *'"cursor":"page3"'*) ;; *) exit 5;; esac
echo '{"id":4,"result":{"data":[{"id":"c","input":[]}],"nextCursor":null}}'
read -r request
case "$request" in *'"limit":1,'*) ;; *) exit 6;; esac
echo '{"id":5,"result":{"data":[],"nextCursor":null}}'
"#,
        );
        let thread = Uuid::new_v4();
        let entries = client.queue_list(thread).await.unwrap().unwrap();
        assert_eq!(
            entries.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
            ["a", "b", "c"]
        );
        assert!(client.queue_list(thread).await.unwrap().unwrap().is_empty());
        assert!(client.narrow_queue.is_none());
        client.close().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn one_large_message_can_still_be_withdrawn_by_its_original_id() {
        let mut client = scripted_client(
            r#"
read -r request
printf '{"id":1,"result":{"data":[{"id":"only","input":[{"type":"image","url":"data:image/png;base64,'
printf '%8913334s' '' | tr ' ' A
printf '"},{"type":"text","text":"original"}],"clientUserMessageId":"client"}],"nextCursor":null}}\n'
read -r request
case "$request" in *'"method":"thread/queue/delete"'*'"queuedSubmissionId":"only"'*) ;; *) exit 1;; esac
echo '{"id":2,"result":{"deleted":true}}'
"#,
        );
        let thread = Uuid::new_v4();
        let item = client.queue_head(thread).await.unwrap().unwrap();
        assert_eq!(item.client_id.as_deref(), Some("client"));
        let entry = serde_json::to_value(&item).unwrap();
        assert_eq!(entry["text"], "〔图片〕\noriginal");
        assert_eq!(entry["editable"], false);
        client.queue_delete(thread, &item.id).await.unwrap();
        client.close().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn writer_can_match_a_large_head_even_if_the_turn_starts_before_its_reply() {
        let mut client = scripted_client(
            r#"
read -r request
echo '{"method":"turn/started","params":{"threadId":"t","turn":{"id":"turn"}}}'
echo '{"id":1,"method":"item/commandExecution/requestApproval","params":{}}'
printf '{"id":1,"result":{"data":[{"id":"old","input":[{"type":"image","url":"data:image/png;base64,'
printf '%8913334s' '' | tr ' ' A
printf '"}],"clientUserMessageId":"original"}],"nextCursor":null}}\n'
for stage in started completed; do
    printf '{"method":"item/%s","params":{"item":{"type":"userMessage","content":[' "$stage"
    printf '{"type":"image","url":"data:image/png;base64,'
    printf '%4541132s' '' | tr ' ' B
    printf '"},{"type":"image","url":"data:image/png;base64,'
    printf '%4541132s' '' | tr ' ' C
    printf '"}],"clientId":"original"},"threadId":"t","turnId":"turn"}}\n'
done
echo '{"method":"turn/completed","params":{"turn":{"id":"turn","status":"completed"}}}'
"#,
        );
        let read = client
            .begin("thread/queue/list", json!({"limit":1}))
            .await
            .unwrap();
        assert_eq!(client.receive().await.unwrap()["method"], "turn/started");
        assert_eq!(
            client.receive().await.unwrap()["method"],
            "item/commandExecution/requestApproval"
        );
        let head = client.receive().await.unwrap();
        assert_eq!(head["id"], read);
        assert_eq!(head["result"]["data"][0]["id"], "old");
        assert_eq!(head["result"]["data"][0]["clientUserMessageId"], "original");
        assert!(client.previews.is_empty());
        for method in ["item/started", "item/completed"] {
            let frame = client.receive().await.unwrap();
            assert_eq!(frame["method"], method);
            assert_eq!(frame["params"]["item"]["clientId"], "original");
            assert_eq!(frame["params"]["turnId"], "turn");
            assert_eq!(frame["params"]["threadId"], "t");
        }
        assert_eq!(client.receive().await.unwrap()["method"], "turn/completed");
        assert_eq!(client.sequence, 1);
        client.close().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_large_write_or_request_never_becomes_a_projected_notification() {
        for prefix in [
            r#"{"id":1,"result":{"queuedSubmission":{"#,
            r#"{"method":"item/started","params":{"item":{"type":"fileChange","#,
            r#"{"method":"item/started","params":{"item":{"type":"userMessage","#,
        ] {
            let suffix = if prefix.contains("userMessage") {
                r#""}},"id":1}"#
            } else {
                r#""}}}"#
            };
            let mut client = scripted_client(&format!(
                r#"read -r request
printf '%s' '{prefix}"url":"data:image/png;base64,'
printf '%8913334s' '' | tr ' ' A
echo '{suffix}'"#
            ));
            assert_eq!(
                client.request("thread/queue/add", json!({})).await,
                Err(Failure::Interrupted)
            );
            assert_eq!(client.sequence, 1);
            client.close().await;
        }
    }

    #[test]
    fn user_echoes_waiting_for_a_receipt_do_not_buffer_the_same_images_twice() {
        let mut events = WriterEvents::default();
        for method in ["item/started", "item/completed"] {
            let frame = json!({"method":method, "params":{
                "item":{"type":"userMessage","clientId":"client","content":[{"type":"image","url":"original"}]}
            }});
            events.push(frame, MAX_FRAME / 2 + 1).unwrap();
        }
        assert_eq!(events.frames.len(), 2);
        for frame in events.frames {
            assert_eq!(frame["params"]["item"]["clientId"], "client");
            assert_eq!(frame["params"]["item"]["content"], json!([]));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn truncated_page_is_not_retryable_or_a_write_boundary() {
        let mut client = scripted_client(
            r#"
read -r request
printf '{"id":1,"result":{"data":["%8388608s' ''
"#,
        );
        assert_eq!(
            client.request("thread/queue/list", json!({})).await,
            Err(Failure::Interrupted)
        );
        assert_eq!(client.sequence, 1);
        assert_eq!(client.send(&json!({})).await, Err(Failure::Interrupted));
        client.close().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn paginated_history_keeps_each_public_step_and_defers_attachments() {
        let mut client = scripted_client(
            r#"
read -r request
echo '{"id":1,"result":{"thread":{"id":"a1111111-1111-4111-8111-111111111111","historyMode":"paginated"}}}'
read -r request
case "$request" in *'"itemsView":"notLoaded"'*) ;; *) exit 1;; esac
echo '{"id":2,"result":{"data":[{"id":"t","items":[]}],"nextCursor":"older"}}'
read -r request
case "$request" in *'"thread/items/list"'*'"deferImages":true'*'"deferOutput"'*'"turnId":"t"'*) ;; *) exit 2;; esac
echo '{"id":3,"result":{"data":[{"turnId":"t","item":{"type":"userMessage","id":"u","content":[{"type":"image","imageRef":{"turnId":"t","itemId":"u","index":0}}]}},{"turnId":"t","item":{"type":"agentMessage","phase":"commentary","id":"a","text":"step"}},{"turnId":"t","item":{"type":"reasoning","text":"hidden"}}],"nextCursor":"more"}}'
read -r request
case "$request" in *'"cursor":"more"'*) ;; *) exit 3;; esac
echo '{"id":4,"result":{"data":[{"turnId":"t","item":{"type":"commandExecution","aggregatedOutput":"hidden"}},{"turnId":"t","item":{"type":"agentMessage","phase":"commentary","id":"b","text":"step"}},{"turnId":"t","item":{"type":"agentMessage","phase":"final_answer","id":"c","text":"done"}}]}}'
"#,
        );
        let id = Uuid::parse_str("a1111111-1111-4111-8111-111111111111").unwrap();
        let view = client.read(id, None).await.unwrap();
        assert_eq!(view.next_cursor.as_deref(), Some("older"));
        let result = serde_json::to_value(&view.messages).unwrap();
        assert_eq!(result[0]["images"][0]["itemId"], "u");
        assert_eq!(
            result.as_array().unwrap()[1..],
            [
                json!({"id":"a","turnId":"t","role":"assistant","commentary":true,"text":"step"}),
                json!({"id":"b","turnId":"t","role":"assistant","commentary":true,"text":"step"}),
                json!({"id":"c","turnId":"t","role":"assistant","text":"done"}),
            ]
        );
        client.close().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn without_an_item_reader_retry_the_same_turn_page_in_full() {
        let mut client = scripted_client(
            r#"
read -r request
echo '{"id":1,"result":{"thread":{"id":"a1111111-1111-4111-8111-111111111111","historyMode":"paginated"}}}'
read -r request
echo '{"id":2,"result":{"data":[{"id":"t","items":[]}]}}'
read -r request
case "$request" in *'"thread/items/list"'*) ;; *) exit 1;; esac
echo '{"id":3,"error":{"code":-32601,"message":"method not found"}}'
read -r request
case "$request" in *'"cursor":"prev"'*'"itemsView":"full"'*) ;; *) exit 2;; esac
echo '{"id":4,"result":{"data":[{"id":"t","items":[{"type":"agentMessage","id":"a","phase":"commentary","text":"working"},{"type":"agentMessage","id":"b","text":"done"}]}]}}'
"#,
        );
        let id = Uuid::parse_str("a1111111-1111-4111-8111-111111111111").unwrap();
        let view = client.read(id, Some("prev".into())).await.unwrap();
        assert_eq!(view.messages.len(), 2);
        assert_eq!(view.messages[0].id, "a");
        assert!(view.messages[0].commentary);
        assert_eq!(view.messages[1].id, "b");
        client.close().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_mismatched_item_page_cannot_attach_text_to_another_turn() {
        let mut client = scripted_client(
            r#"
read -r request
echo '{"id":1,"result":{"data":[{"turnId":"other","item":{"type":"agentMessage","id":"a","text":"wrong turn"}}]}}'
"#,
        );
        let mut page = json!({"data":[{"id":"t","items":[]}]});
        assert_eq!(
            client.load_items(Uuid::new_v4(), &mut page).await,
            Err(Failure::Interrupted)
        );
        assert_eq!(page["data"][0]["items"], json!([]));
        client.close().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn legacy_history_matches_live_steps_despite_renumbered_items() {
        let mut client = scripted_client(
            r#"
read -r request
echo '{"id":1,"result":{"thread":{"id":"a1111111-1111-4111-8111-111111111111","historyMode":"legacy"}}}'
read -r request
case "$request" in *'"itemsView":"full"'*) ;; *) exit 1;; esac
echo '{"id":2,"result":{"data":[{"id":"later","items":[{"type":"agentMessage","id":"item-6","text":"step"}]},{"id":"first","items":[{"type":"agentMessage","id":"item-2","text":"step"},{"type":"agentMessage","id":"item-3","text":" "},{"type":"agentMessage","id":"item-4","text":"done"}]}]}}'
"#,
        );
        let id = Uuid::parse_str("a1111111-1111-4111-8111-111111111111").unwrap();
        let view = client.read(id, None).await.unwrap();
        assert_eq!(
            view.messages
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            [
                "assistant:first:0",
                "assistant:first:1",
                "assistant:later:0"
            ]
        );
        client.close().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn oversized_inline_turn_keeps_both_sides_of_the_conversation() {
        let mut client = scripted_client(
            r#"
read -r request
echo '{"id":1,"result":{"thread":{"id":"a1111111-1111-4111-8111-111111111111","name":"original"}}}'
read -r request
echo '{"id":2,"error":{"code":-32602,"message":"unknown field deferImages"}}'
read -r request
case "$request" in *'"deferImages"'*) exit 1;; esac
printf '{"id":3,"result":{"data":["%8388608s"]}}\n' ''
read -r request
case "$request" in *'"limit":1,'*) ;; *) exit 2;; esac
printf '{"id":4,"result":{"data":[{"id":"turn","items":[{"id":"one","type":"userMessage","content":[{"type":"image","url":"data:image/png;base64,'
printf '%8913334s' '' | tr ' ' A
printf '"},{"type":"text","text":"question"}]},{"id":"two","type":"agentMessage","text":"answer"}]}],"nextCursor":"prev"}}\n'
"#,
        );
        let id = Uuid::parse_str("a1111111-1111-4111-8111-111111111111").unwrap();
        let view = client.read(id, None).await.unwrap();
        assert_eq!(view.next_cursor.as_deref(), Some("prev"));
        assert_eq!(view.messages.len(), 2);
        assert_eq!(view.messages[0].text, "question");
        assert_eq!(
            serde_json::to_value(&view.messages[0].images).unwrap(),
            json!([null])
        );
        assert_eq!(view.messages[1].text, "answer");
        client.close().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn oversized_legacy_turn_never_mistakes_the_final_summary_for_the_first_message() {
        let mut client = scripted_client(
            r#"
read -r request
echo '{"id":1,"result":{"thread":{"id":"a1111111-1111-4111-8111-111111111111","name":"original","historyMode":"legacy"}}}'
read -r request
case "$request" in *'"itemsView":"full"'*) ;; *) exit 1;; esac
printf '{"id":2,"result":{"data":["%8388608s"]}}\n' ''
read -r request
case "$request" in *'"limit":1,'*) ;; *) exit 2;; esac
printf '{"id":3,"result":{"data":["%8388608s"]}}\n' ''
read -r request
case "$request" in *'"itemsView":"notLoaded"'*) ;; *) exit 3;; esac
echo '{"id":4,"result":{"data":[{"id":"large","items":[]}],"nextCursor":"older"}}'
"#,
        );
        let id = Uuid::parse_str("a1111111-1111-4111-8111-111111111111").unwrap();
        let view = client.read(id, None).await.unwrap();
        assert_eq!(view.title, "original");
        assert_eq!(view.next_cursor.as_deref(), Some("older"));
        assert_eq!(view.messages.len(), 1);
        assert_eq!(view.messages[0].role, "notice");
        assert_eq!(view.messages[0].id, "omitted:large");
        client.close().await;
    }

    #[test]
    fn only_return_metadata_for_the_requested_thread() {
        let id = Uuid::new_v4();
        let mut thread =
            json!({"id":id, "name":" ", "preview":"First line\nextra", "path":"private"});
        assert_eq!(thread_title(&thread, id).unwrap(), "First line");
        thread["name"] = json!("Renamed");
        assert_eq!(thread_title(&thread, id).unwrap(), "Renamed");
        assert_eq!(thread_title(&thread, Uuid::new_v4()), Err(READ_FAILED));
        assert_eq!(thread_title(&json!({"id":id}), id).unwrap(), "Codex");
    }

    #[test]
    fn message_is_always_one_literal_argument() {
        let id = Uuid::new_v4();
        let message = "--resume\n--thread=other \" $(false)";
        assert_eq!(
            queue_args(id, message),
            [
                "queue",
                "--thread",
                &id.to_string(),
                &format!("--message={message}")
            ]
        );
    }

    #[test]
    fn legacy_queue_needs_an_unknown_method_and_a_matching_receipt() {
        let method = "thread/queue/add";
        let error = |code: i64, message: &str| {
            result(json!({"error": { "code":code, "message":message }}), method)
        };
        assert_eq!(error(-32601, "Method not found"), Err(Failure::Unsupported));
        assert_eq!(
            error(
                -32600,
                "Invalid request: unknown variant `thread/queue/add`, expected something else"
            ),
            Err(Failure::Unsupported)
        );
        assert_eq!(
            error(
                -32600,
                "Invalid request: unknown variant `text`, expected another input"
            ),
            Err(Failure::Rejected)
        );
        assert_eq!(result(json!({}), method), Err(Failure::Interrupted));
        assert_eq!(
            result(json!({"error":{"code":-32601},"result":{}}), method),
            Err(Failure::Interrupted)
        );
        assert_eq!(
            error(-32600, "queued submission not found: one"),
            Err(Failure::MissingSubmission)
        );
        let thread = Uuid::new_v4();
        let item = Uuid::new_v4();
        let receipt = format!("Queued message {item} for thread {thread}.\r\n");
        assert_eq!(legacy_id(thread, receipt.as_bytes()), Some(item));
        assert_eq!(legacy_id(Uuid::new_v4(), receipt.as_bytes()), None);
        assert_eq!(legacy_id(thread, b"OK"), None);
    }
}
