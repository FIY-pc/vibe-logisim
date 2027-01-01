//! Strip workbench metadata before Logisim validates the underlying signal source.
use crate::Result;
use std::collections::BTreeMap;
use vibe_circuit_document::{
    Component, Revision,
    mouse::{Role, role_for},
};

pub(crate) use vibe_circuit_document::mouse::KEY;
type Attributes = BTreeMap<String, String>;

pub(crate) fn take(
    source: &Revision,
    library: Option<&str>,
    name: &str,
    attrs: &mut Attributes,
) -> Result<Option<(String, Role)>> {
    let Some(raw) = attrs.remove(KEY) else {
        return Ok(None);
    };
    if !matches!(name, "Pin" | "Constant")
        || !source
            .libraries()
            .iter()
            .any(|(id, desc)| Some(id.as_str()) == library && desc == "#Wiring")
    {
        return Err("鼠标输入需要布线库中的信号源".into());
    }
    let role = role_for(name, &raw, attrs)?;
    Ok(Some((raw, role)))
}

pub(crate) fn update(source: &Revision, part: &Component, values: &mut Attributes) -> Result<()> {
    if values.keys().any(|k| k != KEY && k != "width") {
        return Err("鼠标输入的端口不能单独修改".into());
    }
    let mut attrs = part.attributes.clone();
    let (_, previous) =
        take(source, part.library.as_deref(), &part.name, &mut attrs)?.ok_or("鼠标输入已不存在")?;
    // A default one-bit pin often omits width in the saved file. Do not
    // turn a mapping change into an electrical edit by inserting a default.
    if let Some(width) = values.get("width") {
        if attrs.get("width").map_or("1", String::as_str) == width {
            values.remove("width");
        } else {
            attrs.insert("width".into(), width.clone());
        }
    }
    if !matches!(previous, Role::X | Role::Y)
        || role_for(&part.name, &values[KEY], &attrs)? != previous
    {
        return Err("无法更改鼠标端口的用途".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ErrorCode, Host, Request};
    use serde_json::{Value, json};
    use vibe_circuit_document::Document;

    #[test]
    fn redundant_width_one_preserves_the_implicit_native_default() {
        let xml = br##"<project version="1.0"><lib name="0" desc="#Wiring"/>
            <circuit name="main"><comp lib="0" name="Pin" loc="(200,100)">
            <a name="tristate" val="false"/>
            <a name="vibeMouse">{"version":1,"role":"x","maxX":1}</a>
            </comp></circuit></project>"##;
        let doc = Document::from_bytes("mouse.circ".into(), None, xml.to_vec(), true).unwrap();
        let pin = &doc.view().unwrap().circuits[0].components[0];
        let mut values = Attributes::from([
            (KEY.into(), r#"{"version":1,"role":"x","maxX":0}"#.into()),
            ("width".into(), "1".into()),
        ]);
        update(&doc.snapshot(), pin, &mut values).unwrap();
        assert!(!values.contains_key("width"));
    }

    #[tokio::test]
    async fn standalone_mouse_edits_keep_a_live_binding_and_apply_one_input_sample() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("product.json"),
            br#"{"schema":1,"standalone":true}"#,
        )
        .unwrap();
        let host = Host::new(dir.path().into(), dir.path().join("state"), None).unwrap();
        let send = |body: Value| host.dispatch(Request::from_value(body).unwrap());
        let doc = send(json!({"op":"new","name":"board.circ"})).await.unwrap();
        let edit = |rev: &Value, edits: Value| {
            send(json!({"op":"edit","id":doc["id"],"revision":rev,
            "circuit":"main","edit":{"kind":"batch","edits":edits}}))
        };
        let pin = |y, role, width| {
            json!({
                "kind":"place","library":"0","name":"Pin","location":{"x":300,"y":y},
                "attributes":{"width":format!("{width}"),"tristate":"false",
                    "vibeMouse":json!({"version":1,"role":role}).to_string()}
            })
        };
        let group = json!([pin(100,"x",8),pin(130,"y",8),pin(160,"buttons",5),pin(190,"valid",1),
            {"kind":"place","library":"0","name":"Clock","location":{"x":500,"y":300}}]);
        let placed = edit(&doc["revision"], group.clone()).await.unwrap();
        let rev = &placed["revision"];
        assert!(edit(rev, group).await.is_err());
        let set = |y, values: Value| json!({"kind":"attributes","id":format!("c300_{y}"),"values":values});
        let y = r#"{"version":1,"role":"y"}"#;
        let x = |min| json!({"version":1,"role":"x","minX":min,"maxX":1023,"maxY":1}).to_string();
        for bad in [
            set(100, json!({"vibeMouse":y})),
            set(100, json!({"vibeMouse":x(0),"output":"true","width":"10"})),
            set(130, json!({"vibeMouse":y,"width":"1"})),
        ] {
            assert!(edit(rev, json!([bad])).await.is_err());
        }
        let edited = edit(
            rev,
            json!([
                set(100, json!({"vibeMouse":x(0),"width":"10"})),
                set(130, json!({"vibeMouse":y,"width":"1"}))
            ]),
        )
        .await
        .unwrap();
        let run = send(json!({"op":"simulationStart","documentId":doc["id"],
            "revision":edited["revision"],"circuit":"main","engine":"auto"}))
        .await
        .unwrap();
        assert_eq!(run["engine"], "rust");
        let command =
            |c: Value| send(json!({"op":"simulationCommand","runId":run["runId"],"command":c}));
        let bind = |pins: Value| json!({"kind":"peripheral","display":"","commit":"","generation":0,"pins":pins});
        assert_eq!(
            command(bind(json!(["c300_100", "c300_100"])))
                .await
                .unwrap_err()
                .code,
            ErrorCode::PeripheralInterface
        );
        command(bind(json!([
            "c300_100", "c300_130", "c300_160", "c300_190"
        ])))
        .await
        .unwrap();
        command(json!({"kind":"tick"})).await.unwrap();
        command(json!({"kind":"trace","signals":[
            {"componentId":"c300_100","port":0},{"componentId":"c300_130","port":0}
        ]}))
        .await
        .unwrap();
        let drive = |generation, bits| {
            command(json!({"kind":"drive","generation":generation,
            "values":{"c300_100":"1111111111","c300_130":bits,"c300_160":"10101","c300_190":"1"}}))
        };
        let before = host.simulation.frame().unwrap();
        assert_eq!(
            drive(1, "00").await.unwrap_err().code,
            ErrorCode::InputFormat
        );
        assert_eq!(
            drive(0, "1").await.unwrap_err().code,
            ErrorCode::PeripheralChanged
        );
        assert_eq!(host.simulation.frame().unwrap(), before);
        drive(1, "!").await.unwrap();
        let (owner, frame, trace) = host.simulation.frame().unwrap();
        assert_eq!(trace.samples.len(), 2);
        assert_eq!(trace.samples[1].values, ["1111111111", "1"]);
        assert_eq!(frame.clock.ticks, 1);
        let changed = edit(
            &edited["revision"],
            json!([set(100, json!({"vibeMouse":x(1)}))]),
        )
        .await
        .unwrap();
        let (after, current, wave) = host.simulation.frame().unwrap();
        assert_eq!(after.run_id, owner.run_id);
        assert_eq!(after.revision, changed["revision"]);
        assert_eq!(current, frame);
        assert_eq!(wave, trace);
        drive(1, "0").await.unwrap();
        command(json!({"kind":"reset"})).await.unwrap();
        assert_eq!(
            drive(1, "1").await.unwrap_err().code,
            ErrorCode::PeripheralChanged
        );
        drive(2, "1").await.unwrap();
        host.shutdown().await;
    }
}
