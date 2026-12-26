use crate::{Host, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
pub use vibe_logisim_runtime::evaluation::TraceWatch;
use vibe_logisim_runtime::xml;
use xmltree::{Element, XMLNode};

/// Explicit selection for an isolated check. Without a compatible JAR an
/// omitted choice can use the built-in model. Explicit original stays strict.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum CheckEngine {
    Auto,
    Compatibility,
}

pub(super) const MAX_VECTORS: usize = 1024;

struct Row {
    outputs: Value,
    oscillating: bool,
    signals: Option<Value>,
}

/// One input assignment and the output pins it must produce.
#[derive(Debug, Deserialize, Serialize, ts_rs::TS)]
pub struct TestVector {
    pub inputs: BTreeMap<String, u32>,
    #[serde(default)]
    pub expected: BTreeMap<String, u32>,
}
/// One propagation. Events sharing a tick run in list order. Use a
/// nonempty values map to set several inputs together before settling.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, schemars::JsonSchema, ts_rs::TS)]
#[serde(untagged, deny_unknown_fields)]
pub enum InputEvent {
    Single {
        tick: u32,
        input: String,
        value: u32,
    },
    Batch {
        tick: u32,
        #[serde(deserialize_with = "super::checks::signals")]
        values: BTreeMap<String, u32>,
    },
}

impl InputEvent {
    pub(super) fn tick(&self) -> u32 {
        match self {
            Self::Single { tick, .. } | Self::Batch { tick, .. } => *tick,
        }
    }

    pub(super) fn changes(&self) -> usize {
        match self {
            Self::Single { .. } => 1,
            Self::Batch { values, .. } => values.len(),
        }
    }

    pub(super) fn assignments(&self) -> Vec<(&str, u32)> {
        match self {
            Self::Single { input, value, .. } => vec![(input, *value)],
            Self::Batch { values, .. } => values.iter().map(|(k, v)| (k.as_str(), *v)).collect(),
        }
    }
}
/// A button pressed or released at a tick.
#[derive(Clone, Debug, Deserialize, Serialize, ts_rs::TS)]
pub struct ButtonEvent {
    pub component: String,
    pub tick: u32,
    pub pressed: bool,
}
/// One trace run: initial inputs, stimulus per tick and the ports sampled.
pub struct TracePlan {
    pub engine: Option<CheckEngine>,
    pub ticks: u32,
    pub inputs: BTreeMap<String, u32>,
    pub watches: Vec<TraceWatch>,
    pub events: Vec<InputEvent>,
    pub buttons: Vec<ButtonEvent>,
    pub reset: Option<String>,
    /// ROM component id and the words loaded into it before the run.
    pub program: Option<(String, Vec<u32>)>,
}
fn check_inputs(inputs: &BTreeMap<String, u32>) -> Result<()> {
    if inputs.len() > 256
        || inputs
            .keys()
            .any(|name| name.is_empty() || name.len() > 256)
    {
        return Err("输入必须使用有效引脚标签，最多 256 个".into());
    }
    Ok(())
}
fn input_nodes(inputs: &BTreeMap<String, u32>) -> Result<Vec<Element>> {
    check_inputs(inputs)?;
    Ok(inputs
        .iter()
        .map(|(name, value)| {
            xml(
                "input",
                &[("name", name.clone()), ("value", value.to_string())],
                vec![],
            )
        })
        .collect())
}
fn children(node: &Element) -> impl Iterator<Item = &Element> {
    node.children.iter().filter_map(XMLNode::as_element)
}
fn outputs(row: &Element, tag: &str) -> BTreeMap<String, Value> {
    children(row)
        .filter(|node| node.name == tag)
        .map(|out| {
            let value = out
                .attributes
                .get("value")
                .and_then(|s| s.parse::<u32>().ok());
            (
                out.attributes.get("name").cloned().unwrap_or_default(),
                json!({"bits":out.attributes.get("bits"), "value":value}),
            )
        })
        .collect()
}
fn watch_nodes(
    selected: &vibe_circuit_document::Circuit,
    watches: &[TraceWatch],
) -> Result<Vec<Element>> {
    let mut nodes = Vec::new();
    let mut seen = BTreeSet::new();
    for watch in watches {
        let key = watch.key();
        if !seen.insert(key.clone()) || watch.port > 255 {
            return Err("观察端口重复或无效".into());
        }
        let component = selected
            .components
            .iter()
            .find(|c| c.id == watch.component)
            .ok_or("观察元件已改变")?;
        nodes.push(xml(
            "watch",
            &[
                ("name", key),
                ("factory", component.name.clone()),
                ("x", component.location.x.to_string()),
                ("y", component.location.y.to_string()),
                ("port", watch.port.to_string()),
            ],
            vec![],
        ));
    }
    Ok(nodes)
}
impl Host {
    pub(crate) async fn verify_vectors_document(
        &self,
        doc: &vibe_circuit_document::Document,
        circuit: &str,
        vectors: Vec<TestVector>,
    ) -> Result<Value> {
        self.verify_with_signals(doc, circuit, vectors, &[]).await
    }
    // For checking derived signals against the original inputs without adding
    // temporary pins or changing the live simulation.
    pub(crate) async fn verify_with_signals(
        &self,
        doc: &vibe_circuit_document::Document,
        circuit: &str,
        vectors: Vec<TestVector>,
        watches: &[TraceWatch],
    ) -> Result<Value> {
        self.verify_batch(doc, circuit, vectors, watches, None)
            .await
    }

