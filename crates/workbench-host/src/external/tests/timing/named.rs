use super::*;
use crate::documents::checks::timing;

#[test]
fn named_and_addressed_watches_are_disjoint_in_the_tool_and_on_the_wire() {
    let schema = json!(schemars::schema_for!(Timing));
    let proposal = json!(schemars::schema_for!(Propose));
    assert_eq!(schema["$defs"]["Watch"], proposal["$defs"]["Watch"]);
    let choices = schema["$defs"]["Watch"]["anyOf"]
        .as_array()
        .unwrap_or_else(|| panic!("{schema}"));
    assert_eq!(choices.len(), 3);
    for choice in choices {
        let fields = choice["properties"].as_object().unwrap();
        assert!(fields.contains_key("expected"));
        assert_eq!(
            ["pin", "driver", "component"]
                .into_iter()
                .filter(|s| fields.contains_key(*s))
                .count(),
            1
        );
        assert_eq!(
            fields.contains_key("component"),
            fields.contains_key("port")
        );
        assert_eq!(choice["additionalProperties"], false);
    }
    for watch in [
        json!({"pin":"Y","driver":"Y"}),
        json!({"driver":"Y","component":"c200_100","port":0}),
        json!({"pin":"Y","component":"c200_100"}),
        json!({"pin":"Y","port":0}),
        json!({"pin":"Y","component":"c200_100","port":0}),
        json!({"pin":null,"component":"c200_100","port":0}),
        json!({"pin":"Y","path":"main"}),
        json!({"component":"c200_100"}),
        json!({"port":0}),
    ] {
        assert!(
            serde_json::from_value::<Timing>(json!({
                "snapshot":"unit","sequence":{"ticks":1,"watches":[watch]}
            }))
            .is_err(),
            "{watch}"
        );
    }
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn a_check_file_and_check_timing_follow_the_same_output_in_two_drawings() {
    let plan = json!({"ticks":2,"inputs":{"A":0},
        "events":[{"tick":2, "input":"A","value":0},{"tick":0,"input":"A","value":1}],
        "watches":[{"pin":"Key","expected":[{"tick":2,"value":0},{"tick":0,"value":1}]}]
    });
    for (x, version) in [(200, "2.16.1.4"), (310, "2.15.0.2.exe")] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.circ");
        let source = PAIR
            .replace("200,100", &format!("{x},100"))
            .replace("2.16.1.4", version)
            .replace("\"Y\"", "\"Key\"");
        fs::write(&path, &source).unwrap();
        let host = desktop(dir.path());
        open(&host, &path).await;
        let v = view(&host, 0).await;
        let local = host
            .dispatch(DocumentRequest::CheckCases {
                id: v.id,
                revision: v.revision,
                circuit: v.circuit,
                input: plan.to_string(),
            })
            .await
            .unwrap();
        assert_eq!(local["kind"], "timing");
        assert_eq!(local["plan"], plan);
        assert_eq!(local["status"], "passed");
        let id = connect(&host).await.id;
        let snapshot = host.external_call(id, inspect()).await.unwrap()["snapshot"].clone();
        let query = |s| host.external_call(id, ask(&snapshot, s));
        let result = query(plan.clone()).await.unwrap();
        assert_eq!(result["checks"], local["checks"]);
        assert_eq!(result["passed"], 2);
        let component = format!("c{x}_100");
        for row in result["checks"].as_array().unwrap() {
            assert_eq!(row["component"], component);
            assert_eq!(row["port"], 0);
            assert_eq!(row["pin"], "Key");
        }
        let unchecked = query(json!({"inputs":{"A":1},"ticks":1,"watches":[{"pin":"Key"}]}))
            .await
            .unwrap();
        assert_eq!(unchecked["status"], "unchecked");
        assert_eq!(
            unchecked["ports"],
            json!([{"pin":"Key","component":component,"port":0}])
        );
        assert_eq!(
            unchecked["samples"][0]["signals"][format!("{component}:0")]["value"],
            1
        );
        assert_eq!(fs::read_to_string(path).unwrap(), source);
        host.shutdown().await;
    }
}

