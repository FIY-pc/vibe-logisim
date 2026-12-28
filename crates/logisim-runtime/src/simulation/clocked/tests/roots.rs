use super::*;
use crate::simulation::protocol::View;

fn setup() -> (Session, Vec<Circuit>) {
    // The two counters and buttons deliberately have identical component IDs.
    let lane = r#"
        <comp lib="w" name="Clock" loc="(280,220)"/>
        <comp lib="m" name="Counter" loc="(300,200)">
          <a name="width" val="4"/><a name="max" val="0xf"/>
        </comp>
        <comp lib="i" name="Button" loc="(420,120)"/>
        <comp lib="w" name="Pin" loc="(120,100)">
          <a name="width" val="3"/><a name="tristate" val="true"/>
        </comp>"#;
    let xml = format!(
        r##"<project source="2.16.2.2" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/>
        <lib name="i" desc="#I/O"/><main name="main"/>
        <circuit name="main">{lane}</circuit>
        <circuit name="aux">{lane}</circuit>
        <circuit name="draft"><comp lib="i" name="Keyboard" loc="(100,200)"><a name="label" val="keys"/></comp></circuit>
        <circuit name="unused"/>
        </project>"##
    );
    let revision = Document::from_bytes("test.circ".into(), None, xml.into_bytes(), true)
        .unwrap()
        .snapshot();
    let sheets = ["main", "aux", "draft", "unused"]
        .into_iter()
        .map(|name| revision.circuit_view(name).unwrap().unwrap())
        .collect();
    let sim = Clocked::compile_checked(&revision, "main").unwrap();
    (Session::new(sim, 512., revision, None), sheets)
}

fn independent(root: &str, view: View) -> Action {
    Action::Independent {
        root: root.into(),
        path: vec![],
        view,
    }
}

fn count(s: &Session, index: usize) -> u32 {
    s.machines[index]
        .sim
        .port(&[], "c300_200", 0)
        .unwrap()
        .number()
        .unwrap()
}

#[tokio::test]
async fn opening_a_late_root_does_not_replay_or_double_its_clock() {
    let (mut s, sheets) = setup();
    assert_eq!(s.machines.len(), 1);
    s.ticks(3).unwrap();
    let mirror = independent("aux", View::Mirror);
    s.open_root(&mirror).await.unwrap();
    s.apply(&mirror, &sheets).unwrap();
    assert_eq!((count(&s, 0), count(&s, 1)), (2, 0));
    let frame = s.frame(&sheets);
    assert!(frame.root_circuit.is_none());
    assert_eq!(frame.mirror.unwrap().root_circuit.as_deref(), Some("aux"));
    s.ticks(2).unwrap();
    assert_eq!((count(&s, 0), count(&s, 1)), (3, 1));
    let focus = independent("aux", View::Focus);
    s.open_root(&focus).await.unwrap();
    s.apply(&focus, &sheets).unwrap();
    s.ticks(2).unwrap();
    assert_eq!((count(&s, 0), count(&s, 1)), (4, 2));
    assert_eq!(s.machines.len(), 2);
    s.apply(
        &Action::Navigate {
            path: vec![],
            keep_trace: true,
        },
        &sheets,
    )
    .unwrap();
    s.apply(&Action::Mirror(None), &sheets).unwrap();
    s.ticks(4).unwrap();
    assert_eq!((count(&s, 0), count(&s, 1)), (6, 2));
    s.apply(&mirror, &sheets).unwrap();
    s.ticks(1).unwrap();
    assert_eq!((count(&s, 0), count(&s, 1)), (6, 3));
    s.command(&Command::Reset, &sheets).unwrap();
    assert_eq!((count(&s, 0), count(&s, 1)), (0, 0));
}

#[tokio::test]
async fn rejected_root_keeps_the_original_phase_and_selection() {
    let (mut s, sheets) = setup();
    s.apply(&Action::Command(Command::Tick), &sheets).unwrap();
    let before = s.frame(&sheets);
    let invalid = independent("draft", View::Mirror);
    let error = s.open_root(&invalid).await.unwrap_err();
    assert_eq!(error.code, Code::InputNotOperable);
    assert_eq!(error.message.matches("draft").count(), 1);
    assert!(error.message.contains("键盘「keys」（100, 200）"));
    assert!(error.message.contains("原版"));
    assert!(!error.message.contains("仿真引擎"));
    let target = error.fallback_target.unwrap();
    assert_eq!(target.document_id, s.source.document());
    assert_eq!(target.revision, s.source.revision());
    assert_eq!(target.root_circuit, "draft");
    assert_eq!(target.circuit, "draft");
    assert_eq!(target.component_id, "c100_200");
    assert!(target.reason.contains("键盘"));
    let after = s.frame(&sheets);
    assert!(after.mirror.is_none());
    assert_eq!(after.clock, before.clock);
    assert_eq!(after.command_sequence, before.command_sequence);
    assert_eq!(s.machines.len(), 1);
    s.ticks(2).unwrap();
    assert_eq!(count(&s, 0), 2);
}

