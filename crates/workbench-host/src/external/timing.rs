//! A bounded trace of a fresh circuit. There is no way to address a
//! running simulation, load a program or supply an arbitrary watch name.
use super::{Context, Result, vectors::pin_widths};
use crate::{
    Host,
    documents::verification::{InputEvent, TracePlan, TraceWatch},
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Circuit, Document, Point};

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Timing {
    /// Snapshot for this circuit from inspect_circuit.
    snapshot: String,
    /// Defaults to the definition visible in the window.
    circuit: Option<String>,
    sequence: Sequence,
}

#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Sequence {
    /// Advance 1–128 ticks. Samples include tick 0.
    ticks: u32,
    /// Initial unsigned value of every named input pin. Omit for no inputs.
    #[serde(default)]
    inputs: BTreeMap<String, u32>,
    /// Up to 64 input changes. At a given tick they propagate individually in list order.
    #[serde(default)]
    events: Vec<Stimulus>,
    /// 1–12 distinct ports. Limit (ticks+1) times port count to 512.
    watches: Vec<Watch>,
}

#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Stimulus {
    /// 0 through ticks inclusive. At most one change per pin per tick.
    tick: u32,
    input: String,
    value: u32,
}

#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Watch {
    /// Component ID from this definition.
    component: String,
    /// Port index from trace_connections.
    port: u32,
    /// Optional unsigned values to check. Up to 64 checks total.
    #[serde(default)]
    expected: Vec<Expected>,
}

#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Expected {
    tick: u32,
    value: u32,
}

const SIZE: &str = "每次请核对 1–128 个时钟步、1–12 个端口，含第 0 步最多 512 个采样值、64 个输入事件和 64 个预期值。";
const INPUT: &str =
    "请提供所有输入引脚的初值，检查事件的步数、标签与位宽。同一步每个输入只能改变一次。";
const PORT: &str = "请检查元件、端口和预期步数。端口不能重复，同一端口每步只能有一个预期。";
const FAILED: &str = "时序检查未完成，请核对引脚、端口编号和电路运行环境。";

impl Sequence {
    fn validate(&self, doc: &Document, circuit: &Circuit) -> Result<()> {
        if !(1..=128).contains(&self.ticks)
            || !(1..=12).contains(&self.watches.len())
            || self.watches.len() * (self.ticks as usize + 1) > 512
            || self.events.len() > 64
            || self
                .watches
                .iter()
                .map(|watch| watch.expected.len())
                .sum::<usize>()
                > 64
        {
            return Err(SIZE);
        }
        let pins = pin_widths(circuit, &doc.snapshot().libraries(), false)?;
        let fits = |name: &str, value: u32| {
            pins.get(name)
                .is_some_and(|&(_, width)| u64::from(value) < (1u64 << width))
        };
        let mut changes = BTreeSet::new();
        if self.inputs.len() != pins.len()
            || self.inputs.iter().any(|(name, value)| !fits(name, *value))
            || self.events.iter().any(|event| {
                event.tick > self.ticks
                    || !fits(&event.input, event.value)
                    || !changes.insert((event.tick, &event.input))
            })
        {
            return Err(INPUT);
        }
        let mut ports = BTreeSet::new();
        for watch in &self.watches {
            let mut ticks = BTreeSet::new();
            if watch.port > 255
                || !ports.insert((&watch.component, watch.port))
                || !circuit.components.iter().any(|c| c.id == watch.component)
                || watch
                    .expected
                    .iter()
                    .any(|e| e.tick > self.ticks || !ticks.insert(e.tick))
            {
                return Err(PORT);
            }
        }
        Ok(())
    }

    pub(super) fn validate_for_review(&self, doc: &Document, circuit: &Circuit) -> Result<()> {
        self.validate(doc, circuit)?;
        if self.watches.len() > 4
            || self.events.len() > 16
            || self.watches.iter().any(|w| w.expected.is_empty())
            || self.watches.iter().map(|w| w.expected.len()).sum::<usize>() > 16
        {
            return Err(
                "建议中的时序核对最多支持 4 个端口、16 个输入事件和 16 个预期值。每个端口都需给出预期。",
            );
        }
        Ok(())
    }

