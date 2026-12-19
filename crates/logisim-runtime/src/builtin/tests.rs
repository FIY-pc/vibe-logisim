use super::*;
use crate::{
    Launcher, Native, RuntimeFacts, RuntimeKind, SymbolSource,
    simulation::{Command, LiveEngine, RunDocument, SimulationRegistry, TraceKey},
};
use vibe_circuit_document::Document;

fn doc(version: &str, body: &str) -> Document {
    let xml = format!(
        r##"<project source="{version}" version="1.0">
        <lib desc="#Wiring" name="4"/><lib desc="#Gates" name="2"/>
        <main name="main"/><circuit name="main">{body}</circuit>
        </project>"##
    );
    Document::from_bytes("logic.circ".into(), None, xml.into_bytes(), true).unwrap()
}

fn project(doc: &Document) -> RunDocument {
    RunDocument {
        revision: doc.snapshot(),
        view: doc.view().unwrap(),
    }
}

fn local() -> (Native, SimulationRegistry, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let launcher = Launcher::new(
        RuntimeFacts::standalone(dir.path().into()),
        dir.path().into(),
    );
    (
        Native::with_launcher(launcher.clone()),
        SimulationRegistry::new(launcher),
        dir,
    )
}

const NOT: &str = r#"
<comp lib="4" name="Pin" loc="(100,100)"/>
<comp lib="2" name="NOT Gate" loc="(200,100)"/>
<comp lib="4" name="Pin" loc="(280,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
<wire from="(100,100)" to="(180,100)"/>
<wire from="(280,100)" to="(200,100)"/>"#;

#[test]
fn reader_defaults_do_not_override_the_current_tool() {
    let old = doc(
        "2.7.1",
        r#"<comp lib="2" loc="(100,100)" name="NOT Gate"/>
        <comp lib="2" loc="(250,100)" name="AND Gate"/>
        <comp lib="4" loc="(300,100)" name="Tunnel"/>"#,
    );
    let rev = old.snapshot();
    let library = Library::new(&rev).unwrap();
    let sheet = library.sheet(&rev, "main").unwrap();
    assert_eq!(sheet.parts["c100_100"].ports()[1].x, -30);
    assert_eq!(sheet.parts["c250_100"].ports().len(), 6);
    assert_eq!(sheet.parts["c250_100"].ports()[1].x, -50);
    assert_eq!(sheet.parts["c300_100"].spec.facing, Facing::West);
    let tool = library
        .resolve(Some("2"), "AND Gate", &Attrs::new(), false)
        .unwrap();
    assert_eq!(tool.ports().len(), 3);
    assert_eq!(tool.ports()[1].x, -30);
}

#[test]
fn placement_accepts_signed_coordinates_and_checks_bounds_and_conflicts() {
    let rev = doc("2.16.2.2", NOT).snapshot();
    let library = Library::new(&rev).unwrap();
    let add = |name: &str, x, y| {
        library.template(
            Some("2"),
            name,
            Some((&rev, "main", Point { x, y })),
            &Attrs::new(),
        )
    };
    assert!(add("Pin", 300, 100).is_err());
    assert!(add("AND Gate", 10, 10).is_ok());
    let gate = add("AND Gate", -100, -10).unwrap();
    let stored = gate["children"].as_array().unwrap().last().unwrap();
    assert_eq!(stored["attributes"]["loc"], "(-100,-10)");
    assert!(add("AND Gate", i32::MIN, 0).is_err());
    assert!(add("AND Gate", 0, i32::MIN).is_err());
    assert!(add("AND Gate", 0, i32::MAX).is_err());
    assert!(add("AND Gate", 100, 100).is_err());
    assert!(add("NOT Gate", 200, 100).is_err());
    assert!(add("NOT Gate", 200, 200).is_ok());
}

