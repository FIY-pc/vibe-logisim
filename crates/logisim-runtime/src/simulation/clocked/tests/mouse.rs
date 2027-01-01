use super::*;
use crate::simulation::protocol::View;

const PORTS: [&str; 4] = ["c100_100", "c100_130", "c100_160", "c100_190"];
const A: &str = "c500_100";
const B: &str = "c500_300";
const GROUP: &str = r#"
  <comp lib="w" name="Constant" loc="(100,100)">
    <a name="facing" val="east"/><a name="width" val="32"/><a name="value" val="0x0"/>
    <a name="vibeMouse">{"version":2,"role":"x","maxX":4294967295}</a></comp>
  <comp lib="w" name="Constant" loc="(100,130)">
    <a name="facing" val="east"/><a name="width" val="8"/><a name="value" val="0x0"/>
    <a name="vibeMouse">{"version":2,"role":"y"}</a></comp>
  <comp lib="w" name="Constant" loc="(100,160)">
    <a name="facing" val="east"/><a name="width" val="5"/><a name="value" val="0x0"/>
    <a name="vibeMouse">{"version":2,"role":"buttons"}</a></comp>
  <comp lib="w" name="Constant" loc="(100,190)">
    <a name="facing" val="east"/><a name="width" val="1"/><a name="value" val="0x0"/>
    <a name="vibeMouse">{"version":2,"role":"valid"}</a></comp>"#;

fn document(body: &str) -> Document {
    let xml = format!(
        r##"<project source="2.16.2.2" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/>
        <main name="main"/><circuit name="main">{body}</circuit></project>"##
    );
    Document::from_bytes("test.circ".into(), None, xml.into_bytes(), true).unwrap()
}

// Three identical groups, of which only the explicit X output reaches the parent.
fn board(facing: &str) -> Document {
    document(&format!(
        r#"{GROUP}
        <comp lib="w" name="Clock" loc="(350,100)"/>
        <comp name="cell" loc="(500,100)"/>
        <comp name="cell" loc="(500,300)"><a name="facing" val="{facing}"/></comp>
        </circuit><circuit name="cell">{GROUP}
        <comp lib="w" name="Pin" loc="(300,100)">
            <a name="width" val="32"/><a name="output" val="true"/>
            <a name="facing" val="west"/><a name="label" val="X"/></comp>
        <wire from="(100,100)" to="(300,100)"/>"#
    ))
}

fn setup(doc: Document) -> (Session, Vec<Circuit>) {
    let rev = doc.snapshot();
    let sim = Clocked::compile_checked(&rev, "main").unwrap();
    (
        Session::new(sim, 128., rev, None),
        doc.view().unwrap().circuits,
    )
}

fn read(sim: &Clocked, path: &[String]) -> [u32; 4] {
    PORTS.map(|id| sim.port(path, id, 0).unwrap().number().unwrap())
}

fn sample(root: &str, path: &[String], id: &str, values: [&str; 4]) -> Command {
    let [x, y, buttons, valid] = values.map(str::to_owned);
    Command::Mouse {
        root_circuit: root.into(),
        instance_path: path.to_vec(),
        component_id: id.into(),
        x,
        y,
        buttons,
        valid,
    }
}

fn navigate(path: &[String]) -> Action {
    Action::Navigate {
        path: path.to_vec(),
        keep_trace: true,
    }
}

#[test]
fn one_atomic_sample_reaches_only_the_focused_instance_and_its_wires() {
    let (mut s, sheets) = setup(board("east"));
    let a = [A.to_owned()];
    let b = [B.to_owned()];
    s.apply(&navigate(&a), &sheets).unwrap();
    s.command(&Command::Tick, &sheets).unwrap();
    s.command(
        &Command::Trace {
            signals: PORTS
                .map(|id| TraceKey {
                    component_id: id.into(),
                    port: 0,
                })
                .into(),
        },
        &sheets,
    )
    .unwrap();
    let bits = ["11111111111111111111111111111111", "10100101", "10101", "1"];
    let send = |s: &mut Session, c| s.apply(&Action::Command(c), &sheets);
    for cmd in [
        sample("cell", &a, PORTS[0], bits),
        sample("main", &b, PORTS[0], bits),
        sample("main", &a, PORTS[1], bits),
    ] {
        assert_eq!(send(&mut s, cmd).unwrap_err().code, Code::InputNotOperable);
    }
    let input = |v| sample("main", &a, PORTS[0], v);
    for (slot, invalid) in [(0, "1"), (1, "+1000001"), (2, "x0000"), (3, "!")] {
        let mut bad = bits;
        bad[slot] = invalid;
        assert_eq!(
            send(&mut s, input(bad)).unwrap_err().code,
            Code::InputFormat
        );
    }
    s.clock.automatic = false;
    assert_eq!(
        send(&mut s, input(bits)).unwrap_err().code,
        Code::PeripheralNotReady
    );
    s.clock.automatic = true;
    s.clock.pending = true;
    assert_eq!(
        send(&mut s, input(bits)).unwrap_err().code,
        Code::PeripheralNotReady
    );
    s.clock.pending = false;
    assert_eq!(read(&s.machines[0].sim, &a), [0; 4]);
    send(&mut s, input(bits)).unwrap();
    let sim = &s.machines[0].sim;
    assert_eq!(read(sim, &a), [u32::MAX, 165, 21, 1]);
    assert_eq!(read(sim, &b), [0; 4]);
    assert_eq!(read(sim, &[]), [0; 4]);
    assert_eq!(sim.port_count(&[], A), 1);
    assert_eq!(sim.port(&[], A, 0).unwrap().number(), Some(u32::MAX));
    let frame = s.frame(&sheets);
    assert_eq!(frame.clock.ticks, 1);
    assert_eq!(frame.command_sequence, 2);
    for (id, value) in PORTS.into_iter().zip(bits) {
        let part = &frame.components.iter().find(|(k, _)| k == id).unwrap().1;
        assert_eq!(part.ports, [value]);
        assert!(part.input.is_none() && part.control.is_none());
    }
    let trace = frame.trace.unwrap();
    assert_eq!(trace.samples.len(), 2);
    assert_eq!(trace.samples[1].values, bits);
    assert_eq!(trace.samples[1].cause, "input");
    s.apply(&navigate(&b), &sheets).unwrap();
    assert_eq!(read(&s.machines[0].sim, &a), [u32::MAX, 165, 0, 0]);
    assert_eq!(read(&s.machines[0].sim, &b), [0; 4]);
    let trace = s.frame(&sheets).trace.unwrap();
    assert_eq!(trace.samples.len(), 1);
    assert_eq!(trace.samples[0].values, [bits[0], bits[1], "00000", "0"]);
}

