use super::*;
use crate::{Workspace, picture};
use vibe_circuit_document::{Document, EMPTY_CIRCUIT};

fn example() -> Document {
    let xml = EMPTY_CIRCUIT.replace(
        "</circuit>",
        r#"<comp name="Cell" loc="(200,100)"/>
        <comp name="Cell" loc="(200,200)"/>
        <comp lib="0" name="Pin" loc="(60,100)"/>
        </circuit><circuit name="Cell">
        <comp name="Pin" lib="0" loc="(60,100)"><a name="label" val="A"/></comp>
        <comp name="Pin" lib="0" loc="(200,100)"><a name="label" val="Y"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
        <comp name="NOT Gate" lib="1" loc="(130,150)"><a name="size" val="30"/></comp>
        <comp name="Constant" lib="0" loc="(1600,100)"/>
        <wire from="(200,100)" to="(60,100)"/>
        <wire from="(100,150)" to="(100,100)"/>
        </circuit>"#,
    );
    Document::from_bytes("drawing.circ".into(), None, xml.into_bytes(), false).unwrap()
}

fn selection() -> Value {
    json!({"root":"main","instance":["c200_200"],"items":[
        {"kind":"wire","id":"w0"},
        {"kind":"port","id":"c130_150","port":0,"mark":true},
        {"kind":"component","id":"c60_100"},
    ]})
}

#[test]
fn a_target_must_belong_to_the_exact_placement() {
    let revision = example().snapshot();
    let mut input = selection();
    let request = Request::read(&input).unwrap();
    assert!(request.page(&revision, "main").is_err());
    assert!(request.page(&revision, "Cell").is_ok());
    for path in [
        json!([]),
        json!(["c60_100"]),
        json!(["c200_300"]),
        json!(["c200_200", "c60_100"]),
    ] {
        input["instance"] = path;
        assert!(
            Request::read(&input)
                .unwrap()
                .page(&revision, "Cell")
                .is_err()
        );
    }
    input["root"] = json!("Cell");
    input["instance"] = json!(["c200_200"]);
    assert!(
        Request::read(&input)
            .unwrap()
            .page(&revision, "Cell")
            .is_err()
    );
    input["instance"] = json!(vec!["x"; 65]);
    assert!(Request::read(&input).is_err());
}

#[test]
fn malformed_or_oversized_requests_cannot_turn_into_an_unmarked_image() {
    for items in [
        json!([]),
        json!(vec![json!({"kind":"wire","id":"w0"}); 129]),
        json!([{"kind":"port","id":"c0_0"}]),
        json!([{"kind":"port","id":"c0_0","port":-1}]),
        json!([{"kind":"component","id":"c0_0","port":0}]),
        json!([{"kind":"component","id":"c0_0","x":20}]),
        json!([["wire", "w0", null, true]]),
        json!([{"kind":"wire","id":"w0"},{"kind":"wire","id":"w0","mark":true}]),
    ] {
        let mut input = selection();
        input["items"] = items;
        assert!(Request::read(&input).is_err());
    }
}

