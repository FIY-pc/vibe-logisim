//! Bounded pin checks. Every input combination starts with a fresh state
//! in the verification process. Do not expose the trace/program API here.
use super::Result;
use crate::documents::verification::MAX_VECTORS;
use crate::{Host, TestVector};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use vibe_circuit_document::{Circuit, Component};

#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Vector {
    /// All input pin labels mapped to unsigned values fitting their widths.
    #[serde(deserialize_with = "super::signals")]
    pub inputs: BTreeMap<String, u32>,
    /// Output pin labels to check. Omit to sample outputs without asserting correctness.
    #[serde(default, deserialize_with = "super::signals")]
    pub expected: BTreeMap<String, u32>,
}

const RANGE: &str = "每次请提供 1–64 行，每页最多 128 个引脚，每批最多 2048 个引脚值。";
const LABEL: &str = "校验需要每个引脚都有唯一的非空标签，标签最多 128 字节。";
const VALUE: &str = "请逐行提供全部输入引脚，预期只写输出引脚，数值须在引脚位宽内。";
const FAILED: &str = "原生校验未完成，请在工作台检查引脚、电路和运行环境。";

pub(super) fn builtin_pin(c: &Component, libraries: &[(String, String)]) -> bool {
    c.name == "Pin"
        && c.library.as_ref().is_some_and(|id| {
            let mut matches = libraries.iter().filter(|(key, _)| key == id);
            matches!(
                matches.next().map(|(_, desc)| desc.as_str()),
                Some("#Wiring" | "#Base")
            ) && matches.next().is_none()
        })
}

pub(super) fn output_pin(c: &Component) -> bool {
    c.attributes.get("output").is_some_and(|s| s == "true")
}

pub(super) fn pin_width(c: &Component) -> Result<u32> {
    let width = c
        .attributes
        .get("width")
        .map_or(Ok(1), |v| v.parse::<u32>())
        .map_err(|_| VALUE)?;
    if !(1..=32).contains(&width) {
        return Err(VALUE);
    }
    Ok(width)
}

/// Pin labels visible to Logisim's input driver. A subcircuit named
/// "Pin" in a referenced file is not a built-in pin.
pub(super) fn pin_widths<'a>(
    circuit: &'a Circuit,
    libraries: &[(String, String)],
    include_outputs: bool,
) -> Result<BTreeMap<&'a str, (bool, u32)>> {
    let mut pins = BTreeMap::new();
    for c in circuit
        .components
        .iter()
        .filter(|c| builtin_pin(c, libraries))
    {
        let output = output_pin(c);
        if !include_outputs && output {
            continue;
        }
        let label = c.attributes.get("label").ok_or(LABEL)?.as_str();
        let width = pin_width(c)?;
        if label.trim().is_empty()
            || label.len() > 128
            || pins.insert(label, (output, width)).is_some()
        {
            return Err(LABEL);
        }
        if pins.len() > 128 {
            return Err("每张电路最多核对 128 个引脚。");
        }
    }
    Ok(pins)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Audience {
    // The user explicitly opened a local file. This can use the full desktop
    // vector budget. Never use it for requests from a connected program.
    Local,
    Review,
    External,
}

fn validate_for(
    circuit: &Circuit,
    libraries: &[(String, String)],
    rows: &[Vector],
    audience: Audience,
) -> Result<()> {
    if audience == Audience::Local {
        if !(1..=MAX_VECTORS).contains(&rows.len()) {
            return Err("每次请提供 1–1024 组输入与预期输出。");
        }
    } else if !(1..=64).contains(&rows.len()) {
        return Err(RANGE);
    }
    let pins = pin_widths(circuit, libraries, true)?;
    let inputs = pins.values().filter(|(output, _)| !output).count();
    if audience != Audience::Local && pins.len() * rows.len() > 2048 {
        return Err(RANGE);
    }
    if inputs == pins.len() {
        return Err("请先为电路添加输出引脚。");
    }
    for row in rows {
        if row.inputs.len() != inputs {
            return Err(VALUE);
        }
        for (values, expected) in [(&row.inputs, false), (&row.expected, true)] {
            for (label, value) in values {
                let &(output, width) = pins.get(label.as_str()).ok_or(VALUE)?;
                if output != expected || u64::from(*value) >= (1u64 << width) {
                    return Err(VALUE);
                }
            }
        }
    }
    Ok(())
}

