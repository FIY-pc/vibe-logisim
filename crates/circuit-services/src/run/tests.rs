use super::*;

fn circuit(body: &str) -> Document {
    let xml = format!(
        r##"<project source="2.16.2.2" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/>
        <lib name="g" desc="#Gates"/><lib name="i" desc="#I/O"/><lib name="a" desc="#Arithmetic"/>
        <main name="main"/><circuit name="main">{body}</circuit></project>"##
    );
    Document::from_bytes("logic.circ".into(), None, xml.into_bytes(), true).unwrap()
}

#[test]
fn waits_sample_every_global_tick_including_the_budget_boundary() {
    let doc = circuit(
        r#"
        <comp lib="w" name="Clock" loc="(80,100)"/>
        <comp lib="w" name="Clock" loc="(80,140)"><a name="lowDuration" val="3"/></comp>
        <comp lib="w" name="Pin" loc="(80,180)"><a name="output" val="true"/><a name="width" val="4"/></comp>
    "#,
    );
    let mut runs = Runs::default();
    let mut request = |req| runs.request(&doc, &req).unwrap();
    let start = request(json!({"op":"start","circuit":"main","observe":{
        "fast":{"component":"c80_100"}, "slow":{"component":"c80_140"},
        "open":{"component":"c80_180"}
    }}));
    let id = &start["run"];
    assert_eq!(
        start["signals"],
        json!({"fast":"0","slow":"0","open":"xxxx"})
    );
    let now = request(json!({"op":"until","run":id,"signal":"fast","value":0,"limit":0}));
    assert_eq!(now["ticks"], 0);
    assert_eq!(now["timeout"], false);
    let miss = request(json!({"op":"until","run":id,"signal":"open","value":0,"limit":2}));
    assert_eq!(miss["ticks"], 2);
    assert_eq!(miss["timeout"], true);
    let next = request(json!({"op":"until","run":id,"signal":"slow","limit":1}));
    assert_eq!(next["timeout"], false);
    assert_eq!(next["ticks"], 3);
    assert_eq!(
        next["signals"],
        json!({"fast":"1","slow":"1","open":"xxxx"})
    );
    let hit = request(json!({"op":"until","run":id,"signal":"fast","value":0,"limit":100}));
    assert_eq!(hit["ticks"], 4);
    assert_eq!(hit["timeout"], false);
    let read = request(json!({"op":"read","run":id}));
    assert_eq!(request(json!({"op":"reset","run":id})), start);
    assert_eq!(request(json!({"op":"tick","run":id,"count":4})), read);
}

#[test]
fn isolated_runs_hold_inputs_across_ticks_and_reject_bad_batches_atomically() {
    let doc = circuit(
        r#"
        <comp lib="i" name="Button" loc="(10,20)"/>
        <comp lib="w" name="Pin" loc="(10,40)"><a name="width" val="32"/><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Clock" loc="(10,60)"/>
    "#,
    );
    let spec = json!({"op":"start","circuit":"main","drives":{"key":"c10_20","data":"c10_40"},
        "observe":{"key":{"component":"c10_20"},"data":{"component":"c10_40"}}});
    let mut runs = Runs::default();
    let a = runs.request(&doc, &spec).unwrap();
    let b = runs.request(&doc, &spec).unwrap();
    let id = &a["run"];
    assert_ne!(id, &b["run"]);
    for req in [
        json!({"op":"set","run":id,"values":{"data":1,"key":2}}),
        json!({"op":"set","run":id,"values":{"data":2,"wrong":0}}),
        json!({"op":"until","run":id,"signal":"key","value":2,"limit":4}),
        json!({"op":"until","run":id,"signal":"bad","limit":4}),
        json!({"op":"tick","run":id,"count":-1}),
        json!({"op":"reset","run":id,"initial":{"key":1}}),
        json!({"op":"reset","run":id,"initial":{"bad":1}}),
    ] {
        assert!(runs.request(&doc, &req).is_err());
        assert_eq!(
            runs.request(&doc, &json!({"op":"read","run":id})).unwrap(),
            a
        );
    }
    let set = runs
        .request(
            &doc,
            &json!({"op":"set","run":id,"values":{"data":u32::MAX,"key":1}}),
        )
        .unwrap();
    assert_eq!(set["ticks"], 0);
    assert_eq!(set["signals"], json!({"key":"1","data":"1".repeat(32)}));
    let held = runs
        .request(&doc, &json!({"op":"tick","run":id,"count":21}))
        .unwrap();
    assert_eq!(held["signals"], set["signals"]);
    assert_eq!(held["ticks"], 21);
    assert_eq!(
        runs.request(&doc, &json!({"op":"read","run":b["run"]}))
            .unwrap(),
        b
    );
    assert_eq!(
        runs.request(&doc, &json!({"op":"reset","run":id})).unwrap(),
        a
    );
    runs.request(&doc, &json!({"op":"stop","run":id})).unwrap();
    assert!(runs.request(&doc, &json!({"op":"read","run":id})).is_err());
    assert!(!doc.dirty());
}