#[tokio::test]
async fn panel_drives_survive_focus_changes_but_canvas_buttons_do_not() {
    let (mut s, sheets) = setup(board("east"));
    let bind = Command::Peripheral {
        generation: 0,
        display: String::new(),
        commit: String::new(),
        pins: PORTS.map(str::to_owned).into(),
    };
    s.command(&bind, &sheets).unwrap();
    let drive = |valid: &str| Command::Drive {
        generation: 1,
        values: BTreeMap::from([
            (PORTS[1].into(), "!0000001".into()),
            (PORTS[2].into(), "00101".into()),
            (PORTS[3].into(), valid.into()),
        ]),
    };
    for cmd in [
        Command::PinPulse {
            generation: 1,
            component_id: PORTS[3].into(),
        },
        Command::Input {
            component_id: PORTS[3].into(),
            bits: "1".into(),
        },
        Command::Poke {
            component_id: PORTS[3].into(),
            x: 100,
            y: 190,
        },
    ] {
        assert_eq!(
            s.command(&cmd, &sheets).unwrap_err().code,
            Code::InputNotOperable
        );
    }
    let vector = Action::Vector(BTreeMap::from([(PORTS[3].into(), true)]));
    assert_eq!(
        s.apply(&vector, &sheets).unwrap_err().code,
        Code::InputNotOperable
    );
    assert_eq!(
        s.command(&drive("x"), &sheets).unwrap_err().code,
        Code::InputFormat
    );
    assert_eq!(read(&s.machines[0].sim, &[]), [0; 4]);
    s.command(&drive("!"), &sheets).unwrap();
    let panel = s.frame(&sheets).peripheral;
    assert!(panel.pins.values().all(|p| p.input));
    assert_eq!(panel.pins[PORTS[1]].bits.as_deref(), Some("10000001"));
    let aux = Action::Independent {
        root: "cell".into(),
        path: vec![],
        view: View::Focus,
    };
    s.open_root(&aux).await.unwrap();
    s.apply(&aux, &sheets).unwrap();
    let values = ["00000000000000000000000000000111", "00000101", "11000", "1"];
    let command = |name| sample(name, &[], PORTS[0], values);
    assert_eq!(
        s.command(&command("main"), &sheets).unwrap_err().code,
        Code::InputNotOperable
    );
    s.command(&command("cell"), &sheets).unwrap();
    assert_eq!(read(&s.machines[1].sim, &[]), [7, 5, 24, 1]);
    assert_eq!(read(&s.machines[0].sim, &[]), [0, 129, 5, 1]);
    s.apply(&navigate(&[]), &sheets).unwrap();
    assert_eq!(read(&s.machines[1].sim, &[]), [7, 5, 0, 0]);
    assert_eq!(read(&s.machines[0].sim, &[]), [0, 129, 5, 1]);
    s.command(&command("main"), &sheets).unwrap();
    s.command(&Command::Reset, &sheets).unwrap();
    for m in &s.machines {
        assert_eq!(read(&m.sim, &[]), [0; 4]);
    }
    assert_eq!(
        s.command(&drive("!"), &sheets).unwrap_err().code,
        Code::PeripheralChanged
    );
    assert!(s.held_mice.is_empty());
}

