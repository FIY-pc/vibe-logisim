use std::collections::BTreeMap;
use vibe_circuit_document::{
    Document, Edit, Point,
    display::{Display, KEY, LEGACY_KEY},
};

fn document(other: &str) -> Document {
    let xml = format!(
        r#"<project version="1.0"><main name="main"/><circuit name="main"/>{other}</project>"#
    );
    Document::from_bytes("unit.circ".into(), None, xml.into_bytes(), true).unwrap()
}

fn definition(width: u8) -> String {
    let inputs = if width == 0 {
        vec![]
    } else {
        vec![serde_json::json!({"name":"D", "width":width})]
    };
    serde_json::json!({"version":1,"size":[180,100],"inputs":inputs,"update":"live","layers":[]})
        .to_string()
}

fn place(width: u8, x: i32) -> Edit {
    Edit::Place {
        name: format!("VibeDisplay_{width}"),
        library: None,
        location: Point { x, y: 100 },
        attributes: BTreeMap::from([(KEY.into(), definition(width))]),
    }
}

#[test]
fn signed_display_anchors_keep_existing_parts_and_independent_limits() {
    let mut d = document("");
    d.edit(&d.revision(), "main", place(1, 300)).unwrap();
    let original = d.bytes().to_vec();
    let at = |x, y| {
        let mut edit = place(1, x);
        let Edit::Place { location, .. } = &mut edit else {
            unreachable!()
        };
        location.y = y;
        edit
    };
    let added = d
        .edit(
            &d.revision(),
            "main",
            Edit::Batch {
                edits: vec![at(-400, -100), at(0, 0)],
            },
        )
        .unwrap();
    assert_eq!(added.components, ["cm400_m100", "c0_0"]);
    let reopened =
        Document::from_bytes("unit.circ".into(), None, d.bytes().to_vec(), true).unwrap();
    let view = reopened.view().unwrap();
    assert_eq!(view.circuits.len(), 2);
    let parts = &view.circuits[0].components;
    assert_eq!(parts[0].id, "c300_100");
    assert_eq!(parts[1].location, Point { x: -400, y: -100 });
    assert_eq!(Display::of(&parts[1]).unwrap().widths, [1]);
    let revision = d.revision();
    for invalid in [
        at(-400, -100),
        at(-10, -1),
        at(-1, -10),
        at(0, -2_147_483_640),
        at(0, 2_147_483_640),
        at(2_147_483_640, 0),
    ] {
        assert!(d.edit(&revision, "main", invalid).is_err());
        assert_eq!(d.revision(), revision);
    }
    d.undo(&revision).unwrap();
    assert_eq!(d.bytes(), original);
}

#[test]
fn a_batch_shares_the_pinout_without_coupling_edits_or_undo() {
    let mut d = document("");
    let original = d.bytes().to_vec();
    let placed = d
        .edit(
            &d.revision(),
            "main",
            Edit::Batch {
                edits: vec![place(1, 300), place(1, 600)],
            },
        )
        .unwrap();
    assert_eq!(placed.components, ["c300_100", "c600_100"]);
    let shared = d.revision();
    let view = d.view().unwrap();
    assert_eq!(view.libraries.len(), 1);
    assert_eq!(view.libraries[0].descriptor, "#Wiring");
    assert_eq!(view.circuits.len(), 2);
    assert_eq!(view.circuits[1].display_carrier, Some(true));
    let change = |width| Edit::Attributes {
        id: "c300_100".into(),
        values: BTreeMap::from([(KEY.into(), definition(width))]),
    };
    d.edit(&shared, "main", change(32)).unwrap();
    let view = d.view().unwrap();
    assert_eq!(view.circuits.len(), 3);
    let parts = &view.circuits[0].components;
    assert_eq!(Display::of(&parts[0]).unwrap().widths, [32]);
    assert_eq!(Display::of(&parts[1]).unwrap().widths, [1]);
    let before = d.revision();
    for e in [
        change(33),
        place(32, 300),
        Edit::DeleteCircuit,
        Edit::Batch {
            edits: vec![place(4, 900), change(33)],
        },
    ] {
        assert!(d.edit(&before, "main", e).is_err());
        assert_eq!(d.revision(), before);
    }
    d.undo(&before).unwrap();
    assert_eq!(d.revision(), shared);
    d.undo(&shared).unwrap();
    assert_eq!(d.bytes(), original);
}