#[test]
fn clock_depth_uses_instance_crossings_even_with_a_common_root_pin() {
    let body = r#"
        <comp lib="w" name="Pin" loc="(120,100)"><a name="tristate" val="false"/></comp>
        <comp name="sample" loc="(200,100)"/>
        <wire from="(120,100)" to="(120,200)"/>
        <comp name="sample" loc="(200,200)"/>
        </circuit><circuit name="sample"><appear>
        <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
        <circ-port pin="80,120" x="16" y="96" width="8" height="8"/></appear>
        <comp lib="w" name="Pin" loc="(80,120)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Constant" loc="(70,100)"/>
        <comp lib="m" name="Register" loc="(100,100)"><a name="width" val="1"/><a name="trigger" val="rising"/><a name="Select" val="high"/></comp>"#;
    let spec = json!({"op":"start","circuit":"main","drives":{"clk":"c120_100"},
        "observe":{"q":{"path":["c200_100"],"component":"c100_100"}}});
    let doc = circuit(body);
    let mut runs = Runs::default();
    let started = runs.request(&doc, &spec).unwrap();
    let rise = runs
        .request(
            &doc,
            &json!({"op":"set","run":started["run"],"values":{"clk":1}}),
        )
        .unwrap();
    assert_eq!(rise["signals"]["q"], "1");

    // Replace just the second instance with an equivalent flat register.
    let uneven = circuit(&body.replace(r#"<comp name="sample" loc="(200,200)"/>"#, r#"
        <comp lib="w" name="Constant" loc="(110,180)"/>
        <comp lib="m" name="Register" loc="(140,180)"><a name="width" val="1"/><a name="trigger" val="rising"/><a name="Select" val="high"/></comp>"#));
    let error = runs.request(&uneven, &spec).unwrap_err();
    assert!(
        error.starts_with(UNSUPPORTED) && error.contains("跨层时钟"),
        "{error}"
    );
    assert_eq!(
        runs.request(&doc, &json!({"op":"read","run":started["run"]}))
            .unwrap(),
        rise
    );
}

#[test]
fn asynchronous_controls_and_clock_used_as_data_require_propagation() {
    let base = r#"
        <comp lib="w" name="Clock" loc="(280,80)"/>
        <comp lib="m" name="Register" loc="(300,60)"><a name="width" val="1"/><a name="trigger" val="rising"/><a name="Select" val="high"/></comp>
        <comp lib="w" name="Constant" loc="(270,60)"/>"#;
    for (extra, reason) in [
        (
            r#"<comp lib="g" name="NOT Gate" loc="(290,40)"><a name="size" val="20"/></comp><comp lib="w" name="Constant" loc="(270,40)"/>"#,
            "派生异步",
        ),
        (
            r#"<wire from="(280,80)" to="(270,80)"/><wire from="(270,80)" to="(270,70)"/>"#,
            "数据计算",
        ),
        (
            r#"<comp lib="w" name="Clock" loc="(400,400)"/>"#,
            "多个内置时钟",
        ),
    ] {
        let doc = circuit(&format!("{base}{extra}"));
        let error = Runs::default()
            .request(&doc, &json!({"op":"start","circuit":"main"}))
            .unwrap_err();
        assert!(
            error.starts_with(UNSUPPORTED) && error.contains(reason),
            "{error}"
        );
    }
}

fn pin_clock(gate: bool) -> (Document, Value) {
    let data = if gate {
        r#"<comp lib="g" name="NOT Gate" loc="(270,60)"><a name="size" val="20"/></comp>"#
    } else {
        r#"<wire from="(250,60)" to="(270,60)"/>"#
    };
    let doc = circuit(&format!(
        r#"
        <comp lib="w" name="Pin" loc="(280,80)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(250,60)"><a name="tristate" val="false"/></comp>
        {data}
        <comp lib="m" name="Register" loc="(300,60)"><a name="width" val="1"/><a name="trigger" val="rising"/><a name="Select" val="high"/></comp>"#
    ));
    let spec = json!({"op":"start","circuit":"main","drives":{"d":"c250_60","clk":"c280_80"},
        "observe":{"q":{"component":"c300_60"}}});
    (doc, spec)
}

#[tokio::test]
async fn batch_admission_keeps_direct_data_and_rejects_delayed_data_in_explicit_rust() {
    let mut runs = crate::Experiments::default();
    for gate in [false, true] {
        let (doc, mut spec) = pin_clock(gate);
        spec["engine"] = json!("rust");
        let started = runs
            .start(&doc, &spec, || panic!("requested Rust only"))
            .await;
        if gate {
            let error = started.unwrap_err();
            assert!(
                error.starts_with(UNSUPPORTED) && error.contains("延迟输入"),
                "{error}"
            );
        } else {
            let run = started.unwrap();
            let set = json!({"op":"set","run":run["run"],"values":{"clk":1,"d":1}});
            assert_eq!(runs.command(&doc, &set).await.unwrap()["signals"]["q"], "1");
        }
    }
}

#[tokio::test]
async fn auto_explains_missing_fallback_only_for_unsupported_simulation() {
    use vibe_logisim_runtime::{Launcher, Native, RuntimeFacts};
    let dir = tempfile::tempdir().unwrap();
    let launch = Launcher::new(
        RuntimeFacts::standalone(dir.path().into()),
        dir.path().into(),
    );
    let native = || Native::with_launcher(launch.clone());
    let mut runs = crate::Experiments::default();
    let (doc, spec) = pin_clock(true);
    let message = runs.start(&doc, &spec, native).await.unwrap_err();
    assert!(
        message.contains("延迟输入") && message.contains("完整版"),
        "{message}"
    );
    let (doc, mut spec) = pin_clock(false);
    spec["drives"]["bad"] = json!("missing");
    let message = runs.start(&doc, &spec, native).await.unwrap_err();
    assert!(
        message.contains("bad") && !message.contains("完整版"),
        "{message}"
    );
    spec["drives"].as_object_mut().unwrap().remove("bad");
    assert_eq!(
        runs.start(&doc, &spec, native).await.unwrap()["engine"],
        "rust"
    );
}

#[tokio::test]
#[ignore = "starts a JVM"]
async fn auto_selects_compatibility_before_sampling_simultaneous_data_and_clock() {
    let (doc, spec) = pin_clock(true);
    let mut runs = crate::Experiments::default();
    let start = runs.start(&doc, &spec, crate::native).await.unwrap();
    assert_eq!(start["engine"], "compatibility");
    for (clk, d, q) in [(1, 1, "1"), (0, 1, "1"), (1, 0, "0")] {
        let set = json!({"op":"set","run":start["run"],"values":{"clk":clk,"d":d}});
        assert_eq!(runs.command(&doc, &set).await.unwrap()["signals"]["q"], q);
    }
    runs.shutdown().await;
}

fn xor_clock() -> (Document, Value) {
    let doc = circuit(
        r#"
        <comp lib="w" name="Pin" loc="(100,90)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(100,110)"><a name="tristate" val="false"/></comp>
        <comp lib="g" name="XOR Gate" loc="(140,100)"><a name="size" val="30"/><a name="inputs" val="2"/></comp>
        <wire from="(140,100)" to="(280,100)"/>
        <wire from="(280,100)" to="(280,80)"/>
        <comp lib="m" name="Register" loc="(300,60)"><a name="width" val="1"/><a name="trigger" val="rising"/><a name="Select" val="high"/></comp>
        <comp lib="w" name="Constant" loc="(270,60)"/>
        <comp lib="w" name="Constant" loc="(270,50)"/>
        <comp lib="w" name="Constant" loc="(270,70)"/>
        <comp lib="w" name="Constant" loc="(290,40)"><a name="value" val="0x0"/></comp>
        <comp lib="w" name="Constant" loc="(290,80)"><a name="value" val="0x0"/></comp>
    "#,
    );
    let spec = json!({"op":"start","circuit":"main",
        "drives":{"a":"c100_90","b":"c100_110"},
        "observe":{"seen":{"component":"c300_60"},"xor":{"component":"c140_100"}}
    });
    (doc, spec)
}

#[test]
fn derived_clock_requires_propagation_before_any_input_is_driven() {
    let (doc, spec) = xor_clock();
    let mut runs = Runs::default();
    let error = runs.request(&doc, &spec).unwrap_err();
    assert!(
        error.starts_with(UNSUPPORTED) && error.contains("派生时钟"),
        "{error}"
    );
}

#[tokio::test]
#[ignore = "starts a JVM"]
async fn simultaneous_inputs_do_not_pulse_a_derived_register_clock() {
    let (doc, spec) = xor_clock();
    let mut java = crate::compatibility::Experiments::default();
    let first = java.start(&doc, &spec, crate::native()).await.unwrap();
    let set = |values: Value| json!({"op":"set","run":first["run"],"values":values});
    assert_eq!(
        java.command(&set(json!({"a":1,"b":1}))).await.unwrap(),
        first
    );
    assert_eq!(
        java.command(&set(json!({"a":0}))).await.unwrap()["signals"],
        json!({"seen":"1","xor":"1"})
    );
    let separate = java.command(&set(json!({"b":0}))).await.unwrap();
    assert_eq!(separate["signals"], json!({"seen":"1","xor":"0"}));
    assert_eq!(separate["ticks"], 0);
    java.shutdown().await;
}

#[test]
fn placed_instance_paths_and_revisions_are_bound_once_at_start() {
    let mut doc = circuit(
        r#"
        <comp name="copy" loc="(200,100)"/><comp name="copy" loc="(200,160)"/>
        <comp lib="w" name="Pin" loc="(120,100)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(120,160)"><a name="tristate" val="false"/></comp>
        </circuit><circuit name="copy"><appear>
        <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
        <circ-port pin="110,70" x="95" y="95" width="10" height="10"/>
        <circ-port pin="40,70" x="16" y="96" width="8" height="8"/></appear>
        <comp lib="w" name="Pin" loc="(40,70)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(110,70)"><a name="output" val="true"/></comp>
        <wire from="(40,70)" to="(110,70)"/>
    "#,
    );
    let mut runs = Runs::default();
    let spec = json!({"op":"start","circuit":"main","drives":{"a":"c120_100","b":"c120_160"},
        "observe":{"first":{"path":["c200_100"],"component":"c110_70","port":0},
                   "second":{"path":["c200_160"],"component":"c110_70","port":0}}});
    let first = runs.request(&doc, &spec).unwrap();
    let id = &first["run"];
    doc.edit(
        &doc.revision(),
        "main",
        vibe_circuit_document::Edit::Delete {
            ids: vec!["c200_100".into()],
        },
    )
    .unwrap();
    assert_ne!(first["revision"], doc.revision());
    assert!(runs.request(&doc, &spec).is_err());
    for (a, b) in [(0, 1), (1, 0)] {
        let frame = runs
            .request(&doc, &json!({"op":"set","run":id,"values":{"a":a,"b":b}}))
            .unwrap();
        assert_eq!(
            frame["signals"],
            json!({"first":a.to_string(),"second":b.to_string()})
        );
        assert_eq!(frame["revision"], first["revision"]);
    }
    assert_eq!(
        runs.request(&doc, &json!({"op":"reset","run":id})).unwrap(),
        first
    );
}

#[test]
fn binding_errors_do_not_request_a_backend_switch() {
    let mut runs = Runs::default();
    let doc = circuit(r#"<comp lib="w" name="Pin" loc="(10,20)"/>"#);
    for req in [
        json!({"op":"start","circuit":"missing"}),
        json!({"op":"start","circuit":"main","drives":{"a":"c10_20","b":"c10_20"}}),
        json!({"op":"start","circuit":"main","drives":{"a":"missing"}}),
        json!({"op":"start","circuit":"main","drives":{"a":"c10_20"},"initial":{"a":2}}),
        json!({"op":"start","circuit":"main","drives":{"a":"c10_20"},"initial":{"c10_20":0}}),
        json!({"op":"start","circuit":"main","observe":{"x":{"component":"c10_20","port":3}}}),
        json!({"op":"start","circuit":"main","observe":{"x":{"component":"c10_20","path":["missing"]}}}),
    ] {
        let error = runs.request(&doc, &req).unwrap_err();
        assert!(!error.starts_with(UNSUPPORTED), "{error}");
    }
    let unsupported = circuit(r#"<comp lib="m" name="RegisterFile" loc="(100,20)"/>"#);
    let error = runs
        .request(&unsupported, &json!({"op":"start","circuit":"main"}))
        .unwrap_err();
    assert!(error.starts_with(UNSUPPORTED), "{error}");
    assert!(runs.0.is_empty());
}

// Leave width absent: opening a file without palette settings must still
// distinguish an eight-bit word, a shift amount, and a one-bit input.
fn defaults() -> (Document, Value) {
    let doc = circuit(
        r#"
        <comp lib="w" name="Constant" loc="(70,100)"><a name="width" val="8"/><a name="value" val="0x0"/></comp>
        <wire from="(80,120)" to="(80,220)"/>
        <wire from="(80,220)" to="(40,220)"/>
        <wire from="(40,220)" to="(40,1100)"/>
        <wire from="(40,1100)" to="(100,1100)"/>
        <comp lib="m" name="Register" loc="(100,100)"><a name="trigger" val="rising"/><a name="Select" val="high"/></comp>
        <comp lib="m" name="Counter" loc="(100,200)">
          <a name="trigger" val="rising"/><a name="behavior" val="old"/><a name="ongoal" val="wrap"/><a name="max" val="0xff"/>
        </comp>
        <comp lib="a" name="Adder" loc="(100,300)"/>
        <comp lib="a" name="Subtractor" loc="(100,400)"/>
        <comp lib="a" name="Multiplier" loc="(100,500)"/>
        <comp lib="a" name="Divider" loc="(100,600)"/>
        <comp lib="a" name="Shifter" loc="(100,700)"><a name="shift" val="ll"/></comp>
        <comp lib="a" name="Comparator" loc="(100,800)"><a name="mode" val="unsigned"/></comp>
        <comp lib="w" name="Pin" loc="(100,900)"/>
        <comp lib="i" name="Button" loc="(100,1000)"/>
        <comp lib="w" name="Clock" loc="(100,1100)"><a name="lowDuration" val="3"/></comp>
    "#,
    );
    let spec = json!({"op":"start", "circuit":"main", "drives":{"input":"c100_900","key":"c100_1000"},
    "observe":{
        "reg":{"component":"c100_100"}, "count":{"component":"c100_200"},
        "add":{"component":"c100_300"}, "sub":{"component":"c100_400","port":2},
        "mul":{"component":"c100_500"}, "div":{"component":"c100_600"},
        "shift":{"component":"c100_700","port":1}, "cmp":{"component":"c100_800"},
        "input":{"component":"c100_900"}, "key":{"component":"c100_1000"},
        "clock":{"component":"c100_1100"}
    }});
    (doc, spec)
}

#[test]
fn omitted_widths_and_indeterminate_signals_survive_restart() {
    let (doc, spec) = defaults();
    let mut runs = Runs::default();
    let mut request = |v| runs.request(&doc, &v).unwrap();
    let start = request(spec);
    assert_eq!(
        start["signals"],
        json!({
            "reg":"00000000","count":"00000000","add":"xxxxxxxx","sub":"eeeeeeee",
            "mul":"xxxxxxxx","div":"xxxxxxxx","shift":"xxx","cmp":"xxxxxxxx",
            "input":"x","key":"0","clock":"0"
        })
    );
    let id = &start["run"];
    assert_eq!(
        request(json!({"op":"until","run":id,"signal":"sub","value":0,"limit":1}))["timeout"],
        true
    );
    request(json!({"op":"set","run":id,"values":{"input":1,"key":1}}));
    assert_eq!(request(json!({"op":"reset","run":id})), start);
}

#[tokio::test]
#[ignore = "starts a JVM"]
async fn power_on_inputs_waits_and_reset_match_the_compatibility_engine() {
    let (doc, spec) = defaults();
    let mut runs = Runs::default();
    let mut java = crate::compatibility::Experiments::default();
    let rust_start = runs.request(&doc, &spec).unwrap();
    let java_start = java.start(&doc, &spec, crate::native()).await.unwrap();
    assert_eq!(rust_start["signals"], java_start["signals"]);
    for mut command in [
        json!({"op":"until","signal":"sub","value":0,"limit":2}),
        json!({"op":"set","values":{"input":1,"key":1}}),
        json!({"op":"until","signal":"clock","limit":1}),
        json!({"op":"tick","count":2}),
        json!({"op":"reset"}),
        json!({"op":"read"}),
    ] {
        command["run"] = rust_start["run"].clone();
        let rust_frame = runs.request(&doc, &command).unwrap();
        command["run"] = java_start["run"].clone();
        let java_frame = java.command(&command).await.unwrap();
        for field in ["signals", "ticks", "timeout"] {
            assert_eq!(
                rust_frame[field], java_frame[field],
                "{field} after {command}"
            );
        }
    }
    java.shutdown().await;
}
