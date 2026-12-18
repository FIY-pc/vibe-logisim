use serde_json::{Value, json};
use std::collections::BTreeMap;
use vibe_circuit_document::{
    Document, EMPTY_CIRCUIT, Edit, Point,
    display::{Display, KEY as DISPLAY},
    mouse::{KEY, Role, role},
};

fn pin(role: &str, width: u8, y: i32) -> Edit {
    Edit::Place {
        name: "Pin".into(),
        library: Some("0".into()),
        location: Point { x: 300, y },
        attributes: BTreeMap::from([
            ("width".into(), width.to_string()),
            ("tristate".into(), "false".into()),
            (KEY.into(), json!({"version":1, "role":role}).to_string()),
        ]),
    }
}

fn change(id: &str, key: &str, data: &Value, width: Option<u8>) -> Edit {
    let mut values = BTreeMap::from([(key.into(), data.to_string())]);
    if let Some(width) = width {
        values.insert("width".into(), width.to_string());
    }
    Edit::Attributes {
        id: id.into(),
        values,
    }
}

fn board() -> Document {
    let mut doc =
        Document::from_bytes("board.circ".into(), None, EMPTY_CIRCUIT.into(), true).unwrap();
    let edits = vec![
        pin("x", 8, 100),
        pin("y", 8, 130),
        pin("buttons", 5, 160),
        pin("valid", 1, 190),
        Edit::Place {
            name: "VibeDisplay_0".into(),
            library: None,
            location: Point { x: 600, y: 100 },
            attributes: BTreeMap::from([(DISPLAY.into(), screen().to_string())]),
        },
    ];
    doc.edit(&doc.revision(), "main", Edit::Batch { edits })
        .unwrap();
    doc
}

fn screen() -> Value {
    json!({"version":1,"size":[768,576],"inputs":[],"layers":[],"update":"live"})
}

fn mapping() -> Value {
    json!({
        "version":1,"role":"x","label":"Pad","target":"old-1",
        "minX":127,"maxX":-128,"minY":59,"maxY":0,
        "pad":{"x":-260,"y":-20,"width":144,"height":96},
        "attachment":{"screenId":"new-2","x":24,"y":48,"width":336,"height":216}
    })
}

#[test]
fn legacy_pins_and_new_endpoint_limits() {
    let mut attrs = BTreeMap::from([("tristate".into(), "false".into())]);
    let x = |a, b| json!({"version":1,"role":"x","minX":a,"maxX":b}).to_string();
    assert_eq!(role(&x(-1i64, 0i64), &attrs).unwrap(), Role::X);
    assert!(role(&x(-1, 1), &attrs).is_err());
    assert_eq!(role(&x(0, 0), &attrs).unwrap(), Role::X);
    for width in ["0", "33", "08", "+1", "1.0"] {
        attrs.insert("width".into(), width.into());
        assert!(role(&x(0, 1), &attrs).is_err());
    }
    attrs.insert("width".into(), "32".into());
    assert!(role(&x(0, 4294967295), &attrs).is_ok());
    assert!(role(&x(4294967296, 0), &attrs).is_err());
    assert!(role(&x(-2147483648, 2147483647), &attrs).is_ok());
    assert!(role(&x(2147483648, -1), &attrs).is_err());
    assert!(role(&x(-2147483649, 0), &attrs).is_err());
    attrs.insert("width".into(), "8".into());
    let old = r#"{"version":1,"role":"x","label":"Pad","maxX":120,"maxY":60,"target":"old-1"}"#;
    assert_eq!(role(old, &attrs).unwrap(), Role::X);
    for raw in [
        r#"{"version":1,"role":"buttons"}"#,
        r#"{"version":1,"role":"y","label":"Pad"}"#,
        r#"{"version":1,"role":"y","minY":0}"#,
        r#"{"version":1,"role":"x","maxX":256}"#,
        r#"{"version":1,"role":"x","minX":-1}"#,
        r#"{"version":1,"role":"x","target":"../screen"}"#,
        r#"{"version":1,"role":"x","width":8}"#,
        r#"{"version":1,"role":"x","pad":null}"#,
        r#"{"version":1,"role":"x","pad":[0,0,24,36]}"#,
        r#"{"version":1,"role":"x","attachment":["screen-1",0,0,24,36]}"#,
        r#"{"version":1,"role":"x","attachment":{}}"#,
    ] {
        assert!(role(raw, &attrs).is_err(), "{raw}");
    }
    for (key, value) in [
        ("/pad/width", json!(0)),
        ("/pad/y", json!(0.5)),
        ("/pad/height", json!(-1)),
        ("/attachment/height", json!(0)),
        ("/attachment/x", json!(-1)),
        ("/attachment/y", json!(65535)),
        ("/attachment/screenId", json!("a/b")),
    ] {
        let mut data = mapping();
        *data.pointer_mut(key).unwrap() = value;
        assert!(role(&data.to_string(), &attrs).is_err(), "{key}");
    }
    for id in [
        json!("a/b"),
        json!(""),
        json!("a".repeat(65)),
        json!(null),
        json!(42),
    ] {
        let mut data = screen();
        data["screenId"] = id;
        assert!(Display::parse(&data.to_string()).is_err());
    }
    attrs.insert("output".into(), "true".into());
    assert!(role(old, &attrs).is_err());
}

