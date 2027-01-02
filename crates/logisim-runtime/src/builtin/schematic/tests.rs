use super::*;
use vibe_circuit_document::Document;

fn source(body: &str) -> Revision {
    source_version("2.16.2.2", body)
}

fn source_version(version: &str, body: &str) -> Revision {
    let s = format!(
        r##"<project source="{version}" version="1.0">
        <lib name="0" desc="#Wiring"/><lib name="1" desc="#Gates"/>
        <lib name="4" desc="#Memory"/><lib name="5" desc="#I/O"/>
        <main name="main"/><circuit name="main">{body}</circuit>
        </project>"##
    );
    Document::from_bytes("test.circ".into(), None, s.into_bytes(), true)
        .unwrap()
        .snapshot()
}

fn svg(source: &Revision) -> String {
    String::from_utf8(render(source, "main", None, Format::Svg, 1).unwrap().bytes).unwrap()
}

fn drawing(body: &str) -> String {
    svg(&source(body))
}

#[test]
fn labels_are_inert_and_do_not_depend_on_an_svg_font() {
    let image = drawing(
        r#"<comp lib="0" name="Pin" loc="(-100,-90)"><a name="label" val="&lt;script&gt; &amp; 逻辑"/></comp>"#,
    );
    xmltree::Element::parse(image.as_bytes()).unwrap();
    assert!(image.contains("<title>&lt;script&gt; &amp; 逻辑</title>"));
    assert!(!image.contains("<script") && !image.contains("<text") && !image.contains("href="));
    let mut scene = Scene::default();
    scene
        .text("text\u{001b}ab", [1, 10], 12, BLACK, false, None)
        .unwrap();
    let image = scene.encode(Format::Svg, 1).unwrap();
    xmltree::Element::parse(&image.bytes[..]).unwrap();
}

#[test]
fn crossing_wires_stay_separate_and_a_branch_gets_a_dot() {
    let run = r#"<wire from="(0,100)" to="(200,100)"/>"#;
    let cross = drawing(&format!(r#"{run}<wire from="(100,0)" to="(100,200)"/>"#));
    let tee = drawing(&format!(r#"{run}<wire from="(100,0)" to="(100,100)"/>"#));
    assert_eq!(cross.matches("<path ").count(), 2);
    assert_eq!(tee.matches("<path ").count(), 4);
    let short = format!(r#"{run}<wire from="(40,100)" to="(170,100)"/>"#);
    assert_eq!(drawing(&short), drawing(run));
}

#[test]
fn shape_changes_preserve_electrical_meaning() {
    let gate = |name, attrs: &str| {
        drawing(&format!(
            r#"<comp lib="1" name="{name}" loc="(100,100)">{attrs}</comp>"#
        ))
    };
    let mux = |a, b| {
        drawing(&format!(
            r#"<comp lib="0" name="Splitter" loc="(200,100)">
        <a name="incoming" val="2"/><a name="fanout" val="2"/>
        <a name="bit0" val="{a}"/><a name="bit1" val="{b}"/></comp>"#
        ))
    };
    assert_ne!(mux(0, 1), mux(1, 0));
    let operation = |kind| {
        gate(
            "XOR Gate",
            &format!(r#"<a name="inputs" val="3"/><a name="xor" val="{kind}"/>"#),
        )
    };
    assert_ne!(operation("odd"), operation("1"));
    assert_ne!(
        gate("Controlled Buffer", ""),
        gate(
            "Controlled Buffer",
            r#"<a name="negatecontrol" val="true"/>"#
        )
    );
    assert_ne!(
        gate("OR Gate", ""),
        gate("OR Gate", r#"<a name="negate0" val="true"/>"#)
    );
    assert!(gate("AND Gate", r#"<a name="inputs" val="32"/>"#).contains("<title>AND</title>"));
    let parity = gate(
        "Odd Parity",
        r#"<a name="inputs" val="5"/><a name="size" val="50"/><a name="facing" val="west"/><a name="negate0" val="true"/><a name="negate3" val="true"/>"#,
    );
    assert!(parity.contains("<title>Odd</title>"));
    assert!(
        parity.contains("M160 80") && parity.contains("M160 110"),
        "{parity}"
    );
    let reg = |kind| {
        drawing(&format!(
            r#"<comp lib="4" name="Register" loc="(100,100)"><a name="trigger" val="{kind}"/></comp>"#
        ))
    };
    assert_ne!(reg("rising"), reg("falling"));
}

#[test]
fn restored_tunnel_and_clock_keep_their_layout_while_running() {
    let source = source_version(
        "2.7.1",
        r#"
        <comp lib="0" name="Clock" loc="(0,100)"><a name="label" val="Tick"/></comp>
        <comp lib="0" name="Tunnel" loc="(100,100)"><a name="label" val="ClockLink"/></comp>
        <wire from="(0,100)" to="(100,100)"/>
        <wire from="(40,100)" to="(70,100)"/>"#,
    );
    let run = Clocked::compile(&source, "main", None).unwrap();
    let live = render(&source, "main", Some((&run, &[])), Format::Svg, 1).unwrap();
    assert_eq!(
        svg(&source).split('>').next(),
        std::str::from_utf8(&live.bytes).unwrap().split('>').next()
    );
}

#[test]
fn images_reject_oversized_requests_before_allocating_a_bitmap() {
    let source = source(r#"<wire from="(-20000,-100)" to="(5000,-100)"/>"#);
    assert!(render(&source, "main", None, Format::Png, 1).is_err());
    assert!(render(&source, "main", None, Format::Svg, 4).is_ok());
    for n in [0, 5, u32::MAX] {
        assert!(render(&source, "main", None, Format::Svg, n).is_err());
    }
}

#[test]
fn invalid_or_unknown_components_are_not_silently_dropped() {
    let source = source(
        r#"<comp lib="0" name="Pin" loc="(80,100)"/><comp name="Unknown" loc="(200,100)"/>"#,
    );
    assert!(
        render(&source, "main", None, Format::Svg, 1)
            .err()
            .unwrap()
            .contains("Unknown at (200, 100)")
    );
}
