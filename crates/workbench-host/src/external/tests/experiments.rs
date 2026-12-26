use super::*;

fn experiment(scope: &Value, action: Value) -> Call {
    serde_json::from_value(json!({
        "tool":"Experiment","args":{"scope":scope,"action":action}
    }))
    .unwrap()
}

#[test]
fn an_experiment_cannot_forward_file_commands_or_select_a_path() {
    for action in [
        json!({"op":"save"}),
        json!({"op":"set","values":{},"run":"r","path":"file"}),
    ] {
        assert!(
            serde_json::from_value::<Call>(json!({
                "tool":"Experiment","args":{"scope":"s","action":action}
            }))
            .is_err()
        );
    }
}

#[tokio::test]
async fn selections_do_not_orphan_runs_and_snapshots_cannot_cross_connections() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("sample.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let ctx = host.external_context(ticket.id, true).await.unwrap();
    let page = host.external_call(ticket.id, inspect()).await.unwrap();
    let scope = &page["scope"];
    let mut selected = view(&host, 2).await;
    selected.selection.push("w0".into());
    host.external_view(ticket.id, selected).unwrap();
    assert_eq!(host.external_validate(ticket.id, &ctx).await, Err(STALE));
    assert!(
        host.checked_scope(ticket.id, &ctx, false, |_| Ok(()))
            .await
            .is_ok()
    );
    for drives in [
        json!({"out":"c200_100"}),
        json!({"a":"c100_100","b":"c100_100"}),
    ] {
        let start = experiment(
            scope,
            json!({"op":"start","circuit":"main","engine":"auto",
            "drives":drives,"observe":{}}),
        );
        assert!(host.external_call(ticket.id, start).await.is_err());
    }
    let next = connect(&host).await;
    let old = experiment(scope, json!({"op":"read","run":"old"}));
    assert_eq!(host.external_call(next.id, old).await, Err(STALE));
    let next_page = host.external_call(next.id, inspect()).await.unwrap();
    assert_ne!(scope, &next_page["scope"]);
    assert_eq!(page["document"], next_page["document"]);
    assert_eq!(page["dependencies"], next_page["dependencies"]);
    assert!(!page.to_string().contains("sample.circ"));
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn ports_and_independent_runs_never_drive_the_window() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("sample.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let page = host.external_call(ticket.id, inspect()).await.unwrap();
    let scope = &page["scope"];
    let call = |action| host.external_call(ticket.id, experiment(scope, action));
    let ports = |offset: Value| {
        host.external_call(ticket.id,serde_json::from_value(json!({
        "tool":"Ports","args":{"circuit":"main","snapshot":page["snapshot"],"limit":1,"offset":offset}
    })).unwrap())
    };
    let a = ports(json!(0)).await.unwrap();
    let b = ports(a["next"].clone()).await.unwrap();
    assert!(b["next"].is_null());
    assert_eq!(
        a["items"][0]["ends"][0]["netBits"],
        b["items"][0]["ends"][0]["netBits"]
    );
    assert!(!a.to_string().contains("sample.circ"));
    let start = json!({"op":"start","circuit":"main","engine":"compatibility",
        "drives":{"A":a["items"][0]["componentId"]},
        "observe":{"Y":{"component":b["items"][0]["componentId"],"port":0}}});
    // A component ID is not an alias. Initial values cannot attach new
    // inputs, including pins visible in the same sheet.
    let mut invalid = start.clone();
    invalid["initial"] = json!({"c100_100":1});
    assert!(call(invalid).await.is_err());
    let first = call(start.clone()).await.unwrap();
    let mut preset = start.clone();
    preset["initial"] = json!({"A":1});
    let second = call(preset).await.unwrap();
    assert_eq!(second["signals"]["Y"], "1");
    assert_eq!(second["clocked"], false);
    assert!(call(start.clone()).await.is_err());
    let one = &first["run"];
    let two = &second["run"];
    for initial in [json!({"c100_100":0}), json!({"A":2})] {
        assert!(
            call(json!({"op":"reset","run":two,"initial":initial}))
                .await
                .is_err()
        );
        assert_eq!(call(json!({"op":"read","run":two})).await.unwrap(), second);
    }
    let fresh = call(json!({"op":"reset","run":two,"initial":{"A":0}}))
        .await
        .unwrap();
    assert_eq!(fresh["signals"]["Y"], "0");
    assert_eq!(call(json!({"op":"reset","run":two})).await.unwrap(), second);
    let set = call(json!({"op":"set","run":one,"values":{"A":1}}))
        .await
        .unwrap();
    assert_eq!(set["signals"]["Y"], "1");
    assert_eq!(set["ticks"], 0);
    assert_eq!(
        call(json!({"op":"read","run":two})).await.unwrap()["signals"],
        second["signals"]
    );
    assert!(
        call(json!({"op":"tick","run":one,"count":65537}))
            .await
            .is_err()
    );
    let signals =
        serde_json::from_value(json!({"tool":"Signals","args":{"snapshot":page["snapshot"]}}))
            .unwrap();
    assert_eq!(
        host.external_call(ticket.id, signals).await.unwrap()["available"],
        false
    );
    call(json!({"op":"stop","run":two})).await.unwrap();
    assert!(call(json!({"op":"read","run":two})).await.is_err());
    let mut ws = host.workspace.lock().await;
    let active = ws.active.clone().unwrap();
    let doc = ws.get_mut(&active).unwrap();
    doc.edit(
        &doc.revision(),
        "main",
        Edit::Attributes {
            id: "c100_100".into(),
            values: BTreeMap::from([("label".into(), "X".into())]),
        },
    )
    .unwrap();
    drop(ws);
    host.external_view(ticket.id, view(&host, 2).await).unwrap();
    assert_eq!(call(json!({"op":"read","run":one})).await, Err(STALE));
    host.external_disconnect(ticket.id, CLOSED);
    assert_eq!(call(start).await, Err(CLOSED));
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    host.shutdown().await;
}

#[tokio::test]
async fn locations_are_scoped_to_the_design_and_never_steal_focus() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("sample.circ");
    let xml = PAIR.replace(
        "</project>",
        r#"<circuit name="top">
        <comp name="main" loc="(250,300)"/><comp name="main" loc="(350,300)"/>
        </circuit></project>"#,
    );
    fs::write(&path, xml).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let page = host.external_call(ticket.id, inspect()).await.unwrap();
    let call = |v| Call::PointTo(serde_json::from_value(v).unwrap());
    let mut query = json!({"scope":page["scope"],"root":"top","path":["c350_300"],"component":"c100_100","message":"A"});
    for (field, value) in [
        ("root", json!("external")),
        ("path", json!(["c250_300", "c100_100"])),
        ("component", json!("w0")),
        ("scope", json!("invalid")),
        ("message", json!("bad\nline")),
        ("cases", json!([{"inputs":{"A":0}}])),
        ("cases", json!([{"inputs":{"A":1},"expected":{"Y":2}}])),
        (
            "cases",
            json!({"ticks":1, "inputs":{"A":1},"watches":[{"pin":"A","expected":[{"tick":0,"value":1}]}]}),
        ),
    ] {
        let mut bad = query.clone();
        bad[field] = value;
        assert!(host.external_call(ticket.id, call(bad)).await.is_err());
    }
    assert_eq!(
        host.external_call(ticket.id, call(query.clone()))
            .await
            .unwrap(),
        json!({"offered":true})
    );
    let status = serde_json::to_value(ticket.updates.borrow().clone()).unwrap();
    assert_eq!(status["location"]["path"], json!(["c350_300"]));
    assert_eq!(status["location"]["circuit"], "main");
    let vectors = json!([{"inputs":{"A":0},"expected":{"Y":1}}]);
    let mut with_cases = query.clone();
    with_cases["cases"] = vectors.clone();
    host.external_call(ticket.id, call(with_cases))
        .await
        .unwrap();
    let offered = serde_json::to_value(ticket.updates.borrow().clone()).unwrap();
    assert_eq!(offered["location"]["cases"], vectors);
    let mut with_plan = query.clone();
    with_plan["cases"] = json!({"ticks":1,"inputs":{"A":0},"watches":[{"pin":"Y","expected":[{"tick":1,"value":1}]}]});
    host.external_call(ticket.id, call(with_plan))
        .await
        .unwrap();
    let offered = serde_json::to_value(ticket.updates.borrow().clone()).unwrap();
    assert_eq!(offered["location"]["cases"]["watches"][0]["pin"], "Y");
    let reread = host.external_call(ticket.id, inspect()).await.unwrap();
    assert_eq!(page["view"], reread["view"]);
    let mut next = view(&host, 2).await;
    next.instance = vec!["c250_300".into()];
    host.external_view(ticket.id, next).unwrap();
    let now = host.external_call(ticket.id, inspect()).await.unwrap();
    assert_ne!(page["snapshot"], now["snapshot"]);
    assert_eq!(page["scope"], now["scope"]);
    assert_eq!(page["portSnapshot"], now["portSnapshot"]);
    query["component"] = json!("c200_100");
    host.external_call(ticket.id, call(query.clone()))
        .await
        .unwrap();
    host.external.invalidate_previews();
    assert_eq!(host.external_call(ticket.id, call(query)).await, Err(STALE));
    assert!(matches!(
        *ticket.updates.borrow(),
        Status::Connected { location: None, .. }
    ));
    host.shutdown().await;
}

