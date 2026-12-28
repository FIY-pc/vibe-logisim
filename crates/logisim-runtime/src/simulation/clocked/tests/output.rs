use super::*;
use vibe_circuit_document::Edit;

const BASE: &str = r##"<project source="2.15.0.2.exe" version="1.0">
    <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/>
    <lib name="g" desc="#Gates"/><lib name="a" desc="#Arithmetic"/>
    <main name="main"/><circuit name="main">"##;
const REG: &str = r#"
    <comp lib="m" name="Register" loc="(230,120)">
        <a name="width" val="8"/><a name="trigger" val="rising"/><a name="Select" val="low"/>
    </comp>
    <comp lib="w" name="Pin" loc="(200,120)"><a name="width" val="8"/><a name="tristate" val="false"/></comp>
    <comp lib="w" name="Pin" loc="(210,140)"><a name="tristate" val="false"/></comp>
    <wire from="(230,120)" to="(400,120)"/>
    <comp lib="g" name="AND Gate" loc="(450,140)">
        <a name="width" val="8"/><a name="inputs" val="2"/><a name="size" val="50"/>
    </comp>
    <comp lib="w" name="Constant" loc="(360,160)">
        <a name="width" val="8"/><a name="value" val="0x7f"/>
    </comp>
    <wire from="(360,160)" to="(400,160)"/>
    <wire from="(450,140)" to="(510,140)"/>
    <comp lib="w" name="Probe" loc="(510,140)"/>"#;

fn doc(body: &str) -> Document {
    let xml = format!("{BASE}{body}</circuit></project>");
    Document::from_bytes("test.circ".into(), None, xml.into_bytes(), true).unwrap()
}
fn change(
    doc: &mut Document,
    sheet: &str,
    id: &str,
    attr: &str,
    value: &str,
) -> Option<OutputChange> {
    let before = doc.snapshot();
    doc.edit(
        &doc.revision(),
        sheet,
        Edit::Attributes {
            id: id.into(),
            values: BTreeMap::from([(attr.into(), value.into())]),
        },
    )
    .unwrap();
    OutputChange::prepare(&before, &doc.snapshot(), "main", None)
}
fn number(s: &Session, id: &str) -> u32 {
    s.machines[LAUNCH]
        .sim
        .port(&[], id, 0)
        .unwrap()
        .number()
        .unwrap()
}

#[test]
fn a_high_clock_does_not_capture_the_new_input_on_change_undo_or_redo() {
    let mut d = doc(REG);
    let mut s = Session::new(
        Clocked::compile(&d.snapshot(), "main", None).unwrap(),
        100.,
        d.snapshot(),
        None,
    );
    let sheets = [d.snapshot().circuit_view("main").unwrap().unwrap()];
    s.machines[LAUNCH].sim.set("c200_120", 0xc7).unwrap();
    s.machines[LAUNCH].sim.set("c210_140", 1).unwrap();
    s.machines[LAUNCH].sim.set("c200_120", 0x12).unwrap();
    assert_eq!(number(&s, "c510_140"), 0x47);
    s.command(
        &Command::Trace {
            signals: vec![TraceKey {
                component_id: "c510_140".into(),
                port: 0,
            }],
        },
        &sheets,
    )
    .unwrap();
    let mut trace = s.frame(&sheets).trace.unwrap().id;
    for (index, y) in [0xc7, 0x47, 0xc7].into_iter().enumerate() {
        let before = d.snapshot();
        let update = match index {
            0 => change(&mut d, "main", "c360_160", "value", "0xff").unwrap(),
            _ => {
                if index == 1 {
                    d.undo(&d.revision()).unwrap();
                } else {
                    d.redo(&d.revision()).unwrap();
                }
                OutputChange::prepare(&before, &d.snapshot(), "main", None).unwrap()
            }
        };
        assert!(s.revise_outputs(update));
        assert_eq!(number(&s, "c230_120"), 0xc7);
        assert_eq!(number(&s, "c510_140"), y);
        let frame = s.frame(&sheets);
        assert!(frame.full && frame.clock.ticks == 0);
        let next = frame.trace.unwrap();
        assert_ne!(next.id, trace);
        assert_eq!(next.total, 1);
        assert_eq!(next.samples[0].values, [format!("{y:08b}")]);
        trace = next.id;
    }
    s.machines[LAUNCH].sim.set("c210_140", 0).unwrap();
    s.machines[LAUNCH].sim.set("c210_140", 1).unwrap();
    assert_eq!(number(&s, "c510_140"), 0x12);
}