    /// Read the actual port endpoints from the same native observations
    /// used to draw the review. A gate can keep its ID and port index
    /// while the port moves to another wire.
    pub(super) fn locations(&self, observation: &Value) -> Result<Vec<Point>> {
        let parts = observation["focus"]["components"].as_array().ok_or(PORT)?;
        self.watches
            .iter()
            .map(|watch| {
                let part = parts
                    .iter()
                    .find(|part| part["componentId"] == watch.component)
                    .ok_or(PORT)?;
                let end = part["ends"]
                    .as_array()
                    .ok_or(PORT)?
                    .iter()
                    .find(|end| end["index"] == watch.port)
                    .ok_or(PORT)?;
                serde_json::from_value(end["location"].clone()).map_err(|_| PORT)
            })
            .collect()
    }

    fn plan(&self) -> TracePlan {
        TracePlan {
            engine: None,
            ticks: self.ticks,
            inputs: self.inputs.clone(),
            watches: self
                .watches
                .iter()
                .map(|w| TraceWatch {
                    component: w.component.clone(),
                    port: w.port,
                    name: None,
                })
                .collect(),
            events: self
                .events
                .iter()
                .map(|e| InputEvent {
                    input: e.input.clone(),
                    tick: e.tick,
                    value: e.value,
                })
                .collect(),
            buttons: vec![],
            reset: None,
            program: None,
        }
    }
}

// Only these fields from the native trace are eligible to cross the pipe.
#[derive(Deserialize, Serialize)]
struct Sample {
    tick: u32,
    oscillating: bool,
    signals: BTreeMap<String, Reading>,
}

#[derive(Deserialize, Serialize)]
struct Reading {
    bits: String,
    value: Option<u32>,
}

fn evaluate(sequence: &Sequence, samples: &[Sample]) -> Result<Value> {
    let keys: Vec<_> = sequence
        .watches
        .iter()
        .map(|w| format!("{}:{}", w.component, w.port))
        .collect();
    let last = samples.last().ok_or(FAILED)?;
    if samples.len() > 1 + sequence.ticks as usize
        || samples.iter().enumerate().any(|(index, sample)| {
            sample.tick as usize != index
                || sample.signals.len() != keys.len()
                || keys.iter().any(|key| !sample.signals.contains_key(key))
                || (sample.oscillating && sample.tick != last.tick)
        })
    {
        return Err(FAILED);
    }
    let completed = last.tick == sequence.ticks && !last.oscillating;
    let mut passed = 0;
    let mut failed = 0;
    let mut unreached = 0;
    let mut checks = Vec::new();
    for (watch, key) in sequence.watches.iter().zip(keys) {
        for expected in &watch.expected {
            let sample = samples.get(expected.tick as usize);
            let output = sample.map(|s| &s.signals[&key]);
            let value = output.and_then(|o| o.value);
            let status = match sample {
                None => {
                    unreached += 1;
                    "unreached"
                }
                Some(s) if s.oscillating || value != Some(expected.value) => {
                    failed += 1;
                    "failed"
                }
                Some(_) => {
                    passed += 1;
                    "passed"
                }
            };
            checks.push(json!({
                "component":watch.component,"port":watch.port,"tick":expected.tick,
                "expected":expected.value,"value":value,"bits":output.map(|o| &o.bits),"status":status
            }));
        }
    }
    checks.sort_by_key(|row| row["tick"].as_u64());
    let status = if !completed {
        "incomplete"
    } else if failed > 0 {
        "failed"
    } else if checks.is_empty() {
        "unchecked"
    } else {
        "passed"
    };
    Ok(json!({
        "isolated":true, "requestedTicks":sequence.ticks, "throughTick":last.tick,
        "completed":completed, "oscillating":last.oscillating, "status":status,
        "passed":passed, "failed":failed, "unreached":unreached, "checks":checks
    }))
}

