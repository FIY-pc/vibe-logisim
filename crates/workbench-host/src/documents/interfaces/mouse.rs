//! Preview edits to legacy mouse pins before committing any part of the
//! gesture, history entry, or automatic save.
use crate::{ErrorCode, Host, HostError, Result};
use vibe_circuit_document::{Edit, Revision, mouse};

fn adds_mouse(edit: &Edit) -> bool {
    match edit {
        Edit::Place {
            name, attributes, ..
        }
        | Edit::PlaceBuiltin {
            name, attributes, ..
        } => name == "Pin" && attributes.contains_key(mouse::KEY),
        _ => false,
    }
}

impl Host {
    pub(crate) async fn check_mouse_edit(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
        edit: &Edit,
    ) -> Result<()> {
        let edits = match edit {
            Edit::Batch { edits } => edits.as_slice(),
            _ => std::slice::from_ref(edit),
        };
        let replace = matches!(edit, Edit::Replace { .. });
        let inserting = edits.iter().any(adds_mouse);
        let changes_pins = |edit: &Edit| match edit {
            Edit::Delete { .. } => true,
            Edit::Attributes { values, .. } => ["width", "output", "facing", "tristate"]
                .iter()
                .any(|k| values.contains_key(*k)),
            _ => false,
        };
        if !replace && !inserting && !edits.iter().any(changes_pins) {
            return Ok(());
        }
        let mut preview = {
            let workspace = self.workspace.lock().await;
            let doc = workspace.get(id)?;
            doc.check(revision)?;
            let source = doc.snapshot();
            if source.only_circuit(circuit)
                || (!replace && !inserting && !source.has_mouse_pins(circuit))
            {
                return Ok(());
            }
            doc.fork()
        };
        let before = preview.snapshot();
        let outcome = preview.edit(revision, circuit, edit.clone())?;
        self.check_mouse_changes(&before, &preview.snapshot(), &outcome.changed_circuits)
            .await
    }

    pub(crate) async fn check_mouse_changes(
        &self,
        before: &Revision,
        after: &Revision,
        changed: &[String],
    ) -> Result<()> {
        // Replace may change sheets other than the one currently open.
        for sheet in changed {
            if before.has_mouse_pins(sheet) || after.has_mouse_pins(sheet) {
                self.check_mouse_ports(before, after, sheet, false).await?;
            }
        }
        Ok(())
    }

