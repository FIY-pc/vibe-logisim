use super::*;
use crate::package::{DeliveryMode, LogisimPreview, Trial, guide::Guide};
use serde_json::json;
use vibe_circuit_document::button;

fn board(parts: &str) -> String {
    format!(
        r##"<project source="2.7.1" version="1.0">
<lib name="1" desc="#I/O"/><lib name="5" desc="#Wiring"/>
<main name="main"/><circuit name="main">{parts}</circuit>
</project>"##
    )
}

fn button_part() -> String {
    let value = json!({"version":1,"width":100,"height":40,"radius":0.5,
        "color":"#ccff99","label":"左","key":"ArrowLeft"});
    format!(
        r#"<comp lib="1" name="Button" loc="(230,120)"><a name="{}">{value}</a></comp>"#,
        button::KEY
    )
}

fn mouse_bank() -> String {
    ["x","y","buttons","valid"].iter().enumerate().map(|(i, role)|{
        let width=[9,8,5,1][i];
        let y=160+i*30;
        format!(r#"<comp lib="5" name="Pin" loc="(230,{y})"><a name="tristate" val="false"/>
        <a name="width" val="{width}"/><a name="vibeMouse">{{"version":1,"role":"{role}"}}</a></comp>"#)
    }).collect()
}

fn package(xml: &str) -> Package {
    let doc =
        Document::from_bytes("board.circ".into(), None, xml.as_bytes().to_vec(), false).unwrap();
    Package::new(&doc, &Default::default()).unwrap()
}

// Pure conversion fixtures below have no nested mouse terminals. Exercise
// actual ITA symbol resolution via the public preview and delivery paths below.
fn prepared(p: &Package) -> Result<Prepared> {
    Ok(Prepared {
        jar: vec![0],
        draft: p.plan()?,
    })
}

fn unavailable(source: &str, expected: &str) {
    let mut p = package(source);
    let before = p.entries.clone();
    let info = Guide::inspect(&p);
    assert!(info.needs_copy());
    let copy = p.companion(prepared(&p));
    let Companion::Unavailable { reason } = &copy else {
        panic!("unexpected copy")
    };
    assert!(reason.contains(expected), "{reason}");
    assert_eq!(p.entries, before);
    let hint = p.add_guide(&info, Some(&copy)).unwrap();
    assert!(hint.contains("未生成原版可运行版本"));
    p.archive().unwrap();
}

#[test]
fn standalone_export_keeps_trigger_wiring_and_only_changes_refresh_in_the_output() {
    use vibe_circuit_document::{Edit, Point, display};

    let mut doc = Document::new("control.circ".into());
    doc.edit(
        &doc.revision(),
        "main",
        Edit::AddCircuit {
            name: "monitor".into(),
        },
    )
    .unwrap();
    for x in [120, 320] {
        doc.edit(
            &doc.revision(),
            "main",
            Edit::Place {
                name: "monitor".into(),
                library: None,
                location: Point { x, y: 100 },
                attributes: Default::default(),
            },
        )
        .unwrap();
    }
    let definition = json!({
        "version":1, "size":[320,180], "update":{"onChange":"clock"},
        "inputs":[{"name":"clock","width":1},{"name":"data","width":4}],
        "layers":[]
    });
    doc.edit(
        &doc.revision(),
        "monitor",
        Edit::Place {
            name: "VibeDisplay_1_4".into(),
            library: None,
            location: Point { x: 120, y: 200 },
            attributes: [(display::KEY.into(), definition.to_string())].into(),
        },
    )
    .unwrap();
    let make = || Package::new(&doc, &Default::default()).unwrap();
    let before = make();
    let (standalone, adjusted) = make().into_logisim(prepared(&before).unwrap()).unwrap();
    assert!(adjusted);
    assert_eq!(standalone.main, "control.circ");
    assert_eq!(standalone.entries.len(), 3);
    assert!(standalone.entries.contains_key(LIBRARY));
    assert!(
        String::from_utf8_lossy(&standalone.entries["libraries/README.txt"]).contains("实时刷新")
    );
    let root = Element::parse(standalone.entries["control.circ"].as_slice()).unwrap();
    assert_eq!(
        elements(root.get_child("circuit").unwrap(), "comp")
            .filter(|c| attr(c, "name") == "monitor")
            .count(),
        2
    );
    let monitor = elements(&root, "circuit")
        .find(|c| attr(c, "name") == "monitor")
        .unwrap();
    let panel = elements(monitor, "comp")
        .find(|e| attr(e, "name") == "VibePanel")
        .unwrap();
    assert_eq!(attr(panel, "loc"), "(120,200)");
    let spec: serde_json::Value =
        serde_json::from_str(attr(panel.get_child("a").unwrap(), "val")).unwrap();
    assert_eq!(spec["update"], "live");
    assert_eq!(spec["inputs"], definition["inputs"]);
    let archive = standalone.archive().unwrap();
    assert_eq!(archive.verification.trial, Trial::ExternalLibraries);
    assert_eq!(before.entries, make().entries);
    assert!(String::from_utf8_lossy(&before.entries["project/control.circ"]).contains("onChange"));
}

#[test]
fn standalone_layout_retains_libraries_and_rejects_missing_files() {
    let mut draft = package(&board(&button_part()));
    let name = "project/libraries/part.circ";
    draft
        .add_entry(name.into(), board("").into_bytes())
        .unwrap();
    let ready = prepared(&draft).unwrap();
    let (mut original, adjusted) = draft.into_logisim(ready).unwrap();
    assert!(!adjusted);
    assert_eq!(
        original.entries["libraries/part.circ"],
        board("").as_bytes()
    );
    assert!(!original.entries.contains_key(name));
    assert!(original.archive().is_ok());
    original.entries.remove(LIBRARY);
    assert!(original.archive().is_err());
}

#[test]
fn converted_copy_keeps_the_original_draft_and_uses_an_interactive_first_tool() {
    let xml = board(&format!(
        "{}{}{}",
        button_part(),
        mouse_bank(),
        r#"<wire from="(230,120)" to="(260,120)"/>"#
    ));
    let mut p = package(&xml);
    let copy = p.companion(prepared(&p));
    assert!(matches!(copy, Companion::Included { .. }));
    assert_eq!(p.entries["project/board.circ"], xml.as_bytes());
    let root = Element::parse(p.entries["logisim/board.circ"].as_slice()).unwrap();
    let tools = elements(root.get_child("toolbar").unwrap(), "tool").collect::<Vec<_>>();
    assert_eq!(attr(tools[0], "name"), "Poke Tool");
    assert_eq!(attr(tools[1], "name"), "Edit Tool");
    let sheet = root.get_child("circuit").unwrap();
    let comps: Vec<_> = elements(sheet, "comp").collect();
    assert_eq!(comps.len(), 2);
    assert_eq!(attr(comps[0], "name"), "VibeButton");
    assert_eq!(attr(comps[0], "loc"), "(230,120)");
    assert_eq!(attr(comps[1], "name"), "VibeMouse");
    assert_eq!(attr(comps[1], "loc"), "(230,160)");
    let data: serde_json::Value =
        serde_json::from_str(attr(comps[1].get_child("a").unwrap(), "val")).unwrap();
    assert_eq!(data["widthX"], 9);
    assert_eq!(data["widthY"], 8);
    assert_eq!(attr(sheet.get_child("wire").unwrap(), "from"), "(230,120)");
    let verification = p.archive().unwrap().verification;
    assert_eq!(verification.trial, Trial::Completed);
    assert_eq!(verification.files, 3);
}

#[test]
fn existing_tool_options_and_unrelated_controls_survive_conversion() {
    let xml=board(&format!(r#"{}<comp lib="1" name="Button" loc="(310,120)"/>"#,button_part()))
        .replace("<main",r##"<lib name="0" desc="#Base"/><toolbar>
        <tool lib="0" name="Edit Tool"/><tool lib="0" name="Poke Tool"><a name="custom" val="yes"/></tool>
        <tool lib="5" name="Pin"/></toolbar><main"##);
    let p = package(&xml);
    let result = p.plan().unwrap().convert().unwrap().circuit;
    let root = Element::parse(result.as_slice()).unwrap();
    let tools = elements(root.get_child("toolbar").unwrap(), "tool").collect::<Vec<_>>();
    assert_eq!(tools.len(), 3);
    assert_eq!(attr(tools[0], "lib"), "0");
    assert_eq!(attr(tools[0].get_child("a").unwrap(), "val"), "yes");
    assert_eq!(attr(tools[2], "name"), "Pin");
    assert_eq!(
        attr(
            elements(root.get_child("circuit").unwrap(), "comp")
                .last()
                .unwrap(),
            "name"
        ),
        "Button"
    );
    let ids: Vec<_> = elements(&root, "lib").map(|n| attr(n, "name")).collect();
    assert_eq!(ids, vec!["1", "5", "0", "2"]);
}

#[test]
fn incomplete_or_ambiguous_mouse_mappings_do_not_change_any_pin() {
    let bank = mouse_bank();
    let first = bank.split_once("</comp>").unwrap().1;
    unavailable(&board(first), "四个引脚");
    unavailable(&board(&bank.replace("val=\"8\"", "val=\"7\"")), "坐标范围");
    unavailable(
        &board(&format!(
            r#"{bank}<comp name="Pin" lib="5" loc="(230,190)"/>"#
        )),
        "四个引脚",
    );
    let link = bank.replace(
        r#""role":"x""#,
        r#""role":"x","attachment":{"screenId":"other","x":1,"y":1,"width":2,"height":2}"#,
    );
    unavailable(&board(&link), "唯一对应");
    // Matching coordinates in two sheets must not accidentally form a bank.
    let (one, rest) = bank.split_once("</comp>").unwrap();
    unavailable(
        &board(&format!(
            r#"{one}</comp></circuit><circuit name="other">{rest}"#
        )),
        "四个引脚",
    );
}

#[test]
fn unsupported_versions_and_unavailable_libraries_are_not_approximated() {
    let xml = board(&button_part());
    unavailable(&xml.replace("2.7.1", "2.15.0.2.exe"), "2.15");
    let mut p = package(&xml);
    let original = p.entries.clone();
    assert!(matches!(
        p.companion(Err("missing library".into())),
        Companion::Unavailable { .. }
    ));
    assert_eq!(p.entries, original);
}

fn nested(parent: &str, child: &str) -> String {
    board(&format!(
        r#"{parent}</circuit><circuit name="controls">{child}"#
    ))
}

#[test]
fn each_sheet_owns_its_own_component_indices() {
    let xml = nested(
        &format!(
            r#"{}<comp name="controls" loc="(440,160)"/><comp name="controls" loc="(440,280)"/>"#,
            button_part()
        ),
        &button_part().replace("ArrowLeft", "ArrowRight"),
    );
    let mut p = package(&xml);
    assert!(matches!(
        p.companion(prepared(&p)),
        Companion::Included { .. }
    ));
    let root = Element::parse(p.entries["logisim/board.circ"].as_slice()).unwrap();
    let mut sheets = elements(&root, "circuit");
    for (key, count) in [("ArrowLeft", 3), ("ArrowRight", 1)] {
        let parts: Vec<_> = elements(sheets.next().unwrap(), "comp").collect();
        assert_eq!(parts.len(), count);
        assert_eq!(attr(parts[0], "name"), "VibeButton");
        assert!(attr(parts[0].get_child("a").unwrap(), "val").contains(key));
    }
    assert_eq!(p.entries["project/board.circ"], xml.as_bytes());
}

#[tokio::test]
#[ignore = "requires Logisim-ITA 2.16 and a JDK"]
async fn nested_mouse_preserves_other_terminals_and_keeps_wired_instances() {
    use vibe_logisim_runtime::{Launcher, RuntimeFacts};
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap();
    let state = tempfile::tempdir().unwrap();
    let launcher = Launcher::new(RuntimeFacts::new(root, None), state.path().to_owned());
    let instances = r#"<comp name="controls" loc="(300,200)"/><comp name="controls" loc="(500,200)"><a name="facing" val="north"/></comp>"#;
    let pins = format!(
        r#"{}<comp lib="5" name="Pin" loc="(230,310)"><a name="label" val="EN"/></comp>"#,
        mouse_bank()
    );
    // EN would move 40 units if the default symbol were regenerated.
    let safe = nested(
        &format!(r#"{instances}<wire from="(270,240)" to="(300,240)"/>"#),
        &pins,
    );
    let delivered = package(&safe)
        .deliver(&launcher, DeliveryMode::Logisim)
        .await
        .unwrap();
    assert!(
        String::from_utf8_lossy(&delivered.package.entries["libraries/README.txt"])
            .contains("双击子电路中央")
    );
    let root = Element::parse(delivered.package.entries["board.circ"].as_slice()).unwrap();
    let child = elements(&root, "circuit")
        .find(|e| attr(e, "name") == "controls")
        .unwrap();
    let ports: Vec<_> = elements(child.get_child("appear").unwrap(), "circ-port")
        .map(|p| attr(p, "pin"))
        .collect();
    assert_eq!(ports, ["230,310"]);
    assert_eq!(
        elements(child, "comp")
            .map(|c| attr(c, "name"))
            .collect::<Vec<_>>(),
        ["VibeMouse", "Pin"]
    );
    let only = nested(instances, &mouse_bank());
    let delivery = package(&only)
        .deliver(
            &launcher,
            DeliveryMode::Automatic {
                always_include_guide: true,
            },
        )
        .await
        .unwrap();
    assert!(
        matches!(delivery.logisim, Some(Companion::Included { .. })),
        "{:?}",
        delivery.logisim
    );
    assert_eq!(
        delivery.package.entries["project/board.circ"],
        only.as_bytes()
    );
    assert!(
        String::from_utf8_lossy(&delivery.package.entries["README.txt"]).contains("双击子电路中央")
    );

    // The anchor is on EN and the mouse ports are on the opposite edge.
    // Respect the author's symbol instead of inferring terminals from Pin order.
    let custom = format!(
        r##"<a name="appearance" val="custom"/><appear>
        <rect x="50" y="50" width="90" height="60" fill="#ffdd44"/>
        <circ-port x="136" y="56" width="8" height="8" pin="230,160"/>
        <circ-port x="136" y="66" width="8" height="8" pin="230,190"/>
        <circ-port x="136" y="76" width="8" height="8" pin="230,220"/>
        <circ-port x="136" y="86" width="8" height="8" pin="230,250"/>
        <circ-port x="46" y="76" width="8" height="8" pin="230,310"/>
        <circ-anchor x="47" y="77" width="6" height="6" facing="east"/>
        </appear>{pins}"##
    );
    let wired = nested(
        &format!(r#"{instances}<wire from="(270,200)" to="(300,200)"/>"#),
        &custom,
    );
    let output = package(&wired)
        .deliver(&launcher, DeliveryMode::Logisim)
        .await
        .unwrap();
    let xml = String::from_utf8_lossy(&output.package.entries["board.circ"]);
    assert!(
        xml.contains("#ffdd44")
            && xml.contains("230,310")
            && xml.matches("<circ-port ").count() == 1
    );
    let connected = nested(
        &format!(r#"{instances}<wire from="(390,180)" to="(440,180)"/>"#),
        &custom,
    );
    let retained = package(&connected)
        .deliver(&launcher, DeliveryMode::Logisim)
        .await
        .unwrap();
    let xml = String::from_utf8_lossy(&retained.package.entries["board.circ"]);
    assert!(xml.contains("#ffdd44") && xml.matches("<circ-port ").count() == 5);
    assert!(!xml.contains("vibeMouse") && !xml.contains("VibeMouse"));
    assert!(!retained.package.entries.contains_key(LIBRARY));
    assert!(
        String::from_utf8_lossy(&retained.package.entries["libraries/README.txt"])
            .contains("「controls」的旧版鼠标输入")
    );

    for connection in [
        r#"<wire from="(270,200)" to="(300,200)"/>"#,
        r#"<wire from="(260,210)" to="(370,210)"/>"#,
        r#"<wire from="(520,200)" to="(520,240)"/>"#,
        r#"<comp lib="5" name="Constant" loc="(500,200)"/>"#,
    ] {
        let driven = nested(&format!("{instances}{connection}"), &pins);
        let preview = package(&driven).preview_logisim(&launcher).await.unwrap();
        let Some(LogisimPreview::Available { retained_mouse, .. }) = preview else {
            panic!("blocked {connection}")
        };
        assert_eq!(retained_mouse, ["controls"]);
        let original = package(&driven)
            .deliver(&launcher, DeliveryMode::Logisim)
            .await
            .unwrap();
        let xml = String::from_utf8_lossy(&original.package.entries["board.circ"]);
        assert_eq!(xml.matches("name=\"Pin\"").count(), 5);
        assert!(!xml.contains("vibeMouse") && !xml.contains("VibeMouse"));
        assert!(!xml.contains("vibe-peripherals.jar"));
        let copy = package(&driven)
            .deliver(
                &launcher,
                DeliveryMode::Automatic {
                    always_include_guide: true,
                },
            )
            .await
            .unwrap();
        assert!(matches!(copy.logisim, Some(Companion::Included { .. })));
        assert_eq!(
            copy.package.entries["project/board.circ"],
            driven.as_bytes()
        );
        assert!(
            !copy
                .package
                .entries
                .contains_key("logisim/libraries/vibe-peripherals.jar")
        );
        let fallback = package(&driven)
            .deliver(&launcher, DeliveryMode::Vibe)
            .await
            .unwrap();
        assert_eq!(
            fallback.package.entries["project/board.circ"],
            driven.as_bytes()
        );
    }
}

fn private_mouse() -> String {
    mouse_bank()
        .replace("name=\"Pin\"", "name=\"Constant\"")
        .replace(
            "name=\"tristate\" val=\"false\"",
            "name=\"value\" val=\"0x0\"",
        )
        .replace("\"version\":1", "\"version\":2")
}

#[test]
fn private_mouse_has_no_symbol_ports_and_uses_the_standalone_spec() {
    let bank = private_mouse();
    let input = nested(
        r#"<comp name="controls" loc="(300,200)"/><wire from="(260,200)" to="(300,200)"/>"#,
        &format!(
            r#"{bank}<comp lib="5" name="Pin" loc="(230,310)"><a name="label" val="EN"/></comp>"#
        ),
    );
    let mut source = package(&input);
    let info = Guide::inspect(&source);
    assert!(info.needs_copy());
    assert!(info.limitations().join("").contains("常量"));
    let prepared = prepared(&source).unwrap();
    assert!(prepared.draft.sheets["controls"].legacy.is_empty());
    assert!(matches!(
        source.companion(Ok(prepared)),
        Companion::Included { .. }
    ));
    let root = Element::parse(source.entries["logisim/board.circ"].as_slice()).unwrap();
    let sheet = elements(&root, "circuit")
        .find(|c| attr(c, "name") == "controls")
        .unwrap();
    assert!(sheet.get_child("appear").is_none());
    let parts: Vec<_> = elements(sheet, "comp").collect();
    assert_eq!(parts.len(), 2);
    assert_eq!(attr(parts[1], "name"), "Pin");
    assert_eq!(attr(parts[0], "name"), "VibeMouse");
    let spec: serde_json::Value =
        serde_json::from_str(attr(parts[0].get_child("a").unwrap(), "val")).unwrap();
    assert_eq!(spec["version"], 1);
    assert_eq!(spec["widthX"], 9);
    assert_eq!(spec["widthY"], 8);
    assert_eq!(source.entries["project/board.circ"], input.as_bytes());
    for broken in [
        bank.replacen("0x0", "0x1", 1),
        bank.replacen("Constant", "Pin", 1),
        bank.replacen("\"version\":2", "\"version\":1", 1),
    ] {
        unavailable(&board(&broken), "四个引脚");
    }
}

#[test]
fn identical_pinouts_keep_their_display_types_in_the_standalone_package() {
    use vibe_circuit_document::{Edit, Point, display};
    let xml = nested(r#"<comp name="controls" loc="(620,140)"/>"#, "");
    let mut doc = Document::from_bytes("board.circ".into(), None, xml.into_bytes(), true).unwrap();
    let base = json!({
        "version":1,"size":[160,160],"layers":[],"update":"live",
        "inputs":[{"name":"Addr","width":10},{"name":"Data","width":8},
                  {"name":"WE","width":1},{"name":"Clk","width":1},{"name":"Clr","width":1}]
    });
    let mut pixels = base.clone();
    pixels["vram"] = json!({"kind":"pixel","width":32,"height":32,"bits":8});
    let mut text = base.clone();
    text["size"] = json!([320, 400]);
    text["vram"] = json!({"kind":"text","width":40,"height":25,"bits":8});
    for (sheet, y, definition) in [
        ("main", 100, &pixels),
        ("main", 400, &base),
        ("controls", 100, &text),
    ] {
        doc.edit(
            &doc.revision(),
            sheet,
            Edit::Place {
                name: "VibeDisplay_10_8_1_1_1".into(),
                library: None,
                location: Point { x: 180, y },
                attributes: [(display::KEY.into(), definition.to_string())].into(),
            },
        )
        .unwrap();
    }
    let p = Package::new(&doc, &Default::default()).unwrap();
    let warnings = Guide::inspect(&p).limitations().join("");
    for kind in ["显存像素屏", "字符显存屏", "自定义面板"] {
        assert!(warnings.contains(kind), "{warnings}");
    }
    let ready = prepared(&p).unwrap();
    let (delivered, adjusted) = p.into_logisim(ready).unwrap();
    assert!(!adjusted);
    assert!(String::from_utf8_lossy(&delivered.entries["libraries/README.txt"]).contains("显存"));
    let root = Element::parse(delivered.entries["board.circ"].as_slice()).unwrap();
    for (sheet, name, expected) in [
        ("main", "VibeVram", pixels),
        ("main", "VibePanel", base),
        ("controls", "VibeVram", text),
    ] {
        let circuit = elements(&root, "circuit")
            .find(|c| attr(c, "name") == sheet)
            .unwrap();
        let part = elements(circuit, "comp")
            .find(|c| attr(c, "name") == name)
            .unwrap();
        let spec: serde_json::Value =
            serde_json::from_str(attr(part.get_child("a").unwrap(), "val")).unwrap();
        assert_eq!(spec["vram"], expected["vram"]);
        assert_eq!(spec["inputs"], expected["inputs"]);
    }
}