#[test]
fn moving_a_pin_across_both_axes_keeps_the_gate_connected_after_reopen() {
    let mut drawing = doc("2.16.2.2", NOT);
    let rev = drawing.snapshot();
    let lib = Library::new(&rev).unwrap();
    let ids = ["c100_100".into()];
    let delta = Point { x: -160, y: -160 };
    let routed = lib.moves(&rev, "main", &ids, delta, true).unwrap();
    assert!(routed.unconnected.is_empty());
    let moved = drawing
        .translate_with_ports(
            rev.revision(),
            "main",
            &ids,
            delta,
            routed.wires,
            &routed.ports,
        )
        .unwrap();
    assert_eq!(moved.components, ["cm60_m60"]);
    let xml = drawing.bytes().to_vec();
    let reopened = Document::from_bytes("logic.circ".into(), None, xml, true).unwrap();
    let rev = reopened.snapshot();
    let lib = Library::new(&rev).unwrap();
    let nets = lib.sheet(&rev, "main").unwrap().nets().unwrap();
    assert_eq!(nets.ports["cm60_m60"][0], nets.ports["c200_100"][1]);
    assert_ne!(nets.ports["cm60_m60"][0], nets.ports["c280_100"][0]);
    // The anchor fits, but the left edge of this pin would wrap around.
    let too_far = Point {
        x: i32::MIN + 60,
        y: 0,
    };
    assert!(
        lib.moves(&rev, "main", &moved.components, too_far, true)
            .is_err()
    );
}

#[test]
fn tunnel_names_keep_unicode_spaces_and_ignore_empty_names() {
    for version in ["2.15.0", "2.16.2.2"] {
        for (a, b, connected) in [
            ("T", " T ", true),
            ("T", "T\u{3000}", false),
            ("T", "\u{a0}T", false),
            ("\u{3000}", " \u{3000} ", true),
            (" ", " ", false),
        ] {
            let body = format!(
                r#"<comp lib="4" name="Tunnel" loc="(100,100)"><a name="label" val="{a}"/></comp>
                <comp lib="4" name="Tunnel" loc="(100,200)"><a name="label" val="{b}"/></comp>"#
            );
            let rev = doc(version, &body).snapshot();
            let sheet = Library::new(&rev).unwrap().sheet(&rev, "main").unwrap();
            let nets = sheet.nets().unwrap();
            assert_eq!(
                nets.ports["c100_100"][0] == nets.ports["c100_200"][0],
                connected,
                "{version}: {a:?} and {b:?}"
            );
        }
    }
}

