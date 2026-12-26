//! A bounded trace of a fresh circuit. There is no way to address a
//! running simulation, load a program or supply an arbitrary watch name.
mod drivers;
mod target;
use super::{Result, vectors::pin_widths};
use crate::{
    Host,
    documents::verification::{InputEvent, TracePlan, TraceWatch},
};
use drivers::Drivers;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use target::{Target, Watch};
use vibe_circuit_document::{Circuit, Document, Point};

#[derive(Clone, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Sequence {
    /// For an external request, advance 1–128 ticks. Samples include tick 0.
    ticks: u32,
    /// Initial unsigned value of every named input pin. Omit for no inputs.
    #[serde(default, deserialize_with = "super::signals")]
    inputs: BTreeMap<String, u32>,
    /// Up to 64 pin assignments. Events at one tick settle separately in list
    /// order. Use a single values map for simultaneous changes.
    #[serde(default)]
    events: Vec<InputEvent>,
    /// 1–12 distinct ports. Limit (ticks+1) times port count to 512.
    watches: Vec<Watch>,
}

#[derive(Clone, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Expected {
    tick: u32,
    value: u32,
}

const SIZE: &str = "每次请核对 1–128 个时钟步、1–12 个端口，含第 0 步最多 512 个采样值、64 次输入变化和 64 个预期值。批量设置时每个输入计一次。";
const INPUT: &str =
    "请提供所有输入引脚的初值，检查事件的步数、标签与位宽。同一步每个输入只能改变一次。";
const PORT: &str = "请检查元件、端口和预期步数。端口不能重复，同一端口每步只能有一个预期。";
const WIDTH: &str = "请核对预期值是否在观察端口的位宽内。";
const FAILED: &str = "时序检查未完成，请核对引脚、端口编号和电路运行环境。";

/// Resolution belongs to one revision only. The trace and the review
/// drawing must refer to exactly the same physical terminals.
pub(crate) struct BoundSequence<'a> {
    sequence: &'a Sequence,
    doc: &'a Document,
    circuit: &'a Circuit,
    watches: Vec<Target<'a>>,
}

impl Sequence {
    fn changes(&self) -> usize {
        self.events.iter().map(InputEvent::changes).sum()
    }

    pub(super) fn validate_events(&self) -> Result<()> {
        let mut changes = BTreeSet::new();
        for event in &self.events {
            if event.tick() > self.ticks || event.changes() == 0 {
                return Err(INPUT);
            }
            for (pin, _) in event.assignments() {
                if !self.inputs.contains_key(pin) || !changes.insert((event.tick(), pin)) {
                    return Err(INPUT);
                }
            }
        }
        Ok(())
    }

