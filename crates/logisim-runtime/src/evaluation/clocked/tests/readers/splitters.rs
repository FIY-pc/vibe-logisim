use super::{Clocked, VERSIONS, pin, value, version};

fn compile(v: &str, bits: u8, branches: u8, attrs: &str) -> Result<Clocked, String> {
    let body = format!(
        r#"{}<wire from="(100,100)" to="(140,100)"/>
        <comp lib="w" name="Splitter" loc="(140,100)">
        <a name="incoming" val="{bits}"/><a name="fanout" val="{branches}"/>
        {attrs}</comp>"#,
        pin(100, 100, bits)
    );
    Clocked::compile_checked(&version(v, &body), "main")
}

// Bit assignments observed after file loading, not the layout produced
// by creating a splitter in the editor and changing its fanout.
fn check(v: &str, branches: u8, attrs: &str, mapping: &[u8]) {
    let mut sim = compile(v, mapping.len() as u8, branches, attrs).unwrap();
    for (bit, &selected) in mapping.iter().enumerate() {
        sim.set("c100_100", 1 << bit).unwrap();
        for branch in 0..branches {
            let offset = mapping[..bit].iter().filter(|&&k| k == branch).count();
            assert_eq!(
                value(&sim, "c140_100", usize::from(branch) + 1),
                u32::from(branch == selected) << offset,
                "{v} bit {bit} branch {branch}"
            );
        }
    }
}

#[test]
fn missing_bit_assignments_apply_the_file_defaults_before_explicit_overrides() {
    for v in VERSIONS {
        check(v, 4, r#"<a name="appear" val="right"/>"#, &[0, 1, 2, 3]);
        check(v, 3, "", &[0, 1, 2, 1, 1, 1, 2, 2]);
        check(
            v,
            1,
            r#"<a name="facing" val="south"/><a name="bit1" val="none"/>
            <a name="bit2" val="none"/><a name="bit3" val="none"/>"#,
            &[0, 255, 255, 255],
        );
        check(
            v,
            3,
            r#"<a name="bit0" val="2"/><a name="bit1" val="none"/><a name="bit4" val="0"/>"#,
            &[2, 255, 2, 1, 0, 2, 2],
        );
        assert!(compile(v, 4, 2, r#"<a name="bit2" val="2"/>"#).is_err());
    }
}

#[test]
fn descending_order_only_changes_defaults_in_the_reader_that_understands_it() {
    let desc = r#"<a name="order" val="descending"/>"#;
    check("2.15.0.2.exe", 2, desc, &[0, 1, 0, 1, 1]);
    check("2.16.2.2", 2, desc, &[0, 1, 0, 0, 0]);
    // The classic loader and importing into a newer reader disagree.
    assert!(compile("2.7.1", 5, 2, desc).is_err());
}
