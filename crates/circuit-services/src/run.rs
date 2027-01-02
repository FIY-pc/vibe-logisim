//! Isolated runs of the stable-edge engine. Only start reads the document.
//! A tick advances all oscillators once. Propagation and observation never
//! consume ticks. There is no wall clock or sampling of intermediate events.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;
use vibe_circuit_document::Document;
use vibe_logisim_runtime::evaluation::clocked::Clocked;

#[cfg(test)]
mod tests;

/// Only compilation may request another backend, never an operation on a live run.
pub const UNSUPPORTED: &str = "unsupported: ";

/// Each handle owns its compiled circuit, memory, pins, buttons and tick count.
#[derive(Default)]
pub struct Runs(BTreeMap<String, Run>);

#[derive(Deserialize)]
pub(crate) struct Start {
    pub(crate) circuit: String,
    #[serde(default)]
    pub(crate) drives: BTreeMap<String, Drive>,
    #[serde(default)]
    pub(crate) initial: BTreeMap<String, u32>,
    #[serde(default)]
    pub(crate) observe: BTreeMap<String, Probe>,
}

/// Keep a root component id for ordinary drives. An instance occurrence
/// includes its entire path, with the button id as the last element.
#[derive(Deserialize, Serialize, Eq, PartialEq, Ord, PartialOrd)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(untagged)]
pub enum Drive {
    Root(String),
    Button(Vec<String>),
}
impl Drive {
    pub fn address(&self) -> Result<(&[String], &str), String> {
        match self {
            Self::Root(id) => Ok((&[], id)),
            Self::Button(ids) if ids.len() >= 2 => Ok((&ids[..ids.len() - 1], ids.last().unwrap())),
            _ => Err("Missing button instance path.".into()),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
pub struct Device {
    pub path: Vec<String>,
    pub component: String,
    #[serde(flatten)]
    pub kind: DeviceKind,
}

#[derive(Deserialize, Serialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum DeviceKind {
    Memory { offset: u32, count: u32 },
    Display,
    Vram,
    Registers,
    Matrix,
}

impl DeviceKind {
    pub(crate) fn check(&self) -> Result<(), String> {
        if let Self::Memory { offset, count } = self
            && (!(1..=128).contains(count) || offset.checked_add(*count - 1).is_none())
        {
            return Err(
                "Read 1 to 128 words at a time and stay within the memory address range.".into(),
            );
        }
        Ok(())
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Probe {
    #[serde(default)]
    pub(crate) path: Vec<String>,
    pub(crate) component: String,
    #[serde(default)]
    pub(crate) port: usize,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub(crate) enum Action {
    Device {
        target: Device,
    },
    Read,
    Set {
        values: BTreeMap<String, u32>,
    },
    Tick {
        count: u32,
    },
    Until {
        signal: String,
        value: Option<u32>,
        limit: u32,
    },
    Reset {
        initial: Option<BTreeMap<String, u32>>,
    },
    Stop,
}

struct Run {
    sim: Clocked,
    source: vibe_circuit_document::Revision,
    ticks: u64,
    drives: BTreeMap<String, (Drive, u8)>,
    observe: BTreeMap<String, Probe>,
    initial: BTreeMap<String, u32>,
    failed: bool,
}

impl Runs {
    /// Start from a snapshot or operate on a handle returned by a previous start.
    /// Results report binary signals at the last stable tick, including x/e bits.
    /// A timed-out wait returns the final frame and leaves the run available.
    pub fn request(&mut self, doc: &Document, request: &Value) -> Result<Value, String> {
        if request["op"] == "start" {
            let spec = Start::deserialize(request).map_err(|e| e.to_string())?;
            let run = Run::start(doc, spec)?;
            let id = Uuid::new_v4().to_string();
            let frame = run.frame(&id)?;
            self.0.insert(id, run);
            return Ok(frame);
        }
        let id = request["run"].as_str().ok_or("Missing simulation ID.")?;
        if request["op"] == "renderRun" {
            let run = self.0.get(id).ok_or("Simulation closed.")?;
            if run.failed {
                return Err("Reset the failed simulation before rendering.".into());
            }
            let mut image = crate::schematic::render(&run.source, request, Some(&run.sim))?;
            image["run"] = json!(id);
            image["instance"] = request
                .get("instance")
                .cloned()
                .unwrap_or_else(|| json!([]));
            image["engine"] = json!("rust");
            image["ticks"] = json!(run.ticks);
            return Ok(image);
        }
        let action = Action::deserialize(request).map_err(|e| e.to_string())?;
        let run = self
            .0
            .get_mut(id)
            .ok_or("This simulation does not exist or has stopped.")?;
        if run.failed && !matches!(action, Action::Reset { .. } | Action::Stop) {
            return Err("Signal propagation failed. Reset or stop this simulation.".into());
        }
        match action {
            Action::Stop => {
                self.0.remove(id);
                return Ok(json!({"run":id,"stopped":true}));
            }
            Action::Reset { initial } => {
                run.apply(initial.as_ref().unwrap_or(&run.initial).clone(), true)?
            }
            Action::Set { values } => run.apply(values, false)?,
            Action::Tick { count } => {
                for _ in 0..count {
                    run.tick()?;
                }
            }
            Action::Until {
                signal,
                value,
                limit,
            } => {
                let reached = run.until(&signal, value, limit)?;
                let mut frame = run.frame(id)?;
                frame["timeout"] = json!(!reached);
                return Ok(frame);
            }
            Action::Device { target } => {
                let values = run.read_device(&target)?;
                return Ok(
                    json!({"run": id, "engine":"rust", "revision":run.source.revision(),
                    "ticks":run.ticks, "supported":values.is_some(), "values":values}),
                );
            }
            Action::Read => {}
        }
        run.frame(id)
    }
}

impl Run {
    fn start(doc: &Document, spec: Start) -> Result<Self, String> {
        let source = doc.snapshot();
        if !source
            .circuit_headers()
            .iter()
            .any(|c| c.name == spec.circuit)
        {
            return Err(format!("Circuit not found: {}", spec.circuit));
        }
        let sim = Clocked::compile_sdk(&source, &spec.circuit)
            .map_err(|e| format!("{UNSUPPORTED}{e}"))?;
        let mut seen = BTreeSet::new();
        let mut drives = BTreeMap::new();
        for (alias, drive) in spec.drives {
            let (path, id) = drive.address()?;
            let width = sim.drive_width(path, id).ok_or_else(|| {
                format!("{alias} is not an input pin or button on the root circuit ({id}).")
            })?;
            if !seen.insert((path.to_owned(), id.to_owned())) {
                return Err(format!("Input {id} was specified more than once."));
            }
            drives.insert(alias, (drive, width));
        }
        if drives
            .keys()
            .chain(spec.observe.keys())
            .any(|name| name.trim().is_empty())
        {
            return Err("Input and watch names cannot be empty.".into());
        }
        let mut run = Self {
            sim,
            source,
            ticks: 0,
            drives,
            observe: spec.observe,
            initial: spec.initial,
            failed: false,
        };
        if !run.initial.is_empty() {
            run.apply(run.initial.clone(), true)?;
        }
        Ok(run)
    }

    fn read_device(&self, target: &Device) -> Result<Option<Value>, String> {
        target.kind.check()?;
        let path = &target.path;
        let id = &target.component;
        Ok(match target.kind {
            DeviceKind::Memory { offset, count } => {
                if self.sim.memory(path, id, 0).is_none() {
                    return Ok(None);
                }
                let mut words = Vec::with_capacity(count as usize);
                for i in 0..count {
                    let word = self
                        .sim
                        .memory(path, id, offset + i)
                        .ok_or("Memory not found or read range out of bounds.")?;
                    words.push(word);
                }
                Some(json!(words))
            }
            DeviceKind::Vram => self.sim.vram(path, id).map(Value::String),
            DeviceKind::Display => self.sim.display_image(path, id).map(|image| {
                json!(image.map(|values| {
                    values
                        .iter()
                        .map(|v| v.map(|word| word.binary().to_ascii_lowercase()))
                        .collect::<Vec<_>>()
                }))
            }),
            DeviceKind::Registers => self.sim.register_count(path, id).map(|len| {
                json!(
                    (0..len)
                        .map(|i| self
                            .sim
                            .register(path, id, i)
                            .map(|v| v.binary().to_ascii_lowercase()))
                        .collect::<Vec<_>>()
                )
            }),
            DeviceKind::Matrix => self.sim.matrix_rows(path, id).map(|rows| json!(rows)),
        })
    }

    fn frame(&self, id: &str) -> Result<Value, String> {
        let mut signals = serde_json::Map::new();
        for (name, probe) in &self.observe {
            let value = self
                .sim
                .port(&probe.path, &probe.component, probe.port)
                .ok_or_else(|| {
                    format!(
                        "Watch port not found: {name} ({:?}, {}, {})",
                        probe.path, probe.component, probe.port
                    )
                })?;
            signals.insert(
                name.clone(),
                Value::String(value.binary().to_ascii_lowercase()),
            );
        }
        Ok(
            json!({"run": id, "engine": "rust", "revision": self.source.revision(), "ticks": self.ticks, "clocked": self.sim.has_clocks(), "signals": signals}),
        )
    }

    // A failed propagation can already have changed internal state. It is
    // unsafe to report the preceding tick's number with those partial values.
    fn propagated(&mut self, result: Result<(), String>) -> Result<(), String> {
        self.failed = result.is_err();
        result.map_err(|e| {
            format!(
                "Signal propagation failed after the last stable point at T{}. Reset or stop this simulation. {e}",
                self.ticks
            )
        })
    }

    fn apply(&mut self, values: BTreeMap<String, u32>, reset: bool) -> Result<(), String> {
        let mut changes = Vec::with_capacity(values.len());
        for (name, value) in values {
            let (drive, width) = self
                .drives
                .get(&name)
                .ok_or_else(|| format!("Input not found: {name}"))?;
            check_width(&name, value, *width)?;
            let (path, id) = drive.address()?;
            if reset && (!path.is_empty() || !self.sim.accepts_initial(id)) {
                return Err("Only input pins on the root circuit accept initial values.".into());
            }
            changes.push((path, id, value));
        }
        let result = if reset {
            self.sim.reset_with_inputs(
                &changes
                    .into_iter()
                    .map(|(_, id, value)| (id, value))
                    .collect::<Vec<_>>(),
            )
        } else {
            self.sim.set_stimuli(changes.into_iter())
        };
        self.propagated(result)?;
        if reset {
            self.ticks = 0;
        }
        Ok(())
    }

    fn tick(&mut self) -> Result<(), String> {
        if !self.sim.has_clocks() {
            return Err("Cannot advance a tick because the circuit has no built-in clock.".into());
        }
        let result = self.sim.tick();
        self.propagated(result)?;
        self.ticks += 1;
        Ok(())
    }

    // A state can hold now. A change is necessarily later. Check every
    // settled tick, including the last permitted one, without formatting
    // other ports or allocating a history proportional to the time budget.
    fn until(&mut self, signal: &str, target: Option<u32>, limit: u32) -> Result<bool, String> {
        let probe = self
            .observe
            .get(signal)
            .ok_or_else(|| format!("Watch not found: {signal}"))?
            .clone();
        let sample = |sim: &Clocked| {
            sim.port(&probe.path, &probe.component, probe.port)
                .ok_or_else(|| format!("Cannot read watch {signal}."))
        };
        let initial = sample(&self.sim)?;
        if let Some(value) = target {
            check_width(signal, value, initial.width())?;
            if initial.number() == Some(value) {
                return Ok(true);
            }
        }
        for _ in 0..limit {
            self.tick()?;
            let now = sample(&self.sim)?;
            if target.map_or_else(|| now != initial, |value| now.number() == Some(value)) {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

fn check_width(name: &str, value: u32, width: u8) -> Result<(), String> {
    if width < 32 && value >= (1 << width) {
        return Err(format!(
            "Value {value} exceeds the {width}-bit range of input {name}."
        ));
    }
    Ok(())
}