    pub(super) fn has_expectations(&self) -> bool {
        !self.watches.is_empty()
            && self
                .watches
                .iter()
                .all(|watch| !watch.expected().is_empty())
    }
    pub(super) async fn bind<'a>(
        &'a self,
        host: &Host,
        doc: &'a Document,
        circuit: &'a Circuit,
    ) -> Result<BoundSequence<'a>> {
        if !(1..=128).contains(&self.ticks)
            || !(1..=12).contains(&self.watches.len())
            || self.watches.len() * (self.ticks as usize + 1) > 512
            || self.changes() > 64
            || self
                .watches
                .iter()
                .map(|watch| watch.expected().len())
                .sum::<usize>()
                > 64
        {
            return Err(SIZE);
        }
        self.resolve(host, doc, circuit).await
    }

    async fn resolve<'a>(
        &'a self,
        host: &Host,
        doc: &'a Document,
        circuit: &'a Circuit,
    ) -> Result<BoundSequence<'a>> {
        self.validate_events()?;
        let libraries = doc.snapshot().libraries();
        let pins = pin_widths(circuit, &libraries, false)?;
        let fits = |name: &str, value: u32| {
            pins.get(name)
                .is_some_and(|&(_, width)| u64::from(value) < (1u64 << width))
        };
        if self.inputs.len() != pins.len()
            || self.inputs.iter().any(|(name, value)| !fits(name, *value))
            || self
                .events
                .iter()
                .flat_map(InputEvent::assignments)
                .any(|(name, value)| !fits(name, value))
        {
            return Err(INPUT);
        }
        let drivers = if self
            .watches
            .iter()
            .any(|w| matches!(w, Watch::Driver { .. }))
        {
            Some(Drivers::read(host, doc, circuit).await?)
        } else {
            None
        };
        let mut ports = BTreeSet::new();
        let mut watches = Vec::new();
        for watch in &self.watches {
            let watch = watch.bind(circuit, &libraries, drivers.as_ref())?;
            let mut ticks = BTreeSet::new();
            if watch.port > 255
                || !ports.insert((&watch.component.id, watch.port))
                || watch
                    .expected
                    .iter()
                    .any(|e| e.tick > self.ticks || !ticks.insert(e.tick))
            {
                return Err(PORT);
            }
            watches.push(watch);
        }
        Ok(BoundSequence {
            sequence: self,
            doc,
            circuit,
            watches,
        })
    }

    pub(crate) async fn bind_for_review<'a>(
        &'a self,
        host: &Host,
        doc: &'a Document,
        circuit: &'a Circuit,
    ) -> Result<BoundSequence<'a>> {
        if self.watches.len() > 4
            || self.changes() > 16
            || self.watches.iter().any(|w| w.expected().is_empty())
            || self
                .watches
                .iter()
                .map(|w| w.expected().len())
                .sum::<usize>()
                > 16
        {
            return Err(
                "建议中的时序核对最多支持 4 个端口、16 次输入变化和 16 个预期值。批量设置时每个输入计一次。每个端口都需给出预期。",
            );
        }
        self.bind(host, doc, circuit).await
    }

    fn ordered_events(&self) -> Vec<InputEvent> {
        let mut events = self.events.clone();
        events.sort_by_key(InputEvent::tick);
        events
    }
}

