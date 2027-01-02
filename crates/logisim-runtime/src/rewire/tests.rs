use super::*;
use serde_json::json;

#[test]
fn net_names_may_change_but_unrelated_taps_and_bit_order_must_survive() {
    let nets = |names: [&'static str; 6]| -> Contacts<'static> {
        names
            .into_iter()
            .enumerate()
            .map(|(i, n)| (("port", i as u32 / 2, i % 2), n))
            .collect()
    };
    let before = nets(["a", "b", "a", "b", "c", "d"]);
    let cut = nets(["e", "f", "g", "h", "i", "j"]);
    let moved = HashMap::from([("g", "i"), ("h", "j")]);
    let check = |after| verify(before.clone(), cut.clone(), nets(after), &moved);
    assert!(check(["k", "l", "m", "n", "m", "n"]).is_ok());
    assert!(check(["k", "l", "m", "n", "n", "m"]).is_err()); // two bits swapped
    assert!(check(["k", "l", "m", "n", "m", "o"]).is_err()); // one bit open
    assert!(check(["m", "l", "m", "n", "m", "n"]).is_err()); // old and new drivers shorted
    assert!(check(["l", "l", "m", "n", "m", "n"]).is_err()); // other taps shorted
}

#[test]
fn touching_two_wires_directly_is_ambiguous() {
    let scene: Scene = serde_json::from_value(json!({
        "components": [],"wireBundles":[],
        "wires":[
            {"wireId":"w0","bundleId":"x","from":{"x":0,"y":0},"to":{"x":10,"y":0}},
            {"wireId":"w1","bundleId":"x","from":{"x":10,"y":0},"to":{"x":10,"y":10}}
        ]
    }))
    .unwrap();
    assert!(
        branch::Cuts::new(&scene)
            .detach(Point { x: 10, y: 0 })
            .unwrap_err()
            .contains("分叉")
    );
}

/// A second instance should receive the same two-bit bus. The first instance
/// and the unrelated input must retain their existing connections.
#[tokio::test]
#[ignore = "starts JVMs"]
async fn adds_fanout_to_another_instance_but_never_steals_an_input() {
    let xml = r##"<project source="2.7.1" version="1.0">
        <lib desc="#Wiring" name="0"/>
        <main name="main"/><options/><mappings/><toolbar/>
        <circuit name="main">
          <comp lib="0" name="Pin" loc="(100,100)"><a name="width" val="2"/></comp>
          <comp lib="0" name="Pin" loc="(100,300)"><a name="width" val="2"/></comp>
          <comp name="child" loc="(300,100)"/>
          <comp name="child" loc="(300,200)"/>
          <comp lib="0" name="Pin" loc="(420,200)"><a name="output" val="true"/><a name="width" val="2"/><a name="facing" val="west"/></comp>
          <wire from="(100,100)" to="(240,100)"/>
        </circuit>
        <circuit name="child">
          <a name="appearance" val="custom"/>
          <appear>
            <rect x="30" y="40" width="60" height="20" fill="none" stroke="#000000" stroke-width="2"/>
            <circ-port x="26" y="46" width="8" height="8" pin="100,100"/>
            <circ-port x="85" y="45" width="10" height="10" pin="280,100"/>
            <circ-anchor x="87" y="47" width="6" height="6" facing="east"/>
          </appear>
          <comp lib="0" name="Pin" loc="(100,100)"><a name="width" val="2"/></comp>
          <comp lib="0" name="Pin" loc="(280,100)"><a name="output" val="true"/><a name="width" val="2"/><a name="facing" val="west"/></comp>
          <wire from="(100,100)" to="(280,100)"/>
        </circuit>
    </project>"##;
    let mut doc =
        Document::from_bytes("fork.circ".into(), None, xml.as_bytes().to_vec(), true).unwrap();
    let state = tempfile::tempdir().unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut native = Native::new(root, state.path().into(), None);
    let old = observe(&mut native, &doc, "main").await.unwrap();
    let pin = |name: &str, direction: &str| {
        let component = old.components.iter().find(|c| c.id == name).unwrap();
        let end = component
            .ends
            .iter()
            .find(|e| e.direction.as_deref() == Some(direction))
            .unwrap();
        Terminal {
            component: name.to_string(),
            port: end.index,
        }
    };
    let request = Request {
        source: pin("c100_100", "output"),
        target: pin("c300_200", "input"),
        tap: None,
        via: Vec::new(),
    };
    let before = doc.revision();
    let with_wire = |from: Point, to: Point| {
        doc.preview(
            &before,
            "main",
            Edit::Wire {
                points: vec![from, to],
            },
        )
        .unwrap()
    };
    // Even an undriven stub is authored wiring.
    let stub = with_wire(Point { x: 220, y: 200 }, Point { x: 240, y: 200 });
    assert!(
        connect(&mut native, &stub, "main", &request)
            .await
            .unwrap_err()
            .contains("已占用")
    );
    // This crossing carries no signal. Checking port nets alone would miss
    // an accidental junction here.
    let crossed = with_wire(Point { x: 230, y: 80 }, Point { x: 230, y: 180 });
    let branch = connect(&mut native, &crossed, "main", &request)
        .await
        .unwrap();
    let crossed = crossed
        .preview(&crossed.revision(), "main", branch)
        .unwrap();
    let crossing = Point { x: 230, y: 100 };
    assert!(
        observe(&mut native, &crossed, "main")
            .await
            .unwrap()
            .wires
            .iter()
            .all(|w| w.from != crossing && w.to != crossing)
    );
    let addition = connect(&mut native, &doc, "main", &request).await.unwrap();
    assert_eq!(doc.revision(), before);
    assert_eq!(branch_points(&addition)[0], Point { x: 230, y: 100 });
    doc.edit(&before, "main", addition).unwrap();
    let wired = doc.revision();
    assert!(
        connect(&mut native, &doc, "main", &request)
            .await
            .unwrap_err()
            .contains("已经接到")
    );
    let conflict = Request {
        source: pin("c100_300", "output"),
        ..request.clone()
    };
    assert!(
        connect(&mut native, &doc, "main", &conflict)
            .await
            .unwrap_err()
            .contains("已占用")
    );
    assert_eq!(doc.revision(), wired);
    let output = Request {
        source: pin("c300_200", "output"),
        target: pin("c420_200", "input"),
        tap: None,
        via: vec![
            Point { x: 350, y: 200 },
            Point { x: 350, y: 230 },
            Point { x: 390, y: 230 },
            Point { x: 390, y: 200 },
        ],
    };
    let edit = connect(&mut native, &doc, "main", &output).await.unwrap();
    doc.edit(&wired, "main", edit).unwrap();
    let reopened =
        Document::from_bytes("fork.circ".into(), None, doc.bytes().to_vec(), true).unwrap();
    let final_scene = observe(&mut native, &reopened, "main").await.unwrap();
    native.shutdown().await;
    let bits =
        |terminal: &Terminal| nets(terminal.resolve(&final_scene).unwrap().1).collect::<Vec<_>>();
    assert_eq!(bits(&request.source), bits(&request.target));
    assert_eq!(bits(&request.source), bits(&pin("c300_100", "input")));
    assert_ne!(bits(&request.source), bits(&conflict.source));
    assert_eq!(bits(&output.source), bits(&output.target));
    doc.undo(&doc.revision()).unwrap();
    assert_eq!(doc.revision(), wired);
    doc.undo(&wired).unwrap();
    assert_eq!(doc.revision(), before);
}

/// A common clock should continue down the existing stem. Each data wire
/// crosses it without a junction, including after a save and native reload.
#[tokio::test]
#[ignore = "starts JVMs"]
async fn clock_fanout_extends_the_trunk_without_a_jog_at_every_row() {
    let mut body = String::from(
        r#"
        <comp lib="0" name="Pin" loc="(70,50)"/>
        <wire from="(70,50)" to="(250,50)"/>
        <wire from="(250,50)" to="(250,110)"/>
        <wire from="(250,110)" to="(270,110)"/>
    "#,
    );
    for y in [100, 180, 260, 340] {
        body.push_str(&format!(
            r#"
            <comp lib="0" name="Pin" loc="(70,{y})"><a name="width" val="4"/></comp>
            <comp name="Cell" loc="(300,{y})"/>
            <wire from="(70,{y})" to="(270,{y})"/>
        "#
        ));
    }
    body.push_str(r#"</circuit>
        <circuit name="Cell">
            <comp lib="0" name="Pin" loc="(70,100)"><a name="width" val="4"/></comp>
            <comp lib="0" name="Pin" loc="(70,160)"/>
            <comp lib="0" name="Pin" loc="(350,100)"><a name="output" val="true"/><a name="width" val="4"/><a name="facing" val="west"/></comp>
            <comp lib="4" name="Register" loc="(230,100)"><a name="width" val="4"/></comp>
            <wire from="(70,100)" to="(200,100)"/>
            <wire from="(230,100)" to="(350,100)"/>
            <wire from="(70,160)" to="(210,160)"/>
            <wire from="(210,160)" to="(210,120)"/>
    "#);
    let xml =
        vibe_circuit_document::EMPTY_CIRCUIT.replace("</circuit>", &format!("{body}</circuit>"));
    let mut doc = Document::from_bytes("rows.circ".into(), None, xml.into_bytes(), true).unwrap();
    let state = tempfile::tempdir().unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut native = Native::new(root, state.path().into(), None);
    let old = observe(&mut native, &doc, "main").await.unwrap();
    let cell = old.components.iter().find(|c| c.id == "c300_100").unwrap();
    let clock = cell
        .ends
        .iter()
        .find(|e| e.location == Point { x: 270, y: 110 })
        .unwrap()
        .index;
    let mut paths = Vec::new();
    for y in [190, 270, 350] {
        let request = Request {
            source: Terminal {
                component: "c70_50".into(),
                port: 0,
            },
            target: Terminal {
                component: format!("c300_{}", y - 10),
                port: clock,
            },
            tap: None,
            via: vec![],
        };
        let edit = connect(&mut native, &doc, "main", &request).await.unwrap();
        paths.push(branch_points(&edit).to_vec());
        doc.edit(&doc.revision(), "main", edit).unwrap();
    }
    let reopened =
        Document::from_bytes("rows.circ".into(), None, doc.bytes().to_vec(), true).unwrap();
    let scene = observe(&mut native, &reopened, "main").await.unwrap();
    native.shutdown().await;
    let bits = contacts(&scene);
    for (y, points) in [190, 270, 350].into_iter().zip(paths) {
        assert_eq!(
            points,
            [
                Point { x: 250, y: y - 80 },
                Point { x: 250, y },
                Point { x: 270, y }
            ]
        );
        assert_eq!(
            bits[&("c70_50", 0, 0)],
            bits[&(format!("c300_{}", y - 10).as_str(), clock, 0)]
        );
        let cross = Point { x: 250, y: y - 10 };
        assert!(scene.wires.iter().all(|w| w.from != cross && w.to != cross));
    }
}

#[test]
fn unresolved_copper_is_compared_by_location_and_group_not_counts_or_observation_ids() {
    let a = json!({"x":10,"y":20});
    let b = json!({"x":40,"y":20});
    let scene = json!({
        "coverage":{"invalidBundleEnds":0,"widthIncompatibilities":1},
        "focus":{
            "components":[],
            "widthIncompatibilities":[{"points":[{"location":a,"width":2},{"location":b,"width":4}]}],
            "wireBundles":[{"bundleId":"b0","valid":false,"width":-1,"points":[a,b],"bitNets":[]}],
            "wires":[{"bundleId":"b0","wireId":"w0","from":a,"to":b}]
        }
    });
    let before = Observation::read(&scene).unwrap();
    let mut changed = scene.clone();
    let focus = &mut changed["focus"];
    focus["wireBundles"][0]["bundleId"] = json!("b1");
    focus["wires"][0]["bundleId"] = json!("b1");
    focus["wires"][0]["wireId"] = json!("w1");
    focus["widthIncompatibilities"][0]["points"]
        .as_array_mut()
        .unwrap()
        .reverse();
    Observation::read(&changed)
        .unwrap()
        .preserves(&before)
        .unwrap();

    changed["focus"]["widthIncompatibilities"][0]["points"][0]["width"] = json!(8);
    assert!(
        Observation::read(&changed)
            .unwrap()
            .preserves(&before)
            .is_err()
    );
    changed = scene;
    changed["focus"]["wires"][0]["to"]["x"] = json!(50);
    assert!(
        Observation::read(&changed)
            .unwrap()
            .preserves(&before)
            .is_err()
    );
}

#[test]
fn sparse_observations_never_promote_a_high_bit_to_bit_zero() {
    let scene: Scene = serde_json::from_value(json!({
        "components":[{
            "componentId":"x","factoryName":"Pin","location":{"x":10,"y":20},
            "bounds":{"x":10,"y":20,"width":10,"height":10},
            "ends":[{"index":0,"width":3,"direction":"input","location":{"x":10,"y":20},
                     "netBits":[{"bit":2,"netId":"known"}]}]
        }],
        "wires":[],"wireBundles":[]
    }))
    .unwrap();
    let known = contacts(&scene);
    assert_eq!(known.len(), 1);
    assert_eq!(known[&("x", 0, 2)], "known");
}

fn drawing(body: &str) -> Document {
    let xml =
        vibe_circuit_document::EMPTY_CIRCUIT.replace("</circuit>", &format!("{body}</circuit>"));
    Document::from_bytes("route.circ".into(), None, xml.into_bytes(), true).unwrap()
}

fn branch_points(edit: &Edit) -> &[Point] {
    let Edit::Batch { edits } = edit else {
        panic!("missing batch")
    };
    let [Edit::Wire { points }] = &edits[..] else {
        panic!("expected one new branch")
    };
    points
}

fn local(state: &tempfile::TempDir) -> Native {
    Native::with_launcher(crate::Launcher::new(
        crate::RuntimeFacts::standalone(state.path().into()),
        state.path().into(),
    ))
}

#[tokio::test]
async fn a_tunnel_does_not_make_a_remote_wire_a_physical_branch() {
    let doc = drawing(
        r#"
      <comp lib="0" name="Pin" loc="(80,100)"/>
      <comp lib="0" name="Tunnel" loc="(240,100)"><a name="label" val="Bus"/></comp>
      <comp lib="0" name="Tunnel" loc="(80,200)"><a name="label" val="Bus"/></comp>
      <comp lib="0" name="Pin" loc="(240,200)"><a name="output" val="true"/></comp>
      <comp lib="0" name="Pin" loc="(240,300)"><a name="output" val="true"/></comp>
      <wire from="(80,100)" to="(240,100)"/>
      <wire from="(80,200)" to="(240,200)"/>
    "#,
    );
    let state = tempfile::tempdir().unwrap();
    let mut native = local(&state);
    let scene = observe(&mut native, &doc, "main").await.unwrap();
    assert_eq!(scene.wires[0].bundle, scene.wires[1].bundle);
    let mut req: Request = serde_json::from_value(json!({
        "source":{"component":"c80_100","port":0},
        "target":{"component":"c240_300","port":0},
        "tap":{"x":160,"y":200}
    }))
    .unwrap();
    let err = connect(&mut native, &doc, "main", &req).await.unwrap_err();
    assert!(err.contains("直接相连"), "{err}");
    req.tap = Some(Point { x: 160, y: 100 });
    let edit = connect(&mut native, &doc, "main", &req).await.unwrap();
    assert_eq!(Some(branch_points(&edit)[0]), req.tap);
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn explicit_taps_preserve_unconnected_crossings() {
    let doc = drawing(
        r#"
      <comp lib="0" name="Pin" loc="(80,180)"/>
      <comp lib="0" name="Pin" loc="(300,240)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <comp lib="0" name="Pin" loc="(300,80)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <wire from="(80,180)" to="(240,180)"/>
      <wire from="(240,180)" to="(240,240)"/>
      <wire from="(240,240)" to="(300,240)"/>
      <wire from="(120,140)" to="(120,220)"/>
      <wire from="(150,180)" to="(150,240)"/>
    "#,
    );
    let state = tempfile::tempdir().unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut native = Native::new(root, state.path().into(), None);
    let before = doc.revision();
    let mut req: Request = serde_json::from_value(json!({
        "source":{"component":"c80_180","port":0},
        "target":{"component":"c300_80","port":0},
        "via":[{"x":180,"y":180},{"x":180,"y":80}]
    }))
    .unwrap();
    // Bends alone are relative to the output. Never guess a tap.
    assert!(
        connect(&mut native, &doc, "main", &req)
            .await
            .unwrap_err()
            .contains("触及")
    );
    req.via.clear();
    for (x, y) in [
        (120, 180),
        (120, 160),
        (80, 180),
        (120, 140),
        (185, 180),
        (180, 170),
    ] {
        req.tap = Some(Point { x, y });
        let err = connect(&mut native, &doc, "main", &req).await.unwrap_err();
        assert!(err.contains("分支点"), "{x},{y}: {err}");
    }
    assert!(
        plan(&mut native, &doc, "main", &req)
            .await
            .unwrap_err()
            .contains("分支点")
    );
    for x in [150, 180, 240] {
        req.tap = Some(Point { x, y: 180 });
        if x == 180 {
            req.via = vec![
                Point { x, y: 120 },
                Point { x: 260, y: 120 },
                Point { x: 260, y: 80 },
            ];
        } else {
            req.via.clear();
        }
        let edit = connect(&mut native, &doc, "main", &req).await.unwrap();
        let points = branch_points(&edit);
        assert_eq!(points[0], req.tap.unwrap());
        if !req.via.is_empty() {
            assert_eq!(&points[1..points.len() - 1], req.via);
        }
        let changed = doc.preview(&before, "main", edit).unwrap();
        let reopened =
            Document::from_bytes("route.circ".into(), None, changed.bytes().to_vec(), true)
                .unwrap();
        let scene = observe(&mut native, &reopened, "main").await.unwrap();
        assert!(
            ensure(&mut native, &reopened, "main", &req, Action::Connect)
                .await
                .unwrap()
                .is_none()
        );
        let bits = contacts(&scene);
        assert_eq!(bits[&("c80_180", 0, 0)], bits[&("c300_240", 0, 0)]);
        assert_eq!(bits[&("c80_180", 0, 0)], bits[&("c300_80", 0, 0)]);
        let cross = Point { x: 120, y: 180 };
        assert!(scene.wires.iter().all(|w| w.from != cross && w.to != cross));
        assert_eq!(
            scene
                .wires
                .iter()
                .filter(|w| Some(w.from) == req.tap || Some(w.to) == req.tap)
                .count(),
            if x == 150 { 4 } else { 3 }
        );
    }
    assert_eq!(before, doc.revision());
    native.shutdown().await;
}

fn crosses(points: &[Point], b: &crate::routing::Bounds) -> bool {
    points.windows(2).any(|p| {
        p[0].x.min(p[1].x) <= b.x + b.width
            && p[0].x.max(p[1].x) >= b.x
            && p[0].y.min(p[1].y) <= b.y + b.height
            && p[0].y.max(p[1].y) >= b.y
    })
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn automatic_branch_skirts_text_but_explicit_bends_can_pass_through_it() {
    let doc = drawing(
        r#"
      <comp lib="0" name="Pin" loc="(80,180)"/>
      <comp lib="0" name="Pin" loc="(210,180)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <comp lib="0" name="Pin" loc="(210,90)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <comp lib="6" name="Text" loc="(248,142)"><a name="font" val="SansSerif bold 15"/><a name="halign" val="center"/><a name="text" val="Sample annotation"/></comp>
      <wire from="(80,180)" to="(210,180)"/>
    "#,
    );
    let state = tempfile::tempdir().unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut native = Native::new(root, state.path().into(), None);
    let scene = observe(&mut native, &doc, "main").await.unwrap();
    let text = &scene
        .components
        .iter()
        .find(|c| c.factory == "Text")
        .unwrap()
        .bounds;
    let mut req: Request = serde_json::from_value(json!({
        "source":{"component":"c80_180","port":0},
        "target":{"component":"c210_90","port":0}
    }))
    .unwrap();
    let automatic = connect(&mut native, &doc, "main", &req).await.unwrap();
    req.tap = Some(Point { x: 200, y: 180 });
    let fixed = connect(&mut native, &doc, "main", &req).await.unwrap();
    req.via = vec![Point { x: 200, y: 90 }];
    let manual = connect(&mut native, &doc, "main", &req).await.unwrap();
    native.shutdown().await;
    assert_eq!(branch_points(&automatic).len(), 3);
    assert_eq!(Some(branch_points(&fixed)[0]), req.tap);
    assert!(!crosses(branch_points(&fixed), text));
    assert!(crosses(branch_points(&manual), text));
    assert!(!crosses(branch_points(&automatic), text));
}

#[tokio::test]
async fn workbench_routing_keeps_the_original_diagnostics() {
    let doc = drawing(
        r#"
        <comp lib="0" name="Pin" loc="(165,150)"/>
        <comp lib="0" name="Pin" loc="(160,210)"><a name="width" val="2"/></comp>
        <comp lib="0" name="Pin" loc="(260,150)"><a name="output" val="true"/></comp>
        "#,
    );
    let state = tempfile::tempdir().unwrap();
    let mut native = local(&state);
    for (source, reason) in [
        ("c165_150", "端口不在 10 单位布线网格上"),
        ("c160_210", "源端口和目标端口位宽不一致或未知"),
    ] {
        let route = serde_json::from_value(json!({
            "action":"connect",
            "source":{"component":source,"port":0},
            "target":{"component":"c260_150","port":0}
        }))
        .unwrap();
        let error = route_intents(&mut native, &doc, "main", vec![route])
            .await
            .err()
            .expect("invalid route");
        assert_eq!(error.code, "REWIRE");
        assert_eq!(error.message, format!("第 1 条连接：{reason}"));
    }
}

#[tokio::test]
async fn automatic_route_respects_pin_label_geometry_without_a_jvm() {
    let doc = drawing(
        r#"
      <comp lib="0" name="Pin" loc="(80,100)"/>
      <comp lib="0" name="Pin" loc="(200,120)"><a name="label" val="Signal"/><a name="labelloc" val="north"/></comp>
      <comp lib="0" name="Pin" loc="(300,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
    "#,
    );
    let state = tempfile::tempdir().unwrap();
    let mut native = local(&state);
    let scene = observe(&mut native, &doc, "main").await.unwrap();
    let label = scene
        .components
        .iter()
        .find_map(|c| c.label_bounds.as_ref())
        .unwrap();
    let req = serde_json::from_value(json!({
        "source":{"component":"c80_100","port":0},
        "target":{"component":"c300_100","port":0}
    }))
    .unwrap();
    let automatic = connect(&mut native, &doc, "main", &req).await.unwrap();
    assert!(crosses(
        &[Point { x: 80, y: 100 }, Point { x: 300, y: 100 }],
        label
    ));
    assert!(!crosses(branch_points(&automatic), label));
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn batched_fanout_respects_old_taps_crossings_and_new_branches_in_either_order() {
    let doc = drawing(
        r#"
      <comp lib="0" name="Pin" loc="(80,100)"><a name="width" val="2"/></comp>
      <comp lib="0" name="Pin" loc="(340,100)"><a name="width" val="2"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <comp lib="0" name="Pin" loc="(340,180)"><a name="width" val="2"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <comp lib="0" name="Pin" loc="(340,260)"><a name="width" val="2"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <comp lib="0" name="Pin" loc="(80,140)"/>
      <comp lib="0" name="Pin" loc="(340,140)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
      <wire from="(80,100)" to="(340,100)"/>
    "#,
    );
    let mut links:Vec<Request> = serde_json::from_value(json!([
        {"source":{"component":"c80_100","port":0},"target":{"component":"c340_260","port":0}},
        {"source":{"component":"c80_140","port":0},"target":{"component":"c340_140","port":0},"via":[]},
        {"source":{"component":"c80_100","port":0},"target":{"component":"c340_180","port":0},
         "tap":{"x":220,"y":100},"via":[{"x":220,"y":180}]},
        {"source":{"component":"c80_100","port":0},"target":{"component":"c340_100","port":0}}
    ])).unwrap();
    let state = tempfile::tempdir().unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut native = Native::new(root, state.path().into(), None);
    let first = connect_many(&mut native, &doc, "main", &links)
        .await
        .unwrap();
    links.reverse();
    let reverse = connect_many(&mut native, &doc, "main", &links)
        .await
        .unwrap();
    assert_eq!(first.bytes(), reverse.bytes());
    let reopened =
        Document::from_bytes("branch.circ".into(), None, first.bytes().to_vec(), true).unwrap();
    let after = observe(&mut native, &reopened, "main").await.unwrap();
    let replay = connect_many(&mut native, &reopened, "main", &links)
        .await
        .unwrap();
    assert_eq!(reopened.revision(), replay.revision());
    native.shutdown().await;
    let bits = contacts(&after);
    for bit in 0..2 {
        for pin in ["c340_100", "c340_180", "c340_260"] {
            assert_eq!(bits[&("c80_100", 0, bit)], bits[&(pin, 0, bit)]);
        }
        assert_ne!(bits[&("c80_100", 0, bit)], bits[&("c80_140", 0, 0)]);
    }
    assert_eq!(bits[&("c80_140", 0, 0)], bits[&("c340_140", 0, 0)]);
    let degree = |p| {
        after
            .wires
            .iter()
            .filter(|w| w.from == p || w.to == p)
            .count()
    };
    assert_eq!(degree(Point { x: 220, y: 100 }), 3);
    assert_eq!(degree(Point { x: 220, y: 140 }), 0);
    // The third load can take off from the just-routed second branch.
    assert!(
        (220..340)
            .step_by(10)
            .any(|x| degree(Point { x, y: 180 }) == 3)
    );
}

#[tokio::test]
async fn three_free_branches_do_better_together_than_shortest_first() {
    // The short branches can take both columns needed by the longest one.
    // No prescribed bends, no fan-out and no old wires in this fixture.
    let doc = drawing(
        r#"
        <comp lib="0" name="Pin" loc="(80,100)"/>
        <comp lib="0" name="Pin" loc="(80,180)"/>
        <comp lib="0" name="Pin" loc="(80,140)"/>
        <comp lib="0" name="Pin" loc="(280,90)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
        <comp lib="0" name="Pin" loc="(320,140)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
        <comp lib="0" name="Pin" loc="(240,120)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
    "#,
    );
    let mut links: Vec<Request> = serde_json::from_value(json!([
        {"source":{"component":"c80_180","port":0},"target":{"component":"c240_120","port":0}},
        {"source":{"component":"c80_140","port":0},"target":{"component":"c280_90","port":0}},
        {"source":{"component":"c80_100","port":0},"target":{"component":"c320_140","port":0}}
    ]))
    .unwrap();
    let state = tempfile::tempdir().unwrap();
    let mut native = local(&state);
    let mut greedy = doc.clone();
    for link in &links {
        let edit = connect(&mut native, &greedy, "main", link).await.unwrap();
        greedy.edit(&greedy.revision(), "main", edit).unwrap();
    }
    let combined = connect_many(&mut native, &doc, "main", &links)
        .await
        .unwrap();
    let metrics = |d: &Document| {
        let wires = d.circuit_view("main").unwrap().unwrap().wires;
        let length = wires
            .iter()
            .map(|w| w.from.x.abs_diff(w.to.x) + w.from.y.abs_diff(w.to.y))
            .sum::<u32>();
        (length, wires.len() - 3)
    };
    let (length, bends) = metrics(&combined);
    let (old_length, old_bends) = metrics(&greedy);
    assert!(length < old_length && bends < old_bends);
    links.reverse();
    let reverse = connect_many(&mut native, &doc, "main", &links)
        .await
        .unwrap();
    assert_eq!(combined.bytes(), reverse.bytes());
}

#[tokio::test]
async fn batch_size_limit_accepts_parallel_buses_and_rejects_oversized_requests() {
    let mut body = String::new();
    let mut links = Vec::new();
    for row in 0..128 {
        let y = 100 + 40 * row;
        body.push_str(&format!(r#"
        <comp lib="0" name="Pin" loc="(80,{y})"><a name="width" val="4"/></comp>
        <comp lib="0" name="Pin" loc="(340,{y})"><a name="width" val="4"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
        "#));
        links.push(Request {
            source: Terminal {
                component: format!("c80_{y}"),
                port: 0,
            },
            target: Terminal {
                component: format!("c340_{y}"),
                port: 0,
            },
            tap: None,
            via: vec![],
        });
    }
    let doc = drawing(&body);
    let state = tempfile::tempdir().unwrap();
    let mut native = local(&state);
    let combined = connect_many(&mut native, &doc, "main", &links)
        .await
        .unwrap();
    assert_eq!(
        combined.circuit_view("main").unwrap().unwrap().wires.len(),
        128
    );
    links.push(links[0].clone());
    assert!(matches!(
        connect_many(&mut native, &doc, "main", &links).await,
        Err(error) if error.contains("128")
    ));
}

#[tokio::test]
async fn two_replacements_can_cut_opposite_arms_of_one_document_wire() {
    let doc = drawing(
        r#"
        <comp lib="0" name="Pin" loc="(80,80)"/>
        <comp lib="0" name="Pin" loc="(80,160)"/>
        <comp lib="0" name="Pin" loc="(80,240)"/>
        <comp lib="0" name="Pin" loc="(340,80)"><a name="output" val="true"/></comp>
        <comp lib="0" name="Pin" loc="(340,240)"><a name="output" val="true"/></comp>
        <comp lib="0" name="Pin" loc="(260,120)"><a name="output" val="true"/></comp>
        <wire from="(340,80)" to="(340,240)"/>
        <wire from="(80,160)" to="(340,160)"/>
        <wire from="(200,160)" to="(200,120)"/>
        <wire from="(200,120)" to="(260,120)"/>
    "#,
    );
    let state = tempfile::tempdir().unwrap();
    let mut native = local(&state);
    let [top, bottom]: [Request; 2] = serde_json::from_value(json!([
        {"source":{"component":"c80_80","port":0},"target":{"component":"c340_80","port":0}},
        {"source":{"component":"c80_240","port":0},"target":{"component":"c340_240","port":0}}
    ]))
    .unwrap();
    let mut links = [(Action::Replace, &top), (Action::Replace, &bottom)];
    let changed = route_many(&mut native, &doc, "main", &links).await.unwrap();
    links.reverse();
    let reversed = route_many(&mut native, &doc, "main", &links).await.unwrap();
    assert_eq!(changed.bytes(), reversed.bytes());
    let after = observe(&mut native, &changed, "main").await.unwrap();
    let bits = contacts(&after);
    for (source, target) in [
        ("c80_80", "c340_80"),
        ("c80_160", "c260_120"),
        ("c80_240", "c340_240"),
    ] {
        assert_eq!(bits[&(source, 0, 0)], bits[&(target, 0, 0)]);
    }
    assert_eq!(bits.values().collect::<HashSet<_>>().len(), 3);
}

#[tokio::test]
async fn taps_reuse_existing_tees_or_elbows_left_by_a_declared_cut() {
    let doc = drawing(
        r#"
        <comp lib="0" name="Pin" loc="(80,100)"/>
        <comp lib="0" name="Pin" loc="(300,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
        <comp lib="0" name="Pin" loc="(300,40)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
        <comp lib="0" name="Pin" loc="(300,180)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
        <comp lib="0" name="Pin" loc="(240,140)"/>
        <wire from="(80,100)" to="(300,100)"/>
        <wire from="(140,100)" to="(140,40)"/>
        <wire from="(140,40)" to="(300,40)"/>
        <wire from="(100,80)" to="(100,120)"/>
    "#,
    );
    let state = tempfile::tempdir().unwrap();
    let mut native = local(&state);
    let [cut, branch]: [Request; 2] = serde_json::from_value(json!([
        {"source":{"component":"c240_140","port":0},"target":{"component":"c300_100","port":0}},
        {"source":{"component":"c80_100","port":0},"target":{"component":"c300_180","port":0},
         "tap":{"x":140,"y":100},"via":[{"x":140,"y":180}]}
    ]))
    .unwrap();
    let original = doc.revision();
    // The fourth arm is free. Without the cut all three loads must stay together.
    let add = connect(&mut native, &doc, "main", &branch).await.unwrap();
    assert_eq!(Some(branch_points(&add)[0]), branch.tap);
    let tee = doc.preview(&original, "main", add).unwrap();
    let obs = observe(&mut native, &tee, "main").await.unwrap();
    let joined = contacts(&obs);
    for dest in ["c300_100", "c300_40", "c300_180"] {
        assert_eq!(joined[&("c80_100", 0, 0)], joined[&(dest, 0, 0)]);
    }
    // Neither a surviving crossing nor a point on the deleted branch works.
    for x in [100, 200] {
        let bad = Request {
            tap: Some(Point { x, y: 100 }),
            via: vec![],
            ..branch.clone()
        };
        let links = [(Action::Replace, &cut), (Action::Connect, &bad)];
        assert!(
            matches!(route_many(&mut native, &doc, "main", &links).await,
            Err(e) if e.contains("第 2 条连接") && e.contains("分支点"))
        );
    }
    let mut links = [(Action::Connect, &branch), (Action::Replace, &cut)];
    let changed = route_many(&mut native, &doc, "main", &links).await.unwrap();
    links.reverse();
    let reversed = route_many(&mut native, &doc, "main", &links).await.unwrap();
    assert_eq!(changed.bytes(), reversed.bytes());
    assert_eq!(doc.revision(), original);
    let after = observe(&mut native, &changed, "main").await.unwrap();
    let bits = contacts(&after);
    assert_eq!(bits[&("c80_100", 0, 0)], bits[&("c300_40", 0, 0)]);
    assert_eq!(bits[&("c80_100", 0, 0)], bits[&("c300_180", 0, 0)]);
    assert_eq!(bits[&("c240_140", 0, 0)], bits[&("c300_100", 0, 0)]);
    assert_ne!(bits[&("c80_100", 0, 0)], bits[&("c300_100", 0, 0)]);
}
