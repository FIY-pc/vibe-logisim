//! Opt-in packaging smoke, using the installed resource resolver and real webview.
//! It only runs when both a report path and an isolated state directory are supplied.
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{
    Manager,
    webview::{PageLoadEvent, PageLoadPayload},
};
use tokio::sync::Notify;
use vibe_workbench_host::{DocumentRequest, Host, Request};

#[derive(Clone)]
pub struct Check {
    report: PathBuf,
    ready: Arc<Notify>,
    completed: Arc<OnceLock<Vec<u8>>>,
    frontend_error: Arc<Mutex<Option<String>>>,
}
impl Check {
    pub fn from_env(state: &Path) -> std::io::Result<Option<Self>> {
        let Some(report) = std::env::var_os("VIBE_WORKBENCH_INSTALL_CHECK") else {
            return Ok(None);
        };
        let report = PathBuf::from(report);
        if !report.is_absolute()
            || !state.is_absolute()
            || std::env::var_os("VIBE_WORKBENCH_STATE").is_none()
        {
            return Err(std::io::Error::other(
                "Installation checks require absolute report and isolated state paths",
            ));
        }
        Ok(Some(Self {
            report,
            ready: Arc::new(Notify::new()),
            completed: Arc::default(),
            frontend_error: Arc::new(Mutex::new(None)),
        }))
    }

    // Check the same shutdown path as an ordinary desktop exit. Leave a useful
    // progress report if the event loop or the host fails to stop.
    fn before_exit(&self, mut report: Value) -> std::io::Result<()> {
        if report["stage"] == "complete" {
            self.completed
                .set(serde_json::to_vec_pretty(&report)?)
                .map_err(|_| std::io::Error::other("Duplicate installation report"))?;
            report["stage"] = json!("shutdown");
        }
        std::fs::write(&self.report, serde_json::to_vec_pretty(&report)?)
    }

    pub fn after_shutdown(&self) -> std::io::Result<()> {
        if let Some(bytes) = self.completed.get() {
            std::fs::write(&self.report, bytes)?;
        }
        Ok(())
    }
}

#[tauri::command]
pub fn installation_ready(
    check: tauri::State<'_, Option<Check>>,
    error: Option<String>,
) -> Result<(), String> {
    let check = check.as_ref().ok_or("No installation check is running")?;
    *check.frontend_error.lock().map_err(|e| e.to_string())? = error;
    check.ready.notify_one();
    Ok(())
}

pub fn page_loaded(webview: &tauri::Webview, payload: &PageLoadPayload<'_>) {
    if payload.event() == PageLoadEvent::Finished
        && webview
            .try_state::<Option<Check>>()
            .is_some_and(|check| check.is_some())
    {
        // Loading an empty/error page is insufficient. The bundled React app must mount,
        // and its JS must be able to cross the production IPC boundary.
        let _ = webview.eval(
            r#"(() => {
          const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
          const visible = selector => [...document.querySelectorAll(selector)]
            .find(node => node.getClientRects().length);
          // Binding the local conversation replaces the temporary textarea.
          // Check the visible editor, including after the settings dialog closes.
          const message = () => visible('textarea[aria-label="消息"]');
          const until = async (read, reason) => {
            const limit = performance.now() + 5000;
            do {
              await frame();
              const value = read();
              if (value) return value;
            } while (performance.now() < limit);
            throw new Error(reason);
          };
          let startedCircuit = false;
          let openedChat = false;
          const timer = setInterval(async () => {
            if (!window.__TAURI_INTERNALS__) return;
            if (document.querySelector('.app[data-workspace="empty"]')) {
              const create = document.querySelector('button[data-action="new-circuit"]');
              if (create && !create.disabled && !startedCircuit) {
                startedCircuit = true;
                create.click();
              }
              return;
            }
            // The workbench starts with the assistant closed. Use the same
            // entry point as a first-time user, including after draft recovery.
            const assistant = document.querySelector('.app[data-workspace="circuit"] button[aria-label="助手"]');
            if (!assistant) return;
            if (!openedChat) {
              if (assistant.disabled) return;
              if (assistant.getAttribute('aria-expanded') !== 'true') assistant.click();
              openedChat = true;
              return;
            }
            // Exercise the installed local assistant without sending any message.
            const settings = visible('button[aria-label="助手设置"]');
            if (!settings || settings.disabled) return;
            clearInterval(timer);
            let error = null;
            try {
              await frame(); await frame();
              const composer = message();
              if (!composer || composer.getBoundingClientRect().height > 100)
                throw new Error('Empty AI composer is oversized in the installed WebView: ' + composer?.getBoundingClientRect().height);
              const first = composer.closest(".chat-empty");
              if (first) {
                const sources = document.querySelectorAll('button[aria-label="助手设置"]');
                const suggestion = first.querySelector(".conversation-starter");
                if (sources.length !== 1 || !suggestion || !first.querySelector('button[aria-label="发送"]'))
                  throw new Error('Missing entry points in the installed assistant');
                suggestion.click();
                await until(() => message()?.value.trim(), 'Starter did not fill the draft');
              }
              const draft = message().value;
              visible('button[aria-label="助手设置"]').click();
              const dialog = await until(() => visible('.ai-settings-panel[role="dialog"][data-state="open"]'),
                'Assistant settings did not open');
              await frame();
              const content = dialog;
              if (!content || content.clientHeight < content.scrollHeight - 1)
                throw new Error('AI settings service list is clipped in the installed WebView');
              if (dialog.getBoundingClientRect().bottom > innerHeight)
                throw new Error('AI settings exceed the installed window height');
              dialog.querySelector('button[aria-label="关闭助手设置"]').click();
              await until(() => !dialog.isConnected && message()?.value === draft,
                'Setup discarded the message draft');
            } catch (reason) { error = String(reason); }
            window.__TAURI_INTERNALS__.invoke('installation_ready', { error });
          }, 50);
          setTimeout(() => clearInterval(timer), 45000);
        })()"#,
        );
    }
}