impl BoundSequence<'_> {
    pub(crate) fn watches_label_of(&self, id: &str) -> bool {
        self.watches
            .iter()
            .any(|w| w.output.is_some_and(|part| part.id == id))
    }

    /// Read the actual port endpoints from the same native observations
    /// used to draw the review. A gate can keep its ID and port index
    /// while the port moves to another wire.
    pub(crate) fn locations(&self, observation: &Value) -> Result<Vec<Point>> {
        let parts = observation["focus"]["components"].as_array().ok_or(PORT)?;
        self.watches
            .iter()
            .map(|watch| {
                let part = parts
                    .iter()
                    .find(|part| part["componentId"] == watch.component.id)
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

    fn plan(&self, host: &Host) -> TracePlan {
        TracePlan {
            engine: super::case_engine(host, self.doc),
            ticks: self.sequence.ticks,
            inputs: self.sequence.inputs.clone(),
            watches: self
                .watches
                .iter()
                .map(|w| TraceWatch {
                    component: w.component.id.clone(),
                    port: w.port,
                    name: None,
                })
                .collect(),
            events: self.sequence.ordered_events(),
            buttons: vec![],
            reset: None,
            program: None,
        }
    }
}

// Only these fields from the native trace are eligible to cross the pipe.
#[derive(Deserialize, Serialize)]
pub(crate) struct Sample {
    tick: u32,
    oscillating: bool,
    signals: BTreeMap<String, Reading>,
}

#[derive(Deserialize, Serialize)]
struct Reading {
    bits: String,
    value: Option<u32>,
}

fn evaluate(bound: &BoundSequence, samples: &[Sample]) -> Result<Value> {
    let sequence = bound.sequence;
    let keys: Vec<_> = bound
        .watches
        .iter()
        .map(|w| format!("{}:{}", w.component.id, w.port))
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
    for (watch, key) in bound.watches.iter().zip(keys) {
        for expected in watch.expected {
            let sample = samples.get(expected.tick as usize);
            let output = sample.map(|s| &s.signals[&key]);
            // A raw terminal (including an auto-sized probe) may have no
            // declared width. Use this step's normalized bits, including x/e.
            // An impossible expectation is a case error, not a circuit fault.
            if watch.width.is_none()
                && let Some(reading) = output
            {
                let bits = &reading.bits;
                if bits.is_empty() || !bits.bytes().all(|b| matches!(b, b'0' | b'1' | b'x' | b'e'))
                {
                    return Err(PORT);
                }
                if (u32::BITS - expected.value.leading_zeros()) as usize > bits.len() {
                    return Err(WIDTH);
                }
            }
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
            let mut row = json!({
                "component":watch.component.id,"port":watch.port,"tick":expected.tick,
                "expected":expected.value,"value":value,"bits":output.map(|o| &o.bits),"status":status
            });
            watch.describe(&mut row);
            checks.push(row);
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
    let mut result = json!({
        "isolated":true, "requestedTicks":sequence.ticks, "throughTick":last.tick,
        "completed":completed, "oscillating":last.oscillating, "status":status,
        "passed":passed, "failed":failed, "unreached":unreached, "checks":checks
    });
    // An unchecked named watch has no check row to identify its sample key.
    if bound.watches.iter().any(|w| w.output.is_some()) {
        result["ports"] = bound.watches.iter().map(Target::address).collect();
    }
    Ok(result)
}

// Local runs return just the checked rows to the window. Keep the lower
// network budgets on check_timing, suggestions and offered examples.
pub(super) async fn local(
    host: &Host,
    doc: &Document,
    circuit: &Circuit,
    sequence: &Sequence,
) -> Result<Value> {
    if !(1..=2048).contains(&sequence.ticks)
        || !(1..=128).contains(&sequence.watches.len())
        || sequence.watches.len() * (sequence.ticks as usize + 1) > 8192
        || sequence.changes() > 4096
    {
        return Err(
            "本地用例限 1–2048 步、1–128 个端口、含第 0 步最多 8192 个采样值和 4096 次输入变化。",
        );
    }
    // At most one expectation per terminal and step is accepted by resolve.
    let bound = sequence.resolve(host, doc, circuit).await?;
    let (mut report, _) = run(host, &bound).await?;
    report["targets"] = bound.watches.iter().map(Target::address).collect();
    Ok(report)
}

pub(crate) async fn check(
    host: &Host,
    doc: &Document,
    circuit: &Circuit,
    sequence: &Sequence,
) -> Result<(Value, Vec<Sample>)> {
    run(host, &sequence.bind(host, doc, circuit).await?).await
}

async fn run(host: &Host, bound: &BoundSequence<'_>) -> Result<(Value, Vec<Sample>)> {
    let mut report = host
        .trace_document(bound.doc, &bound.circuit.name, bound.plan(host))
        .await
        .map_err(|_| FAILED)?;
    let mut samples: Vec<Sample> =
        serde_json::from_value(report["samples"].take()).map_err(|_| FAILED)?;
    for sample in &mut samples {
        for signal in sample.signals.values_mut() {
            signal.bits = super::bit_string(&signal.bits);
        }
    }
    let mut result = evaluate(bound, &samples)?;
    result["engine"] = report.get("engine").ok_or(FAILED)?.clone();
    Ok((result, samples))
}

/// A named check compares the same public output even if its drawing
/// moved. An explicit address remains tied to its original component.
pub(crate) async fn compare(
    host: &Host,
    original: &BoundSequence<'_>,
    proposed: &BoundSequence<'_>,
    locations: Vec<(Point, Point)>,
) -> Result<Value> {
    let sequence = original.sequence;
    if sequence != proposed.sequence
        || original.circuit.name != proposed.circuit.name
        || locations.len() != original.watches.len()
    {
        return Err(PORT);
    }
    let mut ports = Vec::new();
    for ((watch, next), (before, after)) in original
        .watches
        .iter()
        .zip(&proposed.watches)
        .zip(locations)
    {
        let (old, new) = (watch.component, next.component);
        if watch.width != next.width
            || (watch.output.is_none()
                && (old.location != new.location
                    || old.name != new.name
                    || old.library != new.library))
        {
            return Err(PORT);
        }
        let mut row = json!({
            "component":old.id,"part":old.name,"at":old.location,"port":watch.port,
            "label":old.attributes.get("label").filter(|label| new.attributes.get("label")==Some(*label)),
            "beforeAt":before,"afterAt":after
        });
        if watch.output.is_some() {
            watch.describe(&mut row);
            row["afterComponent"] = json!(new.id);
            row["afterPort"] = json!(next.port);
            row["afterPart"] = json!(new.name);
        }
        ports.push(row);
    }
    let (before, _) = run(host, original).await?;
    let (after, _) = run(host, proposed).await?;
    let events = sequence.ordered_events();
    Ok(json!({
        "inputs":sequence.inputs, "events":events, "ports":ports,
        "before":before, "after":after
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_unknown_or_oscillating_signal_cannot_pass_and_later_ticks_are_unreached() {
        let temp = tempfile::tempdir().unwrap();
        let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
        let sequence: Sequence = serde_json::from_value(json!({
            "ticks":3,"watches":[{"component":"c10_20","port":0,"expected":[
                {"tick":0,"value":0},{"tick":1,"value":0},{"tick":2,"value":0},{"tick":3,"value":0}
            ]}]
        }))
        .unwrap();
        let doc = Document::from_bytes(
            "sample.circ".into(),
            None,
            br##"<project source="2.16.1.4" version="1.0"><lib desc="#Wiring" name="0"/>
            <main name="main"/><circuit name="main"><comp lib="0" name="Constant" loc="(10,20)"/>
            </circuit></project>"##
                .to_vec(),
            true,
        )
        .unwrap();
        let circuit = doc.circuit_view("main").unwrap().unwrap();
        let bound = sequence.bind(&host, &doc, &circuit).await.unwrap();
        let mut samples: Vec<Sample> = serde_json::from_value(json!([
            {"tick":0,"oscillating":false,"signals":{"c10_20:0":{"bits":"0","value":0}}},
            {"tick":1,"oscillating":false,"signals":{"c10_20:0":{"bits":"x","value":null}}},
            {"tick":2,"oscillating":true,"signals":{"c10_20:0":{"bits":"0","value":0}}}
        ]))
        .unwrap();
        let result = evaluate(&bound, &samples).unwrap();
        assert_eq!(result["status"], "incomplete");
        assert_eq!(result["passed"], 1);
        assert_eq!(result["failed"], 2);
        assert_eq!(result["unreached"], 1);
        assert_eq!(result["checks"][1]["bits"], "x");
        assert_eq!(result["checks"][3]["status"], "unreached");
        let mut invalid = sequence.clone();
        let Watch::Port { expected, .. } = &mut invalid.watches[0] else {
            unreachable!()
        };
        expected[0].value = 2;
        let bad = invalid.bind(&host, &doc, &circuit).await.unwrap();
        assert_eq!(evaluate(&bad, &samples).unwrap_err(), WIDTH);
        samples[0].signals.get_mut("c10_20:0").unwrap().bits = "00".into();
        assert_eq!(
            evaluate(&bad, &samples).unwrap()["checks"][0]["status"],
            "failed"
        );
        samples[0].tick = 1;
        assert!(evaluate(&bound, &samples).is_err());
        samples[0].tick = 0;
        samples[1].signals.clear();
        assert!(evaluate(&bound, &samples).is_err());
    }
}