    pub(crate) async fn check_mouse_ports(
        &self,
        before: &Revision,
        after: &Revision,
        circuit: &str,
        translated: bool,
    ) -> Result<()> {
        vibe_circuit_services::verify_mouse_pins(
            &mut *self.native.lock().await,
            before,
            after,
            circuit,
            translated,
        )
        .await
        .map_err(|e| HostError::new(ErrorCode::InvalidCommand, e.message))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Request;
    use serde_json::{Value, json};
    use vibe_circuit_document::Document;

    const IDS: [&str; 4] = ["c220_160", "c220_190", "c220_220", "c220_250"];
    const PORTS: [(&str, i32, u8); 4] = [
        ("x", 160, 9),
        ("y", 190, 8),
        ("buttons", 220, 5),
        ("valid", 250, 1),
    ];

    fn board(used: bool) -> String {
        let parents = if used {
            r#"
            <comp name="cell" loc="(540,260)"/>
            <comp name="cell" loc="(830,260)"><a name="facing" val="north"/></comp>
            <wire from="(470,300)" to="(540,300)"/>
            <wire from="(870,260)" to="(870,330)"/>
            <comp name="Power" lib="w" loc="(470,300)"/>
            <comp name="Ground" lib="w" loc="(870,330)"/>"#
        } else {
            ""
        };
        let pins: String = PORTS
            .into_iter()
            .map(|(role, y, width)| {
                format!(
                    r#"<comp lib="w" name="Pin" loc="(220,{y})">
            <a name="tristate" val="false"/><a name="width" val="{width}"/>
            <a name="vibeMouse">{{"version":1,"role":"{role}"}}</a></comp>"#
                )
            })
            .collect();
        format!(
            r##"<project source="2.16.2.2" version="1.0">
            <lib name="w" desc="#Wiring"/><main name="main"/>
            <circuit name="main">{parents}</circuit>
            <circuit name="cell">{pins}<comp lib="w" name="Pin" loc="(220,400)">
            <a name="label" val="EN"/></comp></circuit></project>"##
        )
    }

    async fn setup(used: bool) -> (tempfile::TempDir, Host, Value) {
        open(&board(used)).await
    }

    async fn open(xml: &str) -> (tempfile::TempDir, Host, Value) {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(
            root.path().join("product.json"),
            br#"{"schema":1,"standalone":true}"#,
        )
        .unwrap();
        let path = root.path().join("board.circ");
        std::fs::write(&path, xml).unwrap();
        let host = Host::new(root.path().into(), root.path().join("state"), None).unwrap();
        let doc = host
            .dispatch(Request::from_value(json!({"op":"open","path":path})).unwrap())
            .await
            .unwrap();
        (root, host, doc)
    }

    fn edit(doc: &Value, op: Value) -> Request {
        Request::from_value(
            json!({"op":"edit","id":doc["id"],"revision":doc["revision"],
            "circuit":"cell","edit":op}),
        )
        .unwrap()
    }

    fn translate(ids: &[&str], x: i32, y: i32) -> Value {
        json!({"kind":"move","ids":ids,"delta":{"x":x,"y":y},"detach":true})
    }

    #[tokio::test]
    async fn legacy_edits_cannot_reassign_a_wired_enable_to_valid() {
        let (root, host, doc) = setup(true).await;
        let paste: Vec<_> = PORTS
            .into_iter()
            .map(|(role, y, width)| {
                json!({"kind":"place","name":"Pin","library":"w","location":{"x":120,"y":y-10},
                "attributes":{"width":width.to_string(),"tristate":"false",
                    "vibeMouse":json!({"version":1,"role":role}).to_string()}})
            })
            .collect();
        let xml = board(true).replace("(220,160)", "(220,460)");
        for op in [
            translate(&IDS, 0, 300),
            json!({"kind":"batch","edits":[translate(&IDS[..2],0,300),translate(&IDS[2..],0,300)]}),
            json!({"kind":"delete","ids":IDS}),
            json!({"kind":"batch","edits":paste}),
            json!({"kind":"replace","xml":xml}),
            json!({"kind":"attributes","id":IDS[0],"values":{"width":"10","vibeMouse":r#"{"version":1,"role":"x"}"#}}),
        ] {
            let error = host.dispatch(edit(&doc, op.clone())).await.unwrap_err();
            assert_eq!(error.code, ErrorCode::InvalidCommand);
            for text in ["旧版鼠标输入", "「cell」", "「main」", "保留原有接线"] {
                assert!(error.message.contains(text), "{op}: {}", error.message);
            }
            let current = host
                .dispatch(Request::from_value(json!({"op":"read","id":doc["id"]})).unwrap())
                .await
                .unwrap();
            assert_eq!(current["revision"], doc["revision"]);
            assert_eq!(current["canUndo"], doc["canUndo"]);
        }
        assert_eq!(
            std::fs::read_to_string(root.path().join("board.circ")).unwrap(),
            board(true)
        );
        let moved = host
            .dispatch(edit(&doc, translate(&IDS, -50, 0)))
            .await
            .unwrap();
        let undo = host
            .dispatch(
                Request::from_value(
                    json!({"op":"undo","id":doc["id"],"revision":moved["revision"]}),
                )
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(undo["revision"], doc["revision"]);
        host.dispatch(edit(
            &doc,
            json!({"kind":"attributes","id":IDS[0],
            "values":{"vibeMouse":r#"{"version":1,"role":"x","maxX":319}"#}}),
        ))
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn replacing_a_project_checks_only_the_instances_it_keeps() {
        use std::sync::atomic::AtomicBool;
        let (root, host, doc) = setup(true).await;
        let view = serde_json::from_value(json!({
            "id":doc["id"],"revision":doc["revision"],"path":root.path().join("board.circ"),
            "circuit":"main","instance":[],"selection":[],"sequence":1
        }))
        .unwrap();
        let ticket = host.editor_open(view).await.unwrap();
        let (base, source) = host.editor_source(ticket.id).await.unwrap();
        let stopped = AtomicBool::new(false);
        let moved = board(true).replace("(220,160)", "(220,460)");
        let one_left = moved.replace(r#"<comp name="cell" loc="(540,260)"/>"#, "");
        let dangling = board(true).replace(r#"<circuit name="cell">"#, r#"<circuit name="other">"#);
        for xml in [moved, one_left, dangling] {
            let error = host
                .editor_replace(ticket.id, &base, xml, &stopped)
                .await
                .unwrap_err();
            assert!(error.contains("旧版鼠标输入"), "{error}");
            assert_eq!(host.editor_source(ticket.id).await.unwrap().1, source);
        }
        let no_parents = board(false).replace("(220,160)", "(220,460)");
        let result = host
            .editor_replace(ticket.id, &base, no_parents, &stopped)
            .await
            .unwrap();
        assert_eq!(result["state"], "applied");
        host.shutdown().await;
    }

    #[tokio::test]
    async fn unused_definitions_and_ordinary_pins_remain_editable() {
        let (_root, host, doc) = setup(false).await;
        host.dispatch(edit(&doc, json!({"kind":"delete","ids":IDS})))
            .await
            .unwrap();
        let (_root, host, doc) = setup(true).await;
        host.dispatch(edit(&doc, json!({"kind":"delete","ids":["c220_400"]})))
            .await
            .unwrap();
        let incomplete = board(true).replace(r#""role":"valid""#, r#""role":"other""#);
        let (_root, host, doc) = open(&incomplete).await;
        host.dispatch(edit(&doc, json!({"kind":"delete","ids":IDS})))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_private_mouse_and_a_definition_rename_leave_legacy_terminals_alone() {
        let (_root, host, doc) = setup(true).await;
        let parts: Vec<_> = PORTS
            .into_iter()
            .map(|(role, y, width)| {
                json!({"kind":"place","name":"Constant","library":"w","location":{"x":120,"y":y-10},
            "attributes":{"width":width.to_string(),"value":"0x0","facing":"east",
                "vibeMouse":json!({"version":2,"role":role}).to_string()}})
            })
            .collect();
        host.dispatch(edit(&doc, json!({"kind":"batch","edits":parts})))
            .await
            .unwrap();
        let next = host
            .dispatch(Request::from_value(json!({"op":"read","id":doc["id"]})).unwrap())
            .await
            .unwrap();
        host.dispatch(edit(
            &next,
            json!({"kind":"renameCircuit","name":"control"}),
        ))
        .await
        .unwrap();
    }

    #[test]
    fn interface_checks_never_load_project_libraries() {
        let xml = board(true)
            .replace(
                "<main ",
                r#"<lib name="p" desc="jar#device.jar#Device"/><main "#,
            )
            .replace(
                "<circuit name=\"main\">",
                r#"<circuit name="main"><comp lib="p" name="Device" loc="(600,600)"/>"#,
            );
        let doc = Document::from_bytes("test.circ".into(), None, xml.into_bytes(), false).unwrap();
        let projected = doc.snapshot().pin_interface("cell").unwrap();
        assert_eq!(projected.library_descriptors(), ["#Wiring"]);
        assert_eq!(
            projected
                .circuit_view("main")
                .unwrap()
                .unwrap()
                .components
                .len(),
            2
        );
        assert_eq!(
            projected
                .circuit_view("cell")
                .unwrap()
                .unwrap()
                .components
                .len(),
            5
        );
        assert!(!String::from_utf8_lossy(projected.bytes()).contains("Device"));
    }
}