#[test]
fn repeated_occurrences_are_checked_beyond_the_definition_boundary() {
    let body = r#"
      <comp name="mask" loc="(200,100)"/>
      <comp name="mask" loc="(200,160)"/>
      <wire from="(200,100)" to="(330,100)"/>
      <wire from="(200,160)" to="(330,160)"/>
      <comp lib="w" name="Probe" loc="(330,100)"/>
      <comp lib="w" name="Probe" loc="(330,160)"/>
      </circuit><circuit name="mask"><appear>
        <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
        <circ-port pin="110,70" x="95" y="95" width="10" height="10"/></appear>
        <comp lib="w" name="Constant" loc="(40,70)"><a name="value" val="0x0"/></comp>
        <comp lib="w" name="Pin" loc="(110,70)"><a name="output" val="true"/></comp>
        <wire from="(40,70)" to="(110,70)"/>"#;
    let update = |d: &mut Document| change(d, "mask", "c40_70", "value", "0x1");
    let mut d = doc(body);
    let mut run = Session::new(
        Clocked::compile(&d.snapshot(), "main", None).unwrap(),
        100.,
        d.snapshot(),
        None,
    );
    assert!(run.revise_outputs(update(&mut d).unwrap()));
    assert_eq!(number(&run, "c330_100"), 1);
    assert_eq!(number(&run, "c330_160"), 1);
    // A seemingly passive second monitor shares the register's reset.
    let mut other=doc(&body.replacen("</circuit>", r#"
      <comp lib="m" name="Register" loc="(340,240)"><a name="width" val="8"/><a name="trigger" val="rising"/><a name="Select" val="low"/></comp>
      <wire from="(330,160)" to="(330,260)"/>
      </circuit>"#,1));
    Clocked::compile(&other.snapshot(), "main", None).unwrap();
    assert!(update(&mut other).is_none());
}

#[test]
fn reject_even_a_dormant_path_to_storage_and_unproven_changes() {
    let mut d = doc(&format!(
        r#"{REG}
      <comp lib="m" name="Register" loc="(630,140)"><a name="width" val="8"/><a name="trigger" val="rising"/><a name="Select" val="low"/></comp>
      <wire from="(510,140)" to="(600,140)"/>"#
    ));
    Clocked::compile(&d.snapshot(), "main", None).unwrap();
    assert!(change(&mut d, "main", "c360_160", "value", "0xff").is_none());
    for (id, key, value) in [
        ("c230_120", "trigger", "falling"),
        ("c360_160", "width", "16"),
        ("c200_120", "label", "Data"),
        ("c360_160", "label", "mask"),
    ] {
        assert!(change(&mut doc(REG), "main", id, key, value).is_none())
    }
}

#[test]
fn ram_and_its_high_clock_phase_survive_a_readout_edit() {
    let body = String::from_utf8(source().bytes().to_vec())
        .unwrap()
        .replace(
            "</circuit>",
            r#"
        <comp lib="w" name="Constant" loc="(430,180)"><a name="value" val="0x1"/></comp>
        <comp lib="w" name="Probe" loc="(490,180)"/>
        <wire from="(430,180)" to="(490,180)"/></circuit>"#,
        );
    let mut d = Document::from_bytes("test.circ".into(), None, body.into_bytes(), true).unwrap();
    let start = d.snapshot();
    let sheets = [start.circuit_view("main").unwrap().unwrap()];
    let mut s = Session::new(
        Clocked::compile(&start, "main", None).unwrap(),
        32.,
        start.clone(),
        None,
    );
    s.machines[LAUNCH]
        .sim
        .set_inputs(&[
            ("c160_100", 3),
            ("c160_120", 0xa5),
            ("c210_140", 1),
            ("c190_140", 1),
        ])
        .unwrap();
    s.command(
        &Command::Trace {
            signals: vec![TraceKey {
                component_id: CLK.into(),
                port: 0,
            }],
        },
        &sheets,
    )
    .unwrap();
    s.ticks(1).unwrap();
    let first = s.frame(&sheets).trace.unwrap();
    s.machines[LAUNCH].sim.set("c160_120", 0x12).unwrap();
    assert_eq!(s.machines[LAUNCH].sim.memory(&[], RAM, 3), Some(0xa5));
    assert!(s.revise_outputs(change(&mut d, "main", "c430_180", "value", "0x0").unwrap()));
    let frame = s.frame(&sheets);
    assert_eq!(frame.clock.ticks, 1);
    assert!(frame.trace.is_none());
    assert_eq!(number(&s, "c490_180"), 0);
    assert_eq!(s.machines[LAUNCH].sim.memory(&[], RAM, 3), Some(0xa5));
    s.ticks(1).unwrap();
    assert_eq!(s.machines[LAUNCH].sim.memory(&[], RAM, 3), Some(0xa5));
    s.ticks(1).unwrap();
    assert_eq!(s.machines[LAUNCH].sim.memory(&[], RAM, 3), Some(0x12));
    let next = s.frame(&sheets).trace.unwrap();
    assert_eq!(first.id, next.id);
    assert_eq!(next.total, 4);
}

#[test]
fn readout_function_changes_use_current_inputs() {
    let mut d = doc(r#"
        <comp lib="w" name="Constant" loc="(160,100)"><a name="width" val="4"/><a name="value" val="0x8"/></comp>
        <comp lib="w" name="Bit Extender" loc="(200,100)"><a name="in_width" val="4"/><a name="out_width" val="8"/><a name="type" val="zero"/></comp>
        <wire from="(200,100)" to="(260,100)"/><comp lib="w" name="Probe" loc="(260,100)"/>
        <comp lib="w" name="Constant" loc="(160,190)"><a name="width" val="8"/><a name="value" val="0x80"/></comp>
        <comp lib="w" name="Constant" loc="(160,210)"><a name="width" val="3"/><a name="value" val="0x1"/></comp>
        <comp lib="a" name="Shifter" loc="(200,200)"><a name="width" val="8"/><a name="shift" val="lr"/></comp>
        <wire from="(200,200)" to="(260,200)"/><comp lib="w" name="Probe" loc="(260,200)"/>
        <comp lib="w" name="Constant" loc="(160,290)"><a name="width" val="8"/><a name="value" val="0x80"/></comp>
        <comp lib="w" name="Constant" loc="(160,310)"><a name="width" val="8"/><a name="value" val="0x01"/></comp>
        <comp lib="a" name="Comparator" loc="(200,300)"><a name="width" val="8"/><a name="mode" val="unsigned"/></comp>
        <wire from="(200,290)" to="(260,290)"/><comp lib="w" name="Probe" loc="(260,290)"/>
        <wire from="(200,300)" to="(260,300)"/><comp lib="w" name="Probe" loc="(260,300)"/>
        <wire from="(200,310)" to="(260,310)"/><comp lib="w" name="Probe" loc="(260,310)"/>
        <comp lib="w" name="Constant" loc="(160,390)"/><comp lib="w" name="Constant" loc="(160,400)"/>
        <comp lib="w" name="Constant" loc="(160,410)"/>
        <comp lib="g" name="XOR Gate" loc="(200,400)"><a name="inputs" val="3"/><a name="size" val="30"/><a name="xor" val="odd"/></comp>
        <wire from="(200,400)" to="(260,400)"/><comp lib="w" name="Probe" loc="(260,400)"/>"#);
    let mut run = Session::new(
        Clocked::compile(&d.snapshot(), "main", None).unwrap(),
        100.,
        d.snapshot(),
        None,
    );
    for (device, key, setting, probe, from, to) in [
        ("c200_100", "type", "sign", "c260_100", 8, 0xf8),
        ("c200_200", "shift", "ar", "c260_200", 0x40, 0xc0),
        ("c200_300", "mode", "twosComplement", "c260_290", 1, 0),
        ("c200_400", "xor", "1", "c260_400", 1, 0),
    ] {
        assert_eq!(number(&run, probe), from, "before {device}");
        assert!(run.revise_outputs(change(&mut d, "main", device, key, setting).unwrap()));
        assert_eq!(number(&run, probe), to, "after {device}");
    }
    assert!(change(&mut d, "main", "c200_400", "xor", "invalid").is_none());
}

#[test]
fn a_probe_does_not_make_a_shared_or_feedback_bus_safe() {
    let mask = |d: &mut Document| change(d, "main", "c360_160", "value", "0xff");
    for branch in [
        r#"<comp lib="w" name="Constant" loc="(540,140)"><a name="width" val="8"/></comp>
           <wire from="(510,140)" to="(540,140)"/>"#,
        r#"<comp lib="w" name="Splitter" loc="(570,140)">
              <a name="incoming" val="8"/><a name="fanout" val="1"/><a name="appear" val="center"/>
              <a name="bit0" val="0"/><a name="bit1" val="none"/><a name="bit2" val="none"/><a name="bit3" val="none"/>
              <a name="bit4" val="none"/><a name="bit5" val="none"/><a name="bit6" val="none"/><a name="bit7" val="none"/>
           </comp><wire from="(510,140)" to="(570,140)"/>"#,
        r#"<comp lib="g" name="OR Gate" loc="(650,160)"><a name="width" val="8"/><a name="inputs" val="2"/><a name="size" val="50"/></comp>
           <wire from="(510,140)" to="(600,140)"/><wire from="(650,160)" to="(680,160)"/>
           <wire from="(680,160)" to="(680,180)"/><wire from="(600,180)" to="(680,180)"/>"#,
        r#"<comp lib="w" name="Tunnel" loc="(560,140)"><a name="width" val="8"/><a name="label" val="T"/></comp>
           <wire from="(510,140)" to="(560,140)"/>
           <comp lib="w" name="Tunnel" loc="(160,310)"><a name="width" val="8"/><a name="label" val="T"/></comp>
           <wire from="(160,310)" to="(200,310)"/>
           <comp lib="m" name="Register" loc="(230,310)"><a name="width" val="8"/><a name="trigger" val="rising"/><a name="Select" val="low"/></comp>"#,
    ] {
        let mut d = doc(&format!("{REG}{branch}"));
        // This must be decided before the live solver ever sees a new graph.
        assert!(mask(&mut d).is_none());
    }
    let mut dangling = doc(REG.split("<comp lib=\"w\" name=\"Probe\"").next().unwrap());
    assert!(mask(&mut dangling).is_none());
}
