//! An opt-in local endpoint per desktop window. Only the rendezvous ID is
//! registered, never a project path, a document snapshot or user credentials.
//! A client opens its own SDK branch and cannot forward arbitrary Host requests.
pub mod links;
use super::{require_main, skill::Connection};
use serde_json::{Value, json};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::timeout;
use uuid::Uuid;
use vibe_circuit_sdk::{
    ipc,
    workspace::{REQUEST, register},
};
use vibe_workbench_host::{Host, external::View};

const UNAVAILABLE: &str = "无法初始化本机程序连接。";

#[derive(Clone, PartialEq)]
enum Grant {
    Local(PathBuf),
    Integration(Connection),
}

impl Grant {
    fn permits(&self, connection: &Value) -> bool {
        match self {
            Self::Local(path) => connection.is_null() && enabled(path),
            Self::Integration(binding) => binding.permits(connection),
        }
    }
}

fn enabled(path: &Path) -> bool {
    fs::read(path).is_ok_and(|data| data == b"enabled")
}

struct Endpoint {
    id: Uuid,
    grant: Grant,
    links: Arc<links::Links>,
    file: PathBuf,
    task: tauri::async_runtime::JoinHandle<()>,
}
impl Drop for Endpoint {
    fn drop(&mut self) {
        self.task.abort();
        let _ = fs::remove_file(&self.file);
    }
}
impl Endpoint {
    fn start(host: &Host, grant: Grant, app: &tauri::AppHandle) -> io::Result<Self> {
        let id = Uuid::new_v4();
        // Window setup and synchronous menu commands run on the UI thread.
        let runtime = tauri::async_runtime::handle();
        let _enter = runtime.inner().enter();
        let mut listener = ipc::Listener::bind_many(id)?;
        let file = register(id)?;
        let host = host.clone();
        let access = grant.clone();
        let links = Arc::new(links::Links::new(app.clone()));
        let serving = links.clone();
        let task = tauri::async_runtime::spawn(async move {
            let mut clients = tokio::task::JoinSet::new();
            loop {
                tokio::select! {
                    _ = clients.join_next(), if !clients.is_empty() => (),
                    pipe = listener.next(id) => {
                        let Ok(pipe) = pipe else { break };
                        if clients.len() >= 32 { continue; }
                        let host = host.clone();
                        let grant = access.clone();
                        let links = serving.clone();
                        clients.spawn(async move { let _ = serve(&host, id, pipe, grant, &links).await; });
                    }
                }
            }
        });
        Ok(Self {
            id,
            links,
            file,
            task,
            grant,
        })
    }
}

#[derive(Default)]
struct Endpoints {
    local: Option<Endpoint>,
    codex: Option<Endpoint>,
}
impl Endpoints {
    fn active(&self) -> bool {
        self.local.is_some() || self.codex.is_some()
    }
}

pub struct Settings {
    app: tauri::AppHandle,
    preference: PathBuf,
    endpoints: Mutex<Endpoints>,
}
impl Settings {
    pub fn new(state: &Path, app: tauri::AppHandle) -> Self {
        Self {
            app,
            preference: state.join("program-access"),
            endpoints: Mutex::default(),
        }
    }

    fn sync(
        &self,
        host: &Host,
        slot: impl FnOnce(&mut Endpoints) -> &mut Option<Endpoint>,
        grant: Option<Grant>,
    ) -> Result<bool, &'static str> {
        let mut endpoints = self.endpoints.lock().map_err(|_| UNAVAILABLE)?;
        let slot = slot(&mut endpoints);
        if slot.as_ref().map(|e| &e.grant) != grant.as_ref() {
            slot.take();
            if let Some(grant) = grant {
                *slot = Some(Endpoint::start(host, grant, &self.app).map_err(|_| UNAVAILABLE)?);
            }
        }
        let on = slot.is_some();
        if !endpoints.active() {
            host.program_view(None);
        }
        Ok(on)
    }

    pub(super) fn codex(
        &self,
        host: &Host,
        binding: Option<Connection>,
    ) -> Result<bool, &'static str> {
        self.sync(host, |s| &mut s.codex, binding.map(Grant::Integration))
    }
}

#[tauri::command]
pub fn program_access(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    settings: tauri::State<'_, Settings>,
    enabled: Option<bool>,
) -> Result<bool, &'static str> {
    require_main(&window)?;
    let path = &settings.preference;
    let apply = |on: bool| {
        settings.sync(
            &host,
            |s| &mut s.local,
            on.then(|| Grant::Local(path.clone())),
        )
    };
    match enabled {
        Some(true) => {
            apply(true)?;
            if fs::write(path, b"enabled").is_err() {
                apply(false)?;
                return Err(UNAVAILABLE);
            }
            Ok(true)
        }
        Some(false) => {
            apply(false)?;
            if let Err(e) = fs::remove_file(path)
                && e.kind() != io::ErrorKind::NotFound
            {
                return Err("已断开本机连接，无法保存设置。");
            }
            Ok(false)
        }
        None => apply(self::enabled(path)),
    }
}

