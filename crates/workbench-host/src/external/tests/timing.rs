use super::*;

fn ask(snapshot: &Value, sequence: Value) -> Call {
    serde_json::from_value(json!({
        "tool":"Timing", "args":{"snapshot":snapshot, "sequence":sequence}
    }))
    .unwrap()
}

fn plan() -> Value {
    json!({
        "inputs":{"A":0}, "ticks":2,
        "events":[{"input":"A","tick":0,"value":1},{"input":"A","tick":2,"value":0}],
        "watches":[{"component":"c200_100","port":0,"expected":[
            {"tick":2,"value":1},{"tick":0,"value":1}
        ]}]
    })
}

#[tokio::test]
async fn timing_requests_have_bounded_inputs_and_no_program_or_live_controls() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    let file = dir.path().join("shared.circ");
    fs::write(&file, PAIR).unwrap();
    open(&host, &file).await;
    let id = connect(&host).await.id;
    let snapshot = host.external_call(id, inspect()).await.unwrap()["snapshot"].clone();
    for key in [
        "program",
        "path",
        "documentId",
        "reset",
        "buttons",
        "command",
    ] {
        let mut sequence = plan();
        sequence[key] = json!("private");
        assert!(
            serde_json::from_value::<Timing>(json!({"snapshot":snapshot,"sequence":sequence}))
                .is_err()
        );
    }
    for (key, invalid) in [
        ("ticks", json!(0)),
        ("ticks", json!(129)),
        ("inputs", json!({})),
        ("inputs", json!({"A":2})),
        ("inputs", json!({"Y":0})),
        ("events", json!([{"tick":0,"input":"X","value":0}])),
        ("events", json!([{"tick":3,"input":"A","value":1}])),
        ("events", json!([{"tick":0,"input":"A","value":2}])),
        (
            "events",
            json!([{"tick":1,"input":"A","value":0},{"tick":1,"input":"A","value":1}]),
        ),
        ("watches", json!([])),
        ("watches", json!([{"component":"w0","port":0}])),
        ("watches", json!([{"component":"c200_100","port":256}])),
        (
            "watches",
            json!([{"component":"c200_100","port":0},{"component":"c200_100","port":0}]),
        ),
        (
            "watches",
            json!([{"component":"c200_100","port":0,"expected":[{"tick":3,"value":1}]}]),
        ),
        (
            "watches",
            json!([{"component":"c200_100","port":0,"expected":[{"tick":2,"value":1},{"tick":2,"value":0}]}]),
        ),
    ] {
        let mut sequence = plan();
        sequence[key] = invalid;
        let reason = host
            .external_call(id, ask(&snapshot, sequence))
            .await
            .unwrap_err();
        assert!(
            !reason.contains("运行环境"),
            "invalid input must be rejected before using the runtime"
        );
    }
    assert_eq!(
        host.external_call(id, ask(&json!("expired"), plan())).await,
        Err(STALE)
    );
    assert_eq!(
        host.external_call(id, inspect()).await.unwrap()["snapshot"],
        snapshot
    );
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn timing_samples_are_scoped_and_leave_a_live_frame_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("shared.circ");
    fs::write(&file, PAIR).unwrap();
    let host = desktop(dir.path());
    open(&host, &file).await;
    let v = view(&host, 0).await;
    host.dispatch(crate::SimulationRequest::SimulationStart {
        document_id: v.id.clone(),
        revision: v.revision.clone(),
        circuit: "main".into(),
        frequency: None,
    })
    .await
    .unwrap();
    let frame = host.simulation.frame().unwrap();
    let id = connect(&host).await.id;
    let doc = host.external_call(id, inspect()).await.unwrap();
    let run = |sequence| host.external_call(id, ask(&doc["snapshot"], sequence));
    let result = run(plan()).await.unwrap();
    assert_eq!(result["status"], "failed");
    assert_eq!(result["passed"], 1);
    assert_eq!(result["failed"], 1);
    assert_eq!(result["checks"][0]["tick"], 0);
    assert_eq!(result["checks"][1]["value"], 0);
    for (tick, value) in [1, 1, 0].into_iter().enumerate() {
        let sample = &result["samples"][tick];
        assert_eq!(sample["tick"], tick);
        assert_eq!(sample["signals"]["c200_100:0"]["value"], value);
    }
    let data = result.to_string();
    for secret in [v.id.as_str(), "shared.circ", "documentId", "runtime"] {
        assert!(!data.contains(secret));
    }
    let mut sequence = plan();
    sequence["watches"][0]["expected"] = json!([]);
    assert_eq!(run(sequence.clone()).await.unwrap()["status"], "unchecked");
    sequence["watches"][0]["port"] = json!(9);
    let failure = run(sequence).await.unwrap_err();
    assert!(!failure.contains("shared.circ"));
    assert_eq!(run(plan()).await.unwrap(), result);
    assert_eq!(host.simulation.frame().unwrap(), frame);
    assert_eq!(host.external_call(id, inspect()).await.unwrap(), doc);
    assert_eq!(fs::read_to_string(&file).unwrap(), PAIR);
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn an_unhelpful_proposal_discloses_new_failures_without_editing() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("sample.circ");
    fs::write(&file, PAIR).unwrap();
    let host = desktop(dir.path());
    open(&host, &file).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let inspected = host.external_call(id, inspect()).await.unwrap();
    let snapshot = inspected["snapshot"].as_str().unwrap();
    let mut sequence = plan();
    sequence["watches"][0]["expected"][0]["value"] = json!(0);
    let edit = patch(
        snapshot,
        json!({
            "reason":"Disconnect the output.",
            "removeWires":["w0"],
            "sequence":sequence,
            "vectors":[{"inputs":{"A":1},"expected":{"Y":1}}]
        }),
    );
    let response = host.external_call(id, edit).await.unwrap();
    let token = serde_json::from_value(response["id"].clone()).unwrap();
    let review = json!(host.external_review(id, token).await.unwrap());
    assert_eq!(review["timing"], response["timing"]);
    assert_eq!(review["checks"], response["checks"]);
    let trace = &review["timing"];
    assert_eq!(trace["before"]["passed"], 2);
    assert_eq!(trace["after"]["failed"], 2);
    assert_eq!(trace["after"]["checks"][0]["value"], Value::Null);
    assert_eq!(trace["events"], sequence["events"]);
    assert!(trace["before"].get("samples").is_none());
    assert_eq!(review["checks"]["before"]["passed"], 1);
    assert_eq!(review["checks"]["after"]["failed"], 1);
    host.external_decline(id, token).unwrap();
    assert_eq!(
        host.external_call(id, inspect()).await.unwrap()["snapshot"],
        snapshot
    );
    assert_eq!(fs::read_to_string(file).unwrap(), PAIR);
    host.shutdown().await;
}
