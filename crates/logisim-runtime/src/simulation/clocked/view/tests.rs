use super::*;
use vibe_circuit_document::Document;

fn setup() -> (Clocked, Circuit) {
    let xml = br##"<project source="2.15.0.2.exe" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="i" desc="#I/O"/>
        <main name="main"/><circuit name="main">
        <comp lib="w" name="Pin" loc="(100,100)"><a name="width" val="3"/><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(100,200)"><a name="width" val="3"/><a name="tristate" val="false"/></comp>
        <wire from="(100,100)" to="(200,100)"/>
        <wire from="(100,200)" to="(200,200)"/>
        <comp lib="i" name="DotMatrix" loc="(200,100)"><a name="matrixcols" val="1"/><a name="matrixrows" val="3"/><a name="inputtype" val="column"/><a name="persist" val="0"/></comp>
        <comp lib="i" name="DotMatrix" loc="(200,200)"><a name="matrixcols" val="1"/><a name="matrixrows" val="3"/><a name="inputtype" val="column"/><a name="persist" val="0"/></comp>
        </circuit></project>"##;
    let source = Document::from_bytes("test.circ".into(), None, xml.to_vec(), true)
        .unwrap()
        .snapshot();
    (
        Clocked::compile(&source, "main", None).unwrap(),
        source.circuit_view("main").unwrap().unwrap(),
    )
}

#[test]
fn changes_only_repaint_the_affected_matrix_and_pin() {
    let (mut sim, sheet) = setup();
    let mut view = View::default();
    let mut windows = Windows::default();
    let (all, picture) = view.snapshot(&sim, &[], &sheet, true, &mut windows);
    assert_eq!(all.len(), 4);
    assert_eq!(picture.wires.len(), 2);
    assert_eq!(picture.components.len(), 4);
    let (same, picture) = view.snapshot(&sim, &[], &sheet, false, &mut windows);
    assert!(same.is_empty() && picture.components.is_empty() && picture.wires.is_empty());

    sim.set("c100_100", 6).unwrap();
    let (changes, delta) = view.snapshot(&sim, &[], &sheet, false, &mut windows);
    assert_eq!(changes.len(), 2);
    let pin = &changes.iter().find(|(id, _)| id == "c100_100").unwrap().1;
    assert_eq!(pin.input.as_deref(), Some("110"));
    assert_eq!(pin.control, Some(Control::Input));
    assert!(delta.wires.is_empty()); // multi-bit wire stays black
    assert_eq!(delta.components.len(), 2);
    let matrix = delta
        .components
        .iter()
        .find(|drawing| drawing.0[0] == "c200_100")
        .unwrap();
    assert!(
        matrix
            .1
            .iter()
            .any(|op| op.get() == r#"["r",-5,-30,10,20]"#)
    );
}

#[test]
fn absolute_pokes_follow_the_rendered_pin_grid() {
    let (_, sheet) = setup();
    let pin = sheet
        .components
        .iter()
        .find(|c| c.id == "c100_100")
        .unwrap();
    assert_eq!(poke_bit(pin, 3, 90, 100), Some(0));
    assert_eq!(poke_bit(pin, 3, 70, 100), Some(2));
    assert_eq!(poke_bit(pin, 3, 60, 100), None);
    assert_eq!(poke_bit(pin, 9, 90, 90), Some(8));
    assert_eq!(poke_bit(pin, 9, 80, 90), None);
    assert_eq!(poke_bit(pin, 9, i32::MIN, i32::MAX), None);
}

#[test]
fn display_formats_follow_the_terminal_width_and_radix() {
    let (_, sheet) = setup();
    let mut part = sheet.components[0].clone();
    part.name = "Register".into();
    let word = format!("{:032b}", 0x1234_000bu32);
    let ops = instruments::draw(&part, &[word]);
    let shows = |op: &serde_json::Value, text: &str| op[0] == "T" && op[1] == text;
    assert!(ops.iter().any(|op| shows(op, "1234")));
    assert!(ops.iter().any(|op| shows(op, "000b")));
    part.name = "Probe".into();
    for (radix, bits, expected) in [
        ("10unsigned", "0000011111110110", "2038"),
        ("10signed", "11111111", "-1"),
        ("10unsigned", "xxxxxxxx", "???"),
        ("16", "1010xxxx", "ax"),
        ("8", "00100011", "043"),
    ] {
        part.attributes.insert("radix".into(), radix.into());
        let ops = instruments::draw(&part, &[bits.into()]);
        assert!(ops.iter().any(|op| shows(op, expected)));
    }
}

#[test]
fn clock_margin_and_visible_memory_writes_are_independent_of_port_changes() {
    let xml = br##"<project source="2.15.0.2.exe" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/>
        <main name="main"/><circuit name="main">
        <comp lib="m" name="RAM" loc="(300,100)">
        <a name="addrWidth" val="4"/><a name="dataWidth" val="8"/>
        <a name="bus" val="separate"/><a name="Select" val="high"/></comp>
        <comp lib="w" name="Clock" loc="(230,140)"/>
        <comp lib="w" name="Pin" loc="(160,100)"><a name="width" val="4"/><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(160,120)"><a name="width" val="8"/><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(210,140)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(250,140)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(270,140)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(190,140)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(160,300)"><a name="width" val="10"/><a name="tristate" val="false"/></comp>
        <comp lib="m" name="ROM" loc="(300,300)"><a name="addrWidth" val="10"/><a name="dataWidth" val="32"/>
        <a name="Select" val="high"/><a name="contents">addr/data: 10 32
        6*0 12345678</a></comp>
        </circuit></project>"##;
    let source = Document::from_bytes("test.circ".into(), None, xml.to_vec(), true)
        .unwrap()
        .snapshot();
    let mut sim = Clocked::compile(&source, "main", None).unwrap();
    let sheet = source.circuit_view("main").unwrap().unwrap();
    let clock = sheet.components.iter().find(|p| p.name == "Clock").unwrap();
    assert!(clock_hit(clock, 208, 128));
    assert!(!clock_hit(clock, 232, 140));
    assert!(!clock_hit(clock, 230, 152));
    let mut view = View::default();
    let mut windows = Windows::default();
    sim.set("c160_300", 6).unwrap();
    let (_, picture) = view.snapshot(&sim, &[], &sheet, true, &mut windows);
    let rom = picture
        .components
        .iter()
        .find(|d| d.0[0] == "c300_300")
        .unwrap();
    assert!(
        rom.1
            .iter()
            .any(|op| op.get() == r#"["T","12345678",-88,22]"#)
    );
    assert!(rom.1.iter().any(|op| op.get() == r#"["r",-100,10,80,15]"#));
    sim.write_ram(&[], "c300_100", 3, 0x81).unwrap();
    let (changes, delta) = view.snapshot(&sim, &[], &sheet, false, &mut windows);
    assert!(changes.is_empty());
    assert_eq!(delta.components.len(), 1);
    assert_eq!(delta.components[0].0[0], "c300_100");
    assert!(
        delta.components[0]
            .1
            .iter()
            .any(|op| op.get().starts_with(r#"["T","81","#))
    );
    assert!(
        view.snapshot(&sim, &[], &sheet, false, &mut windows)
            .1
            .components
            .is_empty()
    );
}