fn drawing(
    source: &str,
) -> (
    vibe_circuit_document::Document,
    vibe_circuit_document::Circuit,
) {
    let doc = vibe_circuit_document::Document::from_bytes(
        "sample.circ".into(),
        None,
        source.as_bytes().to_vec(),
        true,
    )
    .unwrap();
    let circuit = doc.circuit_view("main").unwrap().unwrap();
    (doc, circuit)
}

#[tokio::test]
async fn driver_rebinds_in_the_builtin_engine_and_rejects_uncertain_sources() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(
        dir.path().join("product.json"),
        r#"{"schema":1,"standalone":true}"#,
    )
    .unwrap();
    let host = host(dir.path(), "state");
    let plan = json!({
        "ticks":1, "inputs":{"A":0}, "events":[{"tick":1,"values":{"A":1}}],
        "watches":[{"driver":"Y","expected":[{"tick":1,"value":1}]}]
    })
    .to_string();
    let run = async |source: &str| {
        let (doc, _) = drawing(source);
        crate::documents::checks::run(&host, &doc, "main", &plan).await
    };
    for x in [100, 140] {
        let report = run(&PAIR.replace("(100,100)", &format!("({x},100)")))
            .await
            .unwrap();
        assert_eq!(report["engine"], "rust");
        assert_eq!(report["status"], "passed");
        assert_eq!(
            report["targets"],
            json!([{"driver":"Y","component":format!("c{x}_100"),"port":0}])
        );
    }
    let floating = PAIR.replace(r#"<wire from="(100,100)" to="(200,100)"/>"#, "");
    let conflict = PAIR.replace(
        r#"<a name="output""#,
        r#"<a name="width" val="2"/><a name="output""#,
    );
    let multiple = PAIR.replace(
        "</circuit>",
        r#"
        <comp lib="0" name="Constant" loc="(200,150)"/>
        <wire from="(200,150)" to="(200,100)"/></circuit>"#,
    );
    for invalid in [floating, conflict, multiple] {
        assert!(run(&invalid).await.unwrap_err().contains("唯一驱动端"));
    }
}

