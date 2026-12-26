use crate::Workspace;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};

/// The transport survives sequential file sessions. No document, handles or
/// experiments survive release. Host branches use a separate transport.
pub async fn serve_stdio() -> io::Result<()> {
    let mut output = io::stdout().lock();
    let mut active: Option<Workspace> = None;
    let mut idle = None;
    for line in io::stdin().lock().lines() {
        let answer = match serde_json::from_str::<Value>(&line?) {
            Ok(req) if req["op"] == "close" => break,
            Ok(req) if req["op"] == "release" => {
                if let Some(session) = active.take() {
                    idle = session.release().await;
                }
                json!({"result":true})
            }
            Ok(mut req) => match crate::envelope::check(&mut req) {
                Err(err) => err,
                Ok(versioned) => {
                    let workspace =
                        active.get_or_insert_with(|| Workspace::standalone(idle.take()));
                    let response = match workspace.request(&req).await {
                        Ok(result) => json!({"result":result}),
                        Err(error) => json!({"error":error}),
                    };
                    crate::envelope::respond(versioned, response)
                }
            },
            Err(e) => json!({"error":{"code":"INVALID_JSON","message":e.to_string()}}),
        };
        writeln!(output, "{answer}")?;
        output.flush()?;
    }
    if let Some(mut workspace) = active {
        workspace.shutdown().await;
    }
    if let Some(worker) = idle {
        worker.shutdown().await;
    }
    Ok(())
}
