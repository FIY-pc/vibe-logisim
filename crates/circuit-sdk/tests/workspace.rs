//! The installed standalone binding speaks to a live host with no app binary,
//! project checkout or inherited user state in its home directory.
use serde_json::{Value, json};
use std::{fs, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};
use uuid::Uuid;
use vibe_circuit_sdk::ipc;

#[tokio::test]
async fn discovery_and_attach_share_a_target_but_do_not_export_the_rendezvous_key() {
    check_session(None).await;
    check_session(Some(Uuid::new_v4().to_string())).await;
}

async fn check_session(connection: Option<String>) {
    timeout(Duration::from_secs(10), async {
        let root = tempfile::tempdir().unwrap();
        let registry = root.path().join(".vibe-logisim/windows");
        let mut command = Command::new(env!("CARGO_BIN_EXE_vibe-sdk"));
        command.env_remove("VIBE_WORKSPACE_CONNECTION");
        if let Some(id) = &connection {
            command.env("VIBE_WORKSPACE_CONNECTION", id);
        }
        let mut client = command
            .env("HOME", root.path())
            .env("LOCALAPPDATA", root.path())
            .arg("--workspace-stdio")
            .current_dir(root.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut input = client.stdin.take().unwrap();
        let mut output = BufReader::new(client.stdout.take().unwrap()).lines();
        let list = b"{\"op\":\"windows\"}\n";
        input.write_all(list).await.unwrap();
        assert_eq!(
            output.next_line().await.unwrap().unwrap(),
            r#"{"result":[]}"#
        );
        let missing = json!({"op":"reference","id":"a01234567890","sdkVersion":1});
        input
            .write_all(format!("{missing}\n").as_bytes())
            .await
            .unwrap();
        let line = output.next_line().await.unwrap().unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["sdkVersion"], 1);
        assert_eq!(reply["error"]["code"], "NOT_FOUND");
        assert!(
            reply["error"]["message"]
                .as_str()
                .unwrap()
                .contains("copy the reference again")
        );
        assert!(!registry.exists());
        fs::create_dir_all(&registry).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // The client refuses a public registry before resolving any
            // windows, references or attachments.
            fs::set_permissions(&registry, fs::Permissions::from_mode(0o755)).unwrap();
            for request in [
                json!({"op":"windows","sdkVersion":1}),
                json!({"op":"reference","id":"a01234567890","sdkVersion":1}),
                json!({"op":"change","id":"a01234567890","sdkVersion":1}),
                json!({"op":"attach","target":{"window":"absent"},"sdkVersion":1}),
            ] {
                input
                    .write_all(format!("{request}\n").as_bytes())
                    .await
                    .unwrap();
                let line = output.next_line().await.unwrap().unwrap();
                let reply: Value = serde_json::from_str(&line).unwrap();
                assert_eq!(reply["sdkVersion"], 1);
                assert_eq!(reply["error"]["code"], "ACCESS_DENIED");
                assert!(reply.get("result").is_none());
                let reason = reply["error"]["message"].as_str().unwrap();
                assert!(
                    reason.contains("This process")
                        && reason.contains("read-only query")
                        && reason.contains("Do not retry writes")
                );
            }
            fs::set_permissions(&registry, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let id = Uuid::new_v4();
        let mut listener = ipc::Listener::bind_many(id).unwrap();
        fs::File::create_new(registry.join(id.to_string())).unwrap();
        input.write_all(list).await.unwrap();
        let mut stream = listener.next(id).await.unwrap();
        let hello: Value = ipc::receive(&mut stream, 1024).await.unwrap();
        let expected = |mut message: Value| {
            if let Some(id) = &connection {
                message["connection"] = json!(id);
            }
            message
        };
        assert_eq!(hello, expected(json!({"op":"windows","key":id})));
        let view =
            json!({"document":"d","revision":"modified","dirty":true,"path":null,"circuit":"main"});
        ipc::send(&mut stream, &view).await.unwrap();
        drop(stream);
        let reply = output.next_line().await.unwrap().unwrap();
        assert!(!reply.contains(&id.to_string()));
        if let Some(binding) = &connection {
            assert!(!reply.contains(binding));
        }
        let target = serde_json::from_str::<Value>(&reply).unwrap()["result"][0].clone();
        assert!(target["window"].is_string());
        // A change query is a lookup on the original grant. Never forward an
        // arbitrary history entry, attachment target or document from stdio.
        let key = "a01234567890";
        let request = json!({"op":"change","id":key,"circuit":"main",
            "sdkVersion":1,"entry":"untrusted","target":target});
        input
            .write_all(format!("{request}\n").as_bytes())
            .await
            .unwrap();
        let mut lookup = listener.next(id).await.unwrap();
        let hello: Value = ipc::receive(&mut lookup, 1024).await.unwrap();
        assert_eq!(
            hello,
            expected(json!({"op":"change","key":id,"id":key,"circuit":"main"}))
        );
        ipc::send(&mut lookup, &json!({"id":key,"entry":"original"}))
            .await
            .unwrap();
        drop(lookup);
        let reply = output.next_line().await.unwrap().unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&reply).unwrap(),
            json!({
                "sdkVersion":1,"result":{"id":key,"entry":"original","window":target["window"]}
            })
        );
        let request = json!({"op":"attach","target":target});
        input
            .write_all(format!("{request}\n").as_bytes())
            .await
            .unwrap();
        let mut stream = listener.next(id).await.unwrap();
        let attach: Value = ipc::receive(&mut stream, 1024).await.unwrap();
        assert_eq!(
            attach,
            expected(json!({"op":"attach","key":id,"target":view}))
        );
        ipc::send(&mut stream, &json!({"result":view}))
            .await
            .unwrap();
        let reply = output.next_line().await.unwrap().unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&reply).unwrap()["result"],
            view
        );
        input.write_all(b"{\"op\":\"source\"}\n").await.unwrap();
        assert_eq!(
            ipc::receive::<Value>(&mut stream, 1024).await.unwrap(),
            json!({"op":"source"})
        );
        ipc::send(&mut stream, &json!({"result":"unsaved"}))
            .await
            .unwrap();
        assert_eq!(
            output.next_line().await.unwrap().unwrap(),
            r#"{"result":"unsaved"}"#
        );
        drop(input);
        assert!(client.wait().await.unwrap().success());
    })
    .await
    .unwrap();
}