#[tokio::test]
async fn only_a_unique_local_builtin_output_can_supply_a_named_watch() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    let bind = async |source: &str, label: &str| {
        let (doc, circuit) = drawing(source);
        let plan: timing::Sequence = serde_json::from_value(json!({
            "ticks":1, "inputs":{"A":0},
            "watches":[{"pin":label,"expected":[{"tick":0,"value":0}]}]
        }))
        .unwrap();
        plan.bind_for_review(&host, &doc, &circuit).await.is_ok()
    };
    let rename = |label: &str| PAIR.replace("\"Y\"", &format!("\"{label}\""));
    for name in [" Y ", &"字".repeat(42)] {
        assert!(bind(&rename(name), name).await);
    }
    for name in [" ", "A", &"字".repeat(43)] {
        assert!(!bind(&rename(name), name).await);
    }
    let fake = PAIR
        .replace(
            "lib=\"0\" name=\"Pin\" loc=\"(200",
            "lib=\"2\" name=\"Pin\" loc=\"(200",
        )
        .replace("<main", "<lib desc=\"file#logic.circ\" name=\"2\"/><main");
    let duplicate = PAIR.replace(
        "</circuit>",
        r#"<comp lib="0" name="Pin" loc="(200,200)">
        <a name="output" val="true"/><a name="label" val="Y"/></comp></circuit>"#,
    );
    assert!(!bind(&fake, "Y").await);
    assert!(!bind(&duplicate, "Y").await);
    let other_sheet = PAIR.replace(
        "</project>",
        r#"<circuit name="Other"><comp lib="0" name="Pin" loc="(200,200)">
        <a name="output" val="true"/><a name="label" val="Y"/></comp></circuit></project>"#,
    );
    assert!(bind(&other_sheet, "Y").await);
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn a_review_rebinds_the_label_but_refuses_a_different_interface() {
    let dir = tempfile::tempdir().unwrap();
    let host = desktop(dir.path());
    let plan: timing::Sequence = serde_json::from_value(json!({
        "ticks":1,"inputs":{"A":1},"watches":[{"pin":"Y","expected":[{"tick":1,"value":1}]}]
    }))
    .unwrap();
    let (original, before) = drawing(PAIR);
    let (proposed, after) = drawing(&PAIR.replace("200,100", "280,100"));
    let old = plan
        .bind_for_review(&host, &original, &before)
        .await
        .unwrap();
    let moved = plan
        .bind_for_review(&host, &proposed, &after)
        .await
        .unwrap();
    let ports = {
        let mut native = host.native.lock().await;
        let a = old
            .locations(&native.observe(&original.snapshot(), "main").await.unwrap())
            .unwrap();
        let b = moved
            .locations(&native.observe(&proposed.snapshot(), "main").await.unwrap())
            .unwrap();
        a.into_iter().zip(b).collect()
    };
    let review = timing::compare(&host, &old, &moved, ports).await.unwrap();
    let row = &review["ports"][0];
    assert_eq!(row["pin"], "Y");
    assert_eq!(row["component"], "c200_100");
    assert_eq!(row["afterComponent"], "c280_100");
    assert_eq!(row["beforeAt"], json!({"x":200,"y":100}));
    assert_eq!(row["afterAt"], json!({"x":280,"y":100}));
    for (side, key) in [("before", "component"), ("after", "afterComponent")] {
        assert_eq!(review[side]["checks"][0]["component"], row[key]);
        assert_eq!(review[side]["status"], "passed");
    }
    let (changed, wider) = drawing(&PAIR.replace(
        "<a name=\"output\"",
        "<a name=\"width\" val=\"2\"/><a name=\"output\"",
    ));
    let changed_width = plan.bind_for_review(&host, &changed, &wider).await.unwrap();
    assert!(
        timing::compare(
            &host,
            &old,
            &changed_width,
            vec![(before.components[1].location, before.components[1].location)]
        )
        .await
        .is_err()
    );
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn swapping_names_cannot_fix_a_bad_signal_and_a_physical_watch_survives_a_rename() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("outputs.circ");
    let source = PAIR.replace(
        "</circuit>",
        r#"
        <comp lib="0" name="Constant" loc="(100,200)"><a name="value" val="0x1"/></comp>
        <comp lib="0" name="Pin" loc="(200,200)"><a name="output" val="true"/>
        <a name="facing" val="west"/><a name="label" val="Z"/></comp>
        <wire from="(100,200)" to="(200,200)"/></circuit>"#,
    );
    fs::write(&path, &source).unwrap();
    let host = desktop(dir.path());
    open(&host, &path).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let doc = host.external_call(id, inspect()).await.unwrap();
    let snapshot = doc["snapshot"].as_str().unwrap();
    let swap = patch(
        snapshot,
        json!({
            "reason":"Swap output labels.",
            "attributes":[{"component":"c200_100","values":{"label":"Z"}},
                          {"component":"c200_200","values":{"label":"Y"}}],
            "sequence":{"ticks":1,"inputs":{"A":0},"watches":[{"pin":"Y","expected":[{"tick":1,"value":1}]}]}
        }),
    );
    let error = host.external_call(id, swap).await.unwrap_err();
    assert!(
        error.contains("component") && error.contains("port"),
        "{error}"
    );
    let rename = patch(
        snapshot,
        json!({
            "reason":"Rename a physical output.",
            "attributes":[{"component":"c200_100","values":{"label":"Other"}}],
            "sequence":{"ticks":1,"inputs":{"A":0},"watches":[{"component":"c200_100","port":0,"expected":[{"tick":1,"value":1}]}]}
        }),
    );
    let review = host.external_call(id, rename).await.unwrap();
    assert_eq!(review["timing"]["before"]["failed"], 1);
    assert_eq!(review["timing"]["after"]["failed"], 1);
    assert!(review["timing"]["ports"][0].get("pin").is_none());
    host.external_decline(id, serde_json::from_value(review["id"].clone()).unwrap())
        .unwrap();
    assert_eq!(fs::read_to_string(path).unwrap(), source);
    host.shutdown().await;
}