pub(super) fn validate_offer(
    doc: &vibe_circuit_document::Document,
    circuit: &Circuit,
    rows: &[Vector],
) -> Result<()> {
    validate_for(
        circuit,
        &doc.snapshot().libraries(),
        rows,
        Audience::External,
    )
}

pub(crate) async fn compare(
    host: &Host,
    doc: &vibe_circuit_document::Document,
    circuit: &Circuit,
    rows: Vec<Vector>,
) -> Result<Value> {
    check(host, doc, circuit, rows, true).await
}

async fn execute(
    host: &Host,
    doc: &vibe_circuit_document::Document,
    circuit: &Circuit,
    rows: Vec<Vector>,
    audience: Audience,
) -> Result<Value> {
    validate_for(circuit, &doc.snapshot().libraries(), &rows, audience)?;
    let vectors = rows
        .into_iter()
        .map(|row| TestVector {
            inputs: row.inputs,
            expected: row.expected,
        })
        .collect();
    let mut report = host
        .verify_batch(
            doc,
            &circuit.name,
            vectors,
            &[],
            super::case_engine(host, doc),
        )
        .await
        .map_err(|_| FAILED)?;
    for row in report["rows"].as_array_mut().ok_or(FAILED)? {
        let expected = row["expected"].as_object().ok_or(FAILED)?.clone();
        let outputs = row["outputs"].as_object_mut().ok_or(FAILED)?;
        if audience != Audience::External {
            outputs.retain(|label, _| expected.contains_key(label));
        }
        for reading in outputs.values_mut() {
            if let Some(bits) = reading["bits"].as_str() {
                reading["bits"] = json!(super::bit_string(bits));
            }
        }
    }
    Ok(report)
}

pub(super) async fn local(
    host: &Host,
    doc: &vibe_circuit_document::Document,
    circuit: &Circuit,
    rows: Vec<Vector>,
) -> Result<Value> {
    let labels: std::collections::BTreeSet<_> =
        rows.iter().flat_map(|row| row.expected.keys()).collect();
    let libraries = doc.snapshot().libraries();
    let targets: Vec<_> = circuit
        .components
        .iter()
        .filter(|c| builtin_pin(c, &libraries) && output_pin(c))
        .filter_map(|c| {
            let pin = c.attributes.get("label")?;
            labels
                .contains(pin)
                .then(|| json!({"pin":pin,"component":c.id,"port":0}))
        })
        .collect();
    let report = execute(host, doc, circuit, rows, Audience::Local).await?;
    Ok(
        json!({"rows":report["rows"],"passed":report["passed"],"failed":report["failed"],
        "engine":report.get("engine").ok_or(FAILED)?, "completed":true, "isolated":true,
        "targets":targets}),
    )
}

pub(crate) async fn check(
    host: &Host,
    doc: &vibe_circuit_document::Document,
    circuit: &Circuit,
    rows: Vec<Vector>,
    reviewing: bool,
) -> Result<Value> {
    let mut report = execute(
        host,
        doc,
        circuit,
        rows,
        if reviewing {
            Audience::Review
        } else {
            Audience::External
        },
    )
    .await?;
    // Never forward the host document ID, native runtime metadata or
    // native error strings. Include counterexamples before passing rows.
    let rows = report["rows"].as_array_mut().ok_or(FAILED)?;
    let count = rows.len();
    rows.sort_by_key(|row| row["status"] != "failed");
    let mut budget = 48 * 1024usize;
    let mut samples = Vec::new();
    for row in rows {
        let Some(left) = budget.checked_sub(row.to_string().len()) else {
            break;
        };
        budget = left;
        samples.push(row.take());
    }
    Ok(json!({
        "isolated":true,
        "passed":report["passed"],"failed":report["failed"],"unchecked":report["unchecked"],
        "omitted":count-samples.len(),"rows":samples
    }))
}

