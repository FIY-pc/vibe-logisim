mod assistant;
mod changes;
mod dependencies;
mod experiments;
mod preview;
mod programs;
mod review;
mod saving;
mod timing;
use super::*;
use crate::{DocumentRequest, FolderRequest};
use serde_json::json;
use std::{collections::BTreeMap, fs};
use vibe_circuit_document::{EMPTY_CIRCUIT, Edit, Point};

fn host(root: &std::path::Path, state: &str) -> Host {
    Host::new(root.into(), root.join(state), None).unwrap()
}

async fn view(host: &Host, sequence: u64) -> View {
    let folder_id = host.folder.lock().await.as_ref().map(|f| f.id.clone());
    let workspace = host.workspace.lock().await;
    let doc = workspace.get(workspace.active.as_ref().unwrap()).unwrap();
    View {
        id: doc.id.clone(),
        path: doc.path.clone(),
        folder_id,
        revision: doc.revision(),
        circuit: "main".into(),
        instance: vec![],
        selection: vec![],
        sequence,
        editing: false,
    }
}

async fn connect(host: &Host) -> Ticket {
    let ticket = host.external_open(view(host, 0).await).await.unwrap();
    host.external_pairing(ticket.id).unwrap();
    host.external_request(ticket.id, "test").unwrap();
    host.external_approve(ticket.id, view(host, 1).await)
        .await
        .unwrap();
    ticket
}

fn inspect() -> Call {
    Call::Inspect(Inspect::default())
}

async fn open(host: &Host, path: &std::path::Path) {
    host.dispatch(DocumentRequest::Open { path: path.into() })
        .await
        .unwrap();
}

#[tokio::test]
async fn user_must_authorize_one_peer_in_one_window() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("private.circ");
    fs::write(&path, EMPTY_CIRCUIT).unwrap();
    let a = host(dir.path(), "a");
    let b = host(dir.path(), "b");
    open(&a, &path).await;
    open(&b, &path).await;
    let ticket = a.external_open(view(&a, 0).await).await.unwrap();
    assert_eq!(a.external_call(ticket.id, inspect()).await, Err(PENDING));
    assert!(
        a.external_approve(ticket.id, view(&a, 1).await)
            .await
            .is_err()
    );
    assert!(a.external_request(ticket.id, "early").is_err());
    a.external_pairing(ticket.id).unwrap();
    assert!(matches!(*ticket.updates.borrow(), Status::Pairing));
    assert!(a.external_pairing(ticket.id).is_err());
    assert!(
        a.external_approve(ticket.id, view(&a, 1).await)
            .await
            .is_err()
    );
    assert_eq!(a.external_call(ticket.id, inspect()).await, Err(PENDING));
    a.external_request(ticket.id, "name\nwith\nlinebreaks")
        .unwrap();
    assert!(a.external_request(ticket.id, "other").is_err());
    assert_eq!(a.external_call(ticket.id, inspect()).await, Err(PENDING));
    a.external_approve(ticket.id, view(&a, 2).await)
        .await
        .unwrap();
    let other = connect(&b).await;
    assert_eq!(b.external_call(ticket.id, inspect()).await, Err(CLOSED));
    assert_eq!(a.external_call(other.id, inspect()).await, Err(CLOSED));
    let context = a.external_context(ticket.id, true).await.unwrap();
    let first = a.external_call(ticket.id, inspect()).await.unwrap();
    assert!(!first.to_string().contains("private"));
    assert!(!first.to_string().contains(&context.doc.id));
    a.external_disconnect(ticket.id, CLOSED);
    assert_eq!(a.external_validate(ticket.id, &context).await, Err(CLOSED));
    assert_eq!(a.external_call(ticket.id, inspect()).await, Err(CLOSED));
    let next = connect(&a).await;
    a.external_disconnect(ticket.id, CLOSED);
    assert!(a.external_call(next.id, inspect()).await.is_ok());
    assert!(b.external_call(other.id, inspect()).await.is_ok());
    assert_eq!(fs::read_to_string(path).unwrap(), EMPTY_CIRCUIT);
}