#[test]
fn widths_and_mapping_change_atomically_in_either_order() {
    let mut doc = board();
    let initial = doc.snapshot();
    let y = |width| {
        change(
            "c300_130",
            KEY,
            &json!({"version":1,"role":"y"}),
            Some(width),
        )
    };
    let mut data = mapping();
    data["minY"] = json!(1023);
    let x = change("c300_100", KEY, &data, Some(8));
    let revision = doc.revision();
    for bad in [
        x.clone(),
        y(1),
        Edit::Batch {
            edits: vec![x.clone(), y(9)],
        },
    ] {
        assert!(doc.edit(&revision, "main", bad).is_err());
        assert_eq!(doc.revision(), revision);
    }
    doc.edit(
        &revision,
        "main",
        Edit::Batch {
            edits: vec![x, y(10)],
        },
    )
    .unwrap();
    assert!(!initial.display_only_change(&doc.snapshot()));
    let before = doc.bytes().to_vec();
    data["minY"] = json!(1);
    data["minX"] = json!(0);
    data["maxX"] = json!(1);
    doc.edit(
        &doc.revision(),
        "main",
        Edit::Batch {
            edits: vec![y(1), change("c300_100", KEY, &data, Some(1))],
        },
    )
    .unwrap();
    let parts = doc.circuit_view("main").unwrap().unwrap().components;
    assert_eq!(parts[0].attributes["width"], "1");
    assert_eq!(parts[1].attributes["width"], "1");
    doc.undo(&doc.revision()).unwrap();
    assert_eq!(doc.bytes(), before);
    doc.undo(&doc.revision()).unwrap();
    assert_eq!(doc.revision(), revision);
}

#[test]
fn linking_a_screen_preserves_the_machine_across_undo_redo_and_round_trips() {
    let mut doc = board();
    let initial = doc.snapshot();
    let mut drawing = screen();
    drawing["screenId"] = json!("new-2");
    let edits = vec![
        change("c300_100", KEY, &mapping(), None),
        change("c600_100", DISPLAY, &drawing, None),
    ];
    let outcome = doc
        .edit(&doc.revision(), "main", Edit::Batch { edits })
        .unwrap();
    assert_eq!(outcome.title, "调整鼠标操作区");
    let attached = doc.snapshot();
    assert!(initial.display_only_change(&attached));
    doc.undo(&doc.revision()).unwrap();
    assert!(attached.display_only_change(&doc.snapshot()));
    doc.redo(&doc.revision()).unwrap();
    assert!(initial.display_only_change(&doc.snapshot()));
    let mut moved = mapping();
    moved["pad"]["x"] = json!(-290);
    moved["minX"] = json!(10);
    let outcome = doc
        .edit(
            &doc.revision(),
            "main",
            change("c300_100", KEY, &moved, None),
        )
        .unwrap();
    assert_eq!(outcome.title, "修改鼠标");
    assert!(attached.display_only_change(&doc.snapshot()));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("linked.circ");
    doc.save(&doc.revision(), Some(&path)).unwrap();
    let doc = Document::open(&path).unwrap();
    let parts = &doc.view().unwrap().circuits[0].components;
    assert_eq!(parts[0].attributes[KEY], moved.to_string());
    assert_eq!(parts[4].attributes[DISPLAY], drawing.to_string());
    assert!(!attached.display_only_change(&doc.snapshot()));
}
