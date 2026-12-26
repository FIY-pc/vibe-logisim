//! Data-only checks shared by an open document, programmatic review and the
//! local user. The caller binds the current revision, never the input file.
pub(crate) mod timing;
pub(crate) mod vectors;
use super::verification::CheckEngine;
use crate::Host;
use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::Document;
use vibe_logisim_runtime::LibrarySnapshot;

type Result<T> = std::result::Result<T, &'static str>;

/// Compatibility output groups nibbles with spaces for human display.
/// Checked values use one character per bit in both engines.
fn bit_string(raw: &str) -> String {
    raw.chars()
        .filter(|v| !v.is_ascii_whitespace())
        .map(|v| v.to_ascii_lowercase())
        .collect()
}

/// Do not silently overwrite an earlier value in a JSON pin map.
pub(super) fn signals<'de, D: Deserializer<'de>>(
    d: D,
) -> std::result::Result<BTreeMap<String, u32>, D::Error> {
    struct Pins;
    impl<'de> Visitor<'de> for Pins {
        type Value = BTreeMap<String, u32>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("引脚名与无符号整数的对应表")
        }
        fn visit_map<A: MapAccess<'de>>(
            self,
            mut entries: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            let mut pins = BTreeMap::new();
            while let Some((label, value)) = entries.next_entry()? {
                if pins.insert(label, value).is_some() {
                    return Err(serde::de::Error::custom("引脚名重复"));
                }
            }
            Ok(pins)
        }
    }
    d.deserialize_map(Pins)
}

/// A single reusable requirement. Only stimuli, observations and expectations
/// can travel with a location. No code, file paths or captured runtime state.
#[derive(Clone, serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(untagged)]
pub(crate) enum Cases {
    Vectors(Vec<vectors::Vector>),
    Sequence(timing::Sequence),
}

impl Cases {
    fn validate(&self) -> Result<()> {
        match self {
            Self::Vectors(rows) => {
                let mut seen = BTreeSet::new();
                if rows.is_empty() {
                    return Err("请提供至少一组输入与预期。");
                }
                for row in rows {
                    if row.expected.is_empty() {
                        return Err("每组输入都需要至少一个预期输出。");
                    }
                    if !seen.insert(&row.inputs) {
                        return Err("用例中有重复的输入组合。");
                    }
                }
            }
            Self::Sequence(plan) if !plan.has_expectations() => {
                return Err("请为每个采样端口指定预期值。");
            }
            Self::Sequence(plan) => plan.validate_events()?,
        }
        Ok(())
    }

