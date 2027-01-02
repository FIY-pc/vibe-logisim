use crate::{Document, Native, compatibility, run};
use serde_json::Value;

/// Isolated simulations for one owner. Both the file SDK and an approved
/// desktop connection use the same engine selection and operation semantics.
/// The caller owns document validation and supplies its own runtime launcher.
#[derive(Default)]
pub struct Experiments {
    runs: run::Runs,
    java: compatibility::Experiments,
}

impl Experiments {
    pub async fn start(
        &mut self,
        doc: &Document,
        req: &Value,
        native: impl FnOnce() -> Native,
    ) -> std::result::Result<Value, String> {
        if req["op"] != "start" {
            return Err("Start an experiment first.".into());
        }
        let runtime = match req["engine"].as_str().unwrap_or("auto") {
            "rust" => return self.runs.request(doc, req),
            "auto" => {
                let mut runtime = native();
                // Use the same reader and runtime guard as the workbench.
                // A rejected request must never be replayed on another engine.
                let revision = doc.snapshot();
                if runtime.verify_builtin_simulation(&revision).is_ok() {
                    match self.runs.request(doc, req) {
                        Err(e) if e.starts_with(run::UNSUPPORTED) => {
                            // Explain what required the original reader before
                            // suggesting how to install an unavailable one.
                            if let Err(help) = runtime
                                .facts()
                                .runtime_for_version(revision.source_version().as_deref())
                            {
                                let reason = e[run::UNSUPPORTED.len()..].trim_end_matches('。');
                                return Err(format!("{reason}。{help}"));
                            }
                        }
                        result => return result,
                    }
                }
                runtime
            }
            "compatibility" => native(),
            _ => return Err("Unknown simulation engine.".into()),
        };
        self.java.start(doc, req, runtime).await
    }

    pub async fn command(
        &mut self,
        doc: &Document,
        req: &Value,
    ) -> std::result::Result<Value, String> {
        let id = req["run"].as_str().ok_or("Missing experiment ID.")?;
        if req["op"] == "start" {
            return Err("This experiment has already started.".into());
        }
        if self.java.contains(id) {
            if req["op"] == "renderRun" {
                return Err("State rendering requires the Rust engine.".into());
            }
            self.java.command(req).await
        } else {
            self.runs.request(doc, req)
        }
    }

    pub async fn shutdown(&mut self) {
        self.java.shutdown().await;
        self.runs = Default::default();
    }
}
