use super::*;
use crate::{DocumentRequest, FolderRequest};
use serde_json::json;
use std::fs;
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
    }
}

async fn connect(host: &Host) -> Ticket {
    let ticket = host.external_open(view(host, 0).await).await.unwrap();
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

#[tokio::test]
#[ignore = "starts JVMs"]
async fn only_the_window_can_commit_an_exact_review_once_and_undo_it() {
    for folder in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        fs::create_dir(&project).unwrap();
        let path = project.join("example.circ");
        fs::write(&path, PAIR).unwrap();
        let host = desktop(root.path());
        if folder {
            host.dispatch(FolderRequest::FolderOpen { path: project })
                .await
                .unwrap();
        }
        open(&host, &path).await;
        let ticket = connect(&host).await;
        let id = ticket.id;
        let initial = host.external_call(id, inspect()).await.unwrap();
        let snapshot = initial["snapshot"].as_str().unwrap();
        assert!(host.external_call(id, propose(snapshot)).await.is_err());
        host.external_allow_proposals(id, true).unwrap();
        let declined = offer(&host, id).await;
        host.external_decline(id, declined).unwrap();
        let token = offer(&host, id).await;
        assert!(
            host.external_apply(id, declined, view(&host, 2).await)
                .await
                .is_err()
        );
        let preview = host.external_review(id, token).await.unwrap();
        let json = json!(preview);
        assert!(
            json["pictures"]["after"]
                .as_str()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        assert_ne!(json["pictures"]["after"], json["pictures"]["before"]);
        assert_eq!(json["delta"]["added"].as_array().unwrap().len(), 3);
        assert_eq!(json["autoSave"], folder);
        assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
        let mut events = host.events().await;
        assert!(matches!(
            events.next().await,
            Some(crate::Event::Resync(()))
        ));
        let applied = host
            .external_apply(id, token, view(&host, 3).await)
            .await
            .unwrap();
        assert_eq!(applied.saved, folder);
        assert_eq!(applied.dirty, !folder);
        let event = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            let first = events.next().await.unwrap();
            if folder && matches!(first, crate::Event::Source(_)) {
                events.next().await.unwrap()
            } else {
                first
            }
        })
        .await
        .unwrap();
        assert!(
            matches!(event, crate::Event::Change(ref change) if change["dirty"]==!folder),
            "{}",
            json!(event)
        );
        let after = view(&host, 4).await;
        host.external_view(id, after.clone()).unwrap();
        let actual = host.external_call(id, inspect()).await.unwrap();
        assert_eq!(actual["proposals"]["last"]["state"], "applied");
        assert_eq!(actual["proposals"]["last"]["saved"], folder);
        assert_eq!(actual["wires"], 3);
        assert_eq!(actual["dirty"], !folder);
        assert_eq!(fs::read_to_string(&path).unwrap() == PAIR, !folder);
        assert!(
            host.external_apply(id, token, view(&host, 5).await)
                .await
                .is_err()
        );
        host.dispatch(DocumentRequest::Undo {
            id: after.id,
            revision: after.revision,
        })
        .await
        .unwrap();
        host.external_view(id, view(&host, 6).await).unwrap();
        let undo = host.external_call(id, inspect()).await.unwrap();
        assert_eq!(undo["items"], initial["items"]);
        assert_eq!(undo["revision"], initial["revision"]);
        assert_ne!(undo["snapshot"], initial["snapshot"]);
        assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
        host.shutdown().await;
    }
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn pending_suggestions_cannot_replace_a_live_run_or_survive_human_edits() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let id = ticket.id;
    host.external_allow_proposals(id, true).unwrap();
    let first = view(&host, 1).await;
    host.dispatch(crate::SimulationRequest::SimulationInputs {
        document_id: first.id.clone(),
        revision: first.revision.clone(),
        circuit: "main".into(),
        pins: BTreeMap::from([("c100_100".into(), true)]),
        frequency: None,
    })
    .await
    .unwrap();
    let mut frames = host.simulation.subscribe();
    let frame = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let frame = host.simulation.frame().unwrap();
            if frame.1.command_sequence >= 1 {
                break frame;
            }
            frames.next().await.unwrap();
        }
    })
    .await
    .unwrap();
    let token = offer(&host, id).await;
    assert!(
        host.external_apply(id, token, view(&host, 2).await)
            .await
            .is_err()
    );
    assert_eq!(host.simulation.frame().unwrap(), frame);
    assert!(host.external_review(id, token).await.is_ok());
    host.dispatch(crate::SimulationRequest::SimulationStop)
        .await
        .unwrap();
    let starting = host.simulation_start.lock().await;
    assert!(
        host.external_apply(id, token, view(&host, 3).await)
            .await
            .is_err()
    );
    drop(starting);
    host.dispatch(DocumentRequest::Edit {
        id: first.id.clone(),
        revision: first.revision.clone(),
        circuit: "main".into(),
        edit: Edit::Wire {
            points: vec![Point { x: 100, y: 200 }, Point { x: 170, y: 200 }],
        },
    })
    .await
    .unwrap();
    let changed = view(&host, 4).await;
    host.external_view(id, changed.clone()).unwrap();
    assert!(
        host.external_apply(id, token, view(&host, 5).await)
            .await
            .is_err()
    );
    host.dispatch(DocumentRequest::Undo {
        id: first.id,
        revision: changed.revision,
    })
    .await
    .unwrap();
    host.external_view(id, view(&host, 6).await).unwrap();
    assert_eq!(view(&host, 6).await.revision, first.revision);
    assert!(
        host.external_apply(id, token, view(&host, 7).await)
            .await
            .is_err()
    );
    assert_eq!(
        host.external_call(id, inspect()).await.unwrap()["proposals"]["last"]["state"],
        "expired"
    );
    let obsolete = offer(&host, id).await;
    host.external_allow_proposals(id, false).unwrap();
    host.external_allow_proposals(id, true).unwrap();
    assert!(
        host.external_apply(id, obsolete, view(&host, 8).await)
            .await
            .is_err()
    );
    let disconnected = offer(&host, id).await;
    host.external_disconnect(id, CLOSED);
    assert!(
        host.external_apply(id, disconnected, view(&host, 9).await)
            .await
            .is_err()
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    host.shutdown().await;
}