    // Check the caller's scope and the interface without running anything.
    pub(crate) async fn validate_offer(
        &self,
        host: &Host,
        doc: &Document,
        circuit: &vibe_circuit_document::Circuit,
    ) -> Result<()> {
        self.validate()?;
        match self {
            Self::Sequence(plan) => plan.bind(host, doc, circuit).await.map(|_| ()),
            Self::Vectors(rows) => vectors::validate_offer(doc, circuit, rows),
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct TestFile {
    circuit: String,
    cases: Cases,
}

fn parse(input: &str) -> Result<(Option<String>, Cases)> {
    if input.len() > 512 * 1024 {
        return Err("用例超过 512 KB，请分批核对。");
    }
    let text = input.trim_start_matches('\u{feff}').trim();
    // Deserialize the original text at both levels. Going through Value first
    // would silently accept duplicate pin names, including in nested files.
    let (target, cases) = if let Ok(file) = serde_json::from_str::<TestFile>(text) {
        if file.circuit.trim().is_empty() {
            return Err("请指定用例对应的电路名称。");
        }
        (Some(file.circuit), file.cases)
    } else {
        (
            None,
            serde_json::from_str(text)
                .map_err(|_| "请检查输入输出或时序用例，每个字段只能写一次。")?,
        )
    };
    cases.validate()?;
    Ok((target, cases))
}

/// Only a named, data-only case file may leave through the native save dialog.
/// Retain the original text so that the author's pin order survives a round trip.
pub fn validate_test_file(input: &str) -> Result<()> {
    let (target, _) = parse(input)?;
    target.ok_or("请指定用例对应的电路。")?;
    Ok(())
}

// Keep the existing preference for compatibility where installed. Request
// it explicitly so that the verifier also reports the actual engine.
fn case_engine(host: &Host, doc: &Document) -> Option<CheckEngine> {
    host.simulation
        .compatibility_available(&doc.snapshot())
        .then_some(CheckEngine::Compatibility)
}

const LIBRARIES: &str = "无法确认工程依赖，或外部库在核对时发生变化。请检查后重试。";

pub(crate) async fn run(host: &Host, doc: &Document, name: &str, input: &str) -> Result<Value> {
    let (target, cases) = parse(input)?;
    if target.as_deref().is_some_and(|circuit| circuit != name) {
        return Err("用例指定的电路与核对目标不一致。");
    }
    let circuit = doc
        .circuit_view(name)
        .map_err(|_| "无法读取电路。")?
        .ok_or("找不到要核对的电路。")?;
    let snapshot = doc.snapshot();
    let libraries = host
        .native
        .lock()
        .await
        .refresh_snapshot(&snapshot)
        .map_err(|_| LIBRARIES)?;
    if !libraries.complete() {
        return Err(LIBRARIES);
    }
    let mut result = match cases {
        Cases::Vectors(rows) => {
            let mut result = vectors::local(host, doc, &circuit, rows).await?;
            result["kind"] = json!("vectors");
            result
        }
        Cases::Sequence(sequence) => {
            let mut result = timing::local(host, doc, &circuit, &sequence).await?;
            result["kind"] = json!("timing");
            result["plan"] = json!(sequence);
            result
        }
    };
    if LibrarySnapshot::read(&snapshot).map_err(|_| LIBRARIES)? != libraries {
        return Err(LIBRARIES);
    }
    result["document"] = json!(doc.id);
    result["origin"] = json!("desktop");
    result["dirty"] = json!(doc.dirty());
    result["dependencies"] = json!(libraries.fingerprint());
    result["revision"] = json!(doc.revision());
    result["circuit"] = json!(name);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_input_can_be_assigned_only_once_per_step_including_batches() {
        let text = |events: &str| {
            format!(
                r#"{{"ticks":1,"inputs":{{"D":0,"CLK":0}},"events":[{events}],"watches":[{{"pin":"Q","expected":[{{"tick":1,"value":1}}]}}]}}"#
            )
        };
        assert!(parse(&text(r#"{"tick":1,"values":{"D":1,"CLK":1}}"#)).is_ok());
        assert!(
            parse(&text(
                r#"{"tick":1,"input":"CLK","value":1},{"tick":1,"values":{"D":1}}"#
            ))
            .is_ok()
        );
        for bad in [
            r#"{"tick":1,"values":{"D":1,"D":0}}"#,
            r#"{"tick":1,"values":{}}"#,
            r#"{"tick":1,"values":{"D":0},"input":"CLK","value":1}"#,
            r#"{"tick":1,"values":{"D":1}},{"tick":1,"input":"D","value":0}"#,
            r#"{"tick":1,"values":{"CLK":1}},{"tick":1,"values":{"CLK":0}}"#,
        ] {
            assert!(parse(&text(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn instructions_are_data_and_ambiguity_cannot_pass() {
        assert_eq!(bit_string("0XxE 1010"), "0xxe1010");
        let row = r#"{"inputs":{"A":0},"expected":{"B":1}}"#;
        assert!(parse(&format!("\u{feff}[{row}]")).is_ok());
        assert!(parse(&format!("[{row},{row}]")).is_err());
        for input in [
            r#"[{"inputs":{"A":0,"A":1},"expected":{"B":1}}]"#,
            r#"[{"inputs":{"A":0},"expected":{"B":1,"B":0}}]"#,
            r#"[{"inputs":{},"expected":{}}]"#,
            r#"{"ticks":2,"watches":[]}"#,
            r#"{"ticks":1,"inputs":{"A":0,"A":1},"watches":[{"component":"x","port":0,"expected":[{"tick":0,"value":1}]}]}"#,
            r#"{"ticks":1,"program":{},"watches":[{"component":"x","port":0,"expected":[{"tick":0,"value":1}]}]}"#,
        ] {
            assert!(parse(input).is_err(), "{input}");
        }
        assert!(parse(&" ".repeat(512 * 1024 + 1)).is_err());
        let test = r#"{"circuit":"cell","cases":[{"inputs":{"A":0},"expected":{"Y":1}}]}"#;
        assert!(validate_test_file(test).is_ok());
        for bad in [
            test.replace("\"A\":0", "\"A\":1,\"A\":0"),
            test.replace("\"cell\"", "\"wrong\",\"circuit\":\"cell\""),
            test.replace("\"cases\"", "\"result\":1,\"cases\""),
        ] {
            assert!(validate_test_file(&bad).is_err());
        }
    }
}