#[tauri::command]
pub fn program_view(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    settings: tauri::State<'_, Settings>,
    view: Option<View>,
) -> Result<(), &'static str> {
    require_main(&window)?;
    let endpoints = settings.endpoints.lock().map_err(|_| UNAVAILABLE)?;
    if endpoints.active() {
        host.program_view(view);
    }
    Ok(())
}

#[tauri::command]
pub async fn copy_reference(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    settings: tauri::State<'_, Settings>,
    data: Value,
    codex_only: Option<bool>,
) -> Result<Option<String>, &'static str> {
    require_main(&window)?;
    let readers: Vec<_> = {
        let endpoints = settings.endpoints.lock().map_err(|_| UNAVAILABLE)?;
        // Attaching inside a Codex conversation is narrower than a clipboard copy.
        let local = endpoints
            .local
            .as_ref()
            .filter(|_| !codex_only.unwrap_or(false));
        [local, endpoints.codex.as_ref()]
            .into_iter()
            .flatten()
            .map(|e| e.id)
            .collect()
    };
    if readers.is_empty() {
        return Ok(None);
    }
    host.copy_reference(data, readers).await.map(Some)
}

#[tauri::command]
pub fn copy_reference_image(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    id: String,
    png: String,
) -> Result<(), &'static str> {
    require_main(&window)?;
    host.copy_reference_image(&id, png)
}

async fn serve(
    host: &Host,
    id: Uuid,
    mut pipe: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    grant: Grant,
    links: &links::Links,
) -> io::Result<()> {
    let hello: Value =
        timeout(Duration::from_secs(5), ipc::receive(&mut pipe, 1024 * 1024)).await??;
    if hello["key"] != id.to_string() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    if !grant.permits(&hello["connection"]) {
        // A different grant may be active for the very same window.
        let reply = if matches!(
            hello["op"].as_str(),
            Some("windows" | "reference" | "change")
        ) {
            Value::Null
        } else {
            json!({"error":{"code":"STALE_WORKSPACE","message":"连接已断开。"}})
        };
        return ipc::send(&mut pipe, &reply).await;
    }
    if hello["op"] == "windows" {
        return ipc::send(&mut pipe, &host.program_target().await).await;
    }
    if hello["op"] == "reference" {
        let value = host
            .read_reference(
                id,
                hello["id"].as_str().unwrap_or_default(),
                hello["image"] == true,
            )
            .await;
        return ipc::send(&mut pipe, &value).await;
    }
    if hello["op"] == "change" {
        let value = host
            .read_change(
                id,
                hello["id"].as_str().unwrap_or_default(),
                hello["circuit"].as_str(),
            )
            .await;
        return ipc::send(&mut pipe, &value).await;
    }
    if hello["op"] != "attach" {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut program = match host.attach_program(&hello["target"], id).await {
        Ok(p) => p,
        Err(e) => return ipc::send(&mut pipe, &json!({"error":e})).await,
    };
    let result = async {
        let mut reply = program.view();
        loop {
            let answer = match reply {
                Ok(data) => json!({"result":data}),
                Err(e) => json!({"error":e}),
            };
            ipc::send(&mut pipe, &answer).await?;
            let request = ipc::receive::<Value>(&mut pipe, REQUEST).await?;
            // Don't hold a drawing transaction open while waiting for the
            // user. A long pause never counts as a release. Fail this
            // request instead of queuing an unbounded, delayed write.
            let timed_out = matches!(request["op"].as_str(), Some("apply" | "replace"))
                && timeout(Duration::from_secs(10), host.program_idle())
                    .await
                    .is_err();
            // Another window may have disconnected and already reconnected.
            // An old script can never inherit the new connection.
            if !grant.permits(&hello["connection"]) {
                return ipc::send(
                    &mut pipe,
                    &json!({"error":{"code":"STALE_WORKSPACE","message":"连接已断开。"}}),
                )
                .await;
            }
            reply = if timed_out {
                Err(vibe_workbench_host::external::ProgramError {
                    code: "STALE_WORKSPACE".into(),
                    message: "工作台仍在编辑，未写入。请在操作结束后重新读取电路。".into(),
                })
            } else if matches!(request["op"].as_str(), Some("location" | "show")) {
                match program.destination(&request).await {
                    Ok(place) => links
                        .open_or_register(
                            host,
                            &grant,
                            &hello["connection"],
                            place,
                            request["op"] == "show",
                        )
                        .await
                        .map_err(|msg| vibe_workbench_host::external::ProgramError {
                            code: "LOCATION".into(),
                            message: msg.into(),
                        }),
                    Err(err) => Err(err),
                }
            } else {
                program.request(&request).await
            };
        }
    }
    .await;
    program.shutdown().await;
    result
}
