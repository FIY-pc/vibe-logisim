use super::*;

fn tool(name: &str, args: Value) -> Call {
    serde_json::from_value(json!({"tool":name, "args":args})).unwrap()
}
fn finish(edit: &Value, action: &str) -> Call {
    tool(
        "FinishPreview",
        json!({"candidate":edit["id"],"action":action}),
    )
}
fn inspect_private(edit: &Value) -> Call {
    tool("Inspect", json!({"candidate":edit["id"]}))
}
fn act(page: &Value, private: Option<&Value>, action: Value) -> Call {
    let mut query = json!({"scope":page["scope"],"action":action});
    if let Some(edit) = private {
        query["candidate"] = edit["id"].clone();
    }
    tool("Experiment", query)
}

#[test]
fn private_requests_cannot_inject_evidence_or_receive_live_commands() {
    for (name, args) in [
        ("FinishPreview", json!({"candidate":"x","action":"apply"})),
        (
            "FinishPreview",
            json!({"candidate":"x","action":"submit","checks":{"passed":1}}),
        ),
        (
            "FinishPreview",
            json!({"candidate":"x","action":"submit","attributes":[]}),
        ),
        ("Signals", json!({"snapshot":"s","candidate":"x"})),
        ("Inspect", json!({"candidate":null})),
        (
            "Experiment",
            json!({"candidate":null,"scope":"s","action":{"op":"stop","run":"x"}}),
        ),
        (
            "Experiment",
            json!({"candidate":"x","scope":"s","action":{"op":"wire"}}),
        ),
    ] {
        assert!(serde_json::from_value::<Call>(json!({"tool":name,"args":args})).is_err());
    }
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn independent_candidate_is_tested_before_review_and_consumed_once() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("untouched.circ");
    let drawing = PAIR.replace("2.16.1.4", "2.15.0.2").replace(
        "<wire",
        r#"<comp lib="1" name="NOT Gate" loc="(320,200)"><a name="size" val="20"/></comp><comp lib="0" name="Clock" loc="(100,260)"/><comp lib="0" name="Pin" loc="(100,180)"><a name="label" val="B"/></comp><wire"#,
    );
    fs::write(&path, &drawing).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let id = ticket.id;
    let initial = host.external_call(id, inspect()).await.unwrap();
    let prepare = || {
        patch(
            initial["snapshot"].as_str().unwrap(),
            json!({
                "previewOnly":true,"reason":"Connect Y to B",
                "replaceInput":{"target":{"component":"c200_100","port":0},"source":{"component":"c100_180","port":0}},
                "vectors":[{"inputs":{"A":0,"B":1},"expected":{"Y":1}}]
            }),
        )
    };
    assert!(host.external_call(id, prepare()).await.is_err());
    host.external_allow_proposals(id, true).unwrap();
    let initial = host.external_call(id, inspect()).await.unwrap();
    assert_eq!(initial["proposals"]["previewOnly"], true);
    let edit = host.external_call(id, prepare()).await.unwrap();
    assert_eq!(edit["state"], "private");
    assert!(host.external_call(id, prepare()).await.is_err());
    assert!(
        host.external_call(id, propose(initial["snapshot"].as_str().unwrap()))
            .await
            .is_err()
    );
    let private = host
        .external_call(id, inspect_private(&edit))
        .await
        .unwrap();
    for field in ["revision", "scope", "snapshot", "portSnapshot", "document"] {
        assert_ne!(initial[field], private[field], "{field}");
    }
    assert_eq!(private["document"], edit["document"]);
    assert!(
        private["document"]
            .as_str()
            .unwrap()
            .starts_with("candidate:")
    );
    assert_eq!(private["dependencies"], initial["dependencies"]);
    assert!(!private.to_string().contains("untouched.circ"));
    assert!(
        host.external_review(id, serde_json::from_value(edit["id"].clone()).unwrap())
            .await
            .is_err()
    );
    let ports = |p: &Value| {
        tool(
            "Ports",
            json!({"candidate":edit["id"],"circuit":"main","snapshot":p["portSnapshot"]}),
        )
    };
    assert!(host.external_call(id, ports(&initial)).await.is_err());
    let ends = host.external_call(id, ports(&private)).await.unwrap();
    let net = |name: &str| {
        ends["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["componentId"] == name)
            .unwrap()["ends"][0]["netBits"]
            .clone()
    };
    assert_eq!(net("c200_100"), net("c100_180"));
    assert_ne!(net("c200_100"), net("c100_100"));
    let start = json!({"op":"start","circuit":"main","engine":"rust","drives":{"A":"c100_100","B":"c100_180"},"observe":{"Y":{"component":"c200_100","port":0}},"initial":{"A":0,"B":1}});
    let source = |a| host.external_call(id, act(&initial, None, a));
    let test = |a| host.external_call(id, act(&private, Some(&edit), a));
    let wrong = source(start.clone()).await.unwrap();
    let right = test(start.clone()).await.unwrap();
    assert_eq!(wrong["signals"]["Y"], "0");
    assert_eq!(right["signals"]["Y"], "1");
    assert!(source(start.clone()).await.is_err());
    assert!(test(start.clone()).await.is_err());
    assert!(test(json!({"op":"stop","run":wrong["run"]})).await.is_err());
    assert!(
        source(json!({"op":"read","run":right["run"]}))
            .await
            .is_err()
    );
    let later = test(json!({"op":"tick","run":right["run"],"count":1024}))
        .await
        .unwrap();
    assert_eq!(later["ticks"], 1024);
    let fragment=test(json!({"op":"fragment","circuit":"main","keep":["c320_200"],"pins":[{"component":"c320_200","port":1}]})).await.unwrap();
    let fragment_page = json!({"op":"page","fragment":fragment["snapshot"],"offset":0});
    assert!(source(fragment_page.clone()).await.is_err());
    assert_eq!(test(fragment_page).await.unwrap(), fragment);
    assert_eq!(initial, host.external_call(id, inspect()).await.unwrap());
    assert!(host.simulation.run().is_none());
    assert!(matches!(
        *ticket.updates.borrow(),
        Status::Connected { preview: None, .. }
    ));
    let offered = host
        .external_call(id, finish(&edit, "submit"))
        .await
        .unwrap();
    assert_eq!(offered["checks"]["before"]["passed"], 0);
    assert_eq!(offered["checks"]["after"]["passed"], 1);
    assert_eq!(offered["state"], "pending");
    assert_ne!(offered["id"], edit["id"]);
    assert_eq!(
        host.external_call(id, finish(&edit, "submit")).await,
        Err(STALE)
    );
    assert_eq!(
        host.external_call(id, inspect_private(&edit)).await,
        Err(STALE)
    );
    assert_eq!(
        test(json!({"op":"read","run":right["run"]})).await,
        Err(STALE)
    );
    assert_eq!(
        source(json!({"op":"read","run":wrong["run"]}))
            .await
            .unwrap()["ticks"],
        0
    );
    assert!(source(start).await.is_ok());
    assert_eq!(
        host.external_call(id, inspect()).await.unwrap()["revision"],
        initial["revision"]
    );
    let token = serde_json::from_value(offered["id"].clone()).unwrap();
    host.external_apply(id, token, view(&host, 2).await)
        .await
        .unwrap();
    host.external_view(id, view(&host, 3).await).unwrap();
    let applied = host.external_call(id, inspect()).await.unwrap();
    assert_eq!(applied["revision"], private["revision"]);
    assert_eq!(applied["items"], private["items"]);
    assert_eq!(applied["document"], initial["document"]);
    assert_eq!(fs::read_to_string(&path).unwrap(), drawing);
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn discarded_revoked_or_replaced_candidates_cannot_be_reused() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pair.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(dir.path());
    open(&host, &path).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    async fn create(host: &Host, id: Uuid) -> Value {
        let page = host.external_call(id, inspect()).await.unwrap();
        let call = patch(
            page["snapshot"].as_str().unwrap(),
            json!({"previewOnly":true,
          "attributes":[{"component":"c100_100","values":{"label":"D"}}]}),
        );
        host.external_call(id, call).await.unwrap()
    }
    let first = create(&host, id).await;
    assert_eq!(
        host.external_call(id, finish(&first, "discard"))
            .await
            .unwrap()["state"],
        "discarded"
    );
    let second = create(&host, id).await;
    assert_eq!(first["revision"], second["revision"]);
    assert_ne!(first["document"], second["document"]);
    assert_ne!(first["scope"], second["scope"]);
    assert_eq!(
        host.external_call(id, finish(&first, "submit")).await,
        Err(STALE)
    );
    let mut other = view(&host, 2).await;
    other.circuit = "another".into();
    host.external_view(id, other).unwrap();
    host.external_view(id, view(&host, 3).await).unwrap();
    assert_eq!(
        host.external_call(id, inspect_private(&second)).await,
        Err(STALE)
    );
    let third = create(&host, id).await;
    host.external_allow_proposals(id, false).unwrap();
    host.external_allow_proposals(id, true).unwrap();
    assert_eq!(
        host.external_call(id, finish(&third, "submit")).await,
        Err(STALE)
    );
    let fourth = create(&host, id).await;
    let next = connect(&host).await.id;
    host.external_allow_proposals(next, true).unwrap();
    assert!(
        host.external_call(id, inspect_private(&fourth))
            .await
            .is_err()
    );
    assert_eq!(
        host.external_call(next, finish(&fourth, "submit")).await,
        Err(STALE)
    );
    let fifth = create(&host, next).await;
    let original = view(&host, 1).await;
    {
        // Even if no call saw the intermediate edit, Undo cannot revive
        // a private proposal that was prepared on the earlier source.
        let mut workspace = host.workspace.lock().await;
        let document = workspace.get_mut(&original.id).unwrap();
        document
            .edit(
                &original.revision,
                "main",
                Edit::Wire {
                    points: vec![Point { x: 10, y: 20 }, Point { x: 30, y: 20 }],
                },
            )
            .unwrap();
        document.undo(&document.revision()).unwrap();
        assert_eq!(document.revision(), original.revision);
    }
    assert_eq!(
        host.external_call(next, finish(&fifth, "submit")).await,
        Err(STALE)
    );
    let sixth = create(&host, next).await;
    fs::write(&path, EMPTY_CIRCUIT).unwrap();
    assert_eq!(
        host.external_call(next, finish(&sixth, "submit")).await,
        Err(CHANGED)
    );
    assert!(host.external_call(next, inspect()).await.is_err());
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn candidate_does_not_share_live_inputs_or_survive_library_replacement() {
    let root = tempfile::tempdir().unwrap();
    dependencies::write_project(root.path());
    let host = desktop(root.path());
    open(&host, &root.path().join("root.circ")).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let original = view(&host, 1).await;
    host.dispatch(crate::SimulationRequest::SimulationInputs {
        engine: None,
        document_id: original.id.clone(),
        revision: original.revision.clone(),
        circuit: "main".into(),
        pins: BTreeMap::from([("c100_100".into(), true)]),
        frequency: None,
    })
    .await
    .unwrap();
    let live = host.simulation.run().unwrap();
    let page = host.external_call(id, inspect()).await.unwrap();
    let call = patch(
        page["snapshot"].as_str().unwrap(),
        json!({
            "previewOnly": true, "attributes":[{"component":"c100_100","values":{"label":"D"}}]
        }),
    );
    let trial = host.external_call(id, call).await.unwrap();
    let frame = host
        .external_call(
            id,
            act(
                &trial,
                Some(&trial),
                json!({
                    "op":"start","engine":"compatibility","circuit":"main","initial":{"D":0},
                    "drives":{"D":"c100_100"},"observe":{"Y":{"component":"c200_100","port":0}}
                }),
            ),
        )
        .await
        .unwrap();
    assert_eq!(frame["signals"]["Y"], "0");
    assert_eq!(host.simulation.run().unwrap(), live);
    dependencies::replace_and_restore(&root.path().join("nested.circ"));
    assert_eq!(
        host.external_call(id, finish(&trial, "submit")).await,
        Err(CHANGED)
    );
    assert_eq!(view(&host, 2).await.revision, original.revision);
    host.shutdown().await;
}
