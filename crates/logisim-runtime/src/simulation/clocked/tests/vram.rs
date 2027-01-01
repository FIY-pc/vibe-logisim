use super::*;
use crate::simulation::model::LiveComponent;
use vibe_circuit_document::{
    Edit, Point,
    display::{Display, KEY},
};

const SCREEN: &str = "c400_100";
const ADDR: &str = "c100_100";
const DATA: &str = "c100_120";
const WRITE: &str = "c100_140";
const CLOCK: &str = "c100_160";
const CLEAR: &str = "c100_180";

fn board(body: &str, sheet: &str, kind: &str, width: u16, height: u16, bits: u8) -> Document {
    let xml = format!(
        r##"<project source="2.16.2.2" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/><lib name="g" desc="#Gates"/>
        <main name="main"/><circuit name="main">{body}</circuit></project>"##
    );
    let mut doc = Document::from_bytes("test.circ".into(), None, xml.into_bytes(), true).unwrap();
    let addr = (width * height).next_power_of_two().ilog2();
    let size = if kind == "text" {
        [width * 8, height * 16]
    } else {
        let scale = match width {
            32 => 5,
            64 => 3,
            _ => 2,
        };
        [width * scale, height * scale]
    };
    let raw = serde_json::json!({
        "version": 1, "size":size, "layers":[], "update":"live",
        "inputs":[{"name":"Addr","width":addr},{"name":"Data","width":bits},
                  {"name":"WE","width":1},{"name":"Clk","width":1},{"name":"Clr","width":1}],
        "vram":{"kind":kind,"width":width,"height":height,"bits":bits}
    })
    .to_string();
    doc.edit(
        &doc.revision(),
        sheet,
        Edit::Place {
            name: Display::parse(&raw).unwrap().carrier(),
            library: None,
            location: Point { x: 400, y: 100 },
            attributes: BTreeMap::from([(KEY.into(), raw)]),
        },
    )
    .unwrap();
    doc
}

fn pins(widths: &[u8]) -> String {
    widths
        .iter()
        .enumerate()
        .map(|(i, bits)| {
            let y = 100 + 20 * i;
            format!(
                r#"<comp lib="w" name="Pin" loc="(100,{y})"><a name="width" val="{bits}"/>
            <a name="tristate" val="true"/></comp><wire from="(100,{y})" to="(400,{y})"/>"#
            )
        })
        .collect()
}

fn run(doc: &Document) -> Clocked {
    Clocked::compile_sdk(&doc.snapshot(), "main").unwrap()
}

fn image(sim: &Clocked) -> String {
    sim.vram(&[], SCREEN).unwrap()
}

#[test]
fn pixel_and_text_cells_preserve_the_full_word_and_ignore_unused_addresses() {
    for (kind, w, h, addr, bits, data, word) in [
        ("pixel", 32, 32, 10, 1, 1, "1"),
        ("pixel", 64, 64, 12, 4, 15, "f"),
        ("pixel", 128, 64, 13, 8, 0x09, "09"),
        ("pixel", 128, 96, 14, 16, 0xffff, "ffff"),
        ("text", 40, 25, 10, 8, 0x4a, "4a"),
        ("text", 80, 25, 11, 16, 0xf0ab, "f0ab"),
    ] {
        let mut sim = run(&board(&pins(&[addr, bits, 1, 1]), "main", kind, w, h, bits));
        let size = u32::from(w * h);
        let blank = "0".repeat(size as usize * word.len());
        assert_eq!(image(&sim), blank);
        assert!(sim.display_image(&[], SCREEN).is_none());
        assert_eq!(sim.port_count(&[], SCREEN), 5);
        sim.set(CLOCK, 0).unwrap();
        sim.set_inputs(&[(ADDR, size - 1), (DATA, data), (WRITE, 1), (CLOCK, 1)])
            .unwrap();
        let expected = blank[..blank.len() - word.len()].to_owned() + word;
        assert_eq!(image(&sim), expected);
        sim.set_inputs(&[(ADDR, 0), (DATA, data)]).unwrap();
        assert_eq!(image(&sim), expected);
        if size < 1 << addr {
            sim.set_inputs(&[(CLOCK, 0), (ADDR, size)]).unwrap();
            sim.set(CLOCK, 1).unwrap();
            assert_eq!(image(&sim), expected);
        }
        sim.reset().unwrap();
        assert_eq!(image(&sim), blank);
    }
}