#[test]
fn deleting_a_page_cannot_promote_an_unused_receiver_to_main() {
    let mut d = document("");
    d.edit(&d.revision(), "main", place(0, 300)).unwrap();
    d.edit(
        &d.revision(),
        "main",
        Edit::AddCircuit {
            name: "another".into(),
        },
    )
    .unwrap();
    d.edit(&d.revision(), "main", Edit::DeleteCircuit).unwrap();
    let view = d.view().unwrap();
    assert_eq!(view.main, "another");
    assert_eq!(view.circuits.len(), 1);
    d.undo(&d.revision()).unwrap();
    let view = d.view().unwrap();
    assert_eq!(view.main, "main");
    assert_eq!(view.circuits[1].display_carrier, Some(true));
}

#[test]
fn a_similar_name_or_modified_circuit_is_never_hidden_or_replaced() {
    let mut d = document(r#"<circuit name="VibeDisplay_0"/>"#);
    let revision = d.revision();
    assert!(d.edit(&revision, "main", place(0, 100)).is_err());
    assert_eq!(d.revision(), revision);
    assert_eq!(d.view().unwrap().circuits[1].display_carrier, None);
    d.edit(&revision, "main", place(1, 300)).unwrap();
    let name = "VibeDisplay_1";
    d.edit(
        &d.revision(),
        name,
        Edit::Wire {
            points: vec![Point { x: 140, y: 80 }, Point { x: 200, y: 80 }],
        },
    )
    .unwrap();
    assert_eq!(d.circuit_view(name).unwrap().unwrap().display_carrier, None);
    let before = d.revision();
    assert!(
        d.edit(
            &before,
            "main",
            Edit::Attributes {
                id: "c300_100".into(),
                values: BTreeMap::from([(KEY.into(), definition(2))])
            }
        )
        .is_err()
    );
    assert_eq!(d.revision(), before);
    d.edit(
        &d.revision(),
        "main",
        Edit::Delete {
            ids: vec!["c300_100".into()],
        },
    )
    .unwrap();
    assert_eq!(d.circuit_view(name).unwrap().unwrap().wires.len(), 1);
}

#[test]
fn an_implicit_main_skips_an_earlier_shared_pinout_after_delete() {
    let xml = br#"<project version="1.0"><circuit name="first"/></project>"#;
    let mut d = Document::from_bytes("order.circ".into(), None, xml.to_vec(), true).unwrap();
    d.edit(&d.revision(), "first", place(4, 100)).unwrap();
    d.edit(
        &d.revision(),
        "first",
        Edit::AddCircuit {
            name: "other".into(),
        },
    )
    .unwrap();
    d.edit(&d.revision(), "other", place(4, 200)).unwrap();
    d.edit(&d.revision(), "first", Edit::DeleteCircuit).unwrap();
    let view = d.view().unwrap();
    assert_eq!(view.main, "other");
    assert_eq!(view.circuits[0].display_carrier, Some(true));
}

#[test]
fn display_layer_edits_have_one_document_history_entry_with_an_object_title() {
    let mut d = document("");
    d.edit(&d.revision(), "main", place(1, 300)).unwrap();
    let before = d.bytes().to_vec();
    let change = |x| {
        let mut drawing: serde_json::Value = serde_json::from_str(&definition(1)).unwrap();
        drawing["layers"] = serde_json::json!([{"kind":"rect","id":"square","x":x,"y":50}]);
        Edit::Attributes {
            id: "c300_100".into(),
            values: BTreeMap::from([(KEY.into(), drawing.to_string())]),
        }
    };
    let add = d.edit(&d.revision(), "main", change(90)).unwrap();
    assert_eq!(add.title, "自定义面板 · 添加矩形");
    let first = d.bytes().to_vec();
    let moved = d.edit(&d.revision(), "main", change(12)).unwrap();
    assert_eq!(moved.title, "自定义面板 · 矩形 X 90 → 12");
    assert_eq!(d.undo(&d.revision()).unwrap().title, moved.title);
    assert_eq!(d.bytes(), first);
    d.undo(&d.revision()).unwrap();
    assert_eq!(d.bytes(), before);
    d.redo(&d.revision()).unwrap();
    assert_eq!(d.bytes(), first);
}

fn legacy() -> String {
    let mut d = document("");
    let mut add = place(4, 300);
    let Edit::Place { attributes, .. } = &mut add else {
        unreachable!()
    };
    *attributes = BTreeMap::from([(LEGACY_KEY.into(), definition(4))]);
    d.edit(&d.revision(), "main", add).unwrap();
    let current = std::str::from_utf8(d.bytes()).unwrap();
    assert!(current.contains(r#"<a name="displayDefinition" val="#));
    assert!(!current.contains("vibeDisplay"));
    current.replace("displayDefinition", "vibeDisplay")
}

#[test]
fn editing_a_legacy_drawing_replaces_just_its_attribute_and_undo_restores_the_bytes() {
    let xml = legacy();
    let mut d =
        Document::from_bytes("old.circ".into(), None, xml.clone().into_bytes(), true).unwrap();
    let part = &d.view().unwrap().circuits[0].components[0];
    assert_eq!(Display::of(part).unwrap().widths, [4]);
    assert_eq!(
        d.display_definitions().next().unwrap().unwrap(),
        definition(4)
    );
    assert!(!d.dirty());
    let set = |key: &str, value| Edit::Attributes {
        id: "c300_100".into(),
        values: BTreeMap::from([(key.into(), value)]),
    };
    d.edit(&d.revision(), "main", set(KEY, definition(4)))
        .unwrap();
    assert_eq!(d.bytes(), xml.as_bytes());
    d.edit(&d.revision(), "main", set("label", "screen".into()))
        .unwrap();
    let before = d.bytes().to_vec();
    assert!(
        std::str::from_utf8(&before)
            .unwrap()
            .contains("vibeDisplay")
    );
    let raw = format!("\n{}\n", definition(8));
    let changed = d
        .edit(&d.revision(), "main", set(KEY, raw.clone()))
        .unwrap();
    assert_eq!(changed.title, "自定义面板 · 修改输入");
    let view = d.view().unwrap();
    let part = &view.circuits[0].components[0];
    assert_eq!(view.circuits.len(), 2);
    assert_eq!(part.attributes["label"], "screen");
    assert_eq!(part.attributes[KEY], raw);
    assert!(!part.attributes.contains_key(LEGACY_KEY));
    assert_eq!(Display::of(part).unwrap().widths, [8]);
    let after = d.bytes().to_vec();
    d.undo(&d.revision()).unwrap();
    assert_eq!(d.bytes(), before);
    d.redo(&d.revision()).unwrap();
    assert_eq!(d.bytes(), after);
    d.edit(&d.revision(), "main", set(LEGACY_KEY, definition(1)))
        .unwrap();
    let text = std::str::from_utf8(d.bytes()).unwrap();
    assert!(!text.contains("vibeDisplay"));
    assert_eq!(text.matches("displayDefinition").count(), 1);
}

#[test]
fn duplicate_definitions_are_rejected_only_on_local_display_occurrences() {
    let xml = legacy().replace(
        r#"<a name="vibeDisplay""#,
        r#"<a name="displayDefinition" val="other"/><a name="vibeDisplay""#,
    );
    let open = |xml: String| Document::from_bytes("dual.circ".into(), None, xml.into_bytes(), true);
    let err = open(xml.clone()).err().unwrap();
    assert!(err.to_string().contains("画面定义重复"));
    for other in [
        xml.replace(r#"name="VibeDisplay_4""#, r#"name="custom""#),
        xml.replace(
            r#"<comp loc="(300,100)""#,
            r#"<comp lib="0" loc="(300,100)""#,
        ),
    ] {
        let mut d = open(other.clone()).unwrap();
        assert_eq!(d.bytes(), other.as_bytes());
        assert!(d.display_definitions().next().is_none());
        assert!(Display::of(&d.view().unwrap().circuits[0].components[0]).is_none());
        assert!(!d.snapshot().is_display("main", "c300_100").unwrap());
        let change = d
            .edit(
                &d.revision(),
                "main",
                Edit::Attributes {
                    id: "c300_100".into(),
                    values: BTreeMap::from([(KEY.into(), "custom value".into())]),
                },
            )
            .unwrap();
        assert!(!change.title.contains("自定义面板"));
        let attrs = &d.view().unwrap().circuits[0].components[0].attributes;
        assert_eq!(attrs[KEY], "custom value");
        assert_eq!(attrs[LEGACY_KEY], definition(4));
    }
    let mut d = open(legacy()).unwrap();
    let before = d.revision();
    let values = BTreeMap::from([
        (KEY.into(), definition(8)),
        (LEGACY_KEY.into(), definition(4)),
    ]);
    let err = d
        .edit(
            &before,
            "main",
            Edit::Attributes {
                id: "c300_100".into(),
                values,
            },
        )
        .unwrap_err();
    assert!(err.to_string().contains("画面定义重复"));
    assert_eq!(d.revision(), before);
}

fn change_drawing(id: &str, value: String) -> Edit {
    Edit::Attributes {
        id: id.into(),
        values: BTreeMap::from([(KEY.into(), value)]),
    }
}

#[test]
fn screen_placement_is_visual_and_saved_per_instance() {
    let mut doc = document("");
    doc.edit(&doc.revision(), "main", place(4, 300)).unwrap();
    doc.edit(&doc.revision(), "main", place(4, 600)).unwrap();
    let before = doc.snapshot();
    let original = doc.bytes().to_vec();
    let mut drawing: serde_json::Value = serde_json::from_str(&definition(4)).unwrap();
    drawing["screen"] = serde_json::json!({"x":-120.5,"y":100,"extent":360});
    let edit = change_drawing("c300_100", drawing.to_string());
    let change = doc.edit(&doc.revision(), "main", edit).unwrap();
    let adjusted = doc.snapshot();
    assert!(before.display_only_change(&adjusted));
    assert_eq!(change.title, "自定义面板 · 调整屏幕");
    doc.undo(&doc.revision()).unwrap();
    assert!(adjusted.display_only_change(&doc.snapshot()));
    assert_eq!(doc.bytes(), original);
    doc.redo(&doc.revision()).unwrap();
    assert!(before.display_only_change(&doc.snapshot()));

    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("screens.circ");
    doc.save(&doc.revision(), Some(&file)).unwrap();
    let view = Document::open(&file).unwrap().view().unwrap();
    let parts = &view.circuits[0].components;
    assert_eq!(parts[0].location, Point { x: 300, y: 100 });
    assert_eq!(parts[0].attributes[KEY], drawing.to_string());
    assert_eq!(parts[1].attributes[KEY], definition(4));
    assert_eq!(parts[0].name, parts[1].name);
    assert_eq!(view.circuits.len(), 2);
    assert_eq!(view.circuits[1].display_carrier, Some(true));
}

#[test]
fn drawing_only_changes_survive_batch_undo_redo_and_legacy_xml() {
    let mut doc =
        Document::from_bytes("old.circ".into(), None, legacy().into_bytes(), true).unwrap();
    doc.edit(&doc.revision(), "main", place(4, 600)).unwrap();
    let before = doc.snapshot();
    assert!(!before.display_only_change(&before));
    let mut drawing: serde_json::Value = serde_json::from_str(&definition(4)).unwrap();
    drawing["size"] = serde_json::json!([800, 600]);
    drawing["assets"] = serde_json::json!({"icon":"assets/icon.png"});
    drawing["layers"] = serde_json::json!([{"kind":"image","id":"first","source":"icon","x":"D * 2","y":30,"visible":"D < 4 && D > 0"}]);
    let pretty = serde_json::to_string_pretty(&drawing).unwrap();
    let edits = vec![
        change_drawing("c300_100", pretty),
        change_drawing("c600_100", drawing.to_string()),
    ];
    doc.edit(&doc.revision(), "main", Edit::Batch { edits })
        .unwrap();
    let after = doc.snapshot();
    assert!(before.display_only_change(&after));
    doc.undo(&doc.revision()).unwrap();
    assert!(after.display_only_change(&doc.snapshot()));
    doc.redo(&doc.revision()).unwrap();
    assert!(before.display_only_change(&doc.snapshot()));
    drawing["layers"][0]["x"] = serde_json::json!("D + 6");
    doc.edit(
        &doc.revision(),
        "main",
        change_drawing("c600_100", drawing.to_string()),
    )
    .unwrap();
    assert!(after.display_only_change(&doc.snapshot()));
    let mut other =
        Document::from_bytes("old.circ".into(), None, doc.bytes().to_vec(), true).unwrap();
    other.id = doc.id.clone();
    assert!(!after.display_only_change(&other.snapshot()));
    let temp = tempfile::tempdir().unwrap();
    doc.save(&doc.revision(), Some(&temp.path().join("old.circ")))
        .unwrap();
    assert!(!after.display_only_change(&doc.snapshot()));
}

#[test]
fn same_pinout_does_not_imply_the_same_receivers_or_sampling() {
    use serde_json::json;
    let mut base = document("");
    let original = json!({"version":1,"size":[80,60],"layers":[],
        "inputs":[{"name":"D","width":4},{"name":"T","width":4}],"update":{"onChange":"T"}});
    base.edit(
        &base.revision(),
        "main",
        Edit::Place {
            name: "VibeDisplay_4_4".into(),
            library: None,
            location: Point { x: 300, y: 100 },
            attributes: BTreeMap::from([(KEY.into(), original.to_string())]),
        },
    )
    .unwrap();
    let before = base.snapshot();
    let changed = |drawing: serde_json::Value| {
        let mut doc = base.clone();
        doc.edit(
            &doc.revision(),
            "main",
            change_drawing("c300_100", drawing.to_string()),
        )
        .unwrap();
        before.display_only_change(&doc.snapshot())
    };
    let mut picture = original;
    picture["size"] = json!([80, 70]);
    assert!(changed(picture.clone()));
    for (path, value) in [
        ("/inputs/0/name", json!("A")),
        ("/inputs/0/width", json!(8)),
        ("/update", json!("live")),
        ("/update/onChange", json!("D")),
    ] {
        let mut next = picture.clone();
        *next.pointer_mut(path).unwrap() = value;
        assert!(!changed(next), "{path}");
    }
    let mut next = picture.clone();
    next["inputs"].as_array_mut().unwrap().swap(0, 1);
    assert!(!changed(next));
    picture["unknown"] = json!(true);
    assert!(!changed(picture));
}

#[test]
fn extra_xml_changes_or_ambiguous_anchors_cannot_be_hidden_by_a_drawing_edit() {
    let drawing = definition(4).replace("180", "200");
    let xml = legacy();
    for extra in [
        xml.replace(
            r#"<a name="vibeDisplay""#,
            r#"<a custom="extension" name="vibeDisplay""#,
        ),
        xml.replacen(
            "</comp>",
            r#"</comp><comp name="VibeDisplay_4" loc="300 100"/>"#,
            1,
        ),
    ] {
        let mut doc =
            Document::from_bytes("ambiguous.circ".into(), None, extra.into_bytes(), true).unwrap();
        let before = doc.snapshot();
        let view = doc.view().unwrap();
        let part = &view.circuits[0].components[0];
        doc.edit(
            &doc.revision(),
            "main",
            change_drawing(&part.id, drawing.clone()),
        )
        .unwrap();
        assert!(!before.display_only_change(&doc.snapshot()));
    }
    let mut base =
        Document::from_bytes("normal.circ".into(), None, xml.into_bytes(), true).unwrap();
    let before = base.snapshot();
    base.edit(
        &base.revision(),
        "main",
        change_drawing("c300_100", drawing),
    )
    .unwrap();
    assert!(before.display_only_change(&base.snapshot()));
    for edit in [
        Edit::Wire {
            points: vec![Point { x: 100, y: 100 }, Point { x: 300, y: 100 }],
        },
        Edit::Attributes {
            id: "c300_100".into(),
            values: BTreeMap::from([("label".into(), "other".into())]),
        },
        Edit::Move {
            ids: vec!["c300_100".into()],
            delta: Point { x: 30, y: 10 },
            detach: None,
        },
        place(4, 600),
    ] {
        let mut doc = base.clone();
        doc.edit(&doc.revision(), "main", edit).unwrap();
        assert!(!before.display_only_change(&doc.snapshot()));
    }
}

#[test]
fn hand_drawn_receiver_can_change_artwork_without_replacing_its_pinout() {
    // This appearance has a custom outline and the pins were drawn in reverse order.
    let receiver = r##"<circuit name="VibeDisplay_4_4"><appear>
        <rect x="80" y="60" width="75" height="40" fill="#eeeeee"/>
        <circ-anchor x="77" y="67" width="6" height="6" facing="east"/>
        <circ-port x="76" y="66" width="8" height="8" pin="140,60"/>
        <circ-port x="76" y="86" width="8" height="8" pin="100,90"/>
    </appear>
    <comp lib="5" name="Pin" loc="(100,90)">
        <a name="label" val="D1"/><a name="width" val="4"/>
        <a name="tristate" val="false"/><a name="output" val="false"/>
    </comp>
    <comp lib="5" name="Pin" loc="(140,60)">
        <a name="label" val="D0"/><a name="width" val="4"/>
    </comp></circuit>"##;
    let initial = r#"{"version":1,"size":[100,60],"inputs":[{"name":"X","width":4},{"name":"Y","width":4}],"update":"live","layers":[]}"#;
    let changed = initial.replace("100,60", "200,120");
    let open = |child: &str| {
        let source = format!(
            r##"<project version="1.0"><lib name="5" desc="#Wiring"/>
            <main name="main"/><circuit name="main">
            <comp name="VibeDisplay_4_4" loc="(300,100)"><a name="{KEY}">{initial}</a></comp>
            </circuit>{child}</project>"##
        );
        Document::from_bytes("hand.circ".into(), None, source.into_bytes(), true).unwrap()
    };
    let mut doc = open(receiver);
    let previous = doc.snapshot();
    doc.edit(
        &doc.revision(),
        "main",
        change_drawing("c300_100", changed.clone()),
    )
    .unwrap();
    assert!(previous.display_only_change(&doc.snapshot()));
    assert!(std::str::from_utf8(doc.bytes()).unwrap().contains(receiver));
    assert_eq!(doc.view().unwrap().circuits[1].display_carrier, None);
    assert!(
        doc.edit(
            &doc.revision(),
            "main",
            change_drawing("c300_100", definition(8))
        )
        .is_err()
    );
    doc.edit(
        &doc.revision(),
        "main",
        Edit::Delete {
            ids: vec!["c300_100".into()],
        },
    )
    .unwrap();
    assert!(std::str::from_utf8(doc.bytes()).unwrap().contains(receiver));
    for bad in [
        receiver.replace("D1", "D0"),
        receiver.replace("D1", "D9"),
        receiver
            .replace("D1", "T")
            .replace("D0", "D1")
            .replace("val=\"T\"", "val=\"D0\""),
        receiver.replace("pin=\"140,60\"", "pin=\"100,90\""),
        receiver.replace("y=\"86\"", "y=\"96\""),
        receiver.replace("val=\"false\"", "val=\"true\""),
        receiver.replace("val=\"4\"", "val=\"8\""),
        receiver.replace(
            "</circuit>",
            r#"<wire from="(100,90)" to="(130,90)"/></circuit>"#,
        ),
    ] {
        let mut damaged = open(&bad);
        let rev = damaged.revision();
        assert!(
            damaged
                .edit(&rev, "main", change_drawing("c300_100", changed.clone()))
                .is_err(),
            "{bad}"
        );
        assert_eq!(damaged.revision(), rev);
    }
}

fn pixel_screen() -> serde_json::Value {
    serde_json::json!({
        "version":1, "size":[192,192], "update":"live", "layers":[],
        "inputs":[{"name":"Addr","width":12},{"name":"Data","width":8},
                  {"name":"WE","width":1},{"name":"Clk","width":1},{"name":"Clr","width":1}],
        "vram":{"kind":"pixel","width":64,"height":64,"bits":8}
    })
}

#[test]
fn bus_screens_require_a_known_format_and_an_exact_port_layout() {
    use serde_json::json;
    let value = pixel_screen();
    let good = Display::parse(&value.to_string()).unwrap();
    assert_eq!(good.carrier(), "VibeDisplay_12_8_1_1_1");
    assert_eq!(good.vram.unwrap().cells(), 4096);
    for (field, new) in [
        ("/inputs/0/width", json!(11)),
        ("/inputs/1/width", json!(16)),
        ("/inputs/2/name", json!("Load")),
        ("/inputs/4/width", json!(3)),
        ("/size/0", json!(128)),
        ("/vram/height", json!(65535)),
        ("/vram/width", json!(0)),
        ("/vram/kind", json!("text")),
        ("/vram/bits", json!(3)),
        ("/vram", json!(null)),
        ("/layers", json!([{}])),
        ("/update", json!({"onChange":"Clk"})),
    ] {
        let mut bad = value.clone();
        *bad.pointer_mut(field).unwrap() = new;
        assert!(Display::parse(&bad.to_string()).is_err(), "{bad}");
    }
}

#[test]
fn changing_a_wired_bus_width_is_atomic_and_moving_the_screen_is_visual() {
    let mut doc = document("");
    let mut value = pixel_screen();
    let edit = Edit::Place {
        name: "VibeDisplay_12_8_1_1_1".into(),
        library: None,
        location: Point { x: 300, y: 100 },
        attributes: BTreeMap::from([(KEY.into(), value.to_string())]),
    };
    assert_eq!(
        doc.edit(&doc.revision(), "main", edit).unwrap().title,
        "放置显存像素屏"
    );
    for y in [100, 120] {
        doc.edit(
            &doc.revision(),
            "main",
            Edit::Wire {
                points: vec![Point { x: 140, y }, Point { x: 300, y }],
            },
        )
        .unwrap();
    }
    let before = doc.snapshot();
    let rev = doc.revision();
    let mut resize = value.clone();
    resize["vram"]["width"] = 128.into();
    resize["inputs"][0]["width"] = 13.into();
    resize["size"] = serde_json::json!([256, 128]);
    let mut color = value.clone();
    color["vram"]["bits"] = 16.into();
    color["inputs"][1]["width"] = 16.into();
    for (port, new) in [("Addr", resize), ("Data", color)] {
        let error = doc
            .edit(&rev, "main", change_drawing("c300_100", new.to_string()))
            .unwrap_err();
        assert!(error.to_string().contains(port), "{error}");
        assert_eq!(doc.revision(), rev);
    }
    value["screen"] = serde_json::json!({"x":60,"y":-20,"extent":384});
    let change = doc
        .edit(&rev, "main", change_drawing("c300_100", value.to_string()))
        .unwrap();
    assert_eq!(change.title, "显存像素屏 · 调整屏幕");
    assert!(before.display_only_change(&doc.snapshot()));
    doc.undo(&doc.revision()).unwrap();
    assert_eq!(doc.view().unwrap().circuits[0].wires.len(), 2);
}