#[tokio::test]
async fn save_as_reopen_and_folder_changes_invalidate_grants() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    let path = dir.path().join("a.circ");
    fs::write(&path, EMPTY_CIRCUIT).unwrap();
    open(&host, &path).await;
    let v = view(&host, 0).await;
    let ticket = connect(&host).await;
    host.dispatch(DocumentRequest::Close {
        id: v.id.clone(),
        revision: v.revision.clone(),
        discard: false,
    })
    .await
    .unwrap();
    open(&host, &path).await;
    assert_eq!(view(&host, 0).await.id, v.id);
    assert_eq!(host.external_call(ticket.id, inspect()).await, Err(CLOSED));
    let ticket = connect(&host).await;
    host.dispatch(DocumentRequest::Save {
        id: v.id.clone(),
        revision: v.revision.clone(),
        path: Some(dir.path().join("b.circ")),
        target_revision: None,
    })
    .await
    .unwrap();
    assert_eq!(view(&host, 0).await.id, v.id);
    assert_eq!(host.external_call(ticket.id, inspect()).await, Err(CLOSED));
    let ticket = connect(&host).await;
    host.dispatch(FolderRequest::FolderOpen {
        path: dir.path().into(),
    })
    .await
    .unwrap();
    assert_eq!(host.external_call(ticket.id, inspect()).await, Err(CLOSED));
    let ticket = connect(&host).await;
    host.dispatch(FolderRequest::FolderOpen {
        path: dir.path().into(),
    })
    .await
    .unwrap();
    assert_eq!(host.external_call(ticket.id, inspect()).await, Err(CLOSED));
    let ticket = connect(&host).await;
    open(&host, &path).await;
    host.dispatch(DocumentRequest::Activate { id: v.id })
        .await
        .unwrap();
    assert_eq!(host.external_call(ticket.id, inspect()).await, Err(CLOSED));
}

#[tokio::test]
async fn edits_are_visible_undo_does_not_resurrect_an_object_reference() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    host.dispatch(DocumentRequest::New {
        name: "draft".into(),
    })
    .await
    .unwrap();
    let ticket = connect(&host).await;
    let before = host.external_call(ticket.id, inspect()).await.unwrap();
    let v = view(&host, 1).await;
    {
        let mut w = host.workspace.lock().await;
        let d = w.get_mut(&v.id).unwrap();
        d.edit(
            &v.revision,
            "main",
            Edit::Wire {
                points: vec![Point { x: 10, y: 20 }, Point { x: 30, y: 20 }],
            },
        )
        .unwrap();
    }
    assert_eq!(host.external_call(ticket.id, inspect()).await, Err(STALE));
    let mut moved = view(&host, 2).await;
    moved.selection.push("w0".into());
    host.external_view(ticket.id, moved.clone()).unwrap();
    host.external_view(ticket.id, v.clone()).unwrap();
    let after = host.external_call(ticket.id, inspect()).await.unwrap();
    assert_eq!(after["wires"], 1);
    assert_eq!(after["view"]["selection"], json!(["w0"]));
    assert_ne!(after["snapshot"], before["snapshot"]);
    host.workspace
        .lock()
        .await
        .get_mut(&v.id)
        .unwrap()
        .undo(&moved.revision)
        .unwrap();
    host.external_view(ticket.id, view(&host, 3).await).unwrap();
    let undone = host.external_call(ticket.id, inspect()).await.unwrap();
    assert_eq!(undone["revision"], before["revision"]);
    assert_ne!(undone["snapshot"], before["snapshot"]);
    let old_page = Call::Inspect(Inspect {
        snapshot: Some(before["snapshot"].as_str().unwrap().into()),
        ..Default::default()
    });
    assert_eq!(host.external_call(ticket.id, old_page).await, Err(STALE));
}

#[tokio::test]
async fn direct_reads_do_not_follow_files_and_detect_replaced_libraries() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    let path = dir.path().join("shared.circ");
    let library = dir.path().join("private.circ");
    let unrelated = dir.path().join("unrelated.circ");
    fs::write(&library, EMPTY_CIRCUIT).unwrap();
    fs::write(&unrelated, EMPTY_CIRCUIT).unwrap();
    fs::write(
        &path,
        EMPTY_CIRCUIT.replace("<main", r#"<lib name="7" desc="file#private.circ"/><main"#),
    )
    .unwrap();
    open(&host, &unrelated).await;
    let other = view(&host, 0).await;
    open(&host, &path).await;
    let ticket = connect(&host).await;
    fs::write(&unrelated, "unreadable").unwrap();
    let data = host.external_call(ticket.id, inspect()).await.unwrap();
    assert!(!data.to_string().contains("private"));
    assert!(matches!(
        host.source_state(&other.id),
        Some(vibe_circuit_document::SourceStatus::Unchanged { .. })
    ));
    fs::write(&library, EMPTY_CIRCUIT.replace("main", "test")).unwrap();
    assert_eq!(host.external_call(ticket.id, inspect()).await, Err(CHANGED));
    fs::write(&library, EMPTY_CIRCUIT).unwrap();
    assert_eq!(host.external_call(ticket.id, inspect()).await, Err(CLOSED));
    let ticket = connect(&host).await;
    fs::write(&path, "replaced").unwrap();
    assert_eq!(host.external_call(ticket.id, inspect()).await, Err(CHANGED));
    assert_eq!(fs::read_to_string(&path).unwrap(), "replaced");
}

