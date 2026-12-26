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
            return Err("需要启动实验".into());
        }
        use vibe_logisim_runtime::evaluation::clocked::Clocked;
        match req["engine"].as_str().unwrap_or("auto") {
            "rust" => return self.runs.request(doc, req),
            "auto" => {
                // Preserve the compatibility reader for newer formats whenever
                // it is installed. The standalone build has no such reader.
                let source = doc.snapshot();
                if Clocked::needs_builtin_reader(&source) {
                    let runtime = native();
                    if runtime
                        .facts()
                        .runtime_for_version(source.source_version().as_deref())
                        .is_ok()
                    {
                        return self.java.start(doc, req, runtime).await;
                    }
                    return self.runs.request(doc, req);
                }
                match self.runs.request(doc, req) {
                    Err(e) if e.starts_with(run::UNSUPPORTED) => {}
                    result => return result,
                }
            }
            "compatibility" => {}
            _ => return Err("未知运行时".into()),
        }
        self.java.start(doc, req, native()).await
    }

    pub async fn command(
        &mut self,
        doc: &Document,
        req: &Value,
    ) -> std::result::Result<Value, String> {
        let id = req["run"].as_str().ok_or("缺少实验编号")?;
        if req["op"] == "start" {
            return Err("实验已启动".into());
        }
        if self.java.contains(id) {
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