fn patch(snapshot: &str, mut fields: Value) -> Call {
    fields["snapshot"] = json!(snapshot);
    if fields.get("reason").is_none() {
        fields["reason"] = json!("Adjust the input pin.");
    }
    Call::Propose(serde_json::from_value(fields).unwrap())
}

#[tokio::test]
async fn invalid_patches_do_not_create_a_review_or_require_a_runtime() {
    let root = tempfile::tempdir().unwrap();
    let host = host(root.path(), "state");
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    open(&host, &path).await;
    let ticket = connect(&host).await;
    host.external_allow_proposals(ticket.id, true).unwrap();
    let before = host.external_call(ticket.id, inspect()).await.unwrap();
    for fields in [
        json!({}),
        json!({"removeWires":["c100_100"]}),
        json!({"removeWires":["w0","w0"]}),
        json!({"removeWires":["w0"],"reason":"bad\ntext"}),
        json!({"removeWires":["w0"],"vectors":[{"inputs":{"A":1}}]}),
        json!({"wires":[[[10,10],[11,10]]]}),
        json!({"wires":[[[10,10],[20,20]]]}),
        json!({"wires":[[[10,10],[10,10]]]}),
        json!({"wires":[[[10,10],[200000,10]]]}),
        json!({"wires":[[[100,100],[200,100]]]}),
        json!({"attributes":[{"component":"c100_100","values":{"path":"example.circ"}}]}),
        json!({"attributes":[{"component":"c100_100","values":{"label":"A\u{202e}B"}}]}),
        json!({"attributes":[{"component":"c100_100","values":{"value":"0xffff"}}]}),
        json!({"attributes":[{"component":"c100_100","values":{"facing":"invalid"}}]}),
        json!({"attributes":[{"component":"c100_100","values":{"label":"A"}},{"component":"c100_100","values":{"label":"B"}}]}),
    ] {
        let call = patch(before["snapshot"].as_str().unwrap(), fields.clone());
        assert!(
            host.external_call(ticket.id, call).await.is_err(),
            "{fields}"
        );
    }
    assert_eq!(
        host.external_call(ticket.id, inspect()).await.unwrap(),
        before
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn exact_attribute_patch_can_return_a_draft_to_disk_contents_without_saving() {
    let root = tempfile::tempdir().unwrap();
    let host = desktop(root.path());
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    open(&host, &path).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    for (seq, from, to, dirty) in [(2, "A", "valueA", true), (4, "valueA", "A", false)] {
        let before = host.external_call(id, inspect()).await.unwrap();
        let call = patch(
            before["snapshot"].as_str().unwrap(),
            json!({
                "attributes":[{"component":"c100_100","values":{"label":to}}]
            }),
        );
        let result = host.external_call(id, call).await.unwrap();
        let token = serde_json::from_value(result["id"].clone()).unwrap();
        let review = json!(host.external_review(id, token).await.unwrap());
        assert_eq!(review["delta"]["attributes"][0]["from"], from);
        assert_eq!(review["delta"]["attributes"][0]["to"], to);
        assert_eq!(review["delta"]["attributes"].as_array().unwrap().len(), 1);
        let receipt = host
            .external_apply(id, token, view(&host, seq).await)
            .await
            .unwrap();
        assert!(!receipt.saved && receipt.warning.is_none());
        assert_eq!(receipt.dirty, dirty);
        let next = view(&host, seq + 1).await;
        host.external_view(id, next.clone()).unwrap();
        let status = host.external_call(id, inspect()).await.unwrap();
        assert_eq!(status["proposals"]["last"]["saved"], false);
        assert_eq!(status["dirty"], dirty);
        let expected = PAIR.replace("val=\"A\"", &format!("val=\"{to}\""));
        assert_eq!(
            host.workspace.lock().await.get(&next.id).unwrap().bytes(),
            expected.as_bytes()
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    }
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn same_path_reopen_save_as_and_dependency_change_retire_a_pending_review() {
    let root = tempfile::tempdir().unwrap();
    let host = desktop(root.path());
    let library = root.path().join("helper.circ");
    let path = root.path().join("example.circ");
    let copy = root.path().join("copy.circ");
    let xml = PAIR.replace("<main", r#"<lib name="2" desc="file#helper.circ"/><main"#);
    fs::write(
        &library,
        EMPTY_CIRCUIT.replace("name=\"main\"", "name=\"helper\""),
    )
    .unwrap();
    fs::write(&path, &xml).unwrap();
    open(&host, &path).await;
    for action in ["reopen", "copy", "dependency"] {
        let id = connect(&host).await.id;
        host.external_allow_proposals(id, true).unwrap();
        let token = offer(&host, id).await;
        let v = view(&host, 1).await;
        match action {
            "reopen" => {
                host.dispatch(DocumentRequest::Close {
                    id: v.id,
                    revision: v.revision,
                    discard: false,
                })
                .await
                .unwrap();
                open(&host, &path).await;
            }
            "copy" => {
                host.dispatch(DocumentRequest::Save {
                    id: v.id,
                    revision: v.revision,
                    path: Some(copy.clone()),
                    target_revision: None,
                })
                .await
                .unwrap();
            }
            _ => fs::write(&library, EMPTY_CIRCUIT).unwrap(),
        }
        assert!(
            host.external_apply(id, token, view(&host, 2).await)
                .await
                .is_err(),
            "{action}"
        );
        assert_eq!(host.external_call(id, inspect()).await, Err(CLOSED));
        assert_eq!(fs::read_to_string(&path).unwrap(), xml);
    }
    assert_eq!(fs::read_to_string(&copy).unwrap(), xml);
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn a_human_edit_and_acceptance_of_the_same_revision_cannot_both_commit() {
    let root = tempfile::tempdir().unwrap();
    let host = desktop(root.path());
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    open(&host, &path).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let token = offer(&host, id).await;
    let initial = view(&host, 2).await;
    let edit = DocumentRequest::Edit {
        id: initial.id.clone(),
        revision: initial.revision.clone(),
        circuit: "main".into(),
        edit: Edit::Wire {
            points: vec![Point { x: 100, y: 300 }, Point { x: 200, y: 300 }],
        },
    };
    let (approval, human) = tokio::join!(
        host.external_apply(id, token, initial.clone()),
        host.dispatch(edit)
    );
    assert_ne!(approval.is_ok(), human.is_ok());
    let changed = view(&host, 3).await;
    host.external_view(id, changed.clone()).unwrap();
    let actual = host.external_call(id, inspect()).await.unwrap();
    assert_eq!(actual["wires"], if human.is_ok() { 2 } else { 3 });
    host.dispatch(DocumentRequest::Undo {
        id: changed.id,
        revision: changed.revision,
    })
    .await
    .unwrap();
    assert_eq!(view(&host, 4).await.revision, initial.revision);
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    host.shutdown().await;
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
    for paired in [false, true] {
        let ticket = host.external_open(view(&host, 0).await).await.unwrap();
        if paired {
            host.external_request(ticket.id, "reader").unwrap();
        }
        {
            let mut slot = host.external.lock();
            let session = slot.as_mut().unwrap();
            assert_eq!(ticket.deadline, session.deadline);
            session.deadline = Instant::now();
        }
        let result = if paired {
            host.external_approve(ticket.id, view(&host, 1).await).await
        } else {
            host.external_request(ticket.id, "reader")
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
