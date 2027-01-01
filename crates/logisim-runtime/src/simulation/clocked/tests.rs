mod mouse;
mod output;
mod roots;
mod vram;

use super::super::model::TraceKey;
use super::*;
use vibe_circuit_document::Document;

const RAM: &str = "c300_100";
const CLK: &str = "c230_140";

fn source() -> Revision {
    let xml=br##"<project source="2.15.0.2.exe" version="1.0">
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
        </circuit></project>"##;
    Document::from_bytes("test.circ".into(), None, xml.to_vec(), true)
        .unwrap()
        .snapshot()
}

fn session() -> (Session, Vec<Circuit>) {
    let revision = source();
    let pins = [
        ("c160_100", "0011"),
        ("c160_120", "10100101"),
        ("c210_140", "1"),
        ("c190_140", "1"),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), v.to_owned()))
    .collect();
    let sim = Clocked::with_inputs(&revision, "main", None, &pins).unwrap();
    (
        Session::new(sim, 4096., revision.clone(), None),
        vec![revision.circuit_view("main").unwrap().unwrap()],
    )
}

#[test]
fn storage_survives_rejected_commands_and_mirroring() {
    let (mut s, sheets) = session();
    assert_eq!(s.machines[LAUNCH].sim.memory(&[], RAM, 3), Some(0));
    let command = |s: &mut Session, c| s.apply(&Action::Command(c), &sheets);
    command(&mut s, Command::Tick).unwrap();
    command(
        &mut s,
        Command::Memory {
            component_id: RAM.into(),
            offset: 3,
            count: 128,
        },
    )
    .unwrap();
    let first = s.frame(&sheets);
    let page = first.memory.unwrap();
    assert_eq!(page.words.len(), 13);
    assert_eq!(page.words[0], 0xa5);
    for c in [
        Command::Step,
        Command::TogglePropagation,
        Command::MemoryWrite {
            component_id: RAM.into(),
            offset: 3,
            count: 1,
            address: 3,
            expected: 0,
            value: 77,
        },
        Command::Configure {
            frequency: Some(0.),
            automatic: None,
        },
    ] {
        command(&mut s, c).unwrap_err();
    }
    s.apply(&Action::Mirror(Some(vec![])), &sheets).unwrap();
    let next = s.frame(&sheets);
    assert_eq!(next.command_sequence, 3);
    assert_eq!(next.clock, first.clock);
    assert!(next.mirror.unwrap().full);
    assert_eq!(next.memory.unwrap(), page);
    command(&mut s, Command::Reset).unwrap();
    let reset = s.frame(&sheets);
    assert_eq!(reset.clock.ticks, 0);
    assert_eq!(reset.memory.unwrap().words[0], 0);
    assert_eq!(s.machines[LAUNCH].sim.input("c160_120"), Some(0));
}

#[test]
fn trace_records_every_edge_when_screens_are_batched() {
    let (mut s, sheets) = session();
    let key = TraceKey {
        component_id: CLK.into(),
        port: 0,
    };
    s.command(
        &Command::Trace {
            signals: vec![key.clone()],
        },
        &sheets,
    )
    .unwrap();
    let trace = s.frame(&sheets).trace.unwrap();
    assert_eq!(trace.samples[0].tick, 0);
    assert!(
        s.command(
            &Command::Trace {
                signals: vec![key.clone(), key]
            },
            &sheets
        )
        .is_err()
    );
    s.ticks(300).unwrap();
    let edges = s.frame(&sheets).trace.unwrap();
    assert_eq!(trace.id, edges.id);
    assert_eq!(edges.samples.len(), 300);
    for (i, sample) in edges.samples.iter().enumerate() {
        assert_eq!(sample.tick, i as u64 + 1);
        assert_eq!(sample.values[0], if i % 2 == 0 { "1" } else { "0" });
    }
    s.ticks(300).unwrap();
    let tail = s.frame(&sheets).trace.unwrap();
    assert_eq!((tail.total, tail.dropped), (601, 89));
    s.command(&Command::TraceStop, &sheets).unwrap();
    s.command(&Command::Reset, &sheets).unwrap();
    let reset = s.frame(&sheets).trace.unwrap();
    assert!(reset.full && !reset.recording && reset.samples.is_empty());
    assert_eq!(reset.signals, trace.signals);
}