/// Failed rows sort first in each report. Match the original input
/// index and compare individual assertions even when both rows failed.
pub(crate) fn mark_regressions(before: &Value, after: &mut Value) -> Result<()> {
    let original = before["rows"].as_array().ok_or(FAILED)?;
    for row in after["rows"].as_array_mut().ok_or(FAILED)? {
        let old = original
            .iter()
            .find(|r| r["index"] == row["index"])
            .ok_or(FAILED)?;
        let mut lost = Vec::new();
        if old["oscillating"] == false {
            for (label, expected) in row["expected"].as_object().ok_or(FAILED)? {
                if old["outputs"][label]["value"] == *expected
                    && (row["oscillating"] != false || row["outputs"][label]["value"] != *expected)
                {
                    lost.push(label.clone());
                }
            }
        }
        row["regressedOutputs"] = json!(lost);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use vibe_circuit_document::{Component, Point};

    #[test]
    fn compare_by_input_index_and_do_not_trust_an_oscillating_value() {
        let row = |index: usize, value: Option<u32>, oscillating: bool| {
            json!({
                "index":index, "expected":{"X":1}, "outputs":{"X":{"value":value}},
                "oscillating":oscillating
            })
        };
        let before = json!({"rows":[
            row(1,Some(1),true),row(2,Some(0),false),
            row(0,Some(1),false),row(3,Some(1),false)
        ]});
        let mut after = json!({"rows":[
            row(0,Some(1),true),row(1,Some(0),false),
            row(3,None,false),row(2,Some(1),false)
        ]});
        mark_regressions(&before, &mut after).unwrap();
        for (i, row) in after["rows"].as_array().unwrap().iter().enumerate() {
            let lost = if i == 0 || i == 2 {
                json!(["X"])
            } else {
                json!([])
            };
            assert_eq!(row["regressedOutputs"], lost);
        }
    }

    fn pin(label: &str, output: bool, width: usize) -> Component {
        Component {
            name: "Pin".into(),
            id: label.into(),
            library: Some("0".into()),
            location: Point { x: 0, y: 0 },
            attributes: BTreeMap::from([
                ("label".into(), label.into()),
                ("output".into(), output.to_string()),
                ("width".into(), width.to_string()),
            ]),
        }
    }

    #[test]
    fn direction_width_and_work_are_checked_before_starting_a_process() {
        fn validate(
            circuit: &Circuit,
            libraries: &[(String, String)],
            rows: &[Vector],
        ) -> Result<()> {
            let a = validate_for(circuit, libraries, rows, Audience::External);
            let b = validate_for(circuit, libraries, rows, Audience::Review);
            assert_eq!(a, b);
            a
        }
        let libraries = [("0".into(), "#Wiring".into())];
        let mut circuit = Circuit {
            display_carrier: None,
            name: "main".into(),
            components: vec![pin("x", false, 32), pin("y", true, 2)],
            wires: vec![],
        };
        let row = |a: &str, b: &str, y| Vector {
            inputs: BTreeMap::from([(a.into(), u32::MAX)]),
            expected: BTreeMap::from([(b.into(), y)]),
        };
        assert!(validate(&circuit, &libraries, &[row("x", "y", 3)]).is_ok());
        assert_eq!(
            validate(&circuit, &libraries, &[row("x", "y", 4)]),
            Err(VALUE)
        );
        assert_eq!(
            validate(&circuit, &libraries, &[row("x", "x", 0)]),
            Err(VALUE)
        );
        assert_eq!(
            validate(&circuit, &libraries, &[row("z", "y", 0)]),
            Err(VALUE)
        );
        let rows: Vec<_> = (0..65).map(|_| row("x", "y", 0)).collect();
        assert_eq!(validate(&circuit, &libraries, &rows), Err(RANGE));
        let batch: Vec<_> = (0..=MAX_VECTORS)
            .map(|n| Vector {
                inputs: BTreeMap::from([("x".into(), n as u32)]),
                expected: BTreeMap::from([("y".into(), 0)]),
            })
            .collect();
        assert!(validate_for(&circuit, &libraries, &batch[..MAX_VECTORS], Audience::Local).is_ok());
        assert!(validate_for(&circuit, &libraries, &batch, Audience::Local).is_err());
        circuit.components.push(pin("y", true, 1));
        assert_eq!(validate(&circuit, &libraries, &rows[..1]), Err(LABEL));
        circuit.components.pop();
        circuit
            .components
            .extend((0..32).map(|n| pin(&n.to_string(), true, 1)));
        assert_eq!(validate(&circuit, &libraries, &rows[..64]), Err(RANGE));
    }
}
