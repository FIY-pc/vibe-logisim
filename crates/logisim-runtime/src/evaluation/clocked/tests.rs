use super::*;
use vibe_circuit_document::Document;

fn source(body: &str) -> Revision {
    let xml = format!(
        r##"<project source="2.15.0.2.exe" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/>
        <lib name="g" desc="#Gates"/><lib name="b" desc="jar#bank.jar#Bank"/>
        <main name="main"/><circuit name="main">{body}</circuit></project>"##
    );
    Document::from_bytes("test.circ".into(), None, xml.into_bytes(), true)
        .unwrap()
        .snapshot()
}

fn pin(x: i32, y: i32, width: u8) -> String {
    format!(
        r#"<comp lib="w" name="Pin" loc="({x},{y})"><a name="width" val="{width}"/><a name="tristate" val="false"/></comp>"#
    )
}

#[test]
fn explicit_register_file_has_two_reads_and_a_hardwired_zero() {
    let mut body = String::from(
        r#"<comp lib="b" name="RegisterFile" loc="(300,180)"><a name="trigger" val="rising"/></comp>
        <comp lib="w" name="Clock" loc="(140,260)"/>"#,
    );
    for (x, y, bits) in [
        (140, 170, 32),
        (180, 270, 1),
        (210, 270, 5),
        (250, 270, 5),
        (270, 270, 5),
    ] {
        body.push_str(&pin(x, y, bits));
    }
    let revision = source(&body);
    assert!(Clocked::compile(&revision, "main", None).is_err());
    assert!(Clocked::compile(&revision, "main", Some("jar#other.jar#Bank")).is_err());
    let mut run = Clocked::compile(&revision, "main", Some("jar#bank.jar#Bank")).unwrap();
    let word = |run: &Clocked, i| run.register(&[], "c300_180", i).unwrap().number().unwrap();
    let read = |run: &Clocked, i| run.port(&[], "c300_180", i).unwrap().number().unwrap();
    run.set("c180_270", 1).unwrap();
    run.set("c210_270", 31).unwrap();
    run.set("c250_270", 31).unwrap();
    run.set("c140_170", 0x8000_0401).unwrap();
    assert_eq!(read(&run, 1), 0);
    run.tick().unwrap();
    assert_eq!(read(&run, 1), 0x8000_0401);
    assert_eq!(read(&run, 2), 0);
    run.set("c140_170", 9).unwrap();
    run.tick().unwrap();
    assert_eq!(word(&run, 31), 0x8000_0401);
    run.set("c210_270", 0).unwrap();
    run.tick().unwrap();
    assert_eq!(word(&run, 0), 0);
    run.set("c270_270", 31).unwrap();
    assert_eq!(read(&run, 2), 0x8000_0401);
    run.set("c180_270", 0).unwrap();
    run.set("c210_270", 31).unwrap();
    run.tick().unwrap();
    run.tick().unwrap();
    assert_eq!(word(&run, 31), 0x8000_0401);
    assert!(run.set("c270_270", 32).is_err());
    assert_eq!(
        word(
            &Clocked::compile(&revision, "main", Some("jar#bank.jar#Bank")).unwrap(),
            31
        ),
        0
    );
}

#[test]
fn separate_ram_load_is_independent_of_store_and_clock() {
    let mut body = String::from(
        r#"<comp lib="m" name="RAM" loc="(300,100)">
        <a name="addrWidth" val="4"/><a name="dataWidth" val="8"/>
        <a name="bus" val="separate"/><a name="Select" val="high"/></comp>
        <comp lib="w" name="Clock" loc="(230,140)"/>"#,
    );
    for (x, y, bits) in [
        (160, 100, 4),
        (160, 120, 8),
        (210, 140, 1),
        (250, 140, 1),
        (270, 140, 1),
        (190, 140, 1),
    ] {
        body.push_str(&pin(x, y, bits));
    }
    let mut run = Clocked::compile(&source(&body), "main", None).unwrap();
    let out = |run: &Clocked| run.port(&[], "c300_100", 0).unwrap().number();
    for (id, value) in [
        ("c210_140", 1),
        ("c190_140", 1),
        ("c160_100", 3),
        ("c160_120", 0x81),
    ] {
        run.set(id, value).unwrap();
    }
    assert_eq!(run.memory(&[], "c300_100", 3), Some(0));
    run.tick().unwrap();
    assert_eq!(run.memory(&[], "c300_100", 3), Some(0x81));
    assert_eq!(out(&run), None);
    run.set("c250_140", 1).unwrap();
    assert_eq!(out(&run), Some(0x81));
    run.set("c270_140", 1).unwrap();
    assert_eq!(out(&run), Some(0));
    assert_eq!(run.memory(&[], "c300_100", 16), None);
}

