use std::collections::BTreeMap;
use vibe_circuit_document::{Document, Edit, Error, Point, display};

fn open(xml: &str) -> Document {
    Document::from_bytes("pair.circ".into(), None, xml.as_bytes().to_vec(), true).unwrap()
}

#[test]
fn specialize_preserves_the_original_and_copies_the_definition_verbatim() {
    let cell = r#"<circuit name='cell' extra="keep">
    <!-- template -->
    <a name="circuit" val="cell"/>
    <a name="clabel" val="cell"/>
    <appear>
      <circ-port pin="10,20" x="46" y="56" width="8" height="8"/>
      <circ-anchor facing="east" x="77" y="57" width="6" height="6"/>
    </appear>
    <comp lib="0" loc="(10,20)" name="Pin"><a name="label" val="cell"/></comp>
    <comp loc="(100,20)" name="leaf" />
    <wire from="(10,20)" to="(100,20)"/>
    <other name="cell"><![CDATA[opaque]]></other>
  </circuit>"#;
    let xml = format!(
        r##"<project version="1.0">
  <lib name="0" desc="#Wiring"/>
  <main name="top"/>
  <circuit name="top"><comp name="parent" loc="(0,0)"/><comp name="parent" loc="(50,0)"/></circuit>
  <circuit name="parent">
    <comp loc="(-10,20)" name='cell'><a name="facing" val="north"/></comp>
    <comp loc="(50,20)" name='cell'/>
    <wire from="(0,20)" to="(50,20)"/>
  </circuit>
  {cell}
  <circuit name="leaf"/>
</project>"##
    )
    .replace('\n', "\r\n");
    let mut doc = open(&xml);
    let base = doc.revision_identity();
    let copy = doc
        .preview_specialize(&doc.revision(), "parent", "cm10_20", "A & B")
        .unwrap();
    let expected = xml
        .replace("(-10,20)\" name='cell'", "(-10,20)\" name='A &amp; B'")
        .replace(
            "\r\n</project>",
            &format!(
                "\r\n  {}\r\n</project>",
                cell.replacen("name='cell'", "name='A &amp; B'", 1)
                    .replacen("val=\"cell\"", "val=\"A &amp; B\"", 1)
                    .replace('\n', "\r\n")
            ),
        );
    assert_eq!(doc.bytes(), xml.as_bytes());
    assert_eq!(copy.bytes(), expected.as_bytes());
    let changed = doc.apply_fork(&base, &copy, "分离实例").unwrap();
    assert_eq!(changed.changed_circuits, ["parent", "A & B"]);
    assert_eq!(doc.bytes(), copy.bytes());
    doc.undo(&doc.revision()).unwrap();
    assert_eq!(doc.bytes(), xml.as_bytes());
    doc.redo(&doc.revision()).unwrap();
    assert_eq!(doc.bytes(), expected.as_bytes());
}

#[test]
fn recognizes_text_and_omitted_circuit_properties() {
    for body in ["", "<a name='circuit' extra='x'>cell</a>"] {
        let doc = open(&format!(
            "<project><circuit name='cell'>{body}</circuit><circuit name='root'><comp name='cell' loc='10,20'/></circuit></project>"
        ));
        let copy = doc
            .preview_specialize(&doc.revision(), "root", "c10_20", "独立")
            .unwrap();
        assert_eq!(copy.view().unwrap().main, "cell");
        let result = std::str::from_utf8(copy.bytes()).unwrap();
        assert!(result.contains(&format!(
            "<circuit name='独立'>{}</circuit>",
            body.replace("cell", "独立")
        )));
    }
}