    async fn accelerated_rows(
        &self,
        snapshot: &vibe_circuit_document::Revision,
        circuit: &str,
        vectors: &[TestVector],
        watches: &[TraceWatch],
    ) -> std::result::Result<(Value, Vec<Row>), String> {
        let evaluation = self
            .native
            .lock()
            .await
            .evaluation(snapshot, circuit)
            .await?;
        let inputs: Vec<_> = vectors.iter().map(|v| v.inputs.clone()).collect();
        let watches = watches.to_vec();
        tokio::task::spawn_blocking(move || {
            let rows = evaluation
                .vectors_with_signals(inputs.iter(), &watches)?
                .into_iter()
                .map(|row| Row {
                    outputs: json!(row.outputs),
                    oscillating: false,
                    signals: (!watches.is_empty()).then(|| json!(row.signals)),
                })
                .collect();
            Ok((json!(evaluation.runtime), rows))
        })
        .await
        .map_err(|_| "加速计算失败")?
    }

    pub(crate) async fn verify_batch(
        &self,
        doc: &vibe_circuit_document::Document,
        circuit: &str,
        vectors: Vec<TestVector>,
        watches: &[TraceWatch],
        engine: Option<CheckEngine>,
    ) -> Result<Value> {
        if vectors.is_empty() || vectors.len() > MAX_VECTORS {
            return Err(format!("请提供 1–{MAX_VECTORS} 组测试向量").into());
        }
        let id = &doc.id;
        let revision = doc.revision();
        let snapshot = doc.snapshot();
        let selected = doc
            .circuit_view(circuit)
            .map_err(|e| e.to_string())?
            .ok_or("找不到电路")?;
        for vector in &vectors {
            check_inputs(&vector.inputs)?;
            if vector.expected.keys().any(|name| {
                !selected.components.iter().any(|c| {
                    c.name == "Pin"
                        && c.attributes.get("output").is_some_and(|v| v == "true")
                        && c.attributes.get("label") == Some(name)
                })
            }) {
                return Err("预期输出必须使用输出引脚的标签".into());
            }
        }
        let builtin = !matches!(engine, Some(CheckEngine::Compatibility))
            && !self.simulation.compatibility_available(&snapshot);
        let attempt = if builtin || matches!(engine, Some(CheckEngine::Auto)) && watches.is_empty()
        {
            if !watches.is_empty() {
                watch_nodes(&selected, watches)?;
            }
            Some(
                self.accelerated_rows(&snapshot, circuit, &vectors, watches)
                    .await,
            )
        } else {
            None
        };
        let (runtime, returned, used, fallback) = match attempt {
            Some(Ok((runtime, rows))) => (runtime, rows, "rust", None),
            Some(Err(error)) if builtin => return Err(error.into()),
            other => {
                let mut rows = vectors
                    .iter()
                    .map(|v| input_nodes(&v.inputs).map(|inputs| xml("vector", &[], inputs)))
                    .collect::<Result<Vec<_>>>()?;
                rows.extend(watch_nodes(&selected, watches)?);
                let result = self
                    .simulation
                    .verify(
                        &snapshot,
                        xml("simulate", &[("circuit", circuit.into())], rows),
                    )
                    .await
                    .map_err(|error| error.detail().unwrap_or(&error.message).to_owned())?;
                let rows = children(&result)
                    .filter(|n| n.name == "vector")
                    .map(|row| Row {
                        outputs: json!(outputs(row, "output")),
                        oscillating: row
                            .attributes
                            .get("oscillating")
                            .is_some_and(|v| v == "true"),
                        signals: (!watches.is_empty()).then(|| json!(outputs(row, "signal"))),
                    })
                    .collect();
                (
                    json!(result.attributes),
                    rows,
                    "compatibility",
                    other.and_then(|r| r.err()),
                )
            }
        };
        if returned.len() != vectors.len() {
            return Err("仿真返回了不完整的向量结果".into());
        }
        let mut passed = 0;
        let mut failed = 0;
        let mut unchecked = 0;
        let mut rows = Vec::with_capacity(vectors.len());
        for (index, (row, vector)) in returned.into_iter().zip(vectors).enumerate() {
            let matched = vector.expected.iter().all(|(key, value)| {
                row.outputs
                    .get(key)
                    .is_some_and(|a| a["value"].as_u64() == Some(u64::from(*value)))
            });
            let status = if row.oscillating || !matched {
                failed += 1;
                "failed"
            } else if vector.expected.is_empty() {
                unchecked += 1;
                "unchecked"
            } else {
                passed += 1;
                "passed"
            };
            let mut record = json!({
                "index":index, "inputs":vector.inputs, "expected":vector.expected,
                "oscillating":row.oscillating, "status":status,
            });
            record["outputs"] = row.outputs;
            if let Some(signals) = row.signals {
                record["signals"] = signals;
            }
            rows.push(record);
        }
        let mut reply = json!({
            "documentId":id, "revision":revision, "circuit":circuit, "runtime":runtime,
            "isolated":true, "passed":passed, "failed":failed, "unchecked":unchecked,
        });
        reply["rows"] = Value::Array(rows);
        if engine.is_some() || builtin {
            reply["engine"] = json!(used);
            if let Some(reason) = fallback {
                reply["fallbackReason"] = json!(reason);
            }
        }
        Ok(reply)
    }
    async fn accelerated_trace(
        &self,
        snapshot: &vibe_circuit_document::Revision,
        selected: &vibe_circuit_document::Circuit,
        plan: &TracePlan,
    ) -> std::result::Result<(Value, Vec<Value>), String> {
        if plan.reset.is_some() || !plan.buttons.is_empty() {
            return Err("按钮刺激需要原版仿真".into());
        }
        for target in plan
            .watches
            .iter()
            .map(|w| &w.component)
            .chain(plan.program.iter().map(|(target, _)| target))
        {
            let component = selected
                .components
                .iter()
                .find(|c| &c.id == target)
                .ok_or("时序检查元件已改变")?;
            if selected.components.iter().any(|other| {
                other.id != component.id
                    && other.name == component.name
                    && other.location == component.location
            }) {
                return Err("堆叠端口需要原版确认".into());
            }
        }
        let evaluation = self
            .native
            .lock()
            .await
            .evaluation(snapshot, &selected.name)
            .await?;
        let (ticks, inputs, watches, events, program) = (
            plan.ticks,
            plan.inputs.clone(),
            plan.watches.clone(),
            plan.events.clone(),
            plan.program.clone(),
        );
        tokio::task::spawn_blocking(move || {
            let samples = evaluation
                .trace_batches(
                    ticks,
                    &inputs,
                    &watches,
                    events
                        .iter()
                        .map(|event| (event.tick(), event.assignments())),
                    program
                        .as_ref()
                        .map(|(target, words)| (target.as_str(), words.as_slice())),
                )?
                .into_iter()
                .map(|sample| json!(sample))
                .collect();
            Ok((json!(evaluation.runtime), samples))
        })
        .await
        .map_err(|_| "加速计算失败")?
    }

