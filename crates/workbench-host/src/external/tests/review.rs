use super::*;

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
async fn applying_from_the_window_is_bound_to_the_reviewed_run() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let id = ticket.id;
    host.external_allow_proposals(id, true).unwrap();
    let first = view(&host, 1).await;
    let start = || {
        host.dispatch(crate::SimulationRequest::SimulationInputs {
            engine: None,
            document_id: first.id.clone(),
            revision: first.revision.clone(),
            circuit: "main".into(),
            pins: BTreeMap::from([("c100_100".into(), true)]),
            frequency: None,
        })
    };
    start().await.unwrap();
    let old = host.simulation.run().unwrap();
    let token = offer(&host, id).await;
    host.dispatch(crate::SimulationRequest::SimulationStop {
        run_id: Some(old.run_id.clone()),
    })
    .await
    .unwrap();
    assert!(
        host.external_apply_reviewed(id, token, view(&host, 2).await, Some(&old.run_id))
            .await
            .is_err()
    );
    start().await.unwrap();
    let now = host.simulation.run().unwrap();
    assert_ne!(old.run_id, now.run_id);
    assert!(
        host.external_apply_reviewed(id, token, view(&host, 3).await, Some(&old.run_id))
            .await
            .is_err()
    );
    assert_eq!(host.simulation.run().unwrap(), now);
    assert_eq!(view(&host, 4).await.revision, first.revision);
    let action = host
        .external_apply_reviewed(id, token, view(&host, 5).await, Some(&now.run_id))
        .await
        .unwrap();
    assert!(action.dirty && !action.saved);
    let changed = view(&host, 6).await;
    assert_ne!(changed.revision, first.revision);
    // A replaced machine is refreshed by the actual desktop. The host
    // never leaves a simulation running against the obsolete revision.
    assert!(
        host.simulation
            .run()
            .is_none_or(|live| live.revision == changed.revision)
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    host.shutdown().await;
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
    for value in [false, true] {
        host.dispatch(crate::SimulationRequest::SimulationInputs {
            engine: None,
            document_id: first.id.clone(),
            revision: first.revision.clone(),
            circuit: "main".into(),
            pins: BTreeMap::from([("c100_100".into(), value)]),
            frequency: None,
        })
        .await
        .unwrap();
    }
    let mut frames = host.simulation.subscribe();
    let frame = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let frame = host.simulation.frame().unwrap();
            if frame.1.command_sequence >= 2 {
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
    host.dispatch(crate::SimulationRequest::SimulationStop { run_id: None })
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
        json!({"removeWires":["w0"],"sequence":{"inputs":{"A":0},"ticks":4,
            "watches":[{"component":"c200_100","port":0}]}}),
        json!({"removeWires":["w0"],"sequence":{"inputs":{"A":0},"ticks":18,
            "watches":[{"component":"c200_100","port":0,
                "expected":(0..17).map(|tick|json!({"tick":tick,"value":0})).collect::<Vec<_>>()}]}}),
        json!({"wires":[[[10,10],[11,10]]]}),
        json!({"wires":[[[10,10],[20,20]]]}),
        json!({"wires":[[[10,10],[10,10]]]}),
        json!({"wires":[[[10,10],[200000,10]]]}),
        json!({"wires":[[[100,100],[200,100]]]}),
        json!({"attributes":[{"component":"c100_100","values":{"trigger":"rising"}}]}),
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
#[ignore = "starts JVMs"]
async fn a_folder_addition_cannot_delete_a_rewritten_shared_file_after_suggestion_undo() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("project");
    fs::create_dir(&project).unwrap();
    let path = project.join("new.circ");
    let host = desktop(root.path());
    let folder = host
        .dispatch(FolderRequest::FolderOpen { path: project })
        .await
        .unwrap();
    let folder_id = folder["id"].as_str().unwrap().to_owned();
    fs::write(&path, PAIR).unwrap();
    let first = host
        .dispatch(FolderRequest::FolderCheckpoint {
            folder_id: folder_id.clone(),
            title: "Add".into(),
        })
        .await
        .unwrap();
    let addition = first["change"]["id"].as_str().unwrap().to_owned();
    open(&host, &path).await;
    let ticket = connect(&host).await;
    host.external_allow_proposals(ticket.id, true).unwrap();
    let token = offer(&host, ticket.id).await;
    let applied = host
        .external_apply(ticket.id, token, view(&host, 2).await)
        .await
        .unwrap();
    assert!(applied.saved);
    assert_ne!(fs::read_to_string(&path).unwrap(), PAIR);
    let after = view(&host, 3).await;
    host.dispatch(DocumentRequest::Undo {
        id: after.id,
        revision: after.revision,
    })
    .await
    .unwrap();
    host.external_view(ticket.id, view(&host, 4).await).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    let ready = host.external_call(ticket.id, inspect()).await.unwrap();

    // Same path and same bytes, but two atomic saves have since replaced
    // the original addition. A request from its old file history is stale.
    let result = host
        .dispatch(FolderRequest::FolderHistoryUndo {
            folder_id,
            id: addition,
        })
        .await;
    assert_eq!(fs::read_to_string(&path).ok().as_deref(), Some(PAIR));
    assert!(result.is_err());
    assert_eq!(
        host.external_call(ticket.id, inspect()).await.unwrap(),
        ready
    );
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn restoring_a_saved_suggestion_from_folder_history_retires_the_next_review() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("project");
    fs::create_dir(&project).unwrap();
    let path = project.join("example.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    let folder = host
        .dispatch(FolderRequest::FolderOpen { path: project })
        .await
        .unwrap();
    let folder_id = folder["id"].as_str().unwrap().to_owned();
    open(&host, &path).await;
    let ticket = connect(&host).await;
    host.external_allow_proposals(ticket.id, true).unwrap();
    let token = offer(&host, ticket.id).await;
    let applied = host
        .external_apply(ticket.id, token, view(&host, 2).await)
        .await
        .unwrap();
    assert!(applied.saved);
    let new_view = view(&host, 3).await;
    host.external_view(ticket.id, new_view.clone()).unwrap();
    let edited = host.external_call(ticket.id, inspect()).await.unwrap();
    let group = host
        .dispatch(FolderRequest::FolderCheckpoint {
            folder_id: folder_id.clone(),
            title: "Confirmed edits".into(),
        })
        .await
        .unwrap();
    let followup = Call::Propose(
        serde_json::from_value(json!({
            "snapshot": edited["snapshot"],
            "reason": "Rename the input.",
            "attributes":[{"component":"c100_100","values":{"label":"Input"}}]
        }))
        .unwrap(),
    );
    let proposed = host.external_call(ticket.id, followup).await.unwrap();
    let pending: Uuid = serde_json::from_value(proposed["id"].clone()).unwrap();
    host.external_review(ticket.id, pending).await.unwrap();
    let restored = host
        .dispatch(FolderRequest::FolderHistoryUndo {
            folder_id,
            id: group["change"]["id"].as_str().unwrap().to_owned(),
        })
        .await
        .unwrap();
    assert_eq!(restored["restored"], true);
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    let mut stale = new_view;
    stale.sequence += 1;
    assert!(
        host.external_apply(ticket.id, pending, stale)
            .await
            .is_err()
    );
    assert!(host.external_review(ticket.id, pending).await.is_err());
    assert!(host.external_call(ticket.id, inspect()).await.is_err());
    let fresh = connect(&host).await;
    let current = host.external_call(fresh.id, inspect()).await.unwrap();
    assert_eq!(current["wires"], 1);
    assert!(!current["dirty"].as_bool().unwrap());
    assert!(current["proposals"]["pending"].is_null());
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn replace_input_uses_the_unsaved_source_and_same_review_boundary() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    {
        let mut ws = host.workspace.lock().await;
        let id = ws.active.clone().unwrap();
        let doc = ws.get_mut(&id).unwrap();
        doc.edit(
            &doc.revision(),
            "main",
            Edit::Place {
                name: "Pin".into(),
                library: Some("0".into()),
                location: Point { x: 100, y: 180 },
                attributes: BTreeMap::from([("label".into(), "B".into())]),
            },
        )
        .unwrap();
    }
    let id = connect(&host).await.id;
    let initial = host.external_call(id, inspect()).await.unwrap();
    let proposal = |extra: Vec<&str>| {
        Call::Propose(
            serde_json::from_value(json!({
                "snapshot":initial["snapshot"], "reason":"Connect Y to B.",
                "replaceInput":{"source":{"component":"c100_180","port":0},
                                "target":{"component":"c200_100","port":0}},
                "removeWires":extra,
                "vectors":[{"inputs":{"A":0,"B":1},"expected":{"Y":1}},
                           {"inputs":{"A":1,"B":0},"expected":{"Y":0}}]
            }))
            .unwrap(),
        )
    };
    assert!(host.external_call(id, proposal(vec![])).await.is_err());
    host.external_allow_proposals(id, true).unwrap();
    assert!(host.external_call(id, proposal(vec!["w0"])).await.is_err());
    let offered = host.external_call(id, proposal(vec![])).await.unwrap();
    assert_eq!(offered["checks"]["before"]["passed"], 0);
    assert_eq!(offered["checks"]["after"]["passed"], 2);
    assert_eq!(offered["hadUnsavedChanges"], true);
    let token = serde_json::from_value(offered["id"].clone()).unwrap();
    let applied = host
        .external_apply(id, token, view(&host, 2).await)
        .await
        .unwrap();
    assert!(applied.dirty && !applied.saved);
    let current = view(&host, 3).await;
    host.dispatch(DocumentRequest::Undo {
        id: current.id,
        revision: current.revision,
    })
    .await
    .unwrap();
    host.external_view(id, view(&host, 4).await).unwrap();
    assert!(host.external_call(id, proposal(vec![])).await.is_err());
    let restored = host.external_call(id, inspect()).await.unwrap();
    assert_eq!(initial["revision"], restored["revision"]);
    assert_ne!(initial["snapshot"], restored["snapshot"]);
    assert_eq!(fs::read_to_string(path).unwrap(), PAIR);
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn register_edge_is_reviewable_with_a_live_before_after_check() {
    const REGISTER: &str = r##"<project source="2.15.0.2" version="1.0">
        <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/>
        <main name="main"/><circuit name="main">
        <comp lib="0" loc="(70,100)" name="Pin"><a name="label" val="D"/><a name="width" val="4"/></comp>
        <comp lib="0" loc="(70,160)" name="Pin"><a name="label" val="Clock"/></comp>
        <comp lib="4" loc="(230,100)" name="Register"><a name="Select" val="low"/><a name="trigger" val="falling"/><a name="width" val="4"/></comp>
        <wire from="(70,100)" to="(200,100)"/><wire from="(70,160)" to="(210,160)"/><wire from="(210,160)" to="(210,120)"/>
        </circuit></project>"##;
    let root = tempfile::tempdir().unwrap();
    let host = desktop(root.path());
    let path = root.path().join("register.circ");
    fs::write(&path, REGISTER).unwrap();
    open(&host, &path).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let before = host.external_call(id, inspect()).await.unwrap();
    let snapshot = before["snapshot"].as_str().unwrap();
    for invalid in [
        json!({"trigger":"low"}),
        json!({"trigger":"rising","width":"8"}),
        json!({"trigger":"rising","label":"test"}),
        json!({"contents":"42"}),
    ] {
        let call = patch(
            snapshot,
            json!({"attributes":[{"component":"c230_100","values": invalid}]}),
        );
        assert!(host.external_call(id, call).await.is_err());
    }
    let call = patch(
        snapshot,
        json!({
            "attributes":[{"component":"c230_100","values":{"trigger":"rising"}}],
            "sequence": {"ticks":3,"inputs":{"D":6,"Clock":0},
                "events":[{"tick":1,"input":"Clock","value":1},{"tick":2,"input":"D","value":9},{"tick":3,"input":"Clock","value":0}],
                "watches":[{"component":"c230_100","port":0,"expected":[{"tick":1,"value":6},{"tick":2,"value":6},{"tick":3,"value":6}]}]}
        }),
    );
    let result = host.external_call(id, call).await.unwrap();
    let token = serde_json::from_value(result["id"].clone()).unwrap();
    let review = json!(host.external_review(id, token).await.unwrap());
    assert_eq!(review["delta"]["attributes"][0]["from"], "falling");
    assert_eq!(review["delta"]["attributes"][0]["to"], "rising");
    let checks = &review["timing"];
    assert_eq!(checks["before"]["checks"][2]["value"], 9, "{checks}");
    for row in checks["after"]["checks"].as_array().unwrap() {
        assert_eq!(row["value"], 6, "{row}");
    }
    assert_eq!(fs::read_to_string(&path).unwrap(), REGISTER);
    let applied = host
        .external_apply(id, token, view(&host, 2).await)
        .await
        .unwrap();
    assert!(applied.dirty && !applied.saved);
    assert_eq!(fs::read_to_string(&path).unwrap(), REGISTER);
    host.shutdown().await;
}