#[test]
fn width_errors_cover_the_whole_wired_bundle() {
    let input = r#"<comp lib="4" name="Pin" loc="(100,100)"><a name="width" val="8"/></comp>"#;
    let output = r#"<comp lib="4" name="Pin" loc="(300,100)"><a name="output" val="true"/></comp>"#;
    let first = r#"<wire from="(100,100)" to="(200,100)"/>"#;
    let tunnels = r#"
        <comp lib="4" name="Tunnel" loc="(200,100)"><a name="label" val="T"/><a name="width" val="8"/></comp>
        <comp lib="4" name="Tunnel" loc="(300,100)"><a name="label" val="T"/></comp>"#;
    let errors = |body: &str| {
        let rev = doc("2.16.2.2", body).snapshot();
        Library::new(&rev)
            .unwrap()
            .sheet(&rev, "main")
            .unwrap()
            .width_errors()
            .unwrap()
    };
    let straight = format!(r#"{input}{first}<wire from="(200,100)" to="(300,100)"/>{output}"#);
    assert_eq!(errors(&straight), [[100, 100], [300, 100]]);
    let branch = format!(r#"{straight}<wire from="(200,100)" to="(200,200)"/>"#);
    assert_eq!(
        errors(&branch),
        [[100, 100], [200, 100], [200, 200], [300, 100]]
    );
    assert_eq!(
        errors(&format!("{input}{first}{tunnels}")),
        [[100, 100], [200, 100], [300, 100]]
    );
    assert!(errors(tunnels).is_empty());
}

#[test]
fn repair_before_split_keeps_the_two_axes_independent() {
    let horizontal = r#"<wire from="(0,50)" to="(50,50)"/><wire from="(100,50)" to="(50,50)"/>"#;
    let through = r#"<wire from="(50,0)" to="(50,100)"/>"#;
    let split = r#"<wire from="(50,0)" to="(50,50)"/><wire from="(50,50)" to="(50,100)"/>"#;
    let pin = r#"<comp lib="4" name="Pin" loc="(50,50)"/>"#;
    let topology = |body: &str| {
        let rev = doc("2.16.2.2", &format!("{horizontal}{body}")).snapshot();
        Library::new(&rev)
            .unwrap()
            .sheet(&rev, "main")
            .unwrap()
            .nets()
    };
    let apart = topology(through).unwrap();
    assert_eq!(apart.wires[0], apart.wires[1]);
    assert_ne!(apart.wires[0], apart.wires[2]);
    assert!(apart.dots.is_empty());
    assert_eq!(
        apart.paint,
        vec![
            ([0, 50, 100, 50], apart.wires[0]),
            ([50, 0, 50, 100], apart.wires[2]),
        ]
    );
    for body in [split.to_string(), format!("{through}{pin}")] {
        let joined = topology(&body).unwrap();
        assert!(joined.wires.iter().all(|n| *n == joined.dots[&[50, 50]]));
        assert_eq!(joined.paint.len(), 4);
        assert!(
            joined
                .paint
                .iter()
                .all(|(line, _)| line[..2] == [50, 50] || line[2..] == [50, 50])
        );
    }
    assert!(topology(r#"<wire from="(20,50)" to="(70,50)"/>"#).is_err());
}

#[test]
fn a_driver_displays_the_request_and_the_resolved_signal() {
    let rev = doc("2.16.2.2", NOT).snapshot();
    let (sheet, _) = Library::simulation(&rev, "main").unwrap().root;
    let (ops, _) = sheet.parts["c100_100"].drawing(&["E".into()], Some("1"));
    assert_eq!(ops[0], serde_json::json!(["C", color("E")]));
    assert!(ops.iter().any(|op| op[0] == "T" && op[1] == "1"));
    assert_eq!(ops[ops.len() - 2], serde_json::json!(["C", color("E")]));
}

#[tokio::test]
async fn symbols_drag_save_reopen_then_poke_without_an_installed_runtime() {
    let (mut editor, registry, tmp) = local();
    for (version, kind) in [
        ("2.15.0", RuntimeKind::Legacy),
        ("2.16.2.2", RuntimeKind::Current),
    ] {
        let mut drawing = doc(version, NOT);
        let rev = drawing.snapshot();
        let id = "c200_100".to_string();
        let symbols = editor
            .symbols(&rev, "main", &[SymbolSource::Placed { id: id.clone() }])
            .await
            .unwrap();
        let data: serde_json::Value = serde_json::from_str(symbols.get()).unwrap();
        let ports = &data["symbols"][0]["ports"];
        assert_eq!(ports[1]["x"], -20);
        assert_eq!(ports[1]["direction"], "input");
        let delta = Point { x: 20, y: 30 };
        let ids = [id];
        let route = editor.moves(&rev, "main", &ids, delta, true).await.unwrap();
        assert_eq!(rev.bytes(), drawing.bytes());
        drawing
            .translate_with_ports(
                rev.revision(),
                "main",
                &ids,
                delta,
                route.wires,
                &route.ports,
            )
            .unwrap();
        let path = tmp.path().join("edited.circ");
        std::fs::write(&path, drawing.bytes()).unwrap();
        let reopened = Document::open(&path).unwrap();
        assert!(
            registry
                .compatibility()
                .start(project(&reopened), "main", None)
                .await
                .is_err()
        );
        let run = registry
            .start(project(&reopened), "main", None)
            .await
            .unwrap();
        assert_eq!(run.engine, Some(LiveEngine::Rust));
        assert_eq!(run.runtime, kind);
        let output = || {
            let (_, f, _) = registry.frame().unwrap();
            let read = |id| {
                f.components.iter().find(|p| p.id == id).unwrap().ports[0]
                    .signal
                    .bits
                    .clone()
            };
            (read("c100_100"), read("c220_130"), read("c280_100"))
        };
        assert_eq!(output(), ("x".into(), "E".into(), "E".into()));
        registry
            .command(Command::Trace {
                signals: vec![TraceKey {
                    component_id: "c280_100".into(),
                    port: 0,
                }],
            })
            .await
            .unwrap();
        for (input, out) in [("0", "1"), ("1", "0"), ("x", "E")] {
            registry
                .command(Command::Poke {
                    component_id: "c100_100".into(),
                    x: 90,
                    y: 100,
                })
                .await
                .unwrap();
            assert_eq!(output(), (input.into(), out.into(), out.into()));
        }
        assert!(registry.command(Command::TogglePropagation).await.is_err());
        assert_eq!(registry.run().unwrap().run_id, run.run_id);
        assert_eq!(registry.command(Command::Reset).await.unwrap(), 5);
        assert_eq!(output(), ("x".into(), "E".into(), "E".into()));
        assert_eq!(std::fs::read(path).unwrap(), reopened.bytes());
        registry.stop();
    }
    registry.shutdown().await;
    assert!(editor.worker.is_none());
}

#[tokio::test]
async fn unrecognized_components_never_start_an_incomplete_run() {
    let (mut editor, registry, _tmp) = local();
    for file in [
        NOT.replace("lib=\"2\"", "lib=\"4\""),
        NOT.replace("NOT Gate", "Unknown"),
        NOT.replace(
            "name=\"Pin\" loc=\"(100,100)\"/>",
            "name=\"Pin\" loc=\"(100,100)\"><a name=\"pull\" val=\"up\"/></comp>",
        ),
    ] {
        let drawing = doc("2.15.0", &file);
        let revision = drawing.snapshot();
        assert!(
            registry
                .start(project(&drawing), "main", None)
                .await
                .is_err()
        );
        assert!(registry.run().is_none());
        assert!(
            editor
                .width_errors(&revision, &["main".into()])
                .await
                .is_err()
        );
        assert_eq!(revision.bytes(), drawing.bytes());
    }
}

#[tokio::test]
async fn standalone_vectors_and_watches_do_not_drive_the_live_run() {
    let (mut editor, registry, _tmp) = local();
    let labeled = NOT
        .replace(
            r#"loc="(100,100)"/>"#,
            r#"loc="(100,100)"><a name="label" val="A"/></comp>"#,
        )
        .replace(
            r#"<a name="output""#,
            r#"<a name="label" val="Y"/><a name="output""#,
        )
        .replace("(180,100)", "(170,100)");
    let drawing = doc("2.7.1", &labeled);
    registry
        .start(project(&drawing), "main", None)
        .await
        .unwrap();
    let before = registry.frame().unwrap();
    let check = editor
        .evaluation(&drawing.snapshot(), "main")
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(&check.runtime).unwrap(),
        serde_json::json!({"runtimeVersion":"logisim-rs"})
    );
    let rows = [
        BTreeMap::from([("A".to_string(), 0)]),
        BTreeMap::from([("A".to_string(), 1)]),
    ];
    let watch = TraceKey {
        component_id: "c200_100".into(),
        port: 1,
    };
    let watches = [crate::evaluation::TraceWatch {
        component: watch.component_id,
        port: watch.port,
        name: Some("D".into()),
    }];
    let values = check.vectors_with_signals(rows.iter(), &watches).unwrap();
    for (i, row) in values.iter().enumerate() {
        assert_eq!(row.outputs["Y"].value, Some(1 - i as u32));
        assert_eq!(row.signals["D"].value, Some(i as u32));
    }
    let events = [crate::evaluation::InputEvent {
        tick: 1,
        input: "A".into(),
        value: 1,
    }];
    let trace = check.trace(2, &rows[0], &watches, &events, None).unwrap();
    let data = serde_json::to_value(trace).unwrap();
    for (i, expected) in [0, 1, 1].into_iter().enumerate() {
        assert_eq!(data[i]["signals"]["D"]["value"], expected);
    }
    assert!(
        check
            .vectors([BTreeMap::from([("A".into(), 2)])].iter())
            .is_err()
    );
    assert_eq!(registry.frame().unwrap(), before);
    registry.shutdown().await;
}

#[test]
fn focused_nets_keep_repaired_names_and_version_specific_roles() {
    let input = r#"<wire from="(100,100)" to="(180,100)"/>"#;
    let split = r#"<wire from="(100,100)" to="(130,100)"/><wire from="(180,100)" to="(130,100)"/>"#;
    let seeds = crate::ConnectionSeeds {
        components: vec!["c100_100".into()],
        wires: vec![],
        point: None,
    };
    for version in ["2.16.2.2", "2.15.0.2"] {
        for body in [NOT.to_owned(), NOT.replace(input, split)] {
            let rev = doc(version, &body).snapshot();
            let sheet = Library::new(&rev).unwrap().sheet(&rev, "main").unwrap();
            let raw = sheet.connections(&seeds).unwrap();
            let data: serde_json::Value = serde_json::from_str(raw.get()).unwrap();
            let focus = &data["focus"];
            assert_eq!(focus["bitNets"][0]["netId"], "n:aba5329091f1bf9a");
            assert_eq!(focus["wireBundles"][0]["bundleId"], "b:92113597d94a8b4d");
            let peer = focus["components"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["factoryName"] == "NOT Gate")
                .unwrap();
            assert_eq!(peer["partial"], true);
            assert_eq!(
                peer["ends"][0]["semanticRole"].as_str(),
                version.starts_with("2.16").then_some("input[0]")
            );
        }
    }
}

#[test]
fn connection_order_is_independent_of_xml_order() {
    let inspect = |body: &str| {
        let rev = doc("2.16.2.2", body).snapshot();
        let sheet = Library::new(&rev).unwrap().sheet(&rev, "main").unwrap();
        let raw = sheet
            .connections(&crate::ConnectionSeeds {
                components: vec!["c200_100".into()],
                wires: vec![],
                point: None,
            })
            .unwrap();
        let json: serde_json::Value = serde_json::from_str(raw.get()).unwrap();
        let focus = &json["focus"];
        for (group, key) in [("bitNets", "netId"), ("wireBundles", "bundleId")] {
            let entries = focus[group].as_array().unwrap();
            assert_eq!(entries.len(), 2);
            assert!(entries[0][key].as_str().unwrap() < entries[1][key].as_str().unwrap());
        }
        (focus["components"].clone(), focus["bitNets"].clone())
    };
    let reversed = NOT.lines().rev().collect::<Vec<_>>().join("\n");
    assert_eq!(inspect(NOT), inspect(&reversed));
}

#[tokio::test]
async fn multi_row_pins_keep_bit_order_and_trace_widths() {
    for version in ["2.15.0", "2.16.2.2"] {
        let (_, registry, _dir) = local();
        let drawing = doc(
            version,
            r#"
            <comp lib="4" name="Pin" loc="(100,100)"><a name="width" val="9"/><a name="tristate" val="false"/></comp>
            <comp lib="4" name="Pin" loc="(200,100)"><a name="width" val="9"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
            <wire from="(100,100)" to="(200,100)"/>
            <comp lib="4" name="Pin" loc="(100,200)"><a name="width" val="32"/><a name="tristate" val="false"/></comp>
        "#,
        );
        let run = registry
            .start(project(&drawing), "main", None)
            .await
            .unwrap();
        assert_eq!(run.engine, Some(LiveEngine::Rust));
        registry
            .command(Command::Trace {
                signals: ["c200_100", "c100_200"]
                    .map(|id| TraceKey {
                        component_id: id.into(),
                        port: 0,
                    })
                    .into(),
            })
            .await
            .unwrap();
        let word = "10000000000000000000000000000011";
        registry
            .command(Command::Input {
                component_id: "c100_200".into(),
                bits: word.into(),
            })
            .await
            .unwrap();
        for (x, y, bits) in [
            (90, 110, "000000001"),
            (90, 90, "100000001"),
            // Empty cells in the top row have no associated bit.
            (70, 90, "100000001"),
            (20, 110, "110000001"),
        ] {
            registry
                .command(Command::Poke {
                    component_id: "c100_100".into(),
                    x,
                    y,
                })
                .await
                .unwrap();
            let (_, _, trace) = registry.frame().unwrap();
            assert_eq!(
                trace.signals.iter().map(|s| s.width).collect::<Vec<_>>(),
                [9, 32]
            );
            assert_eq!(trace.samples.last().unwrap().values, [bits, word]);
        }
        registry.command(Command::Reset).await.unwrap();
        let (_, _, trace) = registry.frame().unwrap();
        assert_eq!(trace.samples.len(), 1);
        assert_eq!(trace.samples[0].values, ["0".repeat(9), "0".repeat(32)]);
        registry.shutdown().await;
    }
}

#[test]
fn pin_width_is_editable_in_both_readers() {
    let revision = doc("2.16.2.2", NOT).snapshot();
    let mut lib = Library::new(&revision).unwrap();
    for extended in [false, true] {
        lib.compatibility = extended;
        let pin = lib.template(Some("4"), "Pin", None, &Attrs::new()).unwrap();
        let field = pin["children"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["attributes"]["name"] == "width")
            .unwrap();
        assert_eq!(field["attributes"]["editable"], "true");
        assert_eq!(field["children"].as_array().unwrap().len(), 32);
    }
    assert!(Library::simulation(&doc("unknown", NOT).snapshot(), "main").is_err());
}

#[test]
fn local_symbols_use_the_rotated_pin_identity_and_protect_ancestors() {
    let body = r#"
    <comp name="Stage" loc="(400,150)"/>
    </circuit><circuit name="Stage">
    <comp name="Cell" loc="(300,150)"><a name="facing" val="west"/></comp>
    </circuit><circuit name="Cell">
    <comp lib="4" name="Pin" loc="(100,180)"><a name="label" val="B"/></comp>
    <comp lib="4" name="Pin" loc="(200,120)"><a name="facing" val="west"/><a name="output" val="true"/></comp>
    <comp lib="4" name="Pin" loc="(100,100)"><a name="label" val="A"/></comp>
    </circuit><circuit name="Empty">"#;
    for version in ["2.15.0", "2.16.2.2"] {
        let rev = doc(version, body).snapshot();
        let lib = Library::new(&rev).unwrap();
        let stage = lib.sheet(&rev, "Stage").unwrap();
        let part = &stage.parts["c300_150"];
        assert_eq!(part.bounds(), [-1, -21, 32, 32]);
        assert_eq!(
            part.at(Point { x: 300, y: 150 }).unwrap(),
            [[300, 150], [330, 140], [330, 150]]
        );
        assert_eq!(part.child_pins, ["c200_120", "c100_180", "c100_100"]);
        assert_eq!(part.direction(0), "output");
        assert_eq!(part.direction(1), "input");
        let at = Point { x: 140, y: 140 };
        for name in ["main", "Stage", "Cell"] {
            assert!(
                lib.template(None, name, Some((&rev, "Cell", at)), &Attrs::new())
                    .is_err()
            );
        }
        let template = lib
            .template(None, "Empty", Some((&rev, "Cell", at)), &Attrs::new())
            .unwrap();
        let comp = template["children"].as_array().unwrap().last().unwrap();
        assert_eq!(comp["tag"], "comp");
        assert!(comp["attributes"].get("lib").is_none());
        let catalog = lib.catalog("Cell");
        let entries = &catalog["children"].as_array().unwrap().last().unwrap()["children"];
        assert_eq!(entries[0]["attributes"]["disabled"], "会形成循环引用");
        assert!(entries[3]["attributes"].get("disabled").is_none());
    }
}

#[tokio::test]
async fn siblings_bind_different_inputs_and_keep_them_across_navigation() {
    let body = format!(
        r#"
    <comp lib="4" name="Pin" loc="(100,100)"/>
    <comp lib="4" name="Pin" loc="(100,200)"/>
    <comp name="Cell" loc="(200,100)"/>
    <comp name="Cell" loc="(200,200)"><a name="facing" val="west"/></comp>
    <wire from="(100,100)" to="(170,100)"/>
    <wire from="(100,200)" to="(100,250)"/>
    <wire from="(100,250)" to="(230,250)"/>
    <wire from="(230,250)" to="(230,200)"/>
    </circuit><circuit name="Cell">{NOT}"#
    );
    for version in ["2.15.0", "2.16.2.2"] {
        let (editor, registry, _tmp) = local();
        let drawing = doc(version, &body);
        let run = registry
            .start(project(&drawing), "main", None)
            .await
            .unwrap();
        assert_eq!(run.engine, Some(LiveEngine::Rust));
        for (id, bits) in [("c100_100", "1"), ("c100_200", "0")] {
            registry
                .command(Command::Input {
                    component_id: id.into(),
                    bits: bits.into(),
                })
                .await
                .unwrap();
        }
        let read = |id: &str| {
            let (_, frame, _) = registry.frame().unwrap();
            let obj = frame.components.iter().find(|p| p.id == id).unwrap();
            obj.ports
                .iter()
                .map(|p| p.signal.bits.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(read("c200_100"), ["1", "0"]);
        assert_eq!(read("c200_200"), ["1", "0"]);
        for (id, input, out) in [
            ("c200_200", "0", "1"),
            ("c200_100", "1", "0"),
            ("c200_200", "0", "1"),
        ] {
            registry.navigate(vec![id.into()]).await.unwrap();
            let (info, frame, _) = registry.frame().unwrap();
            assert_eq!(info.run_id, run.run_id);
            assert_eq!(frame.circuit, "Cell");
            assert_eq!(frame.instance_path, [id]);
            let p = frame
                .components
                .iter()
                .find(|p| p.id == "c100_100")
                .unwrap();
            assert_eq!(p.input.as_ref().unwrap().bits, input);
            assert_eq!(read("c280_100"), [out]);
        }
        registry.navigate(vec![]).await.unwrap();
        assert_eq!(read("c200_200"), ["1", "0"]);
        registry.stop();
        registry.shutdown().await;
        assert!(editor.worker.is_none());
    }
}

#[tokio::test]
async fn unsupported_child_bodies_and_custom_appearances_fail_closed() {
    let (mut editor, registry, _tmp) = local();
    let instance = r#"<comp name="Cell" loc="(200,100)"/>"#;
    for child in [
        r#"<appear/>"#,
        r#"<comp name="main" loc="(120,100)"/>"#,
        r#"<comp lib="4" name="Unknown" loc="(120,100)"/>"#,
        r#"<comp name="Missing" loc="(120,100)"/>"#,
        r#"<comp lib="4" name="Clock" loc="(120,100)"/>"#,
    ] {
        let drawing = doc(
            "2.16.2.2",
            &format!(r#"{instance}</circuit><circuit name="Cell">{child}"#),
        );
        let before = drawing.snapshot();
        assert!(
            registry
                .start(project(&drawing), "main", None)
                .await
                .is_err()
        );
        assert_eq!(before.bytes(), drawing.bytes());
        if child.contains("appear") {
            assert!(
                editor
                    .template(&before, "main", None, "Cell".into(), None, Attrs::new())
                    .await
                    .is_err()
            );
        }
    }
    registry.shutdown().await;
    assert!(editor.worker.is_none());
}

#[tokio::test]
async fn connected_pins_are_values_not_a_machine_word_index() {
    // All 80 inputs feed the same result, so no partition into independent
    // regions can make a table of the possible assignments practical.
    let pin = |x, y| {
        format!(
            r#"<comp lib="4" name="Pin" loc="({x},{y})"><a name="tristate" val="false"/></comp>"#
        )
    };
    let mut body = pin(100, 100);
    for i in 1..80 {
        let (x, y) = (100 + i * 100, 100 + i * 10);
        body.push_str(&pin(x - 50, y + 10));
        body.push_str(&format!(
            r#"
            <wire from="({},{})" to="({},{})"/>
            <wire from="({},{})" to="({},{})"/>
            <comp lib="2" name="OR Gate" loc="({x},{y})"/>"#,
            x - 100,
            y - 10,
            x - 30,
            y - 10,
            x - 50,
            y + 10,
            x - 30,
            y + 10
        ));
    }
    let drawing = doc("2.16.2.2", &body);
    let (_, registry, _tmp) = local();
    let run = registry
        .start(project(&drawing), "main", None)
        .await
        .unwrap();
    assert_eq!(run.engine, Some(LiveEngine::Rust));
    let read = || {
        let (_, f, _) = registry.frame().unwrap();
        f.components
            .iter()
            .find(|c| c.id == "c8000_890")
            .unwrap()
            .ports[0]
            .signal
            .bits
            .clone()
    };
    assert_eq!(read(), "0");
    for (id, bits, expected) in [
        ("c100_100", "1", "1"),
        ("c7950_900", "1", "1"),
        ("c100_100", "0", "1"),
        ("c7950_900", "x", "0"),
        ("c3750_480", "1", "1"),
    ] {
        registry
            .command(Command::Input {
                component_id: id.into(),
                bits: bits.into(),
            })
            .await
            .unwrap();
        assert_eq!(read(), expected);
    }
    registry.command(Command::Reset).await.unwrap();
    assert_eq!(read(), "0");
    registry.stop();
    registry.shutdown().await;
}
