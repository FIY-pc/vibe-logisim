use super::{Clocked, VERSIONS, pin, value, version};
use logisim_core::Bit;

#[test]
fn individual_segments_follow_native_a_to_g_then_decimal_point() {
    let mut body = String::from(r#"<comp lib="i" name="7-Segment Display" loc="(300,200)"/>"#);
    let mut inputs = vec![];
    for (x, y) in [
        (320, 200),
        (330, 200),
        (320, 260),
        (310, 260),
        (300, 260),
        (310, 200),
        (300, 200),
        (330, 260),
    ] {
        let end = if y == 200 { 160 } else { 300 };
        body.push_str(&pin(x, end, 1));
        body.push_str(&format!(r#"<wire from="({x},{y})" to="({x},{end})"/>"#));
        inputs.push(format!("c{x}_{end}"));
    }
    for v in VERSIONS {
        let mut run = Clocked::compile_checked(&version(v, &body), "main").unwrap();
        for (segment, id) in inputs.iter().enumerate() {
            run.set(id, 1).unwrap();
            for i in 0..8 {
                assert_eq!(value(&run, "c300_200", i), u32::from(i == segment));
            }
            run.set(id, 0).unwrap();
        }
    }
}

#[test]
fn default_multiplexer_enable_and_native_port_order() {
    for v in VERSIONS {
        let body = format!(
            r#"
            <comp lib="p" name="Multiplexer" loc="(300,200)"/>{}{}{}{}"#,
            pin(270, 190, 1),
            pin(270, 210, 1),
            pin(280, 220, 1),
            pin(290, 220, 1)
        );
        let mut run = Clocked::compile_checked(&version(v, &body), "main").unwrap();
        assert_eq!(run.port(&[], "c300_200", 4).unwrap().bit(0), Bit::Unknown);
        run.set_inputs(&[("c270_210", 1), ("c290_220", 1)]).unwrap();
        for sel in [0, 1] {
            run.set("c280_220", sel).unwrap();
            for (i, expected) in [0, 1, sel, 1, sel].into_iter().enumerate() {
                assert_eq!(value(&run, "c300_200", i), expected);
            }
        }
    }
}

#[test]
fn bit_count_search_selection_and_negation_report_native_values() {
    let mut body = String::from(
        r#"
        <comp lib="a" name="BitAdder" loc="(300,100)"/>
        <comp lib="a" name="BitFinder" loc="(300,200)"/>
        <comp lib="a" name="Negator" loc="(300,300)"/>
        <comp lib="p" name="BitSelector" loc="(300,400)"/>
        <wire from="(200,100)" to="(260,100)"/>
        <wire from="(200,100)" to="(200,200)"/>
        <wire from="(200,200)" to="(260,200)"/>
        <wire from="(200,200)" to="(200,300)"/>
        <wire from="(200,300)" to="(260,300)"/>
        <wire from="(200,300)" to="(200,400)"/>
        <wire from="(200,400)" to="(270,400)"/>"#,
    );
    body.push_str(&pin(200, 100, 8));
    body.push_str(&pin(290, 410, 3));
    let mut run = Clocked::compile_checked(&version("2.16.2.2", &body), "main").unwrap();
    for n in [0u32, 0x48, 0x80, 0xff] {
        run.set("c200_100", n).unwrap();
        assert_eq!(value(&run, "c300_100", 0), n.count_ones());
        assert_eq!(value(&run, "c300_200", 0), u32::from(n != 0));
        assert_eq!(
            value(&run, "c300_200", 1),
            if n == 0 { 0 } else { n.trailing_zeros() }
        );
        assert_eq!(value(&run, "c300_300", 1), n.wrapping_neg() & 0xff);
        for i in 0..8 {
            run.set("c290_410", i).unwrap();
            assert_eq!(value(&run, "c300_400", 0), n >> i & 1);
        }
    }
}

#[test]
fn ten_input_and_preserves_each_inversion_across_reduction_groups() {
    let mut body = String::from(
        r#"<comp lib="g" name="AND Gate" loc="(300,200)">
        <a name="size" val="30"/><a name="inputs" val="10"/>"#,
    );
    let mut inputs = vec![];
    let mut pins = String::new();
    for (i, y) in [150, 160, 170, 180, 190, 210, 220, 230, 240, 250]
        .into_iter()
        .enumerate()
    {
        let inverted = 0x3f3 & (1 << i) != 0;
        if inverted {
            body += &format!(r#"<a name="negate{i}" val="true"/>"#);
        }
        let x = if inverted { 260 } else { 270 };
        pins += &pin(x, y, 1);
        inputs.push(format!("c{x}_{y}"));
    }
    body += "</comp>";
    body += &pins;
    for v in VERSIONS {
        let mut run = Clocked::compile_checked(&version(v, &body), "main").unwrap();
        for data in 0u32..1024 {
            let row: Vec<_> = inputs
                .iter()
                .enumerate()
                .map(|(i, pin)| (pin.as_str(), (data >> i) & 1))
                .collect();
            run.set_inputs(&row).unwrap();
            assert_eq!(value(&run, "c300_200", 0), u32::from(data == 0x00c));
        }
    }
}

#[test]
fn unused_wide_inputs_stay_absent_when_the_last_bit_is_inverted() {
    let body = format!(
        r#"<comp lib="g" name="OR Gate" loc="(300,200)">
        <a name="facing" val="north"/><a name="width" val="4"/>
        <a name="size" val="70"/><a name="inputs" val="32"/>
        <a name="negate31" val="true"/></comp>{}"#,
        pin(460, 280, 4)
    );
    let mut run = Clocked::compile_checked(&version("2.16.2.2", &body), "main").unwrap();
    for n in [0, 1, 5, 15] {
        run.set("c460_280", n).unwrap();
        assert_eq!(value(&run, "c300_200", 32), n);
        assert_eq!(value(&run, "c300_200", 0), !n & 15);
    }
}