#[test]
fn displays_capture_invisible_instances_and_emit_latched_only_changes() {
    use vibe_circuit_document::{
        Edit, Point,
        display::{KEY, LEGACY_KEY},
    };
    let xml = br##"<project source="2.15.0.2.exe" version="1.0">
        <lib name="w" desc="#Wiring"/><main name="main"/>
        <circuit name="main">
            <comp lib="w" name="Clock" loc="(100,100)"/>
            <comp lib="w" name="Clock" loc="(100,120)"><a name="lowDuration" val="2"/></comp>
            <comp lib="w" name="Pin" loc="(100,140)"><a name="width" val="4"/><a name="tristate" val="false"/></comp>
            <comp name="cell" loc="(200,100)"/>
            <wire from="(100,100)" to="(200,100)"/>
            <wire from="(100,120)" to="(200,120)"/>
            <wire from="(100,140)" to="(200,140)"/>
            <comp lib="w" name="Ground" loc="(100,300)"/>
            <comp lib="w" name="Power" loc="(100,320)"/>
            <comp lib="w" name="Constant" loc="(100,340)"><a name="width" val="4"/><a name="value" val="0x9"/></comp>
            <comp name="cell" loc="(200,300)"/>
            <wire from="(100,300)" to="(200,300)"/>
            <wire from="(100,320)" to="(200,320)"/>
            <wire from="(100,340)" to="(200,340)"/>
        </circuit>
        <circuit name="cell">
            <appear>
                <circ-port x="96" y="96" width="8" height="8" pin="100,100"/>
                <circ-port x="96" y="116" width="8" height="8" pin="100,120"/>
                <circ-port x="96" y="136" width="8" height="8" pin="100,140"/>
                <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
            </appear>
            <comp lib="w" name="Pin" loc="(100,100)"/>
            <comp lib="w" name="Pin" loc="(100,120)"/>
            <comp lib="w" name="Pin" loc="(100,140)"><a name="width" val="4"/></comp>
            <wire from="(100,100)" to="(400,100)"/>
            <wire from="(100,120)" to="(400,120)"/>
            <wire from="(100,140)" to="(400,140)"/>
        </circuit>
    </project>"##;
    let mut doc = Document::from_bytes("dual.circ".into(), None, xml.to_vec(), true).unwrap();
    let definition = serde_json::json!({
        "version":1, "size":[320,180], "layers":[],
        "inputs":[{"name":"D","width":1},{"name":"Sync","width":1},{"name":"Q","width":4},{"name":"Loose","width":1}],
        "update":{"onChange":"Sync"}
    });
    doc.edit(
        &doc.revision(),
        "cell",
        Edit::Place {
            name: "VibeDisplay_1_1_4_1".into(),
            library: None,
            location: Point { x: 400, y: 100 },
            attributes: BTreeMap::from([(KEY.into(), definition.to_string())]),
        },
    )
    .unwrap();
    check_display(&doc);
    let legacy = std::str::from_utf8(doc.bytes())
        .unwrap()
        .replace(KEY, LEGACY_KEY);
    let legacy = Document::from_bytes("old.circ".into(), None, legacy.into_bytes(), true).unwrap();
    check_display(&legacy);
}