#[test]
fn focus_releases_active_groups_once_and_honors_the_last_coordinate_drive() {
    let other = GROUP.replace("(100,", "(200,");
    let (mut s, sheets) = setup(document(&format!(
        r#"{GROUP}{other}<comp name="cell" loc="(500,100)"/>
        </circuit><circuit name="cell">{GROUP}"#
    )));
    let values = ["00000000000000000000000000000111", "00000101", "11000", "1"];
    for id in [PORTS[0], "c200_100"] {
        s.command(&sample("main", &[], id, values), &sheets)
            .unwrap();
    }
    s.command(
        &Command::Peripheral {
            generation: 0,
            display: String::new(),
            commit: String::new(),
            pins: vec![PORTS[1].into(), PORTS[2].into()],
        },
        &sheets,
    )
    .unwrap();
    s.command(
        &Command::Drive {
            generation: 1,
            values: BTreeMap::from([
                (PORTS[1].into(), "00000110".into()),
                (PORTS[2].into(), "00101".into()),
            ]),
        },
        &sheets,
    )
    .unwrap();
    s.command(
        &Command::Trace {
            signals: [PORTS[2], PORTS[3], "c200_160", "c200_190"]
                .map(|id| TraceKey {
                    component_id: id.into(),
                    port: 0,
                })
                .into(),
        },
        &sheets,
    )
    .unwrap();
    s.apply(&navigate(&[A.into()]), &sheets).unwrap();
    assert_eq!(read(&s.machines[0].sim, &[]), [7, 6, 0, 0]);
    let trace = s.frame(&sheets).trace.unwrap();
    assert_eq!(trace.samples.len(), 2);
    assert_eq!(trace.samples[0].values, ["00101", "1", "11000", "1"]);
    assert_eq!(trace.samples[1].values, ["00000", "0", "00000", "0"]);
}

#[test]
fn sdk_drives_address_mouse_sources_without_publishing_any_extra_pin() {
    for facing in ["east", "north"] {
        let doc = board(facing);
        let mut sim = Clocked::compile_sdk(&doc.snapshot(), "main").unwrap();
        let b = [B.to_owned()];
        for (id, width) in PORTS.into_iter().zip([32, 8, 5, 1]) {
            assert_eq!(sim.drive_width(&[], id), Some(width));
            assert_eq!(sim.drive_width(&b, id), Some(width));
            assert_eq!(sim.input_width(id), None);
            assert!(!sim.is_input_pin(id));
            assert!(sim.accepts_initial(id));
        }
        assert!(sim.set(PORTS[0], 12).is_err());
        sim.reset_with_inputs(&[(PORTS[0], 7), (PORTS[1], 9)])
            .unwrap();
        assert!(
            sim.set_stimuli([(&[][..], PORTS[0], 22), (&b[..], PORTS[1], 256)].into_iter())
                .is_err()
        );
        assert_eq!(read(&sim, &[]), [7, 9, 0, 0]);
        sim.set_stimuli(
            [
                (&[][..], PORTS[0], 33),
                (&b[..], PORTS[0], 0x12345),
                (&b[..], PORTS[1], 52),
            ]
            .into_iter(),
        )
        .unwrap();
        assert_eq!(read(&sim, &[]), [33, 9, 0, 0]);
        assert_eq!(read(&sim, &b), [0x12345, 52, 0, 0]);
        assert_eq!(sim.port_count(&[], B), 1);
        assert_eq!(sim.port(&[], B, 0).unwrap().number(), Some(0x12345));
        sim.reset().unwrap();
        assert_eq!(read(&sim, &b), [0; 4]);
    }
}

#[test]
fn ordinary_and_incomplete_constants_remain_fixed_in_every_input_path() {
    for body in [
        GROUP.replace("vibeMouse", "other"),
        GROUP.replace("valid", "buttons"),
        GROUP.replacen("0x0", "0x1", 1),
    ] {
        let (mut s, sheets) = setup(document(&body));
        let before = read(&s.machines[0].sim, &[]);
        let sample = sample(
            "main",
            &[],
            PORTS[0],
            ["00000000000000000000000000000111", "00000101", "11000", "1"],
        );
        assert_eq!(
            s.command(&sample, &sheets).unwrap_err().code,
            Code::InputNotOperable
        );
        let bind = Command::Peripheral {
            generation: 0,
            display: String::new(),
            commit: String::new(),
            pins: vec![PORTS[3].into()],
        };
        assert_eq!(
            s.command(&bind, &sheets).unwrap_err().code,
            Code::PeripheralInterface
        );
        for id in PORTS {
            assert_eq!(s.machines[0].sim.drive_width(&[], id), None);
        }
        assert_eq!(read(&s.machines[0].sim, &[]), before);
    }
}

#[test]
fn mutable_valid_is_not_coalesced_with_ground_during_clock_admission() {
    let body = format!(
        r#"{GROUP}
        <comp lib="m" name="Counter" loc="(300,200)"/>
        <comp lib="w" name="Clock" loc="(280,220)"/>
        <comp lib="w" name="Ground" loc="(270,190)"/>
        <wire from="(100,190)" to="(270,190)"/>"#
    );
    let check = |xml: &str| Clocked::compile_checked(&document(xml).snapshot(), "main");
    check(&body.replace("vibeMouse", "other")).unwrap();
    let error = check(&body).err().unwrap();
    assert!(error.contains("多源驱动"), "{error}");
}
