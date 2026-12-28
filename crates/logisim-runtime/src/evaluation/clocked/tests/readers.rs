use super::{Clocked, pin, version};

mod appearance;
mod edges;
mod floating;
mod splitters;
mod terminals;

const VERSIONS: [&str; 3] = ["2.7.1", "2.15.0.2.exe", "2.16.2.2"];

fn value(run: &Clocked, id: &str, index: usize) -> u32 {
    run.port(&[], id, index).unwrap().number().unwrap()
}

#[test]
fn counter_button_clear_carry_wrap_and_port_count_follow_the_importer() {
    for v in VERSIONS {
        let doc = version(
            v,
            r#"
            <comp lib="i" name="Button" loc="(280,220)"/>
            <comp lib="i" name="Button" loc="(290,220)"/>
            <comp lib="m" name="Counter" loc="(300,200)">
              <a name="width" val="4"/><a name="max" val="0x9"/>
            </comp>"#,
        );
        let mut sim = Clocked::compile_checked(&doc, "main").unwrap();
        assert_eq!(
            sim.port_count(&[], "c300_200"),
            if v == "2.7.1" { 8 } else { 9 }
        );
        for i in 1..=19 {
            sim.button(&[], "c280_220", true).unwrap();
            sim.button(&[], "c280_220", false).unwrap();
            assert_eq!(value(&sim, "c300_200", 0), i % 10);
            assert_eq!(value(&sim, "c300_200", 6), u32::from(i % 10 == 9));
        }
        sim.button(&[], "c290_220", true).unwrap();
        assert_eq!(value(&sim, "c300_200", 0), 0);
        assert_eq!(value(&sim, "c300_200", 6), 0);
        sim.button(&[], "c280_220", true).unwrap();
        sim.button(&[], "c290_220", false).unwrap();
        assert_eq!(value(&sim, "c300_200", 0), 0);
    }
}

#[test]
fn omitted_counter_max_is_still_ff_and_an_asymmetric_clock_retains_its_phase() {
    for v in VERSIONS {
        let doc = version(
            v,
            r#"
            <comp lib="w" name="Clock" loc="(280,220)">
              <a name="lowDuration" val="3"/><a name="highDuration" val="2"/>
            </comp>
            <comp lib="m" name="Counter" loc="(300,200)"><a name="width" val="2"/></comp>"#,
        );
        let mut sim = Clocked::compile_checked(&doc, "main").unwrap();
        for _ in 0..2 {
            for t in 0..24 {
                assert_eq!(value(&sim, "c280_220", 0), u32::from(t % 5 >= 3));
                assert_eq!(value(&sim, "c300_200", 0), ((t + 2) / 5) % 4);
                assert_eq!(value(&sim, "c300_200", 6), 0);
                sim.tick().unwrap();
            }
            sim.reset().unwrap();
        }
    }
}

#[test]
fn edge_flip_flops_keep_native_terminal_order_in_both_layouts() {
    for v in VERSIONS {
        for kind in ["D", "T", "J-K", "S-R"] {
            let paired = matches!(kind, "J-K" | "S-R");
            let (x, clk, data, bottom) = if v == "2.7.1" {
                (260, if paired { 210 } else { 200 }, 200, 220)
            } else {
                (240, 200, 220, 240)
            };
            let extra = if paired {
                pin(x, bottom, 1)
            } else {
                String::new()
            };
            let y = if paired { data } else { bottom };
            let doc = version(
                v,
                &format!(
                    r#"
                <comp lib="w" name="Clock" loc="({x},{clk})"/>
                <comp lib="m" name="{kind} Flip-Flop" loc="(300,200)">
                  <a name="trigger" val="falling"/>
                </comp>{}{extra}"#,
                    pin(x, y, 1)
                ),
            );
            let mut sim = Clocked::compile_checked(&doc, "main").unwrap();
            let q = 1 + usize::from(paired);
            sim.set(&format!("c{x}_{y}"), 1).unwrap();
            for (expected, clock) in [(0, 0), (0, 1), (1, 0), (1, 1), (u32::from(kind != "T"), 0)] {
                assert_eq!(value(&sim, "c300_200", 0), 1);
                assert_eq!(value(&sim, "c300_200", q), expected);
                assert_eq!(value(&sim, "c300_200", q + 1), 1 - expected);
                assert_eq!(value(&sim, "c300_200", q + 4), clock);
                sim.tick().unwrap();
            }
        }
    }
}

#[test]
fn three_high_inputs_distinguish_legacy_parity_from_exactly_one() {
    for v in VERSIONS {
        let doc = version(
            v,
            &format!(
                r#"
            <comp lib="g" name="XOR Gate" loc="(300,200)">
              <a name="size" val="30"/><a name="inputs" val="3"/>
            </comp>{}{}{}"#,
                pin(260, 190, 1),
                pin(260, 200, 1),
                pin(260, 210, 1)
            ),
        );
        let mut sim = Clocked::compile_checked(&doc, "main").unwrap();
        sim.set_inputs(&[("c260_190", 1), ("c260_200", 1), ("c260_210", 1)])
            .unwrap();
        assert_eq!(
            value(&sim, "c300_200", 0),
            u32::from(v.starts_with("2.15."))
        );
    }
}

#[test]
fn unsupported_parts_report_their_sheet_name_and_position() {
    let doc = version(
        "2.16.2.2",
        r#"
        <comp lib="m" name="Register" loc="(300,200)">
          <a name="trigger" val="high"/>
        </comp>"#,
    );
    let err = Clocked::compile_checked(&doc, "main").err().unwrap();
    for text in ["main", "寄存器", "300, 200", "高电平触发"] {
        assert!(err.contains(text), "{err}");
    }
}
