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
        Session::new(sim, 4096.),
        vec![revision.circuit_view("main").unwrap().unwrap()],
    )
}

#[test]
fn storage_survives_rejected_commands_and_mirroring() {
    let (mut s, sheets) = session();
    assert_eq!(s.sim.memory(&[], RAM, 3), Some(0));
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
    assert_eq!(s.sim.input("c160_120"), Some(0));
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