#[test]
fn transport_does_not_accept_host_commands_or_paths() {
    for bad in [
        json!({"op":"status"}),
        json!({"tool":"Apply","args":{"token":"x"}}),
        json!({"tool":"Propose","args":{"snapshot":"x","reason":"x","xml":"<project/>"}}),
        json!({"tool":"Propose","args":{"snapshot":"x","reason":"x","path":"x"}}),
        json!({"tool":"Propose","args":{"snapshot":"x","reason":"x","circuit":"other"}}),
        json!({"tool":"Propose","args":{"snapshot":"x","reason":"x","attributes":[{"component":"x","values":{},"script":"x"}]}}),
        json!({"tool":"Inspect","args":{"path":"other"}}),
        json!({"tool":"Inspect","args":{},"op":"save"}),
        json!({"tool":"Signals","args":{"snapshot":"x","navigate":[]}}),
        json!({"tool":"Connections","args":{"snapshot":"x","documentId":"other"}}),
        json!({"tool":"Vectors","args":{"snapshot":"x","vectors":[{"inputs":{},"path":"other"}]}}),
        json!({"tool":"Vectors","args":{"snapshot":"x","vectors":[],"program":[]}}),
    ] {
        assert!(serde_json::from_value::<Call>(bad).is_err());
    }
}

#[tokio::test]
async fn page_and_instance_identity_scope_ids_even_after_returning() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    let xml = EMPTY_CIRCUIT.replace(
        "</circuit>",
        r#"<wire from="(10,10)" to="(20,10)"/></circuit>
        <circuit name="second"><wire from="(20,20)" to="(30,20)"/></circuit>"#,
    );
    host.dispatch(DocumentRequest::Import {
        name: "pages".into(),
        xml,
    })
    .await
    .unwrap();
    let ticket = connect(&host).await;
    let first = host.external_call(ticket.id, inspect()).await.unwrap();
    let snapshot = first["snapshot"].as_str().unwrap().to_owned();
    let mut query = Inspect {
        circuit: Some("second".into()),
        ..Default::default()
    };
    let second = host
        .external_call(ticket.id, Call::Inspect(query.clone()))
        .await
        .unwrap();
    assert_ne!(first["snapshot"], second["snapshot"]);
    query.snapshot = Some(snapshot.clone());
    query.ids = Some(vec!["w0".into()]);
    assert_eq!(
        host.external_call(ticket.id, Call::Inspect(query.clone()))
            .await,
        Err(STALE)
    );
    for (sequence, circuit, instance) in [
        (2, "second", vec![]),
        (3, "main", vec![]),
        (4, "main", vec!["c1".to_owned()]),
    ] {
        let mut next = view(&host, sequence).await;
        next.circuit = circuit.into();
        next.instance = instance;
        host.external_view(ticket.id, next).unwrap();
        let read = host.external_call(ticket.id, inspect()).await.unwrap();
        assert_ne!(first["snapshot"], read["snapshot"]);
        query.circuit = None;
        assert_eq!(
            host.external_call(ticket.id, Call::Inspect(query.clone()))
                .await,
            Err(STALE)
        );
        let signals = Signals {
            snapshot: snapshot.clone(),
            ..Default::default()
        };
        assert_eq!(
            host.external_call(ticket.id, Call::Signals(signals)).await,
            Err(STALE)
        );
    }
}

const PAIR: &str = r##"<project source="2.16.1.4" version="1.0">
<lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>
<main name="main"/><circuit name="main">
<comp lib="0" name="Pin" loc="(100,100)"><a name="label" val="A"/></comp>
<comp lib="0" name="Pin" loc="(200,100)"><a name="output" val="true"/>
<a name="facing" val="west"/><a name="label" val="Y"/></comp>
<wire from="(100,100)" to="(200,100)"/></circuit></project>"##;

