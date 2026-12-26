use crate::run::Runs;
use serde_json::json;
use vibe_circuit_document::{Document, EMPTY_CIRCUIT, Point};
use vibe_logisim_runtime::{
    Native,
    rewire::{Request, Terminal, plan},
};

// The first document wire crosses a T. A tap at x=180 still needs the old
// signal, the splitter joins its other two bits to an unrelated high bit.
fn circuit() -> Document {
    let body = r#"
    <comp lib="0" name="Pin" loc="(80,110)"><a name="width" val="2"/><a name="tristate" val="false"/></comp>
    <comp lib="0" name="Pin" loc="(80,210)"><a name="width" val="2"/><a name="tristate" val="false"/></comp>
    <comp lib="0" name="Pin" loc="(80,280)"><a name="width" val="3"/><a name="tristate" val="false"/></comp>
    <comp lib="0" name="Pin" loc="(240,120)"><a name="tristate" val="false"/></comp>
    <comp lib="0" name="Pin" loc="(270,50)"><a name="width" val="2"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
    <comp lib="0" name="Pin" loc="(460,120)"><a name="width" val="3"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
    <comp lib="0" name="Splitter" loc="(400,120)">
      <a name="appear" val="center"/><a name="facing" val="west"/>
      <a name="incoming" val="3"/><a name="fanout" val="2"/>
      <a name="bit0" val="0"/><a name="bit1" val="0"/><a name="bit2" val="1"/>
    </comp>
    <wire from="(80,110)" to="(380,110)"/>
    <wire from="(180,110)" to="(180,50)"/>
    <wire from="(180,50)" to="(270,50)"/>
    <wire from="(240,120)" to="(380,120)"/>
    <wire from="(400,120)" to="(460,120)"/>
    "#;
    let xml = EMPTY_CIRCUIT
        .replace("2.7.1", "2.15.0.2")
        .replace("</circuit>", &format!("{body}</circuit>"));
    Document::from_bytes("bus.circ".into(), None, xml.into_bytes(), true).unwrap()
}

