use super::{Clocked, VERSIONS, pin, value, version};

#[test]
fn missing_custom_port_follows_the_previous_peer_and_skips_occupied_positions() {
    let body = format!(
        r#"<comp name="tile" loc="(300,200)"/>{}
        <wire from="(300,220)" to="(340,220)"/>
        <comp lib="w" name="Pin" loc="(340,220)"><a name="output" val="true"/></comp>
        </circuit><circuit name="tile"><appear>
        <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
        <circ-port pin="40,80" x="56" y="96" width="8" height="8"/>
        <circ-port pin="110,70" x="95" y="95" width="10" height="10"/>
        <circ-port pin="110,100" x="95" y="105" width="10" height="10"/></appear>
        <comp lib="w" name="Pin" loc="(110,100)">
          <a name="output" val="true"/><a name="facing" val="west"/></comp>
        <comp lib="w" name="Pin" loc="(110,80)">
          <a name="output" val="true"/><a name="facing" val="west"/></comp>
        <comp lib="w" name="Pin" loc="(110,70)">
          <a name="output" val="true"/><a name="facing" val="west"/></comp>
        {}<wire from="(40,80)" to="(110,80)"/>"#,
        pin(260, 200, 1),
        pin(40, 80, 1)
    );
    for v in VERSIONS {
        let doc = version(v, &body);
        let mut run = Clocked::compile_checked(&doc, "main").unwrap();
        for bit in [0, 1, 0] {
            run.set("c260_200", bit).unwrap();
            assert_eq!(value(&run, "c340_220", 0), bit);
        }
        // With no peer on this side, placement depends on the complete
        // drawing bounds. Report the inner pin instead of guessing.
        let missing = body.replace(
            r#"<circ-port pin="40,80" x="56" y="96" width="8" height="8"/>"#,
            "",
        );
        let error = Clocked::compile_checked(&version(v, &missing), "main")
            .err()
            .unwrap();
        for text in ["tile", "40, 80", "位置"] {
            assert!(error.contains(text), "{error}");
        }
    }
}