#[test]
fn async_clear_has_priority_and_indeterminate_writes_never_replace_a_cell() {
    let mut sim = run(&board(&pins(&[10, 8, 1, 1, 1]), "main", "text", 40, 25, 8));
    let initial = [(ADDR, 0), (DATA, 0x41), (WRITE, 1), (CLOCK, 0), (CLEAR, 0)];
    sim.reset_with_inputs(&initial).unwrap();
    sim.set(CLOCK, 1).unwrap();
    let expected = image(&sim);
    assert!(expected.starts_with("41"));
    sim.set_inputs(&[(WRITE, 0), (CLOCK, 0), (DATA, 0xff)])
        .unwrap();
    sim.set(CLOCK, 1).unwrap();
    assert_eq!(image(&sim), expected);
    for (pin, unknown) in [
        (ADDR, "000000000x"),
        (DATA, "0000000x"),
        (WRITE, "x"),
        (CLEAR, "x"),
        (CLOCK, "x"),
    ] {
        sim.set_inputs(&initial).unwrap();
        sim.set(DATA, 0x42).unwrap();
        sim.set_bits(pin, unknown).unwrap().unwrap();
        sim.set(CLOCK, 1).unwrap();
        assert_eq!(image(&sim), expected, "{pin}");
    }
    sim.set(CLEAR, 1).unwrap();
    assert_eq!(image(&sim), "00".repeat(1000));
    sim.set_inputs(&initial).unwrap();
    sim.set_inputs(&[(CLOCK, 1), (CLEAR, 1)]).unwrap();
    sim.set(CLEAR, 0).unwrap();
    assert_eq!(image(&sim), "00".repeat(1000));
    sim.set_inputs(&initial).unwrap();
    sim.set(CLOCK, 1).unwrap();
    assert_eq!(image(&sim), expected);
    sim.reset_with_inputs(&[(ADDR, 0), (DATA, 0x42), (WRITE, 1), (CLOCK, 1), (CLEAR, 0)])
        .unwrap();
    assert_eq!(image(&sim), "00".repeat(1000));
}

#[test]
fn both_counters_are_sampled_before_the_same_clock_changes_their_outputs() {
    let body = r#"
        <comp lib="m" name="Counter" loc="(200,40)"><a name="width" val="10"/></comp>
        <comp lib="m" name="Counter" loc="(300,120)"><a name="width" val="8"/></comp>
        <comp lib="w" name="Clock" loc="(100,160)"/>
        <comp lib="w" name="Power" loc="(350,140)"/>
        <wire from="(100,160)" to="(180,160)"/><wire from="(180,160)" to="(280,160)"/>
        <wire from="(180,160)" to="(180,60)"/><wire from="(280,160)" to="(280,140)"/>
        <wire from="(280,160)" to="(400,160)"/>
        <wire from="(200,40)" to="(400,40)"/><wire from="(400,40)" to="(400,100)"/>
        <wire from="(300,120)" to="(400,120)"/>
        <wire from="(350,140)" to="(400,140)"/>"#;
    let doc = board(body, "main", "pixel", 32, 32, 8);
    let mut sim = run(&doc);
    for i in 0..8 {
        sim.tick().unwrap();
        assert_eq!(sim.port(&[], SCREEN, 0).unwrap().number(), Some(i + 1));
        assert_eq!(sim.port(&[], SCREEN, 1).unwrap().number(), Some(i + 1));
        let expected: String = (0..=i).map(|n| format!("{n:02x}")).collect();
        assert_eq!(&image(&sim)[..expected.len() + 2], format!("{expected}00"));
        sim.tick().unwrap();
    }
    // Exercise automatic playback with enough elapsed credit for a full
    // batch. Even a time-sliced batch must preserve every rising edge.
    let mut s = Session::new(run(&doc), 65536., doc.snapshot(), None);
    s.running(true);
    s.timer = Some(Playback::new(
        Instant::now() - std::time::Duration::from_secs(1),
        65536.,
    ));
    assert!(s.advance(false).unwrap());
    let count = s.clock.ticks.div_ceil(2);
    assert!((1..=256).contains(&count));
    let expected: String = (0..count).map(|n| format!("{n:02x}")).collect();
    assert_eq!(
        image(&s.machines[0].sim),
        expected + &"00".repeat(1024 - count as usize)
    );
    let reopened =
        Document::from_bytes("saved.circ".into(), None, doc.bytes().to_vec(), true).unwrap();
    assert_eq!(image(&run(&reopened)), "00".repeat(1024));
}

