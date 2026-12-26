//! Native Codex stdio transport. Pooled readers and per-thread writers have
//! separate processes. Only a writer handles interactive server requests.
use super::{Transcript, VERSION, discovery::UNAVAILABLE, queue::ADD_UNCERTAIN, transcript};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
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
    MissingSubmission,
    Rejected,
    Interrupted,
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
    fn push(&mut self, frame: Value, size: u64) -> Result<(), Failure> {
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
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    frame: Vec<u8>,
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
            child,
            _dir: dir,
            sequence: 0,
            scoped_lists: false,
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

    // read_until keeps partial bytes when a control message wins select!.
    // Preserve those bytes and the same total frame limit on the next read.
    async fn read_frame(&mut self) -> Result<(Value, u64), Failure> {
        (&mut self.output)
            .take(MAX_FRAME + 1 - self.frame.len() as u64)
            .read_until(b'\n', &mut self.frame)
            .await
            .map_err(|_| Failure::Interrupted)?;
        if self.frame.last() != Some(&b'\n') || self.frame.len() as u64 > MAX_FRAME {
            return Err(Failure::Interrupted);
        }
        let frame = serde_json::from_slice(&self.frame).map_err(|_| Failure::Interrupted)?;
        let size = self.frame.len() as u64;
        self.frame.clear();
        Ok((frame, size))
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
        self.send(&json!({"id": self.sequence, "method":method, "params":params}))
            .await?;
        Ok(self.sequence)
    }

    pub(super) async fn request(&mut self, method: &str, params: Value) -> Result<Value, Failure> {
        let request = self.begin(method, params).await?;
        loop {
            let (frame, size) = self.read_frame().await?;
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
        // No turn status is authoritative outside the original runtime.
        let page = self
            .request(
                "thread/turns/list",
                json!({
                    "threadId": id, "limit": 12, "cursor": cursor,
                    "sortDirection": "desc", "itemsView": "summary"
                }),
            )
            .await
            .map_err(|_| VERSION)?;
        let mut result = transcript(title, page)?;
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
    #[tokio::test]
    async fn an_approval_can_precede_the_receipt_and_reuse_its_rpc_id() {
        let mut child = Command::new("/bin/sh")
            .args([
                "-c",
                r#"read -r request
cat <<'END'
{"method":"turn/started","params":{"threadId":"one"}}
{"method":"item/commandExecution/requestApproval","id":1,"params":{"threadId":"one"}}
{"id":1,"result":{"queuedSubmission":{"id":"queued"}}}
{"method":"turn/completed","params":{"threadId":"one"}}
END"#,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut client = Client {
            program: "/bin/sh".into(),
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            frame: Vec::new(),
            child,
            _dir: Scratch::create().unwrap(),
            sequence: 0,
            scoped_lists: false,
            events: None,
        };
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
