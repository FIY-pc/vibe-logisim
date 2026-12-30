#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod cases;
mod chat_image;
mod codex;
mod external;
mod file_clipboard;
mod installation_check;
mod startup;
mod table_drop;
use std::sync::Mutex;
use tauri::{Manager, async_runtime::JoinHandle, ipc::Channel};
use vibe_workbench_host::{Event, Host, HostError, Reply, Request, timing, timing_label};
#[tauri::command]
async fn command(
    host: tauri::State<'_, Host>,
    request: serde_json::Value,
) -> Result<Reply, HostError> {
    let label = timing_label(&request);
    timing::scope(&label, host.respond(Request::from_value(request)?)).await
}
/// The page's event stream; a reloaded page asks again and replaces it.
#[derive(Default)]
struct Stream(Mutex<Option<JoinHandle<()>>>);
/// Starts the page's events: a fresh subscription, so it begins with the
/// run's whole state, exactly as the development server's event stream does.
#[tauri::command]
async fn events(
    host: tauri::State<'_, Host>,
    stream: tauri::State<'_, Stream>,
    channel: Channel<Event>,
) -> Result<(), HostError> {
    let mut events = host.events().await;
    let task = tauri::async_runtime::spawn(async move {
        while let Some(event) = events.next().await {
            if channel.send(event).is_err() {
                break;
            }
        }
    });
    let previous = stream
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .replace(task);
    if let Some(previous) = previous {
        previous.abort();
    }
    Ok(())
}
fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--workspace-stdio")) {
        if tauri::async_runtime::block_on(vibe_circuit_sdk::workspace::client()).is_err() {
            std::process::exit(1);
        }
        return;
    }
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--sdk")) {
        std::process::exit(vibe_circuit_sdk::run_read_only(std::env::args_os().skip(2)));
    }
    external::adapter_mode();
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--sdk-stdio")) {
        if tauri::async_runtime::block_on(vibe_circuit_sdk::serve_stdio()).is_err() {
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .manage(startup::Startup::current())
        .manage(codex::ClientPool::default())
        .manage(table_drop::TableDrop::default())
        .on_window_event(table_drop::record)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            file_clipboard::setup(app)?;
            let root = std::env::var_os("VIBE_WORKBENCH_RESOURCES")
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| {
                    if cfg!(debug_assertions) {
                        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
                    } else {
                        app.path()
                            .resource_dir()
                            .expect("Application resources")
                            .join("workbench")
                    }
                })
                .canonicalize()?;
            let state = std::env::var_os("VIBE_WORKBENCH_STATE")
                .map(std::path::PathBuf::from)
                .unwrap_or(app.path().app_data_dir()?);
            let check = installation_check::Check::from_env(&state)?;
            let host =
                Host::new(root.clone(), state.clone(), None).map_err(std::io::Error::other)?;
            app.manage(external::PythonEntry::new(&root));
            app.manage(external::programs::links::Replies::default());
            app.manage(external::programs::Settings::new(
                &state,
                app.handle().clone(),
            ));
            app.manage(codex::LocalThreads::new(&state));
            app.manage(host.clone());
            app.manage(check.clone());
            let window =
                tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                    .title(&app.package_info().name);
            let window = if check.is_some() {
                window.data_directory(state.join("webview"))
            } else {
                window
            };
            window.build()?;
            if let Some(check) = check {
                installation_check::start(app.handle().clone(), host.clone(), root, check);
            }
            app.manage(Stream::default());
            Ok(())
        })
        .on_menu_event(file_clipboard::menu_event)
        .on_page_load(|window, payload| {
            let _ = file_clipboard::file_clipboard_focus(window.app_handle().clone(), false);
            if window.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                window.state::<Host>().external_close_all();
            }
            installation_check::page_loaded(window, payload);
        })
        .invoke_handler(tauri::generate_handler![
            codex::codex_availability,
            codex::codex_models,
            codex::codex_thread_create,
            codex::codex_thread_status,
            codex::codex_thread_follow,
            codex::codex_thread_approve,
            codex::codex_thread_stop,
            codex::codex_workspace_threads,
            codex::codex_thread_list,
            codex::codex_thread_read,
            codex::pictures::codex_thread_image,
            codex::codex_thread_queue,
            codex::codex_queue_list,
            codex::codex_queue_start,
            codex::codex_queue_update,
            codex::codex_queue_delete,
            codex::codex_thread_open,
            external::skill::codex_connection,
            external::programs::program_access,
            external::programs::program_view,
            external::programs::links::program_location,
            external::programs::links::location_result,
            external::programs::copy_reference,
            external::programs::copy_reference_image,
            external::external_open,
            external::external_approve,
            external::external_view,
            external::external_disconnect,
            external::external_allow_proposals,
            external::external_review,
            external::external_decline,
            external::external_apply,
            cases::save_cases,
            chat_image::read_chat_image,
            table_drop::pick_chat_files,
            table_drop::chat_file_path,
            table_drop::read_chat_material,
            table_drop::read_display_drop,
            table_drop::read_table_drop,
            file_clipboard::file_clipboard_focus,
            command,
            events,
            startup::take_initial_circuit,
            installation_check::installation_ready
        ])
        .build(tauri::generate_context!())
        .expect("Failed to start Vibe Logisim")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let check = app.state::<Option<installation_check::Check>>();
                if check.inner().is_some() {
                    eprintln!("[desktop-check] stopping host");
                }
                let host = app.state::<Host>().inner().clone();
                tauri::async_runtime::block_on(host.shutdown());
                if let Some(check) = check.inner() {
                    eprintln!("[desktop-check] host stopped");
                    if check.after_shutdown().is_err() {
                        eprintln!("[desktop-check] could not finalize report");
                    }
                }
            }
        });
}