async fn check(
    host: &Host,
    doc: &Document,
    circuit: &Circuit,
    sequence: &Sequence,
) -> Result<(Value, Vec<Sample>)> {
    sequence.validate(doc, circuit)?;
    let mut report = host
        .trace_document(doc, &circuit.name, sequence.plan())
        .await
        .map_err(|_| FAILED)?;
    let samples: Vec<Sample> =
        serde_json::from_value(report["samples"].take()).map_err(|_| FAILED)?;
    Ok((evaluate(sequence, &samples)?, samples))
}

/// A review keeps the exact assertions and both observations, not a
/// sampled subset of the trace. Check that each port is still on the
/// same component in the proposed definition.
pub(super) async fn compare(
    host: &Host,
    original: (&Document, &Circuit),
    proposed: (&Document, &Circuit),
    sequence: &Sequence,
    locations: Vec<(Point, Point)>,
) -> Result<Value> {
    if locations.len() != sequence.watches.len() {
        return Err(PORT);
    }
    let mut ports = Vec::new();
    for (watch, (before, after)) in sequence.watches.iter().zip(locations) {
        let old = original
            .1
            .components
            .iter()
            .find(|c| c.id == watch.component)
            .ok_or(PORT)?;
        let new = proposed
            .1
            .components
            .iter()
            .find(|c| c.id == watch.component)
            .ok_or(PORT)?;
        if old.location != new.location || old.name != new.name || old.library != new.library {
            return Err(PORT);
        }
        ports.push(json!({
            "component":old.id,"part":old.name,"at":old.location,"port":watch.port,
            "beforeAt":before,"afterAt":after
        }));
    }
    let (before, _) = check(host, original.0, original.1, sequence).await?;
    let (after, _) = check(host, proposed.0, proposed.1, sequence).await?;
    let mut events = sequence.events.clone();
    events.sort_by_key(|event| event.tick);
    Ok(json!({
        "inputs":sequence.inputs, "events":events, "ports":ports,
        "before":before, "after":after
    }))
}

impl Context {
    pub(super) async fn timing(&self, host: &Host, query: Timing) -> Result<Value> {
        let (name, circuit) = self.definition(query.circuit.as_deref(), &query.snapshot)?;
        let (mut report, samples) = check(host, &self.doc, &circuit, &query.sequence).await?;
        report["snapshot"] = json!(query.snapshot);
        report["circuit"] = json!(name);
        report["samples"] = json!(samples);
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unknown_or_oscillating_signal_cannot_pass_and_later_ticks_are_unreached() {
        let sequence: Sequence = serde_json::from_value(json!({
            "ticks":3,"watches":[{"component":"c10_20","port":0,"expected":[
                {"tick":0,"value":0},{"tick":1,"value":0},{"tick":2,"value":0},{"tick":3,"value":0}
            ]}]
        }))
        .unwrap();
        let mut samples: Vec<Sample> = serde_json::from_value(json!([
            {"tick":0,"oscillating":false,"signals":{"c10_20:0":{"bits":"0","value":0}}},
            {"tick":1,"oscillating":false,"signals":{"c10_20:0":{"bits":"x","value":null}}},
            {"tick":2,"oscillating":true,"signals":{"c10_20:0":{"bits":"0","value":0}}}
        ]))
        .unwrap();
        let result = evaluate(&sequence, &samples).unwrap();
        assert_eq!(result["status"], "incomplete");
        assert_eq!(result["passed"], 1);
        assert_eq!(result["failed"], 2);
        assert_eq!(result["unreached"], 1);
        assert_eq!(result["checks"][1]["bits"], "x");
        assert_eq!(result["checks"][3]["status"], "unreached");
        samples[0].tick = 1;
        assert!(evaluate(&sequence, &samples).is_err());
        samples[0].tick = 0;
        samples[1].signals.clear();
        assert!(evaluate(&sequence, &samples).is_err());
    }
}