#[test]
fn custom_ports_bind_by_location_and_each_instance_has_private_nets() {
    let body = format!(
        r#"<comp name="child" loc="(200,100)"/><comp name="child" loc="(200,160)"/>
        {}{}</circuit><circuit name="child"><appear>
        <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
        <circ-port pin="110,70" x="95" y="95" width="10" height="10"/>
        <circ-port pin="40,70" x="16" y="96" width="8" height="8"/></appear>
        {}<comp lib="w" name="Pin" loc="(110,70)"><a name="output" val="true"/></comp>
        <wire from="(40,70)" to="(110,70)"/>"#,
        pin(120, 100, 1),
        pin(120, 160, 1),
        pin(40, 70, 1)
    );
    let mut run = Clocked::compile(&source(&body), "main", None).unwrap();
    run.set("c120_160", 1).unwrap();
    assert_eq!(run.port(&[], "c200_100", 1).unwrap().number(), Some(0));
    assert_eq!(run.port(&[], "c200_160", 1).unwrap().number(), Some(1));
    assert!(
        Clocked::compile(
            &source(&body.replace("pin=\"40,70\"", "pin=\"41,70\"")),
            "main",
            None
        )
        .is_err()
    );
}

#[test]
fn read_rom_through_splitter_and_a_covered_branch_preserves_the_source() {
    let body = format!(
        r#"{}<comp lib="w" name="Splitter" loc="(140,100)">
      <a name="incoming" val="4"/><a name="fanout" val="1"/><a name="appear" val="center"/>
      <a name="bit0" val="none"/><a name="bit1" val="0"/><a name="bit2" val="none"/><a name="bit3" val="0"/></comp>
      <wire from="(100,60)" to="(100,140)"/><wire from="(100,100)" to="(100,140)"/>
      <wire from="(100,100)" to="(140,100)"/>
      <comp lib="m" name="ROM" loc="(300,100)"><a name="addrWidth" val="2"/><a name="dataWidth" val="8"/>
      <a name="Select" val="high"/><a name="contents">addr/data: 2 8
      2*aa 12 34</a></comp>"#,
        pin(100, 60, 4)
    );
    let revision = source(&body);
    let mut run = Clocked::compile(&revision, "main", None).unwrap();
    run.set("c100_60", 8).unwrap();
    assert_eq!(run.port(&[], "c300_100", 0).unwrap().number(), Some(0x12));
    run.set("c100_60", 10).unwrap();
    assert_eq!(run.port(&[], "c300_100", 0).unwrap().number(), Some(0x34));
    assert_eq!(
        revision.circuit_view("main").unwrap().unwrap().wires.len(),
        3
    );
    assert!(Clocked::compile(&source(&body.replace("2*aa", "3*aa")), "main", None).is_err());
}

#[test]
fn wide_or_includes_middle_and_both_extreme_inputs() {
    let mut body = String::from(
        r#"<comp lib="g" name="OR Gate" loc="(150,100)"><a name="inputs" val="17"/><a name="size" val="30"/></comp>"#,
    );
    for y in (20..=180).step_by(10) {
        body.push_str(&pin(120, y, 1));
    }
    let mut run = Clocked::compile(&source(&body), "main", None).unwrap();
    for y in (20..=180).step_by(10) {
        for bit in [1, 0] {
            run.set(&format!("c120_{y}"), bit).unwrap();
            assert_eq!(run.port(&[], "c150_100", 0).unwrap().number(), Some(bit));
        }
    }
}
