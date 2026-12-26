//! Rendezvous and stdio client for a desktop on the same machine.
//! A standalone installation can attach without locating a desktop executable.
use crate::ipc;
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, BufRead, Write},
    path::PathBuf,
    time::Duration,
};
use tokio::time::timeout;
use uuid::Uuid;

pub const REQUEST: usize = 64 * 1024 * 1024;
const RESPONSE: usize = 256 * 1024 * 1024;
const DISCONNECTED: &str = "工作区已关闭或目标已改变，请重新连接。";

pub fn register(id: Uuid) -> io::Result<PathBuf> {
    let file = registry(true)?.join(id.to_string());
    fs::File::create_new(&file)?;
    Ok(file)
}

fn registry(create: bool) -> io::Result<PathBuf> {
    let base = std::env::var_os(if cfg!(windows) {
        "LOCALAPPDATA"
    } else {
        "HOME"
    })
    .map(PathBuf::from)
    .filter(|p| p.is_absolute())
    .ok_or(io::ErrorKind::NotFound)?;
    let path = base.join(".vibe-logisim").join("windows");
    if create {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(&path)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta = fs::symlink_metadata(&path)?;
        if !meta.is_dir() || meta.permissions().mode() & 0o077 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    Ok(path)
}

fn error(code: &str, message: &str) -> Value {
    json!({"error":{"code":code,"message":message}})
}

// An integration may have its own grant. Unscoped programs use only the
// user's explicit general SDK opt-in, even when sharing a registry.
fn hello(mut request: Value) -> Value {
    if let Ok(id) = std::env::var("VIBE_WORKSPACE_CONNECTION") {
        request["connection"] = Value::String(id);
    }
    request
}

async fn discover(key: Uuid, mut query: Value) -> io::Result<Option<Value>> {
    let mut pipe = ipc::connect(key).await?;
    let limit = if query["op"] == "change" {
        RESPONSE
    } else {
        REQUEST
    };
    query["key"] = json!(key);
    ipc::send(&mut pipe, &hello(query)).await?;
    ipc::receive(&mut pipe, limit).await
}

fn window_id(key: Uuid) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(key.as_bytes()))[..24].to_owned()
}

async fn windows(query: Value) -> io::Result<Vec<Value>> {
    let mut targets = vec![];
    let entries = match registry(false).and_then(fs::read_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(targets),
        Err(e) => return Err(e),
    };
    for file in entries.flatten() {
        let Ok(key) = file.file_name().to_string_lossy().parse::<Uuid>() else {
            continue;
        };
        match timeout(Duration::from_secs(3), discover(key, query.clone())).await {
            Ok(Ok(Some(mut target))) => {
                target["window"] = json!(window_id(key));
                targets.push(target);
            }
            Ok(Err(e))
                if matches!(
                    e.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) =>
            {
                // A crash may have left a regular empty marker in this private directory.
                if file.file_type().is_ok_and(|t| t.is_file())
                    && file.metadata().is_ok_and(|m| m.len() == 0)
                {
                    let _ = fs::remove_file(file.path());
                }
            }
            Ok(Ok(None)) => (),
            // Desktops predating references close unknown requests.
            Ok(Err(e)) if query["op"] != "windows" && e.kind() == io::ErrorKind::UnexpectedEof => {
                ()
            }
            Ok(Err(e)) => return Err(e),
            Err(_) => return Err(io::ErrorKind::TimedOut.into()),
        }
    }
    targets.sort_by_key(|t| t["window"].as_str().unwrap_or("").to_owned());
    Ok(targets)
}

async fn attach(mut target: Value) -> io::Result<ipc::Client> {
    let window = target["window"].take();
    target
        .as_object_mut()
        .ok_or(io::ErrorKind::InvalidInput)?
        .remove("window");
    let key = fs::read_dir(registry(false)?)?
        .flatten()
        .filter_map(|f| f.file_name().to_string_lossy().parse::<Uuid>().ok())
        .find(|id| window_id(*id) == window)
        .ok_or(io::ErrorKind::NotFound)?;
    let mut pipe = ipc::connect(key).await?;
    ipc::send(
        &mut pipe,
        &hello(json!({"op":"attach","key":key,"target":target})),
    )
    .await?;
    Ok(pipe)
}

fn permission_denied() -> Value {
    error(
        "ACCESS_DENIED",
        "当前进程无权连接本机工作台，无法据此判断电路访问开关的状态。仅对失败的只读查询，按客户端规则申请本次连接权限，获准后再查一次。无法申请、未获准或仍受限时请停止，勿重发写操作。",
    )
}

/// Language-neutral SDK transport. Same request/result envelope as file mode.
pub async fn client() -> io::Result<()> {
    let mut output = io::stdout().lock();
    let mut pipe: Option<ipc::Client> = None;
    for line in io::stdin().lock().lines() {
        let mut req: Value = serde_json::from_str(&line?)?;
        let versioned = match crate::envelope::check(&mut req) {
            Ok(v) => v,
            Err(error) => {
                writeln!(output, "{error}")?;
                output.flush()?;
                continue;
            }
        };
        let reply = if let Some(ref mut stream) = pipe {
            ipc::send(stream, &req).await?;
            ipc::receive::<Value>(stream, RESPONSE).await?
        } else if matches!(req["op"].as_str(), Some("windows" | "reference" | "change")) {
            let reference = req["op"] != "windows";
            let query = match req["op"].as_str() {
                Some("change") => json!({"op":"change","id":req["id"],"circuit":req["circuit"]}),
                Some("reference") => {
                    json!({"op":"reference","id":req["id"],"image":req["image"]==true})
                }
                _ => json!({"op":"windows"}),
            };
            match windows(query).await {
                Ok(mut data) if reference => match data.len() {
                    1 => json!({"result":data.pop().unwrap()}),
                    0 => error(
                        "NOT_FOUND",
                        "找不到这处引用。请检查原文件和集成是否仍然打开，或重新复制。",
                    ),
                    _ => error("AMBIGUOUS", "有多个窗口与引用匹配，请重新复制。"),
                },
                Ok(data) => json!({"result":data}),
                Err(e) if e.kind() == io::ErrorKind::PermissionDenied => permission_denied(),
                Err(e) => error(
                    "DISCOVERY",
                    &format!("无法列出本机工作区（{}）。", e.kind()),
                ),
            }
        } else if req["op"] == "attach" && req["target"].is_object() {
            match attach(req["target"].take()).await {
                Ok(mut stream) => {
                    let reply = ipc::receive::<Value>(&mut stream, RESPONSE).await?;
                    pipe = Some(stream);
                    reply
                }
                Err(e) if e.kind() == io::ErrorKind::PermissionDenied => permission_denied(),
                Err(_) => error("STALE_WORKSPACE", DISCONNECTED),
            }
        } else {
            error("INVALID_REQUEST", "请选择目标工作区。")
        };
        let reply = crate::envelope::respond(versioned, reply);
        writeln!(output, "{reply}")?;
        output.flush()?;
    }
    Ok(())
}