#[test]
fn hidden_instances_keep_writing_and_frames_report_writes_between_identical_ports() {
    let xml = r#"
        <comp lib="w" name="Clock" loc="(100,100)"/>
        <comp lib="w" name="Pin" loc="(100,120)"><a name="width" val="8"/><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(100,320)"><a name="width" val="8"/><a name="tristate" val="false"/></comp>
        <comp name="cell" loc="(300,100)"/><comp name="cell" loc="(300,300)"/>
        <wire from="(100,100)" to="(200,100)"/><wire from="(200,100)" to="(300,100)"/>
        <wire from="(200,100)" to="(200,300)"/><wire from="(200,300)" to="(300,300)"/>
        <wire from="(100,120)" to="(300,120)"/><wire from="(100,320)" to="(300,320)"/>
        </circuit><circuit name="cell">
        <appear>
            <circ-port x="96" y="96" width="8" height="8" pin="100,160"/>
            <circ-port x="96" y="116" width="8" height="8" pin="100,120"/>
            <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
        </appear>
        <comp lib="w" name="Constant" loc="(100,100)"><a name="width" val="10"/><a name="value" val="0x4"/></comp>
        <comp lib="w" name="Pin" loc="(100,120)"><a name="width" val="8"/></comp>
        <comp lib="w" name="Power" loc="(100,140)"/><comp lib="w" name="Pin" loc="(100,160)"/>
        <wire from="(100,100)" to="(400,100)"/><wire from="(100,120)" to="(400,120)"/>
        <wire from="(100,140)" to="(400,140)"/><wire from="(100,160)" to="(400,160)"/>"#;
    let doc = board(xml, "cell", "text", 40, 25, 8);
    let sheets = doc.view().unwrap().circuits;
    let mut s = Session::new(run(&doc), 4096., doc.snapshot(), None);
    let a = vec!["c300_100".into()];
    let b = vec!["c300_300".into()];
    let screen = |parts: &[(String, LiveComponent)]| {
        parts
            .iter()
            .find(|(id, _)| id == SCREEN)
            .map(|(_, live)| live.clone())
    };
    s.machines[0]
        .sim
        .set_inputs(&[(DATA, 0x41), ("c100_320", 0x42)])
        .unwrap();
    s.ticks(2).unwrap();
    s.apply(
        &Action::Navigate {
            path: a.clone(),
            keep_trace: true,
        },
        &sheets,
    )
    .unwrap();
    s.apply(&Action::Mirror(Some(b.clone())), &sheets).unwrap();
    let frame = s.frame(&sheets);
    let first = screen(&frame.components).unwrap();
    let second = screen(&frame.mirror.unwrap().components).unwrap();
    assert!(first.vram.as_ref().unwrap().starts_with("0000000041"));
    assert!(second.vram.as_ref().unwrap().starts_with("0000000042"));
    assert!(first.display.is_none() && first.control.is_none());
    assert!(s.machines[0].sim.memory(&a, SCREEN, 4).is_none());

    // Port-only updates replace the whole component, including its image.
    s.machines[0].sim.set(DATA, 0x43).unwrap();
    let before = screen(&s.frame(&sheets).components).unwrap();
    assert_eq!(before.vram, first.vram);
    assert_ne!(before.ports, first.ports);
    s.ticks(2).unwrap();
    let frame = s.frame(&sheets);
    let after = screen(&frame.components).unwrap();
    assert_eq!(after.ports, before.ports);
    assert!(after.vram.as_ref().unwrap().starts_with("0000000043"));
    assert!(screen(&frame.mirror.unwrap().components).is_none());
    s.ticks(32).unwrap();
    assert!(screen(&s.frame(&sheets).components).is_none());
    s.command(&Command::Reset, &sheets).unwrap();
    for path in [a, b] {
        assert_eq!(
            s.machines[0].sim.vram(&path, SCREEN).unwrap(),
            "00".repeat(1000)
        );
    }
}

