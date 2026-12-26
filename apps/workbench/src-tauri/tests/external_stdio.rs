//! Exercise the shipped entry point with actual redirected handles. A
//! Windows GUI binary must still run headlessly as an MCP subprocess.
#[path = "../src/external/ipc.rs"]
mod ipc;

use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};
use uuid::Uuid;
use vibe_workbench_host::external::Call;

#[tokio::test]
async fn redirected_desktop_executable_speaks_stdio_until_the_window_disconnects() {
    timeout(Duration::from_secs(15), async {
        let invitation = Uuid::new_v4();
        let listener = ipc::Listener::bind(invitation).unwrap();
        let mut process = idle_process(invitation);
        let mut input = process.stdin.take().unwrap();
        let mut output = BufReader::new(process.stdout.take().unwrap()).lines();
        let init = json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"protocolVersion":"2025-11-25","capabilities":{},
                      "clientInfo":{"name":"电路客户端","version":"1"}}
        });
        input
            .write_all(format!("{init}\n").as_bytes())
            .await
            .unwrap();
        let mut window = listener.accept().await.unwrap();
        let hello: ipc::Hello = ipc::receive(&mut window, 1024).await.unwrap();
        assert_eq!(hello.invitation, invitation);
        assert_eq!(hello.client, "电路客户端");
        ipc::send(&mut window, &true).await.unwrap();
        let duplicate: std::io::Result<ipc::Client> = ipc::connect(invitation).await;
        assert!(duplicate.is_err());
        let line = output.next_line().await.unwrap().unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["result"]["protocolVersion"], "2025-11-25");

        let ready = json!({"jsonrpc":"2.0","method":"notifications/initialized"});
        let read = json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
                          "params":{"name":"inspect_circuit","arguments":{"circuit":"主电路"}}});
        input
            .write_all(format!("{ready}\n{read}\n").as_bytes())
            .await
            .unwrap();
        let call: Call = ipc::receive(&mut window, 4096).await.unwrap();
        assert!(matches!(call, Call::Inspect(query) if query.circuit.as_deref() == Some("主电路")));
        let expected = json!({"name":"主电路","wires":3});
        let result: ipc::Reply = Ok(expected.clone());
        ipc::send(&mut window, &result).await.unwrap();
        let line = output.next_line().await.unwrap().unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["id"], 2);
        assert_eq!(reply["result"]["structuredContent"], expected);

        // Keep stdin open. A blocking reader must not leave a background
        // process alive after the window has withdrawn permission.
        drop(window);
        assert!(process.wait().await.unwrap().success());
        assert!(output.next_line().await.unwrap().is_none());
        drop(input);
    })
    .await
    .expect("adapter did not complete the round trip and exit");
}

fn idle_process(invitation: Uuid) -> tokio::process::Child {
    Command::new(env!("CARGO_BIN_EXE_vibe-logisim-app"))
        .arg("--mcp")
        .arg(invitation.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap()
}

#[tokio::test]
async fn an_expired_invitation_fails_before_any_client_request() {
    let invitation = Uuid::new_v4();
    drop(ipc::Listener::bind(invitation).unwrap());
    let mut process = idle_process(invitation);
    // Some clients reuse cached server metadata on reconnect. They may
    // not send initialize or any other message to the replacement process.
    let _input = process.stdin.take().unwrap();
    let result = timeout(Duration::from_secs(5), process.wait())
        .await
        .expect("a stale command left an idle subprocess running")
        .unwrap();
    assert!(!result.success());
}

#[tokio::test]
async fn closing_the_window_before_handshake_also_ends_the_adapter() {
    timeout(Duration::from_secs(5), async {
        let invitation = Uuid::new_v4();
        let listener = ipc::Listener::bind(invitation).unwrap();
        let mut process = idle_process(invitation);
        let _input = process.stdin.take().unwrap();
        let window = listener.accept().await.unwrap();
        drop(window);
        assert!(!process.wait().await.unwrap().success());
    })
    .await
    .expect("the adapter did not observe closure before the first request");
}

#[tokio::test]
async fn a_program_endpoint_keeps_accepting_while_the_first_handle_is_open() {
    use vibe_circuit_sdk::ipc;
    timeout(Duration::from_secs(10), async {
        let id = Uuid::new_v4();
        let mut listener = ipc::Listener::bind_many(id).unwrap();
        let mut connections = Vec::new();
        for n in 0..2 {
            let mut client = ipc::connect(id).await.unwrap();
            let mut server = listener.next(id).await.unwrap();
            ipc::send(&mut server, &n).await.unwrap();
            assert_eq!(ipc::receive::<i32>(&mut client, 10).await.unwrap(), n);
            connections.push((server, client));
        }
        let (server, client) = &mut connections[0];
        ipc::send(server, &42).await.unwrap();
        assert_eq!(ipc::receive::<i32>(client, 10).await.unwrap(), 42);
    })
    .await
    .unwrap();
}
