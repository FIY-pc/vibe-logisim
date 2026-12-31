use super::*;
use vibe_circuit_document::Document;

mod readers;

fn source(body: &str) -> Revision {
    version("2.15.0.2.exe", body)
}

fn version(version: &str, body: &str) -> Revision {
    let xml = format!(
        r##"<project source="{version}" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/>
        <lib name="a" desc="#Arithmetic"/>
        <lib name="p" desc="#Plexers"/><lib name="i" desc="#I/O"/>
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
fn keycap_metadata_leaves_the_native_button_independent() {
    let revision = source(
        r##"
        <comp lib="i" name="Button" loc="(100,100)">
          <a name="buttonDefinition">{"version":1,"width":100,"height":60,"radius":0.32,"color":"#e7edf6","label":"Go","key":"Space"}</a>
        </comp>
        <wire from="(100,100)" to="(200,100)"/>
        <comp lib="i" name="LED" loc="(200,100)"/>
        <comp lib="i" name="Button" loc="(100,200)"/>"##,
    );
    let mut run = Clocked::compile(&revision, "main", None).unwrap();
    let read = |sim: &Clocked, name| sim.port(&[], name, 0).unwrap().number().unwrap();
    assert_eq!(read(&run, "c200_100"), 0);
    for down in [true, true, false] {
        run.button(&[], "c100_100", down).unwrap();
        assert_eq!(read(&run, "c200_100"), u32::from(down));
        assert_eq!(read(&run, "c100_200"), 0);
    }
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
    assert!(run.supports_bank_root());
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
    let mut run = Clocked::compile_checked(&source(&body), "main").unwrap();
    let derived = body.replace(
        r#"lib="w" name="Clock" loc="(230,140)"/>"#,
        r#"lib="g" name="NOT Gate" loc="(230,140)"><a name="size" val="20"/></comp>"#,
    );
    assert!(
        matches!(Clocked::compile_checked(&source(&derived), "main"), Err(e) if e.contains("派生时钟"))
    );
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
    assert_eq!(run.memory(&[], "c300_100", 2), Some(0x12));
    assert!(run.ram_size(&[], "c300_100").is_none());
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

#[test]
fn demultiplexer_drives_columns_with_the_high_bit_at_the_top() {
    let mut body = format!(
        r#"{}{}<wire from="(80,100)" to="(120,100)"/>
        <comp lib="p" name="Demultiplexer" loc="(120,100)">
        <a name="width" val="3"/><a name="select" val="2"/><a name="selloc" val="bl"/>
        <a name="tristate" val="false"/><a name="enable" val="false"/></comp>
        <comp lib="i" name="DotMatrix" loc="(200,40)">
        <a name="matrixcols" val="4"/><a name="matrixrows" val="3"/>
        <a name="inputtype" val="column"/><a name="persist" val="0"/></comp>"#,
        pin(80, 100, 3),
        pin(140, 120, 2)
    );
    for i in 0..4 {
        let (x, y) = (200 + i * 10, 80 + i * 10);
        body.push_str(&format!(
            r#"<wire from="(160,{y})" to="({x},{y})"/>
            <wire from="({x},{y})" to="({x},40)"/>"#
        ));
    }
    let mut run = Clocked::compile(&source(&body), "main", None).unwrap();
    for sel in 0..4 {
        run.set_inputs(&[("c80_100", 6), ("c140_120", sel)])
            .unwrap();
        let mut expected = vec![Bit::Zero; 12];
        expected[sel as usize] = Bit::One;
        expected[4 + sel as usize] = Bit::One;
        assert_eq!(run.matrix_cells(&[], "c200_40").unwrap(), expected);
        let port = |i| run.port(&[], "c120_100", i).unwrap().number().unwrap();
        assert_eq!(port(sel as usize), 6);
        assert_eq!(port(4), sel);
        assert_eq!(port(5), 6);
    }
    assert!(run.matrix_cells(&[], "c120_100").is_none());
    let floating = body.replace(r#"tristate" val="false"#, r#"tristate" val="true"#);
    let mut run = Clocked::compile_checked(&source(&floating), "main").unwrap();
    run.set_inputs(&[("c80_100", 6), ("c140_120", 2)]).unwrap();
    assert_eq!(run.port(&[], "c120_100", 2).unwrap().number(), Some(6));
    for i in [0, 1, 3] {
        assert_eq!(run.port(&[], "c120_100", i).unwrap().bit(0), Bit::Unknown);
    }
    for (from, to) in [
        (r#"persist" val="0"#, r#"persist" val="1"#),
        ("column", "row"),
    ] {
        assert!(Clocked::compile(&source(&body.replace(from, to)), "main", None).is_err());
    }
}

#[test]
fn invalid_group_does_not_schedule_partial_input_changes() {
    let body = format!("{}{}", pin(60, 100, 2), pin(60, 120, 1));
    let mut run = Clocked::compile(&source(&body), "main", None).unwrap();
    for bad in [("c60_120", 2), ("missing", 0), ("c60_100", 2)] {
        assert!(run.set_inputs(&[("c60_100", 1), bad]).is_err());
        run.set("c60_120", 1).unwrap();
        assert_eq!(run.port(&[], "c60_100", 0).unwrap().number(), Some(0));
    }
}

#[test]
fn medium_bus_gate_preserves_all_eight_input_contacts() {
    let mut body = String::from(
        r#"<comp lib="g" name="OR Gate" loc="(150,100)"><a name="inputs" val="8"/>
        <a name="width" val="32"/><a name="size" val="50"/></comp>"#,
    );
    let mut values = vec![];
    for (i, y) in [60, 70, 80, 90, 110, 120, 130, 140].into_iter().enumerate() {
        body.push_str(&pin(100, y, 32));
        values.push((format!("c100_{y}"), 1u32 << (4 * i + 3)));
    }
    let mut run = Clocked::compile(&source(&body), "main", None).unwrap();
    for (id, value) in values {
        run.set(&id, value).unwrap();
    }
    assert_eq!(
        run.port(&[], "c150_100", 0).unwrap().number(),
        Some(0x8888_8888)
    );
}

#[test]
fn reject_ambiguous_bank_writes_and_clock_dependent_data() {
    let compile = |data: bool, address: bool, enable: &str| {
        let mut body = format!(
            r#"<comp lib="b" name="RegisterFile" loc="(300,180)"><a name="trigger" val="rising"/></comp>
            <comp lib="w" name="Clock" loc="(140,260)"/>{enable}"#
        );
        if data {
            body.push_str(&pin(140, 170, 32));
        }
        if address {
            body.push_str(&pin(210, 270, 5));
        }
        Clocked::with_inputs(
            &source(&body),
            "main",
            Some("jar#bank.jar#Bank"),
            &if address {
                BTreeMap::from([("c210_270".to_owned(), "00001".to_owned())])
            } else {
                BTreeMap::new()
            },
        )
    };
    let high =
        r#"<comp lib="w" name="Constant" loc="(180,270)"><a name="value" val="0x1"/></comp>"#;
    assert!(compile(true, true, high).is_ok());
    assert!(compile(false, true, high).is_err());
    assert!(compile(true, false, high).is_err());
    let feedback = r#"<comp lib="g" name="NOT Gate" loc="(180,270)"><a name="size" val="20"/></comp>
        <wire from="(140,260)" to="(160,260)"/><wire from="(160,260)" to="(160,270)"/>"#;
    assert!(compile(true, true, feedback).is_err());
    // A disabled bank can legitimately have floating data. Guard it again
    // on later stimuli, before the first edge could overwrite any word.
    let mut disabled = compile(false, true, &pin(180, 270, 1)).unwrap();
    assert!(disabled.set("c180_270", 1).is_err());
    assert_eq!(
        disabled.register(&[], "c300_180", 1).unwrap().number(),
        Some(0)
    );
}

#[test]
fn rom_defaults_to_active_low_in_215_and_rejects_unknown_polarity() {
    for (select, enabled) in [("", 0), ("low", 0), ("high", 1), ("unknown", 0)] {
        let attr = if select.is_empty() {
            String::new()
        } else {
            format!(r#"<a name="Select" val="{select}"/>"#)
        };
        let body = format!(
            r#"{}{}
            <comp lib="m" name="ROM" loc="(300,100)">
              <a name="addrWidth" val="2"/><a name="dataWidth" val="8"/>
              {attr}<a name="contents">addr/data: 2 8
              10 20 30 40</a></comp>"#,
            pin(160, 100, 2),
            pin(210, 140, 1)
        );
        let run = Clocked::compile_checked(&source(&body), "main");
        if select == "unknown" {
            assert!(run.is_err());
            continue;
        }
        let mut run = run.unwrap();
        run.set("c160_100", 2).unwrap();
        run.set("c210_140", enabled).unwrap();
        assert_eq!(run.port(&[], "c300_100", 0).unwrap().number(), Some(0x30));
        run.set("c210_140", 1 - enabled).unwrap();
        assert_eq!(run.port(&[], "c300_100", 0).unwrap().number(), None);
    }
}

#[test]
fn initial_clock_is_not_a_rising_edge() {
    let revision = source(&format!(
        r#"{}{}<comp lib="m" name="Register" loc="(230,120)">
            <a name="width" val="8"/><a name="trigger" val="rising"/>
            <a name="Select" val="low"/></comp>"#,
        pin(200, 120, 8),
        pin(210, 140, 1),
    ));
    let inputs = BTreeMap::from([
        ("c200_120".to_string(), "00101010".to_string()),
        ("c210_140".to_string(), "1".to_string()),
    ]);
    let mut sim = Clocked::build(&revision, "main", None, &inputs, true).unwrap();
    assert_eq!(sim.port(&[], "c230_120", 0).unwrap().number(), Some(0));
    sim.set("c210_140", 0).unwrap();
    sim.set("c210_140", 1).unwrap();
    assert_eq!(sim.port(&[], "c230_120", 0).unwrap().number(), Some(42));
}

#[test]
fn isolated_start_uses_the_interactive_model_without_external_libraries() {
    use crate::evaluation::trial_start;
    let xml = r##"<project source="2.7.1" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="i" desc="#I/O"/>
        <main name="main"/><circuit name="main">
        <comp lib="i" name="Button" loc="(100,100)">
          <a name="buttonDefinition">{"version":1,"width":100,"height":60,"label":"Go","key":"Space"}</a>
        </comp>
        <wire from="(100,100)" to="(200,100)"/>
        <comp name="VibeDisplay_1" loc="(200,100)">
          <a name="displayDefinition">{"version":1,"size":[100,60],"inputs":[{"name":"Go","width":1}],"update":"live","layers":[]}</a>
        </comp></circuit>
        <circuit name="VibeDisplay_1"><appear>
          <rect fill="none" stroke="#000000" x="100" y="40" width="220" height="180"/>
          <circ-port height="8" width="8" pin="140,80" x="96" y="96"/>
          <circ-anchor facing="east" height="6" width="6" x="97" y="97"/>
        </appear>
        <comp lib="w" loc="(140,80)" name="Pin"><a name="label" val="D0"/></comp>
        </circuit></project>"##;
    let revision = |text: &str| {
        Document::from_bytes("board.circ".into(), None, text.as_bytes().to_vec(), false)
            .unwrap()
            .snapshot()
    };
    let check = |text: &str| trial_start(revision(text), "main".into());
    check(xml).unwrap();
    let pressed = |text: &str| {
        let mut sim = Clocked::for_run(&revision(text), "main", None, &BTreeMap::new()).unwrap();
        sim.button(&[], "c100_100", true).unwrap();
        let image = sim.display_image(&[], "c200_100").unwrap().unwrap();
        image[0].as_ref().and_then(|value| value.number())
    };
    assert_eq!(pressed(xml), Some(1));
    // A floating display input does not prevent startup or imply a driven signal.
    let open = xml.replace(r#"<wire from="(100,100)" to="(200,100)"/>"#, "");
    check(&open).unwrap();
    assert_eq!(pressed(&open), None);
    let clock = r#"<comp lib="w" name="Clock" loc="(320,360)"/></circuit>"#;
    check(&xml.replacen("</circuit>", clock, 1)).unwrap();
    assert!(check(&xml.replace("Button", "UnknownPart")).is_err());
    let mismatch = xml.replace(
        r#"<a name="label" val="D0"/>"#,
        r#"<a name="width" val="2"/>"#,
    );
    assert!(check(&mismatch).is_err());
    for external in ["jar#extra.jar#Parts", "file#extra.circ"] {
        let added = format!(r#"<lib name="x" desc="{external}"/><main "#);
        assert_eq!(
            check(&xml.replace("<main ", &added)).unwrap_err(),
            "外部组件库不自动试运行"
        );
    }
}