fn desktop(root: &std::path::Path) -> Host {
    let resources = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap();
    Host::new(resources, root.join("state"), None).unwrap()
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn port_contacts_and_isolated_checks_are_scoped_to_the_selection() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("sample.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let mut selected = view(&host, 2).await;
    selected.selection.push("w0".into());
    host.external_view(ticket.id, selected).unwrap();
    let snapshot = host.external_call(ticket.id, inspect()).await.unwrap()["snapshot"].clone();
    let run = |request| host.external_call(ticket.id, serde_json::from_value(request).unwrap());
    let value = run(json!({"tool":"Connections","args":{"snapshot":snapshot}}))
        .await
        .unwrap();
    assert_eq!(value["ids"], json!(["w0"]));
    let items = value["items"].as_array().unwrap();
    let contacts: Vec<_> = items
        .iter()
        .filter(|item| item["kind"] == "contact")
        .collect();
    assert_eq!(contacts.len(), 2);
    assert_eq!(contacts[0]["net"], contacts[1]["net"]);
    assert_eq!(value["pageWidthConflictCount"], 0);
    assert!(!value.to_string().contains("runtimeTooltip"));
    let report = run(
        json!({"tool":"Vectors","args":{"snapshot":snapshot,"vectors":[
            {"inputs":{"A":1},"expected":{"Y":1}},
            {"inputs":{"A":0}},
            {"inputs":{"A":0},"expected":{"Y":1}}
        ]}}),
    )
    .await
    .unwrap();
    assert_eq!(
        (
            report["passed"].as_u64(),
            report["failed"].as_u64(),
            report["unchecked"].as_u64()
        ),
        (Some(1), Some(1), Some(1))
    );
    assert_eq!(report["rows"][0]["index"], 2);
    assert_eq!(report["rows"][0]["outputs"]["Y"]["value"], 0);
    assert!(report.get("runtime").is_none() && report.get("documentId").is_none());
    assert!(host.simulation.run().is_none());
    assert_eq!(fs::read_to_string(path).unwrap(), PAIR);
    host.shutdown().await;
}

fn propose(snapshot: &str) -> Call {
    Call::Propose(
        serde_json::from_value(json!({
            "snapshot":snapshot,"reason":"Route the signal below its current path.",
            "removeWires":["w0"],"wires":[[[100,100],[100,130],[200,130],[200,100]]],
            "vectors":[{"inputs":{"A":1},"expected":{"Y":1}},{"inputs":{"A":0},"expected":{"Y":0}}]
        }))
        .unwrap(),
    )
}

async fn offer(host: &Host, id: Uuid) -> Uuid {
    let before = host.external_call(id, inspect()).await.unwrap();
    let snapshot = before["snapshot"].as_str().unwrap();
    let received = host.external_call(id, propose(snapshot)).await.unwrap();
    assert_eq!(received["state"], "pending");
    assert_eq!(received["checks"]["before"]["passed"], 2);
    assert_eq!(received["checks"]["after"]["passed"], 2);
    assert!(!received.to_string().contains("data:image/"));
    assert!(host.external_call(id, propose(snapshot)).await.is_err());
    let pending = host.external_call(id, inspect()).await.unwrap();
    assert_eq!(pending["proposals"]["pending"], received["id"]);
    assert_eq!(pending["revision"], before["revision"]);
    assert_eq!(pending["items"], before["items"]);
    serde_json::from_value(received["id"].clone()).unwrap()
}

fn patch(snapshot: &str, mut fields: Value) -> Call {
    fields["snapshot"] = json!(snapshot);
    if fields.get("reason").is_none() {
        fields["reason"] = json!("Adjust the input pin.");
    }
    Call::Propose(serde_json::from_value(fields).unwrap())
}

#[tokio::test]
async fn unapproved_invitation_expires_even_if_the_desktop_timer_is_late() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    host.dispatch(DocumentRequest::New {
        name: "draft".into(),
    })
    .await
    .unwrap();
    for stage in 0..=2 {
        let ticket = host.external_open(view(&host, 0).await).await.unwrap();
        if stage >= 1 {
            host.external_pairing(ticket.id).unwrap();
        }
        if stage == 2 {
            host.external_request(ticket.id, "reader").unwrap();
        }
        {
            let mut slot = host.external.lock();
            let session = slot.as_mut().unwrap();
            assert_eq!(ticket.deadline, session.deadline);
            session.deadline = Instant::now();
        }
        let result = match stage {
            0 => host.external_pairing(ticket.id),
            1 => host.external_request(ticket.id, "reader"),
            _ => host.external_approve(ticket.id, view(&host, 1).await).await,
        };
        assert_eq!(result, Err(INVITATION_EXPIRED));
        assert!(matches!(
            *ticket.updates.borrow(),
            Status::Closed {
                reason: INVITATION_EXPIRED
            }
        ));
        assert_eq!(host.external_call(ticket.id, inspect()).await, Err(CLOSED));
    }
}