#[test]
fn signed_coordinates_are_centered_and_oversized_crops_are_rejected() {
    let request = Request::read(&selection()).unwrap();
    let mut focus = Focus {
        root: request.root,
        instance: request.instance,
        circuit: "Cell".into(),
        items: vec![Located {
            target: request.items.into_iter().next().unwrap(),
            rect: Rect {
                x: -300,
                y: -70,
                width: 40,
                height: 0,
            },
        }],
        context: vec![],
    };
    let view = focus.viewport().unwrap();
    assert_eq!(view.x + view.width as i32 / 2, -280);
    assert_eq!(view.y + view.height as i32 / 2, -70);
    focus.items[0].rect.x = i32::MIN;
    assert!(focus.viewport().is_err());
    focus.items[0].rect.x = 0;
    focus.items[0].rect.width = 8001;
    assert!(focus.viewport().is_err());
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn the_png_marks_one_branch_and_a_free_terminal_without_erasing_measured_values() {
    let mut native = crate::native();
    let revision = example().snapshot();
    let focus = selection();
    let measured = resolve(&mut native, &revision, "Cell", &focus)
        .await
        .unwrap();
    assert_eq!(measured["circuit"], "Cell");
    assert_eq!(measured["root"], "main");
    assert_eq!(measured["instance"], json!(["c200_200"]));
    assert_eq!(
        measured["items"][0],
        json!({"kind":"wire","id":"w0",
        "x":60,"y":100,"width":140,"height":0})
    );
    assert_eq!(
        measured["items"][1],
        json!({"kind":"port","id":"c130_150","port":0,"mark":true,
        "x":130,"y":150,"width":0,"height":0})
    );
    assert!(measured["items"][2]["x"].as_i64().unwrap() < 60);
    for item in [
        json!({"kind":"wire","id":"w2"}),
        json!({"kind":"port","id":"c130_150","port":2}),
        json!({"kind":"component","id":"w0"}),
    ] {
        let mut bad = focus.clone();
        bad["items"][1] = item;
        assert!(resolve(&mut native, &revision, "Cell", &bad).await.is_err());
    }
    let row = |y| Trial {
        inputs: vec![("A".into(), 1)],
        outputs: vec![("Y".into(), y)],
    };
    let shot = picture::render(&mut native, &revision, "Cell", None)
        .await
        .unwrap();
    assert!(
        render_focused(&mut native, &revision, "Cell", Some(&row(0)), &focus)
            .await
            .is_err()
    );
    let state = row(1);
    let (info, png) = render_focused(&mut native, &revision, "Cell", Some(&state), &focus)
        .await
        .unwrap();
    assert_eq!(info["focus"], measured);
    assert_eq!(info["complete"], true);
    let area = measure(&mut native, &revision, "Cell", &focus)
        .await
        .unwrap()
        .viewport()
        .unwrap();
    assert!(area.width < 400);
    assert_eq!(area.scale, 2.);
    let (_, plain) = picture::draw(&mut native, &revision, "Cell", Some(&state), area, true)
        .await
        .unwrap();
    let decode = |png: &[u8]| image::load_from_memory(png).unwrap().into_rgb8();
    let (plain, marked) = (decode(&plain), decode(&png));
    let pixel = |x: i32, y: i32| {
        marked
            .get_pixel(((x - area.x) * 2) as u32, ((y - area.y) * 2) as u32)
            .0
    };
    let orange = |[r, g, b]: [u8; 3]| r > g && g > b;
    assert!(orange(pixel(80, 103)) && orange(pixel(170, 103)));
    assert!(orange(pixel(137, 150)) && orange(pixel(130, 143)));
    assert!(!orange(pixel(130, 150)));
    assert_eq!(pixel(103, 125), [255; 3]); // Other branch of the same net.
    assert!(pixel(170, 100)[1] > pixel(170, 100)[0]);
    for (before, after) in plain.pixels().zip(marked.pixels()) {
        if before.0 != [255; 3] {
            assert_eq!(before, after);
        }
    }
    assert_eq!(
        shot,
        picture::render(&mut native, &revision, "Cell", None)
            .await
            .unwrap()
    );
    native.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn workspace_distinguishes_the_draft_and_rejects_a_missing_port() {
    let mut session = Workspace::from_document(example()).unwrap();
    let revision = session.view().unwrap()["revision"].clone();
    let draft = session
        .request(&json!({"op":"fork","revision":revision}))
        .await
        .unwrap();
    let mut req = json!({"op":"picture","circuit":"Cell","revision":revision,"focus":selection()});
    let shot = session.request(&req).await.unwrap();
    assert_eq!(shot["focus"]["items"][1]["mark"], true);
    let original = req.clone();
    req["op"] = json!("draftPicture");
    req["draft"] = draft["id"].clone();
    assert_eq!(session.request(&req).await.unwrap(), shot);
    // Deleting the through wire reuses w0 for the old tap in the draft.
    let change = session
        .request(&json!({
            "op":"edit", "draft":draft["id"], "revision":revision, "circuit":"Cell",
            "edit":{"kind":"delete","ids":["w0"]}
        }))
        .await
        .unwrap();
    assert_eq!(
        session.request(&req).await.unwrap_err().code,
        "STALE_REVISION"
    );
    req["revision"] = change["revision"].clone();
    let after = session.request(&req).await.unwrap();
    assert_eq!(
        after["focus"]["items"][0],
        json!({"kind":"wire","id":"w0",
        "x":100,"y":100,"width":0,"height":50})
    );
    assert_ne!(after["png"], shot["png"]);
    assert_eq!(session.request(&original).await.unwrap(), shot);
    req["focus"]["items"][1]["port"] = json!(42);
    assert!(session.request(&req).await.is_err());
    req["focus"] = Value::Null;
    assert!(session.request(&req).await.is_err());
    session.shutdown().await;
}
