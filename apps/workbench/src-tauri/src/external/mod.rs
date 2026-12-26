mod adapter;
mod ipc;
pub mod programs;
pub mod skill;
use ipc::{Hello, Listener, Reply};
use serde::Serialize;
use std::io;
use tauri::ipc::Channel;
use tokio::{io::AsyncReadExt, time::sleep_until};
use uuid::Uuid;
use vibe_workbench_host::{
    Host,
    external::{Applied, Call, INVITATION_EXPIRED, Review, Status, Ticket, View},
};

pub fn adapter_mode() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mcp")) {
        std::process::exit(if adapter::run().is_ok() { 0 } else { 1 });
    }
}

pub struct PythonEntry(pub(crate) Option<String>);

impl PythonEntry {
    pub fn new(root: &std::path::Path) -> Self {
        let script = root.join("sdk/python/vibe.py");
        Self(
            script
                .is_file()
                .then(|| script.to_str().map(str::to_owned))
                .flatten()
                .filter(|s| !s.chars().any(char::is_control)),
        )
    }
}

#[derive(Serialize)]
pub struct Invitation {
    id: Uuid,
    invitation: Uuid,
    executable: String,
    python: Option<String>,
}

async fn serve(host: &Host, id: Uuid, invitation: Uuid, listener: Listener) -> io::Result<()> {
    let mut pipe = listener.accept().await?;
    host.external_pairing(id)
        .map_err(|_| io::ErrorKind::PermissionDenied)?;
    // Opening the transport precedes the first client request. The session
    // deadline and the desktop's disconnect action also cover this wait.
    let hello: Hello = ipc::receive(&mut pipe, 1024).await?;
    if hello.invitation != invitation || host.external_request(id, &hello.client).is_err() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    ipc::send(&mut pipe, &true).await?;
    loop {
        let call: Call = ipc::receive(&mut pipe, 128 * 1024).await?;
        // The adapter serializes exchanges. EOF (including cancellation)
        // or any bytes before this reply must close the grant immediately.
        let reply: Reply = tokio::select! {
            biased;
            _ = pipe.read_u8() => return Err(io::ErrorKind::InvalidData.into()),
            result = host.external_call(id, call) => result.map_err(str::to_owned),
        };
        ipc::send(&mut pipe, &reply).await?;
    }
}

async fn session(
    host: Host,
    ticket: Ticket,
    invitation: Uuid,
    listener: Listener,
    channel: Channel<Status>,
) {
    let Ticket {
        id,
        mut updates,
        deadline,
    } = ticket;
    let service = serve(&host, id, invitation, listener);
    tokio::pin!(service);
    let expires = sleep_until(deadline);
    tokio::pin!(expires);
    let mut approved = false;
    let reason = loop {
        tokio::select! {
            biased;
            change = updates.changed() => {
                if change.is_err() { break "连接已结束"; }
                let status = updates.borrow_and_update().clone();
                if let Status::Closed { reason } = status { break reason; }
                approved = matches!(status, Status::Connected { .. });
                if channel.send(status).is_err() { break "工作台已关闭"; }
            }
            _ = &mut expires, if !approved => break INVITATION_EXPIRED,
            _ = &mut service => break "客户端已断开",
        }
    };
    host.external_disconnect(id, reason);
    let _ = channel.send(Status::Closed { reason });
}

fn require_main(window: &tauri::Window) -> Result<(), &'static str> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("请在工作台主窗口操作。")
    }
}

#[tauri::command]
pub async fn external_open(
    window: tauri::Window,
    entry: tauri::State<'_, PythonEntry>,
    host: tauri::State<'_, Host>,
    view: View,
    channel: Channel<Status>,
) -> Result<Invitation, &'static str> {
    require_main(&window)?;
    let executable = std::env::current_exe()
        .ok()
        .and_then(|p| p.into_os_string().into_string().ok())
        .filter(|p| !p.chars().any(char::is_control))
        .ok_or("无法获取应用路径。")?;
    let invitation = Uuid::new_v4();
    let listener = Listener::bind(invitation).map_err(|_| "无法创建本机连接。")?;
    let ticket = host.external_open_idle(view).await?;
    let id = ticket.id;
    tauri::async_runtime::spawn(session(
        host.inner().clone(),
        ticket,
        invitation,
        listener,
        channel,
    ));
    Ok(Invitation {
        id,
        invitation,
        executable,
        python: entry.0.clone(),
    })
}

#[tauri::command]
pub async fn external_approve(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    id: Uuid,
    view: View,
) -> Result<(), &'static str> {
    require_main(&window)?;
    host.external_approve(id, view).await
}

#[tauri::command]
pub fn external_view(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    id: Uuid,
    view: View,
) -> Result<(), &'static str> {
    require_main(&window)?;
    host.external_view(id, view)
}

#[tauri::command]
pub fn external_disconnect(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    id: Uuid,
) -> Result<(), &'static str> {
    require_main(&window)?;
    host.external_disconnect(id, "已关闭连接");
    Ok(())
}

#[tauri::command]
pub fn external_allow_proposals(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    id: Uuid,
    enabled: bool,
) -> Result<(), &'static str> {
    require_main(&window)?;
    host.external_allow_proposals(id, enabled)
}

#[tauri::command]
pub async fn external_review(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    id: Uuid,
    token: Uuid,
) -> Result<std::sync::Arc<Review>, &'static str> {
    require_main(&window)?;
    host.external_review(id, token).await
}

#[tauri::command]
pub fn external_decline(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    id: Uuid,
    token: Uuid,
) -> Result<(), &'static str> {
    require_main(&window)?;
    host.external_decline(id, token)
}

#[tauri::command]
pub async fn external_apply(
    window: tauri::Window,
    host: tauri::State<'_, Host>,
    id: Uuid,
    token: Uuid,
    view: View,
    run_id: Option<String>,
) -> Result<Applied, String> {
    require_main(&window)?;
    host.external_apply_reviewed(id, token, view, run_id.as_deref())
        .await
        .map_err(|e| e.message)
}