#[test]
fn refuses_ambiguous_or_unresolvable_references() {
    let doc = open(
        "<project><circuit name='top'><comp loc='0,0' name='cell'/></circuit><circuit name='cell'/></project>",
    );
    assert!(matches!(
        doc.preview_specialize("stale", "top", "c0_0", "copy"),
        Err(Error::StaleRevision)
    ));
    for name in ["", "  ", "bad\nname", "top", "cell"] {
        assert!(
            doc.preview_specialize(&doc.revision(), "top", "c0_0", name)
                .is_err()
        );
    }
    assert!(
        doc.preview_specialize(&doc.revision(), "top", "c1_1", "copy")
            .is_err()
    );
    for (instance, body) in [
        ("<comp lib='0' name='cell' loc='0,0'/>", ""),
        ("<comp name='missing' loc='0,0'/>", ""),
        (
            "<comp name='cell' loc='0,0'/><comp name='cell' loc='(0,0)'/>",
            "",
        ),
        (
            "<comp name='cell' loc='0,0'/>",
            "<comp name='top' loc='10,20'/>",
        ),
        (
            "<comp name='cell' loc='0,0'/>",
            "<comp name='copy' loc='10,20'/>",
        ),
        (
            "<comp name='cell' loc='0,0'/>",
            "<comp lib='' name='copy' loc='10,20'/>",
        ),
        (
            "<comp name='cell' loc='0,0'/>",
            "<a name='circuit' val='other'/>",
        ),
    ] {
        let doc = open(&format!(
            "<project><circuit name='top'>{instance}</circuit><circuit name='cell'>{body}</circuit></project>"
        ));
        assert!(
            doc.preview_specialize(&doc.revision(), "top", "c0_0", "copy")
                .is_err()
        );
    }
}

#[test]
fn adding_a_copy_does_not_repair_unrelated_missing_references() {
    for extra in [
        "<toolbar><tool name='copy'/></toolbar>",
        "<mappings><tool lib='' name='copy'/></mappings>",
        "<circuit name='other'><comp name='copy' loc='20,20'/></circuit>",
    ] {
        let xml = format!(
            "<project>{extra}<circuit name='top'><comp name='cell' loc='0,0'/></circuit><circuit name='cell'/></project>"
        );
        let doc = open(&xml);
        assert!(
            doc.preview_specialize(&doc.revision(), "top", "c0_0", "copy")
                .is_err()
        );
        assert_eq!(doc.bytes(), xml.as_bytes());
    }
}

#[test]
fn refuses_to_duplicate_peripheral_identities_and_implicit_receivers() {
    for key in [
        display::KEY,
        display::LEGACY_KEY,
        "buttonDefinition",
        "vibeMouse",
        "vibePicture",
    ] {
        let doc = open(&format!(
            "<project><circuit name='top'><comp name='cell' loc='0,0'/></circuit><circuit name='cell'><comp lib='0' name='Pin' loc='10,20'><a name='{key}' val='opaque'/></comp></circuit></project>"
        ));
        assert!(
            doc.preview_specialize(&doc.revision(), "top", "c0_0", "copy")
                .is_err()
        );
    }
    let mut doc = open("<project><circuit name='top'/></project>");
    doc.edit(
        &doc.revision(),
        "top",
        Edit::Place {
            name: "VibeDisplay_0".into(),
            library: None,
            location: Point { x: 0, y: 0 },
            attributes: BTreeMap::from([(
                display::KEY.into(),
                r#"{"version":1,"size":[180,100],"inputs":[],"update":"live","layers":[]}"#.into(),
            )]),
        },
    )
    .unwrap();
    assert!(
        doc.preview_specialize(&doc.revision(), "top", "c0_0", "copy")
            .is_err()
    );
    // A receiver must not be copied even when selected through an instance
    // with no drawing. Conversely, never turn an ordinary copy into one.
    doc.edit(
        &doc.revision(),
        "top",
        Edit::Place {
            name: "VibeDisplay_0".into(),
            library: None,
            location: Point { x: 50, y: 0 },
            attributes: BTreeMap::new(),
        },
    )
    .unwrap();
    assert!(
        doc.preview_specialize(&doc.revision(), "top", "c50_0", "copy")
            .is_err()
    );
    let text = std::str::from_utf8(doc.bytes())
        .unwrap()
        .replace("VibeDisplay_0", "normal");
    let normal = open(&text);
    assert!(
        normal
            .preview_specialize(&normal.revision(), "top", "c50_0", "VibeDisplay_0")
            .is_err()
    );
}
