use super::{Clocked, VERSIONS, pin, value, version};
use logisim_core::Bit;

#[test]
fn a_disabled_source_can_be_unmasked_at_a_later_rom_address() {
    let downstream = r#"<comp lib="m" name="ROM" loc="(520,200)">
        <a name="addrWidth" val="4"/><a name="dataWidth" val="4"/>
        <a name="contents">addr/data: 4 4
b c</a></comp>"#;
    let target = format!(r#"<wire from="(360,200)" to="(380,200)"/>{downstream}"#);
    let mask = format!(
        r#"<wire from="(300,210)" to="(330,210)"/>
        <comp lib="g" name="AND Gate" loc="(360,200)"><a name="size" val="30"/>
        <a name="width" val="4"/><a name="inputs" val="2"/></comp>{}{target}"#,
        pin(330, 190, 4)
    );
    let rom = r#"<comp lib="m" name="ROM" loc="(300,210)">
        <a name="addrWidth" val="4"/><a name="dataWidth" val="4"/>
        <a name="Select" val="high"/></comp>"#;
    let address =
        r#"<comp lib="w" name="Constant" loc="(160,210)"><a name="width" val="4"/></comp>"#;
    let mux = r#"<comp lib="p" name="Multiplexer" loc="(300,210)"><a name="width" val="4"/>
        <a name="select" val="1"/><a name="enable" val="true"/><a name="disabled" val="Z"/></comp>
        <comp lib="w" name="Constant" loc="(270,200)"><a name="width" val="4"/></comp>
        <comp lib="w" name="Constant" loc="(270,220)"><a name="width" val="4"/></comp>
        <comp lib="w" name="Ground" loc="(280,230)"/>"#;
    for v in VERSIONS {
        let check = |body: &str| Clocked::compile_checked(&version(v, body), "main");
        let reject = |body: &str| {
            let error = check(body)
                .err()
                .expect("requires native address retention");
            assert!(
                error.contains("520, 200") && error.contains("地址"),
                "{error}"
            );
        };
        // Mask=0 reads 0xb. Mask=1 makes A undefined. ITA holds 0xb.
        reject(&format!("{rom}{mask}"));
        for (part, x, y) in [
            (format!("{rom}{address}"), 210, 250),
            (mux.to_owned(), 290, 230),
        ] {
            let gate =
                |source| format!(r#"{part}<comp lib="w" name="{source}" loc="({x},{y})"/>{mask}"#);
            reject(&gate("Ground"));
            check(&gate("Power")).unwrap();
            check(&format!("{part}{mask}")).unwrap();
            if v != "2.7.1" && x == 210 {
                reject(&gate("Power").replace("high", "low"));
                check(&gate("Ground").replace("high", "low")).unwrap();
            }
        }
        let grounded = format!(r#"{mux}<comp lib="w" name="Ground" loc="(290,230)"/>{mask}"#);
        check(&grounded.replace("val=\"Z\"", "val=\"0\"")).unwrap();
        let split = r#"<comp lib="w" name="Splitter" loc="(270,230)">
            <a name="incoming" val="2"/><a name="fanout" val="1"/><a name="appear" val="center"/>
            <a name="bit0" val="0"/><a name="bit1" val="none"/></comp>
            <comp lib="w" name="Constant" loc="(230,230)"><a name="width" val="2"/>
            <a name="value" val="0x2"/></comp><wire from="(230,230)" to="(270,230)"/>"#;
        reject(&format!("{mux}{split}{mask}"));
        check(&format!("{mux}{}{mask}", split.replace("0x2", "0x1"))).unwrap();
        reject(&format!(
            r#"{}<wire from="(300,200)" to="(360,200)"/>
            <comp lib="w" name="Constant" loc="(360,200)"><a name="width" val="4"/>
            <a name="value" val="0x0"/></comp>{target}"#,
            pin(300, 200, 4)
        ));
        let branch = format!(
            r#"{}<wire from="(320,200)" to="(360,200)"/>
            <comp lib="w" name="Splitter" loc="(360,200)"><a name="incoming" val="4"/>
            <a name="fanout" val="1"/><a name="appear" val="center"/>
            <a name="bit0" val="0"/><a name="bit1" val="0"/><a name="bit2" val="0"/>
            <a name="bit3" val="0"/></comp>{downstream}"#,
            pin(320, 200, 4)
        );
        check(&branch).unwrap();
        reject(&format!(
            r#"{branch}<comp lib="w" name="Constant" loc="(380,260)">
            <a name="width" val="4"/></comp><wire from="(380,200)" to="(380,260)"/>"#
        ));
        for name in ["Multiplier", "Divider"] {
            let arith = format!(
                r#"<comp lib="a" name="{name}" loc="(300,210)">
                <a name="width" val="4"/></comp>
                <comp lib="w" name="Constant" loc="(260,200)"><a name="width" val="4"/></comp>
                <comp lib="w" name="Constant" loc="(260,220)"><a name="width" val="4"/></comp>{mask}"#
            );
            check(&arith).unwrap();
            reject(&format!(
                r#"{arith}<comp lib="w" name="Splitter" loc="(280,160)">
                <a name="incoming" val="4"/><a name="fanout" val="1"/><a name="appear" val="center"/>
                <a name="bit0" val="0"/><a name="bit1" val="0"/><a name="bit2" val="0"/>
                <a name="bit3" val="none"/></comp>
                <comp lib="w" name="Constant" loc="(300,160)"><a name="width" val="3"/></comp>
                <wire from="(280,160)" to="(280,190)"/>"#
            ));
        }
    }
}

#[test]
fn permanently_disabled_memory_must_not_feed_a_later_bank_write() {
    let compile = |level: &str, select: u8, load: u8, link: bool, we: &str| {
        let wire = if link {
            r#"<wire from="(300,100)" to="(340,100)"/>"#
        } else {
            ""
        };
        let body = format!(
            r#"<comp lib="m" name="RAM" loc="(300,100)">
              <a name="bus" val="separate"/><a name="addrWidth" val="4"/>
              <a name="dataWidth" val="32"/><a name="Select" val="{level}"/></comp>
            <comp lib="w" name="Clock" loc="(230,140)"/>
            <comp lib="w" name="Constant" loc="(210,140)"><a name="value" val="0x{select}"/></comp>
            <comp lib="w" name="Constant" loc="(250,140)"><a name="value" val="0x{load}"/></comp>
            <comp lib="b" name="RegisterFile" loc="(500,110)">
              <a name="trigger" val="rising"/></comp>
            <comp lib="w" name="Clock" loc="(340,190)"/>
            <comp lib="w" name="Constant" loc="(410,200)"><a name="width" val="5"/></comp>
            {wire}{we}{}"#,
            pin(160, 100, 4)
        );
        Clocked::compile(
            &version("2.15.0.2.exe", &body),
            "main",
            Some("jar#bank.jar#Bank"),
        )
    };
    let enable = pin(380, 200, 1);
    for (level, off) in [("high", 0), ("low", 1)] {
        for (cs, load) in [(off, 1), (1 - off, 0)] {
            let message = compile(level, cs, load, true, &enable).err().unwrap();
            for text in ["RAM", "300, 100", "寄存器堆", "未知值"] {
                assert!(message.contains(text), "{message}");
            }
        }
        let disabled = r#"<comp lib="w" name="Ground" loc="(380,200)"/>"#;
        compile(level, off, 1, true, disabled).unwrap();
        compile(level, off, 1, false, &enable).unwrap();
        let mut run = compile(level, 1 - off, 1, true, &enable).unwrap();
        run.set("c380_200", 1).unwrap();
        run.tick().unwrap();
        assert_eq!(run.register(&[], "c500_110", 1).unwrap().number(), Some(0));
    }
}

#[test]
fn missing_inputs_are_ignored_but_a_dangling_wire_is_an_unknown_input() {
    for v in VERSIONS {
        for (gate, count, high) in [("AND", 3, 1), ("OR", 3, 0), ("OR", 17, 0)] {
            let body = format!(
                r#"
                <comp lib="g" name="{gate} Gate" loc="(300,200)">
                <a name="size" val="30"/><a name="inputs" val="{count}"/></comp>
                {}"#,
                pin(270, 200, 1)
            );
            let mut run = Clocked::compile_checked(&version(v, &body), "main").unwrap();
            run.set("c270_200", high).unwrap();
            assert_eq!(value(&run, "c300_200", 0), high);
            assert_eq!(run.port(&[], "c300_200", 1).unwrap().bit(0), Bit::Unknown);
            let wired = body + r#"<wire from="(210,210)" to="(270,210)"/>"#;
            let mut run = Clocked::compile_checked(&version(v, &wired), "main").unwrap();
            run.set("c270_200", high).unwrap();
            assert_eq!(run.port(&[], "c300_200", 0).unwrap().bit(0), Bit::Error);
        }
    }
}

#[test]
fn separate_memory_with_open_select_store_and_load_reads_and_writes() {
    for v in VERSIONS {
        let body = format!(
            r#"
            <comp lib="m" name="RAM" loc="(300,100)">
              <a name="bus" val="separate"/><a name="addrWidth" val="4"/>
            </comp>
            <comp lib="w" name="Clock" loc="(230,140)"/>{}{}"#,
            pin(160, 100, 4),
            pin(160, 120, 8)
        );
        let mut run = Clocked::compile_checked(&version(v, &body), "main").unwrap();
        for i in [2, 3, 4, 6] {
            assert_eq!(run.port(&[], "c300_100", i).unwrap().bit(0), Bit::Unknown);
        }
        for (address, data) in [(2, 0xab), (3, 0xce)] {
            run.set_inputs(&[("c160_100", address), ("c160_120", data)])
                .unwrap();
            assert_eq!(value(&run, "c300_100", 0), 0);
            run.tick().unwrap();
            assert_eq!(value(&run, "c300_100", 0), data);
            run.tick().unwrap();
        }
        run.set("c160_100", 2).unwrap();
        assert_eq!(value(&run, "c300_100", 0), 0xab);
        run.reset().unwrap();
        assert_eq!(run.memory(&[], "c300_100", 2), Some(0));
    }
}

#[test]
fn a_releasable_address_requires_the_native_previous_word_before_start() {
    let body = r#"
        <comp lib="w" name="Pin" loc="(140,100)"><a name="width" val="8"/></comp>
        <comp lib="g" name="Buffer" loc="(160,100)"><a name="width" val="8"/></comp>
        <comp lib="m" name="ROM" loc="(300,100)"/>"#;
    let error = Clocked::compile_checked(&version("2.16.2.2", body), "main")
        .err()
        .unwrap();
    for expected in ["main", "ROM", "300, 100", "未知值"] {
        assert!(error.contains(expected), "{error}");
    }
    // If data is unknown the register holds its previous, defined word.
    let registered = r#"
        <comp lib="w" name="Pin" loc="(130,100)"><a name="width" val="8"/></comp>
        <comp lib="w" name="Clock" loc="(140,120)"/>
        <comp lib="m" name="Register" loc="(160,100)"/>
        <comp lib="m" name="ROM" loc="(300,100)"/>"#;
    let mut run = Clocked::compile_checked(&version("2.16.2.2", registered), "main").unwrap();
    run.tick().unwrap();
    assert_eq!(value(&run, "c300_100", 1), 0);
    run.set("c130_100", 0x14).unwrap();
    run.tick().unwrap();
    run.tick().unwrap();
    assert_eq!(value(&run, "c300_100", 1), 0x14);
}

#[test]
fn a_masked_floating_bit_can_later_invalidate_a_known_address() {
    let compile = |operand: &str| {
        let body = format!(
            r#"
            <comp lib="m" name="ROM" loc="(400,200)">
            <a name="addrWidth" val="4"/><a name="dataWidth" val="4"/>
            <a name="contents">addr/data: 4 4
            b d</a></comp>
            <comp lib="g" name="AND Gate" loc="(260,200)"><a name="width" val="4"/></comp>
            {}{operand}"#,
            pin(230, 190, 4)
        );
        Clocked::compile_checked(&version("2.16.2.2", &body), "main")
    };
    let split = r#"<comp lib="w" name="Splitter" loc="(230,210)">
        <a name="incoming" val="4"/><a name="fanout" val="1"/><a name="appear" val="center"/>
        <a name="bit0" val="0"/><a name="bit1" val="0"/><a name="bit2" val="0"/>
        <a name="bit3" val="none"/></comp>
        <comp lib="w" name="Constant" loc="(250,210)">
        <a name="width" val="3"/><a name="value" val="0x7"/></comp>"#;
    // At zero, the AND returns a defined address. With bit 3 high
    // the native ROM keeps 0xb on its output even though A is E000.
    for operand in [split, r#"<wire from="(160,210)" to="(230,210)"/>"#] {
        let error = compile(operand).err().unwrap();
        assert!(error.contains("ROM") && error.contains("地址"), "{error}");
    }
    let complete = split
        .replace("none", "0")
        .replace(r#"width" val="3"#, r#"width" val="4"#);
    for operand in ["", &complete] {
        let mut run = compile(operand).unwrap();
        assert_eq!(value(&run, "c400_200", 0), 0xb);
        run.set("c230_190", 1).unwrap();
        assert_eq!(value(&run, "c400_200", 0), 0xd);
    }
}
