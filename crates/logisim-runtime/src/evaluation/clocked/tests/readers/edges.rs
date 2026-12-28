use super::{Clocked, pin, value, version};

// A toggling source drives /Q into a D flip-flop. The second clock
// passes through two instance boundaries per tap. Four units of skew
// sample the old /Q. Six sample its new value in both ITA simulators.
fn delayed_clock(relays: i32, source: &str) -> Result<Clocked, String> {
    let mut body = format!(
        r#"<comp lib="w" name="{source}" loc="(100,200)"/>
        <wire from="(100,200)" to="(240,200)"/>
        <comp lib="w" name="Constant" loc="(240,240)"/>
        <comp lib="m" name="T Flip-Flop" loc="(300,200)"/>"#
    );
    let mut x = 240;
    for _ in 0..relays {
        body += &format!(
            r#"<wire from="({x},200)" to="({},200)"/><comp name="tap" loc="({},200)"/>"#,
            x + 40,
            x + 120
        );
        x += 120;
    }
    body += &format!(
        r#"<wire from="({x},200)" to="({end},200)"/>
        <wire from="(300,240)" to="({end},240)"/>
        <comp lib="m" name="D Flip-Flop" loc="({q},200)"/>
        </circuit><circuit name="tap"><appear>
        <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
        <circ-port pin="110,70" x="95" y="95" width="10" height="10"/>
        <circ-port pin="40,70" x="16" y="96" width="8" height="8"/></appear>
        {}<comp lib="w" name="Pin" loc="(110,70)"><a name="output" val="true"/></comp>
        <wire from="(40,70)" to="(110,70)"/>"#,
        pin(40, 70, 1),
        end = x + 120,
        q = x + 180
    );
    Clocked::compile_checked(&version("2.16.2.2", &body), "main")
}

#[test]
fn only_a_dedicated_oscillator_can_skew_less_than_the_first_state_change() {
    let mut run = delayed_clock(2, "Clock").unwrap();
    for expected in [0, 1, 1, 0, 0, 1] {
        assert_eq!(value(&run, "c660_200", 1), expected);
        run.tick().unwrap();
    }
    for (relays, source) in [(3, "Clock"), (1, "Pin")] {
        let error = delayed_clock(relays, source).err().unwrap();
        assert!(error.contains("跨层时钟"), "{error}");
    }
}

#[test]
fn a_split_data_bus_is_sampled_but_a_split_clock_or_clear_requires_propagation() {
    let compile = |x, y, rest: &str| {
        let body = format!(
            r#"<comp lib="m" name="Register" loc="(300,200)"><a name="width" val="1"/></comp>
            <comp lib="w" name="Splitter" loc="({x},{y})">
            <a name="incoming" val="2"/><a name="fanout" val="1"/><a name="appear" val="center"/>
            <a name="bit0" val="0"/><a name="bit1" val="none"/></comp>{}{rest}"#,
            pin(x - 40, y, 2)
        ) + &format!(r#"<wire from="({},{y})" to="({x},{y})"/>"#, x - 40);
        Clocked::compile_checked(&version("2.16.2.2", &body), "main")
    };
    let clk = r#"<comp lib="w" name="Clock" loc="(280,220)"/>"#;
    let mut run = compile(250, 200, clk).unwrap();
    for n in [3, 2, 1, 0] {
        run.set("c210_200", n).unwrap();
        run.tick().unwrap();
        assert_eq!(value(&run, "c300_200", 0), n & 1);
        run.tick().unwrap();
    }
    let data = pin(270, 200, 1);
    for error in [compile(260, 220, &data), compile(270, 220, &(data + clk))] {
        let message = error.err().unwrap();
        assert!(message.contains("分线"), "{message}");
    }
}

#[test]
fn only_matching_fixed_drives_are_equivalent_to_one_supply() {
    let compile = |name| {
        let body = format!(
            r#"
        <comp lib="m" name="Counter" loc="(300,200)"/>
        <comp lib="w" name="Clock" loc="(280,220)"/>
        <comp lib="w" name="Ground" loc="(270,190)"/>
        <comp lib="w" name="{name}" loc="(230,190)"/>
        <wire from="(230,190)" to="(270,190)"/>"#
        );
        Clocked::compile_checked(&version("2.16.2.2", &body), "main")
    };
    let mut run = compile("Ground").unwrap();
    run.tick().unwrap();
    assert_eq!(value(&run, "c300_200", 0), 1);
    for name in ["Pin", "Power"] {
        let error = compile(name).err().unwrap();
        assert!(error.contains("多源驱动"), "{error}");
    }
}

#[test]
fn compact_flip_flops_need_the_legacy_control_positions() {
    let compile = |v, attribute: &str| {
        let body = format!(
            r#"
            <comp lib="m" name="T Flip-Flop" loc="(300,200)">
              <a name="NewFFLayout" val="false"/>{attribute}
            </comp>
            <comp lib="w" name="Clock" loc="(260,200)"/>
            <comp lib="w" name="Constant" loc="(260,220)"/>
            {}{}"#,
            pin(270, 230, 1),
            pin(290, 230, 1)
        );
        Clocked::compile_checked(&version(v, &body), "main")
    };
    for v in ["2.15.0.2.exe", "2.16.2.2"] {
        for attr in [
            "",
            r#"<a name="Pre/Clr Positions" val="ABOVE_BELOW"/>"#,
            r#"<a name="Pre/Clr Positions" val="BELOW_ABOVE"/>"#,
        ] {
            let error = compile(v, attr).err().unwrap();
            assert!(
                error.contains("T 触发器") && error.contains("预置和清零"),
                "{error}"
            );
        }
    }
    for v in super::VERSIONS {
        let attr = if v == "2.7.1" {
            ""
        } else {
            r#"<a name="Pre/Clr Positions" val="LEGACY"/>"#
        };
        let mut run = compile(v, attr).unwrap();
        run.set("c270_230", 1).unwrap();
        assert_eq!(value(&run, "c300_200", 1), 1);
        run.set("c290_230", 1).unwrap();
        assert_eq!(value(&run, "c300_200", 1), 0);
    }
}

#[test]
fn disconnected_bank_clock_and_shared_clock_have_distinct_diagnostics() {
    let check = |extra: &str| {
        let doc = version(
            "2.15.0.2.exe",
            &format!(
                r#"<comp lib="b" name="RegisterFile" loc="(300,180)">
                <a name="trigger" val="rising"/></comp>{extra}"#
            ),
        );
        Clocked::compile(&doc, "main", Some("jar#bank.jar#Bank"))
            .err()
            .unwrap()
    };
    let disconnected = check(r#"<comp lib="w" name="Clock" loc="(140,290)"/>"#);
    for text in ["main", "寄存器堆", "300, 180", "时钟端"] {
        assert!(disconnected.contains(text), "{disconnected}");
    }
    let shared = check(
        r#"<comp lib="w" name="Clock" loc="(140,260)"/>
        <wire from="(140,260)" to="(140,270)"/>
        <wire from="(140,270)" to="(180,270)"/>"#,
    );
    assert!(shared.contains("其他类型的端口"), "{shared}");
}