fn check_display(doc: &Document) {
    let sheets = doc.view().unwrap().circuits;
    let mut s = Session::new(
        Clocked::compile(&doc.snapshot(), "main", None).unwrap(),
        4096.,
        doc.snapshot(),
        None,
    );
    let display = |parts: &[(String, super::super::model::LiveComponent)]| {
        parts
            .iter()
            .find(|(id, _)| id == "c400_100")
            .unwrap()
            .1
            .clone()
    };
    let image = |d: &str, sync: &str, q: &str| {
        Some(vec![
            Some(d.into()),
            Some(sync.into()),
            Some(q.into()),
            None,
        ])
    };
    s.machines[LAUNCH].sim.set("c100_140", 5).unwrap();
    s.ticks(4).unwrap();
    s.machines[LAUNCH].sim.set("c100_140", 7).unwrap();
    let focus = |id: &str| Action::Navigate {
        path: vec![id.into()],
        keep_trace: true,
    };
    s.apply(&focus("c200_100"), &sheets).unwrap();
    s.apply(&Action::Mirror(Some(vec!["c200_300".into()])), &sheets)
        .unwrap();
    let frame = s.frame(&sheets);
    assert_eq!(display(&frame.components).display, image("1", "0", "0101"));
    assert_eq!(
        display(&frame.mirror.unwrap().components).display,
        image("0", "1", "1001")
    );
    // The first instance sees the fast clock. The same pin on its
    // sibling is grounded, so sampling the focused instance would fail.
    s.command(
        &Command::Trace {
            signals: vec![TraceKey {
                component_id: "c100_100".into(),
                port: 0,
            }],
        },
        &sheets,
    )
    .unwrap();
    let trace = s.frame(&sheets).trace.unwrap();
    s.apply(&focus("c200_300"), &sheets).unwrap();
    s.ticks(1).unwrap();
    let hidden = s.frame(&sheets);
    assert!(hidden.trace_hidden);
    let delta = hidden.trace.unwrap();
    assert_eq!(delta.id, trace.id);
    assert_eq!(delta.samples[0].values, ["1"]);
    s.command(&Command::Reset, &sheets).unwrap();
    let reset = s.frame(&sheets);
    assert!(reset.trace_hidden);
    assert_ne!(reset.trace.unwrap().id, trace.id);
    s.apply(&focus("c200_100"), &sheets).unwrap();
    let frame = s.frame(&sheets);
    assert!(!frame.trace_hidden);
    let initial = display(&frame.components);
    assert_eq!(initial.display, image("0", "0", "0000"));
    // The fast clock toggles every tick. Sync rises at 2 and falls at 3.
    // At 4 both wires have returned to 0 but D was high when Sync fell.
    s.ticks(4).unwrap();
    let after = display(&s.frame(&sheets).components);
    assert_eq!(after.ports, initial.ports);
    assert_eq!(after.display, image("1", "0", "0000"));
    s.ticks(32).unwrap();
    let frame = s.frame(&sheets);
    assert_eq!(display(&frame.components).display, image("0", "0", "0000"));
    s.command(&Command::Reset, &sheets).unwrap();
    assert_eq!(
        s.machines[LAUNCH]
            .sim
            .received(&["c200_100".into()], "c400_100")
            .unwrap()[0]
            .unwrap()
            .number(),
        Some(0)
    );
}

#[test]
fn mouse_drives_four_native_pins_without_packing_or_clocking() {
    let xml = br##"<project source="2.15.0.2.exe" version="1.0">
        <lib name="w" desc="#Wiring"/><main name="main"/><circuit name="main">
        <comp lib="w" name="Pin" loc="(300,100)"><a name="width" val="32"/><a name="tristate" val="false"/>
            <a name="vibeMouse">{"version":1,"role":"x","maxX":4294967295,"maxY":1}</a></comp>
        <comp lib="w" name="Pin" loc="(300,130)"><a name="tristate" val="false"/>
            <a name="vibeMouse">{"version":1,"role":"y"}</a></comp>
        <comp lib="w" name="Pin" loc="(300,160)"><a name="width" val="5"/><a name="tristate" val="false"/>
            <a name="vibeMouse">{"version":1,"role":"buttons"}</a></comp>
        <comp lib="w" name="Pin" loc="(300,190)"><a name="tristate" val="false"/>
            <a name="vibeMouse">{"version":1,"role":"valid"}</a></comp>
        </circuit></project>"##;
    let doc = Document::from_bytes("input.circ".into(), None, xml.to_vec(), true).unwrap();
    let sheets = doc.view().unwrap().circuits;
    let sim = Clocked::with_inputs(&doc.snapshot(), "main", None, &BTreeMap::new()).unwrap();
    let mut s = Session::new(sim, 16., doc.snapshot(), None);
    let values = BTreeMap::from([
        ("c300_100".to_owned(), "1".repeat(32)),
        ("c300_130".to_owned(), "1".into()),
        ("c300_160".to_owned(), "10101".into()),
        ("c300_190".to_owned(), "1".into()),
    ]);
    s.command(
        &Command::Peripheral {
            generation: 0,
            display: String::new(),
            commit: String::new(),
            pins: values.keys().cloned().collect(),
        },
        &sheets,
    )
    .unwrap();
    s.command(
        &Command::Drive {
            generation: 1,
            values: values.clone(),
        },
        &sheets,
    )
    .unwrap();
    let frame = s.frame(&sheets);
    assert_eq!(frame.clock.ticks, 0);
    for (id, bits) in values {
        assert_eq!(frame.peripheral.pins[&id].bits, Some(bits));
    }
}