#[tokio::test]
async fn hidden_trace_and_pressed_buttons_follow_their_own_root() {
    let (mut s, sheets) = setup();
    let mirror = independent("aux", View::Mirror);
    s.open_root(&mirror).await.unwrap();
    s.apply(&mirror, &sheets).unwrap();
    s.command(
        &Command::Button {
            component_id: "c420_120".into(),
            value: ButtonValue::Pressed,
        },
        &sheets,
    )
    .unwrap();
    let button = |s: &Session, i: usize| {
        s.machines[i]
            .sim
            .port(&[], "c420_120", 0)
            .unwrap()
            .number()
            .unwrap()
    };
    assert_eq!((button(&s, 0), button(&s, 1)), (1, 0));
    s.command(
        &Command::Trace {
            signals: vec![TraceKey {
                component_id: "c300_200".into(),
                port: 0,
            }],
        },
        &sheets,
    )
    .unwrap();
    let recorded = s.frame(&sheets).trace.unwrap();
    s.apply(&independent("aux", View::Focus), &sheets).unwrap();
    assert_eq!((button(&s, 0), button(&s, 1)), (0, 0));
    s.ticks(2).unwrap();
    let frame = s.frame(&sheets);
    assert_eq!(frame.root_circuit.as_deref(), Some("aux"));
    assert!(frame.trace_hidden);
    let append = frame.trace.unwrap();
    assert_eq!(append.id, recorded.id);
    assert_eq!(append.samples.last().unwrap().values, ["0001"]);
    s.apply(
        &Action::Navigate {
            path: vec![],
            keep_trace: true,
        },
        &sheets,
    )
    .unwrap();
    s.command(&Command::TraceStop, &sheets).unwrap();
    assert!(!s.frame(&sheets).trace.unwrap().recording);
    s.ticks(3).unwrap();
    assert!(s.frame(&sheets).trace.is_none());
}

#[test]
fn a_multi_bit_input_keeps_undriven_bits_until_they_are_changed() {
    let (mut s, _) = setup();
    let sim = &mut s.machines[0].sim;
    let id = "c120_100";
    sim.set_bits(id, "x01").unwrap().unwrap();
    assert_eq!(sim.input_value(id).unwrap().binary().to_lowercase(), "x01");
    sim.toggle_bit(id, 0).unwrap();
    assert_eq!(sim.input_value(id).unwrap().binary().to_lowercase(), "x0x");
    assert!(sim.set_bits(id, "01-").is_none());
    assert_eq!(sim.input_value(id).unwrap().binary().to_lowercase(), "x0x");
    sim.set_bits(id, "010").unwrap().unwrap();
    assert_eq!(sim.input(id), Some(2));
}

#[test]
fn panel_can_set_and_invert_individual_three_state_bits_without_reading_the_bus() {
    let (mut s, sheets) = setup();
    let id = "c120_100";
    let sim = &mut s.machines[0].sim;
    s.panel
        .bind(sim, &sheets[0], 0, "", "", &[id.into()], 0)
        .unwrap();
    for (command, expected) in [("x10", "x10"), ("!!x", "10x"), ("!1!", "011")] {
        let changes = s
            .panel
            .drive(sim, 1, &BTreeMap::from([(id.into(), command.into())]))
            .unwrap();
        sim.set_drives(changes).unwrap();
        assert_eq!(
            s.panel.snapshot(sim, 0).pins[id].bits.as_deref(),
            Some(expected)
        );
    }
}

#[test]
fn a_queued_pause_does_not_consume_another_maximum_batch() {
    let (mut s, _) = setup();
    s.clock.frequency = 1e9;
    s.timer = Some(Playback::new(
        Instant::now() - std::time::Duration::from_millis(5),
        1e9,
    ));
    s.clock.running = true;
    assert!(s.advance(true).unwrap());
    assert_eq!(s.clock.ticks, 1);
    s.running(false);
    assert!(!s.advance(false).unwrap());
    assert_eq!(s.clock.ticks, 1);
}

#[test]
fn storage_and_nested_issues_keep_document_keys() {
    for (device, reason) in [("Register", "时钟"), ("Keyboard", "键盘")] {
        let xml = format!(
            r##"<project source="2.16.2.2" version="1.0">
            <lib name="m" desc="#Memory"/><lib name="i" desc="#I/O"/><main name="main"/>
            <circuit name="main"><comp name="child" loc="(20,20)"/></circuit>
            <circuit name="child"><comp lib="{}" name="{device}" loc="(100,200)"/></circuit>
            </project>"##,
            if device == "Register" { "m" } else { "i" }
        );
        let source = Document::from_bytes("test.circ".into(), None, xml.into_bytes(), true)
            .unwrap()
            .snapshot();
        let error = Clocked::for_simulation(&source, "main", None, &BTreeMap::new())
            .err()
            .unwrap();
        let target = error.fallback_target.unwrap();
        assert_eq!(target.root_circuit, "main");
        assert_eq!(target.circuit, "child");
        assert_eq!(target.component_id, "c100_200");
        assert!(target.reason.contains(reason), "{}", target.reason);
    }
}