#[test]
fn fragment_parameters_only_address_objects_on_the_granted_sheet() {
    let input = json!({"component":"c200_100","port":0});
    for pin in [
        json!({"location":{"x":0,"y":0},"width":1}),
        json!({"component":"c200_100","port":0,"path":["jar"]}),
        json!({"component":"c200_100","port":0,"file":"forbidden"}),
        json!({"component":"c200_100","port":0,"value":1}),
    ] {
        let action = json!({"op":"fragment","circuit":"main","keep":["c200_100"],"pins":[pin]});
        assert!(
            serde_json::from_value::<Call>(json!({"tool":"Experiment",
            "args":{"scope":"s","action":action}}))
            .is_err()
        );
    }
    for field in ["path", "document", "script", "edit", "attributes"] {
        let mut action =
            json!({"op":"fragment","circuit":"main","keep":["c200_100"],"pins":[input]});
        action[field] = json!("untrusted");
        assert!(
            serde_json::from_value::<Call>(json!({"tool":"Experiment",
            "args":{"scope":"s","action":action}}))
            .is_err()
        );
    }
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn fragment_preview_is_scoped_read_only_and_charged_to_the_same_run_limit() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("private-name.circ");
    let xml = PAIR.replace(
        "</circuit>",
        r#"<comp lib="0" name="Tunnel" loc="(130,250)"><a name="label" val="T"/></comp>
        <comp lib="1" name="NOT Gate" loc="(320,200)"><a name="size" val="20"/></comp></circuit>"#,
    );
    fs::write(&path, &xml).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let sheet = host.external_call(ticket.id, inspect()).await.unwrap();
    let scope = &sheet["scope"];
    let call = |action| host.external_call(ticket.id, experiment(scope, action));
    let ports=host.external_call(ticket.id,serde_json::from_value(json!({
        "tool":"Ports","args":{"circuit":"main","snapshot":sheet["portSnapshot"],"wiring":true}
    })).unwrap()).await.unwrap();
    assert!(
        ports
            .to_string()
            .contains("com.cburch.logisim.std.wiring.Tunnel")
    );
    assert!(ports.to_string().contains("bundleId"));
    assert!(
        !ports
            .to_string()
            .contains("com.cburch.logisim.std.wiring.Pin")
    );
    assert!(!ports.to_string().contains("private-name"));
    let fragment = json!({"op":"fragment","circuit":"main","keep":["c320_200"],
        "pins":[{"component":"c320_200","port":1}]});
    assert!(
        call(
            json!({"op":"fragment","circuit":"main","keep":["c100_100","w0","c200_100"],
        "pins":[{"component":"c200_100","port":0}]})
        )
        .await
        .is_err()
    );
    for (field, bad) in [
        ("circuit", json!("not-a-local-definition")),
        ("keep", json!(["c100_100"])),
        ("keep", json!(["c320_200", "c320_200"])),
        ("keep", json!(["c100_100", "w0", "c200_100"])),
        (
            "pins",
            json!([{"component":"c320_200","port":1},{"component":"c320_200","port":1}]),
        ),
        ("pins", json!([{"component":"c320_200","port":9}])),
        ("pins", json!([{"component":"c320_200","port":0}])),
    ] {
        let mut query = fragment.clone();
        query[field] = bad;
        assert!(call(query).await.is_err());
    }
    let preview = call(fragment.clone()).await.unwrap();
    assert_ne!(sheet["revision"], preview["revision"]);
    for secret in [
        "private-name",
        "contents",
        "attributes",
        "factoryClass\":\"com.cburch.logisim.std.wiring.Pin",
        "libraries",
        "sourcePath",
    ] {
        assert!(!preview.to_string().contains(secret));
    }
    let pin = preview["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["factoryName"] == "Pin" && p["componentId"] != "c200_100")
        .unwrap();
    let start = json!({"op":"start","circuit":"main","engine":"compatibility",
        "fragment":preview["snapshot"],"drives":{"d":pin["componentId"]},
        "observe":{"y":{"component":"c320_200","port":0}}});
    let mut wrong = start.clone();
    wrong["fragment"] = sheet["snapshot"].clone();
    assert!(call(wrong).await.is_err());
    let detached = call(start.clone()).await.unwrap();
    let run = &detached["run"];
    assert_eq!(detached["revision"], preview["revision"]);
    let live = call(
        json!({"op":"start","circuit":"main","engine":"compatibility",
        "drives":{"a":"c100_100"},"observe":{"y":{"component":"c200_100","port":0}}}),
    )
    .await
    .unwrap();
    assert!(call(start.clone()).await.is_err());
    assert_eq!(
        call(json!({"op":"set","run":live["run"],"values":{"a":0}}))
            .await
            .unwrap()["signals"]["y"],
        "0"
    );
    assert_eq!(
        call(json!({"op":"set","run":run,"values":{"d":0}}))
            .await
            .unwrap()["signals"]["y"],
        "1"
    );
    let replaced = call(fragment).await.unwrap();
    assert_ne!(replaced["snapshot"], preview["snapshot"]);
    assert!(
        call(json!({"op":"page","fragment":preview["snapshot"],"offset":0}))
            .await
            .is_err()
    );
    assert_eq!(
        call(json!({"op":"read","run":live["run"]})).await.unwrap()["signals"]["y"],
        "0"
    );
    assert!(
        call(json!({"op":"tick","run":run,"count":65537}))
            .await
            .is_err()
    );
    call(json!({"op":"stop","run":live["run"]})).await.unwrap();
    assert!(call(start).await.is_err());
    assert_eq!(
        call(json!({"op":"read","run":run})).await.unwrap()["signals"]["y"],
        "1"
    );
    let unchanged = host.external_call(ticket.id, inspect()).await.unwrap();
    assert_eq!(unchanged["revision"], sheet["revision"]);
    assert_eq!(unchanged["dirty"], sheet["dirty"]);
    host.external.invalidate_previews();
    assert_eq!(call(json!({"op":"read","run":run})).await, Err(STALE));
    assert_eq!(
        call(json!({"op":"page","fragment":replaced["snapshot"],"offset":0})).await,
        Err(STALE)
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), xml);
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn private_device_reads_and_buttons_are_scoped_to_local_instances() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("panel.circ");
    let body = r##"<project source="2.15.0.2" version="1.0">
        <lib name="0" desc="#Wiring"/><lib name="5" desc="#I/O"/><lib name="4" desc="#Memory"/>
        <main name="main"/><circuit name="main">
        <comp name="cell" loc="(200,100)"/><comp name="cell" loc="(200,160)"/>
        </circuit><circuit name="cell"><comp lib="5" name="Button" loc="(100,100)"/>
        <comp lib="4" name="RAM" loc="(400,100)">
        <a name="addrWidth" val="4"/><a name="dataWidth" val="8"/>
        <a name="bus" val="separate"/><a name="Select" val="high"/></comp>
        </circuit></project>"##;
    fs::write(&path, body).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let page = host.external_call(ticket.id, inspect()).await.unwrap();
    let call = |action| host.external_call(ticket.id, experiment(&page["scope"], action));
    let start = call(
        json!({"op":"start","circuit":"main","engine":"compatibility",
        "drives":{"a":["c200_100","c100_100"],"b":["c200_160","c100_100"]},
        "observe":{"a":{"path":["c200_100"],"component":"c100_100","port":0},
                   "b":{"path":["c200_160"],"component":"c100_100","port":0}}}),
    )
    .await
    .unwrap();
    let id = &start["run"];
    let pressed = call(json!({"op":"set","run":id,"values":{"a":1,"b":0}}))
        .await
        .unwrap();
    assert_eq!(pressed["signals"], json!({"a":"1","b":"0"}));
    let mut read = json!({"op":"device","run":id,"target":{"path":["c200_100"],"component":"c400_100","kind":"memory","offset":0,"count":2}});
    let out = call(read.clone()).await.unwrap();
    assert_eq!(out["values"], json!([0, 0]));
    assert_eq!(out["ticks"], 0);
    read["target"]["path"] = json!([]);
    assert!(call(read).await.is_err());
    call(json!({"op":"stop","run":id})).await.unwrap();
    host.shutdown().await;
    assert_eq!(fs::read_to_string(path).unwrap(), body);
}