fn check_truth_table(doc: &Document, changed: bool) {
    let mut runs = Runs::default();
    let start = runs
        .request(
            doc,
            &json!({
                "op":"start","circuit":"main",
                "drives":{"a":"c80_110","b":"c80_210","high":"c240_120"},
                "observe":{"tap":{"component":"c270_50"},"bus":{"component":"c460_120"}}
            }),
        )
        .unwrap();
    for a in 0..4 {
        for b in 0..4 {
            for high in 0..2 {
                let read = runs
                    .request(
                        doc,
                        &json!({
                            "op":"set","run":start["run"],"values":{"a":a,"b":b,"high":high}
                        }),
                    )
                    .unwrap();
                let low = if changed { b } else { a };
                assert_eq!(
                    read["signals"],
                    json!({"tap": format!("{a:02b}"), "bus":format!("{high}{low:02b}")})
                );
            }
        }
    }
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn changes_only_the_requested_bits_and_preserves_the_tap() {
    let state = tempfile::tempdir().unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut native = Native::new(root, state.path().into(), None);
    let mut doc = circuit();
    let revision = doc.revision();
    let request = Request {
        source: Terminal {
            component: "c80_210".into(),
            port: 0,
        },
        target: Terminal {
            component: "c400_120".into(),
            port: 1,
        },
        tap: None,
        via: vec![],
    };
    let mut wrong = request.clone();
    wrong.source.component = "c240_120".into();
    assert!(
        plan(&mut native, &doc, "main", &wrong)
            .await
            .unwrap_err()
            .contains("位宽")
    );
    // Replacing the opposite side of the splitter would drive the two inputs.
    wrong.target.port = 0;
    wrong.source.component = "c80_280".into();
    assert!(
        plan(&mut native, &doc, "main", &wrong)
            .await
            .unwrap_err()
            .contains("驱动端")
    );
    let mut manual = request.clone();
    manual.via = vec![Point { x: 240, y: 210 }, Point { x: 240, y: 110 }];
    assert!(
        plan(&mut native, &doc, "main", &manual)
            .await
            .unwrap_err()
            .contains("触及")
    );
    manual.via = vec![Point { x: 310, y: 210 }, Point { x: 310, y: 110 }];
    let explicit = plan(&mut native, &doc, "main", &manual).await.unwrap();
    let automatic = plan(&mut native, &doc, "main", &request).await.unwrap();
    native.shutdown().await;
    assert_eq!(doc.revision(), revision);
    check_truth_table(&doc, false);
    for edit in [explicit, automatic] {
        doc.edit(&revision, "main", edit).unwrap();
        let reopened =
            Document::from_bytes("bus.circ".into(), None, doc.bytes().to_vec(), true).unwrap();
        check_truth_table(&reopened, true);
        doc.undo(&doc.revision()).unwrap();
        assert_eq!(doc.revision(), revision);
    }
}

#[tokio::test]
async fn connect_many_rejects_the_whole_draft_then_can_apply_and_undo_one_batch() {
    use vibe_logisim_runtime::{Launcher, RuntimeFacts};
    let state = tempfile::tempdir().unwrap();
    let launcher = Launcher::new(
        RuntimeFacts::standalone(state.path().into()),
        state.path().into(),
    );
    let body = r#"
        <comp lib="0" name="Pin" loc="(80,100)"/>
        <comp lib="0" name="Pin" loc="(80,180)"/>
        <comp lib="0" name="Pin" loc="(340,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
        <comp lib="0" name="Pin" loc="(340,180)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
    "#;
    let xml = EMPTY_CIRCUIT.replace("</circuit>", &format!("{body}</circuit>"));
    let doc =
        Document::from_bytes("board.circ".into(), None, xml.as_bytes().to_vec(), true).unwrap();
    let revision = doc.revision();
    let mut workspace = crate::Workspace::from_document_with_launcher(doc, launcher).unwrap();
    let draft = workspace
        .request(&json!({"op":"fork","revision":revision}))
        .await
        .unwrap()["id"]
        .clone();
    let top = json!({"source":{"component":"c80_100","port":0},"target":{"component":"c340_100","port":0}});
    // If the first wire goes straight across y=100, the second one cannot
    // reserve its horizontal run. Both pinned polylines cannot be satisfied.
    let bottom = json!({"source":{"component":"c80_180","port":0},"target":{"component":"c340_180","port":0},
        "via":[{"x":170,"y":180},{"x":170,"y":100},{"x":250,"y":100},{"x":250,"y":180}]});
    let mut straight = top.clone();
    straight["via"] = json!([{"x":120,"y":100}]);
    let mut request =
        json!({"op":"connectMany","revision":revision,"draft":draft,"circuit":"main"});
    for bad in [
        json!([]),
        json!([straight, bottom]),
        json!([top, top]),
        json!([top,{"source":bottom["source"],"target":top["target"]}]),
    ] {
        request["connections"] = bad;
        let err = workspace.request(&request).await.unwrap_err();
        assert_eq!(err.code, "REWIRE", "{err}");
        let source = workspace
            .request(&json!({"op":"draftSource","revision":revision,"draft":draft}))
            .await
            .unwrap();
        assert_eq!(source, xml);
    }
    request["connections"] = json!([top, bottom]);
    let change = workspace.request(&request).await.unwrap();
    assert_ne!(change["revision"], revision);
    assert_eq!(workspace.document().unwrap().revision(), revision);
    assert!(workspace.request(&request).await.is_err()); // stale draft revision
    request["revision"] = change["revision"].clone();
    let unchanged = workspace.request(&request).await.unwrap();
    assert_eq!(unchanged["revision"], change["revision"]);
    workspace.request(&json!({"op":"apply","revision":change["revision"],"draft":draft,"title":"Connect branches"})).await.unwrap();
    let sheet = workspace
        .document()
        .unwrap()
        .circuit_view("main")
        .unwrap()
        .unwrap();
    assert!(
        sheet
            .wires
            .iter()
            .any(|w| w.from == Point { x: 170, y: 100 } && w.to == Point { x: 250, y: 100 })
    );
    workspace
        .request(&json!({"op":"undo","revision":change["revision"]}))
        .await
        .unwrap();
    assert_eq!(workspace.document().unwrap().bytes(), xml.as_bytes());
    workspace.shutdown().await;
}

#[tokio::test]
async fn insert_before_preserves_the_other_load_and_publishes_only_a_complete_draft() {
    use vibe_logisim_runtime::{Launcher, RuntimeFacts};
    let state = tempfile::tempdir().unwrap();
    let launcher = Launcher::new(
        RuntimeFacts::standalone(state.path().into()),
        state.path().into(),
    );
    let body = r#"
        <comp lib="0" name="Pin" loc="(80,100)"><a name="width" val="2"/><a name="tristate" val="false"/></comp>
        <comp lib="0" name="Pin" loc="(80,160)"><a name="width" val="2"/><a name="tristate" val="false"/></comp>
        <comp lib="0" name="Pin" loc="(340,40)"><a name="output" val="true"/><a name="width" val="2"/><a name="facing" val="west"/></comp>
        <comp lib="0" name="Pin" loc="(340,100)"><a name="output" val="true"/><a name="width" val="2"/><a name="facing" val="west"/></comp>
        <comp lib="0" name="Pin" loc="(340,160)"><a name="output" val="true"/><a name="width" val="2"/><a name="facing" val="west"/></comp>
        <wire from="(80,100)" to="(340,100)"/>
        <wire from="(120,100)" to="(120,40)"/>
        <wire from="(120,40)" to="(340,40)"/>
        <wire from="(80,160)" to="(340,160)"/>
    "#;
    let xml = EMPTY_CIRCUIT.replace("</circuit>", &format!("{body}</circuit>"));
    let open = |bytes| Document::from_bytes("gate.circ".into(), None, bytes, true).unwrap();
    let doc = open(xml.as_bytes().to_vec());
    let revision = doc.revision();
    let mut workspace = crate::Workspace::from_document_with_launcher(doc, launcher).unwrap();
    let draft = workspace
        .request(&json!({"op":"fork","revision":revision}))
        .await
        .unwrap()["id"]
        .clone();
    let insert = json!({
        "op":"insertBefore","revision":revision,"draft":draft,"circuit":"main",
        "target":{"component":"c340_100","port":0},"entry":1,"output":0,
        "edit":{"kind":"place","name":"AND Gate","library":"1",
                "location":{"x":240,"y":100},"attributes":{"inputs":"2","width":"2"}}
    });
    for (path, value, reason) in [
        ("/target/component", json!("c80_100"), "接收端"),
        ("/edit", json!({"kind":"delete","ids":["c80_100"]}), "插入"),
        (
            "/edit",
            json!({"kind":"place","name":"main","location":{"x":240,"y":100}}),
            "循环",
        ),
        ("/output", json!(2), "输出"),
        ("/entry", json!(3), "找不到端口"),
        ("/edit/attributes/width", json!("1"), "位宽"),
        // The unrequested second input would land on the bottom bus.
        ("/edit/location/y", json!(140), "共享接点"),
    ] {
        let mut bad = insert.clone();
        *bad.pointer_mut(path).unwrap() = value;
        let error = workspace.request(&bad).await.unwrap_err();
        assert!(error.message.contains(reason), "{path}: {error}");
        let source = workspace
            .request(&json!({"op":"draftSource","revision":revision,"draft":draft}))
            .await
            .unwrap();
        assert_eq!(source, xml);
    }
    let change = workspace.request(&insert).await.unwrap();
    let gate = &change["placed"][0];
    assert_eq!(gate["componentId"], "c240_100");
    assert_eq!(gate["ends"].as_array().unwrap().len(), 3);
    assert_eq!(workspace.document().unwrap().revision(), revision);
    assert!(workspace.request(&insert).await.is_err()); // stale revision
    let connected = workspace
        .request(&json!({
            "op":"connect","draft":draft,"revision":change["revision"],"circuit":"main",
            "source":{"component":"c80_160","port":0},
            "target":{"component":"c240_100","port":2}
        }))
        .await
        .unwrap();
    workspace
        .request(&json!({
            "op":"apply","revision":connected["revision"],"draft":draft,"title":"Insert gate"
        }))
        .await
        .unwrap();
    let reopened = open(workspace.document().unwrap().bytes().to_vec());
    let wires = reopened.circuit_view("main").unwrap().unwrap().wires;
    assert!(
        wires
            .iter()
            .any(|w| w.from == Point { x: 120, y: 100 } && w.to == Point { x: 120, y: 40 })
    );
    let mut runs = Runs::default();
    let run = runs.request(&reopened, &json!({
        "op":"start","circuit":"main",
        "drives":{"a":"c80_100","b":"c80_160"},
        "observe":{"tap":{"component":"c340_40"},"out":{"component":"c340_100"},"bottom":{"component":"c340_160"}}
    })).unwrap();
    for a in 0..4 {
        for b in 0..4 {
            let read = runs
                .request(
                    &reopened,
                    &json!({
                        "op":"set","run":run["run"],"values":{"a":a,"b":b}
                    }),
                )
                .unwrap();
            assert_eq!(
                read["signals"],
                json!({
                    "tap":format!("{a:02b}"),"out":format!("{:02b}", a & b),"bottom":format!("{b:02b}")
                })
            );
        }
    }
    workspace
        .request(&json!({"op":"undo","revision":connected["revision"]}))
        .await
        .unwrap();
    assert_eq!(workspace.document().unwrap().bytes(), xml.as_bytes());
    workspace.shutdown().await;
}