#[test]
fn delayed_data_shared_and_multiple_clocks_require_compatible_propagation() {
    let reject = |body: &str| {
        let doc = board(body, "main", "pixel", 32, 32, 8);
        Clocked::compile_sdk(&doc.snapshot(), "main").err().unwrap()
    };
    let delayed = pins(&[10, 8, 1, 1]).replace(
        r#"<wire from="(100,120)" to="(400,120)"/>"#,
        r#"<wire from="(100,120)" to="(270,120)"/>
            <comp lib="g" name="NOT Gate" loc="(300,120)"><a name="width" val="8"/></comp>
            <wire from="(300,120)" to="(400,120)"/>"#,
    );
    let error = reject(&delayed);
    assert!(
        error.contains("显存屏") && error.contains("延迟输入"),
        "{error}"
    );
    let derived = pins(&[10, 8, 1, 1]).replace(
        r#"<wire from="(100,160)" to="(400,160)"/>"#,
        r#"<wire from="(100,160)" to="(270,160)"/><comp lib="g" name="NOT Gate" loc="(300,160)"/>
           <wire from="(300,160)" to="(400,160)"/>"#,
    );
    let error = reject(&derived);
    assert!(error.contains("派生时钟"), "{error}");
    let reused = pins(&[10, 8, 1])
        + r#"<wire from="(100,140)" to="(100,160)"/>
        <wire from="(100,160)" to="(400,160)"/>"#;
    let error = reject(&reused);
    assert!(error.contains("时钟同时参与"), "{error}");
    let multiple = pins(&[10, 8, 1])
        + r#"
        <comp lib="w" name="Clock" loc="(100,160)"/><wire from="(100,160)" to="(400,160)"/>
        <comp lib="w" name="Clock" loc="(100,200)"/>"#;
    let error = reject(&multiple);
    assert!(error.contains("多个内置时钟"), "{error}");
}

#[test]
fn local_display_clocks_tick_together_but_can_be_poked_independently() {
    let xml = r#"
        <comp name="cell" loc="(300,100)"/><comp name="cell" loc="(300,300)"/>
        </circuit><circuit name="cell">
        <comp lib="w" name="Constant" loc="(100,100)"><a name="width" val="10"/><a name="value" val="0x0"/></comp>
        <comp lib="w" name="Constant" loc="(100,120)"><a name="width" val="8"/><a name="value" val="0xe0"/></comp>
        <comp lib="w" name="Power" loc="(100,140)"/><comp lib="w" name="Clock" loc="(100,160)"/>
        <wire from="(100,100)" to="(400,100)"/><wire from="(100,120)" to="(400,120)"/>
        <wire from="(100,140)" to="(400,140)"/><wire from="(100,160)" to="(400,160)"/>"#;
    let doc = board(xml, "cell", "pixel", 32, 32, 8);
    let mut sim = run(&doc);
    let first = ["c300_100".to_owned()];
    let second = ["c300_300".to_owned()];
    let read = |sim: &Clocked, path: &[String]| sim.vram(path, SCREEN).unwrap()[..2].to_owned();
    assert_eq!(read(&sim, &first), "00");
    sim.poke_clock(&first, CLOCK).unwrap().unwrap();
    assert_eq!(read(&sim, &first), "e0");
    assert_eq!(read(&sim, &second), "00");
    sim.reset().unwrap();
    assert_eq!(read(&sim, &first), "00");
    sim.tick().unwrap();
    sim.tick().unwrap();
    assert_eq!(read(&sim, &first), "e0");
    assert_eq!(read(&sim, &second), "e0");

    // An oscillator that also controls WE is not independent, even if
    // every other instance has a matching oscillator.
    let shared = xml.replace(
        r#"<comp lib="w" name="Power" loc="(100,140)"/>"#,
        r#"<wire from="(100,140)" to="(100,160)"/>"#,
    );
    let doc = board(&shared, "cell", "pixel", 32, 32, 8);
    let error = Clocked::compile_sdk(&doc.snapshot(), "main").err().unwrap();
    assert!(error.contains("时钟同时参与"), "{error}");
}
