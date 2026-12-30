use super::*;
use crate::package::Trial;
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

fn unavailable(source: &str, expected: &str) {
    let mut p = package(source);
    let before = p.entries.clone();
    let info = Guide::inspect(&p);
    assert!(info.needs_copy());
    let copy = p.companion(Ok(vec![0]));
    let Companion::Unavailable { reason } = &copy else {
        panic!("unexpected copy")
    };
    assert!(reason.contains(expected), "{reason}");
    assert_eq!(p.entries, before);
    let hint = p.add_guide(&info, Some(&copy)).unwrap();
    assert!(hint.contains("未生成原版可运行版本"));
    p.archive().unwrap();
}
use crate::package::guide::Guide;

#[test]
fn converted_copy_keeps_the_original_draft_and_uses_an_interactive_first_tool() {
    let xml = board(&format!(
        "{}{}{}",
        button_part(),
        mouse_bank(),
        r#"<wire from="(230,120)" to="(260,120)"/>"#
    ));
    let mut p = package(&xml);
    let copy = p.companion(Ok(vec![0, 1]));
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
    let result = p.convert().unwrap();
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
    let reused = board(&bank).replace(
        "</project>",
        r#"<circuit name="outer"><comp name="main" loc="(400,100)"/></circuit></project>"#,
    );
    unavailable(&reused, "改变引脚");
}

#[test]
fn unsupported_versions_and_nested_devices_are_not_approximated() {
    let xml = board(&button_part());
    unavailable(&xml.replace("2.7.1", "2.15.0.2.exe"), "2.15");
    unavailable(
        &xml.replace(
            "<circuit name=\"main\">",
            r#"<circuit name="main"/><circuit name="extra">"#,
        ),
        "子电路",
    );
    let mut p = package(&xml);
    let original = p.entries.clone();
    assert!(matches!(
        p.companion(Err("missing library".into())),
        Companion::Unavailable { .. }
    ));
    assert_eq!(p.entries, original);
}
