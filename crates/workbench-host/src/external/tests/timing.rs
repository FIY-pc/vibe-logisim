mod named;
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
        ("watches", json!([{"pin":" "} ])),
        ("watches", json!([{"pin":""}])),
        ("watches", json!([{"pin":"A"}])),
        ("watches", json!([{"pin":"Y "} ])),
        ("watches", json!([{"pin":"Y"},{"pin":"Y"}])),
        (
            "watches",
            json!([{"pin":"Y"},{"component":"c200_100","port":0}]),
        ),
        (
            "watches",
            json!([{"component":"c200_100","port":0},{"pin":"Y"}]),
        ),
        (
            "watches",
            json!([{"pin":"Y","expected":[{"tick":0,"value":2}]}]),
        ),
        (
            "watches",
            json!([{"pin":"Y","expected":[{"tick":0,"value":0},{"tick":0,"value":1}]}]),
        ),
        ("watches", json!([{"component":"w0","port":0}])),
        ("watches", json!([{"component":"c200_100","port":256}])),
        (
            "watches",
            json!([{"component":"c200_100","port":0,"expected":[{"tick":0,"value":2}]}]),
        ),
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
        replace_run_id: None,
        engine: None,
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
    sequence["watches"][0] =
        json!({"pin":"Y","expected":[{"tick":0,"value":1},{"tick":2,"value":0}]});
    let rename = patch(
        snapshot,
        json!({
            "reason":"Rename the watched output.",
            "attributes":[{"component":"c200_100","values":{"label":"Other"}}],
            "sequence":sequence,
        }),
    );
    let error = host.external_call(id, rename).await.unwrap_err();
    assert!(error.contains("输出引脚"), "{error}");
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
    assert_eq!(trace["ports"][0]["pin"], "Y");
    assert_eq!(trace["ports"][0]["component"], "c200_100");
    assert_eq!(trace["ports"][0]["afterComponent"], "c200_100");
    assert_eq!(trace["ports"][0]["beforeAt"], json!({"x":200, "y":100}));
    assert_eq!(trace["ports"][0]["afterAt"], trace["ports"][0]["beforeAt"]);
    assert_eq!(trace["before"]["checks"][0]["pin"], "Y");
    assert_eq!(trace["after"]["checks"][0]["pin"], "Y");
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