    pub(crate) async fn trace_document(
        &self,
        doc: &vibe_circuit_document::Document,
        circuit: &str,
        plan: TracePlan,
    ) -> Result<Value> {
        let id = &doc.id;
        let revision = doc.revision();
        let TracePlan {
            engine,
            ticks,
            ref inputs,
            ref watches,
            ref events,
            ref buttons,
            ref reset,
            ref program,
        } = plan;
        let stimulus = events.iter().map(InputEvent::changes).sum::<usize>()
            + buttons.len()
            + program.as_ref().map_or(0, |p| p.1.len());
        if !(1..=10000).contains(&ticks)
            || watches.is_empty()
            || (watches.len() > 24
                && (watches.len() > 128 || watches.len() * (ticks as usize + 1) > 8192))
            || stimulus > 6000
        {
            return Err("时序检查支持 1–10000 tick、最多 6000 个刺激事件。观察超过 24 个端口时，最多 128 个端口、8192 个采样值。".into());
        }
        let snapshot = doc.snapshot();
        let selected = doc
            .circuit_view(circuit)
            .map_err(|e| e.to_string())?
            .ok_or("找不到电路")?;
        let mut nodes = input_nodes(inputs)?;
        nodes.extend(watch_nodes(&selected, watches)?);
        if let Some(id) = reset {
            let button = selected
                .components
                .iter()
                .find(|c| &c.id == id)
                .ok_or("找不到复位按钮")?;
            nodes.push(xml(
                "reset",
                &[
                    ("factory", button.name.clone()),
                    ("x", button.location.x.to_string()),
                    ("y", button.location.y.to_string()),
                ],
                vec![],
            ));
        }
        for event in events {
            let values = event.assignments();
            if event.tick() > ticks
                || values.is_empty()
                || values.iter().any(|(name, _)| !inputs.contains_key(*name))
            {
                return Err("输入事件为空、超出 tick 范围或未在初始输入中声明".into());
            }
            let tick = ("tick", event.tick().to_string());
            // Preserve the original wire format for individual changes.
            // A multi-pin event has no name, so older bridges reject it.
            nodes.push(if let [(name, value)] = values.as_slice() {
                xml(
                    "input-event",
                    &[tick, ("name", (*name).into()), ("value", value.to_string())],
                    vec![],
                )
            } else {
                let sets = values
                    .into_iter()
                    .map(|(name, value)| {
                        xml(
                            "set",
                            &[("name", name.into()), ("value", value.to_string())],
                            vec![],
                        )
                    })
                    .collect();
                xml("input-event", &[tick], sets)
            });
        }
        for button in buttons {
            if button.tick > ticks {
                return Err("按钮事件超出 tick 范围".into());
            }
            let component = selected
                .components
                .iter()
                .find(|c| c.id == button.component)
                .ok_or("找不到按钮元件")?;
            nodes.push(xml(
                "button-event",
                &[
                    ("factory", component.name.clone()),
                    ("x", component.location.x.to_string()),
                    ("y", component.location.y.to_string()),
                    ("tick", button.tick.to_string()),
                    (
                        "pressed",
                        if button.pressed { "true" } else { "false" }.into(),
                    ),
                ],
                vec![],
            ));
        }
        if let Some((rom_id, words)) = program {
            if words.len() > 4096 {
                return Err("程序刺激最多 4096 个字".into());
            }
            let rom = selected
                .components
                .iter()
                .find(|c| &c.id == rom_id)
                .ok_or("找不到程序 ROM")?;
            let mut rom_node = xml(
                "program",
                &[
                    ("factory", rom.name.clone()),
                    ("x", rom.location.x.to_string()),
                    ("y", rom.location.y.to_string()),
                ],
                vec![],
            );
            rom_node.children = words
                .iter()
                .map(|word| XMLNode::Element(xml("word", &[("value", word.to_string())], vec![])))
                .collect();
            nodes.push(rom_node);
        }
        let builtin = !matches!(engine, Some(CheckEngine::Compatibility))
            && !self.simulation.compatibility_available(&snapshot);
        let attempt = if builtin || matches!(engine, Some(CheckEngine::Auto)) {
            Some(self.accelerated_trace(&snapshot, &selected, &plan).await)
        } else {
            None
        };
        let (runtime, samples, used, fallback) = match attempt {
            Some(Ok((runtime, samples))) => (runtime, samples, "rust", None),
            Some(Err(error)) if builtin => return Err(error.into()),
            other => {
                let result = self
                    .simulation
                    .verify(
                        &snapshot,
                        xml(
                            "trace",
                            &[("circuit", circuit.into()), ("ticks", ticks.to_string())],
                            nodes,
                        ),
                    )
                    .await
                    // The runtime's own text names what the check rejected; the generic
                    // code text would lose it.
                    .map_err(|error| error.detail().unwrap_or(&error.message).to_owned())?;
                let samples = children(&result)
                    .filter(|r| r.name == "sample")
                    .map(|row| json!({
                        "tick": row.attributes.get("tick").and_then(|s| s.parse::<u32>().ok()),
                        "oscillating": row.attributes.get("oscillating").is_some_and(|v| v == "true"),
                        "signals": outputs(row, "signal"),
                    }))
                    .collect();
                (
                    json!(result.attributes),
                    samples,
                    "compatibility",
                    other.and_then(|r| r.err()),
                )
            }
        };
        let completed = samples.len() == ticks as usize + 1
            && !samples.iter().any(|r| r["oscillating"] == true);
        let mut result = json!({
            "documentId":id, "revision":revision, "circuit":circuit,
            "runtime":runtime, "isolated":true, "completed":completed, "requestedTicks":ticks,
        });
        result["samples"] = Value::Array(samples);
        if engine.is_some() || builtin {
            result["engine"] = json!(used);
            if let Some(reason) = fallback {
                result["fallbackReason"] = json!(reason);
            }
        }
        Ok(result)
    }
}