async fn request(host: &Host, value: Value) -> Result<Value, String> {
    let request = Request::from_value(value).map_err(|error| error.to_string())?;
    host.dispatch(request)
        .await
        .map_err(|error| error.to_string())
}

async fn run(host: &Host, check: &Check, report: &mut Value) -> Result<(), String> {
    tokio::time::timeout(Duration::from_secs(45), check.ready.notified())
        .await
        .map_err(|_| "The installed frontend did not mount or complete IPC".to_owned())?;
    if let Some(error) = check
        .frontend_error
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
    {
        return Err(error.clone());
    }
    report["settingsLayout"] = json!(true);
    report["frontend"] = json!(true);
    report["stage"] = json!("recovery");
    let status = host
        .dispatch(DocumentRequest::Status { summary: None })
        .await
        .map_err(|error| error.to_string())?;
    if !status["recoveryError"].is_null() {
        return Err(format!("Recovery failed: {}", status["recoveryError"]));
    }
    let existing = status["documents"].as_array().and_then(|documents| {
        documents
            .iter()
            .find(|document| document["name"] == "installation-check.circ")
    });
    report["recovered"] = json!(existing.is_some());
    report["stage"] = json!("import");
    let doc = if let Some(document) = existing {
        document.clone()
    } else {
        request(host, json!({"op":"import","name":"installation-check.circ","xml":r##"<?xml version="1.0" encoding="UTF-8"?>
<project source="2.7.1" version="1.0">
  <lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>
  <main name="main"/><options/><mappings/><toolbar/>
  <circuit name="main"><a name="circuit" val="main"/>
    <comp lib="0" loc="(100,100)" name="Pin"><a name="label" val="input"/></comp>
    <comp lib="1" loc="(200,100)" name="NOT Gate"/>
    <comp lib="0" loc="(280,100)" name="Pin"><a name="label" val="output"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
    <wire from="(100,100)" to="(170,100)"/><wire from="(200,100)" to="(280,100)"/>
  </circuit>
</project>"##})).await?
    };
    report["documentId"] = doc["id"].clone();
    report["revision"] = doc["revision"].clone();
    report["stage"] = json!("simulation");
    // A full installation must still exercise its bundled compatibility runtime.
    let engine = if status["runtime"]["available"] == true {
        "compatibility"
    } else {
        "auto"
    };
    let simulation = request(host, json!({"op":"simulate","engine":engine,"id":doc["id"],"revision":doc["revision"],"circuit":"main","vectors":[
        {"inputs":{"input":0},"expected":{"output":1}},
        {"inputs":{"input":1},"expected":{"output":0}}
    ]})).await?;
    if simulation["passed"] != 2 || simulation["failed"] != 0 {
        return Err(format!("Installed circuit simulation failed: {simulation}"));
    }
    report["nativeSimulation"] = json!(true);
    report["simulationEngine"] = simulation["engine"].clone();
    report["stage"] = json!("runtime");
    // The sidecar answers `status` once its runner is up; without a model
    // service it reports `auth-required`, which still proves the bundled
    // Node started.
    let agent = request(host, json!({"op":"agent","method":"status"})).await?;
    if !matches!(agent["status"].as_str(), Some("ready" | "auth-required")) {
        return Err(format!(
            "The bundled Node runtime did not start: {}",
            agent["status"]
        ));
    }
    report["builtinRuntime"] = json!(true);
    report["stage"] = json!("complete");
    Ok(())
}

pub fn start(app: tauri::AppHandle, host: Host, root: PathBuf, check: Check) {
    tauri::async_runtime::spawn(async move {
        let mut report = json!({"stage":"frontend","frontend":false,"nativeSimulation":false,
            "builtinRuntime":false,"recovered":false});
        let result =
            tokio::time::timeout(Duration::from_secs(90), run(&host, &check, &mut report)).await;
        let code = match result {
            Ok(Ok(())) => 0,
            Ok(Err(error)) => {
                report["error"] = json!(error);
                1
            }
            Err(_) => {
                report["error"] = json!("Installed runtime check timed out");
                1
            }
        };
        report["schema"] = json!(1);
        report["resources"] = json!(root);
        report["version"] = json!(app.package_info().version.to_string());
        let written = check.before_exit(report);
        eprintln!("[desktop-check] requesting exit");
        app.exit(if written.is_ok() { code } else { 1 });
    });
}