#[tokio::test]
#[ignore = "starts JVMs"]
async fn a_later_event_must_not_mask_an_oscillation_during_the_same_tick() {
    // Y = NAND(A, B, Y). Turning A on before turning B off briefly
    // enables the feedback loop. The reverse order is stable throughout.
    const FEEDBACK: &str = r##"<project source="VERSION" version="1.0">
<lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>
<main name="main"/><circuit name="main">
<comp lib="0" name="Pin" loc="(100,80)"><a name="label" val="A"/></comp>
<comp lib="0" name="Pin" loc="(100,100)"><a name="label" val="B"/></comp>
<comp lib="1" name="NAND Gate" loc="(200,100)"><a name="size" val="50"/><a name="inputs" val="3"/></comp>
<wire from="(100,80)" to="(140,80)"/>
<wire from="(100,100)" to="(140,100)"/>
<wire from="(200,100)" to="(220,100)"/>
<wire from="(220,100)" to="(220,150)"/>
<wire from="(120,150)" to="(220,150)"/>
<wire from="(120,120)" to="(120,150)"/>
<wire from="(120,120)" to="(140,120)"/>
</circuit></project>"##;
    for version in ["2.16.1.4", "2.15.0.2.exe"] {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("feedback.circ");
        let source = FEEDBACK.replace("VERSION", version);
        fs::write(&file, &source).unwrap();
        let host = desktop(dir.path());
        open(&host, &file).await;
        let id = connect(&host).await.id;
        let doc = host.external_call(id, inspect()).await.unwrap();
        let mut sequence = json!({
            "inputs":{"A":0,"B":1}, "ticks":2,
            "events":[{"input":"A","tick":1,"value":1},{"input":"B","tick":1,"value":0}],
            "watches":[{"component":"c200_100","port":0,"expected":[
                {"tick":0,"value":1},{"tick":1,"value":1},{"tick":2,"value":1}
            ]}]
        });
        let run = |seq| host.external_call(id, ask(&doc["snapshot"], seq));
        let mut enabled = sequence.clone();
        enabled["events"].as_array_mut().unwrap().pop();
        let oscillating = run(enabled).await.unwrap();
        assert_eq!(oscillating["oscillating"], true, "{version} {oscillating}");
        let unstable = run(sequence.clone()).await.unwrap();
        sequence["events"].as_array_mut().unwrap().reverse();
        let stable = run(sequence).await.unwrap();
        assert_eq!(stable["passed"], 3, "{version} {stable}");
        assert_eq!(unstable["status"], "incomplete", "{version} {unstable}");
        assert_eq!(unstable["oscillating"], true);
        assert_eq!(unstable["throughTick"], 1);
        assert_eq!(unstable["passed"], 1);
        assert_eq!(unstable["failed"], 1);
        assert_eq!(unstable["unreached"], 1);
        assert_eq!(fs::read_to_string(file).unwrap(), source);
        host.shutdown().await;
    }
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn a_failed_vector_can_lose_one_correct_output_and_a_watch_can_move() {
    const CIRCUIT: &str = r##"<project source="2.16.1.4" version="1.0">
<lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>
<main name="main"/><circuit name="main">
<comp lib="0" name="Pin" loc="(50,50)"><a name="label" val="A"/></comp>
<comp lib="1" name="AND Gate" loc="(200,100)"><a name="size" val="50"/><a name="inputs" val="2"/></comp>
<comp lib="0" name="Constant" loc="(100,120)"><a name="value" val="0x1"/></comp>
<comp lib="0" name="Constant" loc="(100,100)"><a name="value" val="0x0"/></comp>
<comp lib="0" name="Constant" loc="(100,200)"><a name="value" val="0x1"/></comp>
<comp lib="0" name="Constant" loc="(100,250)"><a name="value" val="0x0"/></comp>
<comp lib="0" name="Pin" loc="(200,200)"><a name="output" val="true"/>
<a name="facing" val="west"/><a name="label" val="X"/></comp>
<comp lib="0" name="Pin" loc="(200,250)"><a name="output" val="true"/>
<a name="facing" val="west"/><a name="label" val="Y"/></comp>
<wire from="(100,120)" to="(150,120)"/><wire from="(100,100)" to="(150,100)"/>
<wire from="(100,200)" to="(200,200)"/><wire from="(100,250)" to="(200,250)"/>
</circuit></project>"##;
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("gate.circ");
    fs::write(&file, CIRCUIT).unwrap();
    let host = desktop(dir.path());
    open(&host, &file).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let inspected = host.external_call(id, inspect()).await.unwrap();
    let ports = host
        .external_call(
            id,
            serde_json::from_value(json!({"tool":"Connections","args":{
        "snapshot":inspected["snapshot"],"ids":["c200_100"]}}))
            .unwrap(),
        )
        .await
        .unwrap();
    let old_port = ports["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["kind"] == "port" && p["component"] == "c200_100" && p["port"] == 2)
        .unwrap();
    let edit = patch(
        inspected["snapshot"].as_str().unwrap(),
        json!({
            "reason":"Adjust two outputs and the number of gate inputs.",
            "attributes":[{"component":"c200_100","values":{"inputs":"3"}},
                {"component":"c100_200","values":{"value":"0x0"}},
                {"component":"c100_250","values":{"value":"0x1"}}],
            "sequence":{"inputs":{"A":0},"ticks":1,
                "watches":[{"component":"c200_100","port":2,"expected":[{"tick":0,"value":0}]}]},
            "vectors":[{"inputs":{"A":0},"expected":{"X":1,"Y":1}},
                {"inputs":{"A":1},"expected":{"X":1}}]
        }),
    );
    let reply = host.external_call(id, edit).await.unwrap();
    let timing = &reply["timing"];
    assert_eq!(timing["before"]["checks"][0]["value"], 1, "{timing}");
    assert_eq!(timing["after"]["checks"][0]["value"], 0, "{timing}");
    let port = &timing["ports"][0];
    assert_eq!(port["beforeAt"], old_port["location"]);
    assert_eq!(port["beforeAt"], json!({"x":150,"y":120}));
    assert_eq!(port["afterAt"], json!({"x":150,"y":100}));
    let checks = &reply["checks"];
    assert_eq!(checks["before"]["failed"], 1);
    assert_eq!(checks["after"]["failed"], 2);
    for row in checks["after"]["rows"].as_array().unwrap() {
        assert_eq!(row["regressedOutputs"], json!(["X"]));
    }
    let token = serde_json::from_value(reply["id"].clone()).unwrap();
    let review = json!(host.external_review(id, token).await.unwrap());
    assert_eq!(review["timing"], reply["timing"]);
    assert_eq!(review["checks"], reply["checks"]);
    host.external_decline(id, token).unwrap();
    assert_eq!(fs::read_to_string(file).unwrap(), CIRCUIT);
    host.shutdown().await;
}
