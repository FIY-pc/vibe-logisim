//! One stateful simulation owns the clock, both canvases, the latched
//! peripheral and the waveform. Once started it must never be reconstructed
//! from a pin vector: that would lose registers, RAM and input history.
mod panel;
mod trace;
mod view;

use super::{
    error::{Code, SimError},
    inputs::{Action, playback::Playback},
    model::{ButtonValue, ClockState, Command, MemoryPage, MemoryStorage, Timing},
    protocol::{RawFrame, RawMirror},
    registry::frequency_in_range,
};
use crate::{
    LibrarySnapshot, Native,
    evaluation::clocked::{Clocked, OutputChange},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
    time::Instant,
};
use tokio::sync::Mutex;
use vibe_circuit_document::{Circuit, Revision};

// The adapter implements the layout and write edge of this specific
// library. Neither a filename nor a matching class name proves its identity.
const BANK_HASH: &str = "a2005466bd27583efdde3a823b9e5812fa9d3f152f248ed788fbcbb7b3ed1f28";

pub(super) fn bank(source: &Revision, snapshot: &LibrarySnapshot) -> Option<String> {
    if !snapshot.complete() {
        return None;
    }
    source
        .libraries()
        .into_iter()
        .map(|(_, desc)| desc)
        .find(|desc| {
            if !desc.starts_with("jar#") || !desc.ends_with("#edu.cornell.cs3410.Components") {
                return false;
            }
            crate::library_file(source.directory(), desc)
                .and_then(|(path, _)| snapshot.contents.get(&path))
                .and_then(|fingerprint| fingerprint.split('@').next())
                == Some(BANK_HASH)
        })
}

impl Clocked {
    /// Compile against the same verified register-file adapter as the workbench.
    /// External code is never loaded. An unrecognized reachable part fails compilation.
    pub fn compile_checked(source: &Revision, root: &str) -> crate::Result<Self> {
        let libraries = LibrarySnapshot::read(source)?;
        let desc = bank(source, &libraries);
        let sim = Self::build(source, root, desc.as_deref(), &BTreeMap::new(), true)?;
        if sim.has_bank() {
            let launch = source
                .circuit_view(root)
                .map_err(|e| e.to_string())?
                .ok_or("找不到仿真电路")?;
            if !sim.admits_bank(&launch) {
                return Err("寄存器堆电路需要原版仿真".into());
            }
        }
        Ok(sim)
    }

    fn admits_bank(&self, launch: &Circuit) -> bool {
        self.supports_bank_root()
            && !launch.components.iter().any(|part| {
                self.instrument(&part.id) == Some("Input")
                    && part.attributes.get("tristate").is_none_or(|v| v != "false")
            })
    }
}

fn failure(detail: String) -> SimError {
    SimError::new(Code::ClockFailure)
        .with_message(
            "内置引擎无法继续计算，仿真已停止。可在「仿真 → 仿真引擎」选择原版并重新启动。",
        )
        .with_detail(detail)
}

fn compatibility() -> SimError {
    SimError::new(Code::InputNotOperable).with_message(
        "这项操作需要原版 Logisim。当前仿真已保留。可在「仿真 → 仿真引擎」选择原版，再重新启动仿真。",
    )
}

pub(super) struct Session {
    sim: Clocked,
    clock: ClockState,
    timer: Option<Playback>,
    remaining: usize,
    limit_reached: bool,
    path: Vec<String>,
    mirror: Option<Vec<String>>,
    windows: view::Windows,
    primary: view::View,
    secondary: view::View,
    full: bool,
    mirror_full: bool,
    panel: panel::Panel,
    trace: trace::Trace,
    held: BTreeSet<String>,
    page: Option<MemoryPage>,
    pub sequence: u64,
}

impl Session {
    pub async fn prepare(
        native: &Arc<Mutex<Native>>,
        revision: &Revision,
        dependencies: &LibrarySnapshot,
        root: &str,
        sheets: &[Circuit],
        frequency: f64,
        pins: Option<&BTreeMap<String, String>>,
    ) -> Option<Self> {
        let desc = bank(revision, dependencies)?;
        {
            let mut runtime = native.lock().await;
            if !runtime.facts().prefer_builtin() {
                return None;
            }
            runtime.pinned_runtime(revision).ok()?;
        }
        let revision = revision.clone();
        let name = root.to_owned();
        let pins = pins.cloned().unwrap_or_default();
        let sim = tokio::task::spawn_blocking(move || {
            Clocked::with_inputs(&revision, &name, Some(&desc), &pins)
        })
        .await
        .ok()?
        .ok()?;
        let launch = sheets.iter().find(|s| s.name == root)?;
        if !sim.covers_definitions(sheets.len()) || !sim.admits_bank(launch) {
            return None;
        }
        Some(Self::new(sim, frequency))
    }

    fn new(sim: Clocked, frequency: f64) -> Self {
        let mut trace = trace::Trace::default();
        trace.reset();
        Self {
            sim,
            clock: ClockState {
                ticks: 0,
                running: false,
                automatic: true,
                pending: false,
                frequency,
                actual_frequency: 0.,
                oscillating: false,
                failure: None,
            },
            timer: None,
            remaining: 0,
            limit_reached: false,
            path: vec![],
            mirror: None,
            windows: view::Windows::default(),
            primary: view::View::default(),
            secondary: view::View::default(),
            full: true,
            mirror_full: true,
            panel: panel::Panel::default(),
            trace,
            held: BTreeSet::new(),
            page: None,
            sequence: 0,
        }
    }

    fn sheet<'a>(&self, sheets: &'a [Circuit], path: &[String]) -> Result<&'a Circuit, SimError> {
        let name = self.sim.sheet_name(path).ok_or(Code::NotSubcircuit)?;
        sheets
            .iter()
            .find(|sheet| sheet.name == name)
            .ok_or(Code::UnknownCircuit.into())
    }

    /// Hold the clock at a settled boundary. Only restart a waveform when
    /// one of its observed values now has a different meaning.
    pub(super) fn revise_outputs(&mut self, change: OutputChange) -> bool {
        if self.remaining != 0 || self.panel.affected(&change) {
            return false;
        }
        let retrace = self.trace.affected(&change);
        if !self.sim.revise_outputs(change) {
            return false;
        }
        if retrace {
            self.trace.reset();
            self.trace.sample(&self.sim, self.clock.ticks, "start");
        }
        self.full = true;
        true
    }

    pub fn frame(&mut self, sheets: &[Circuit]) -> RawFrame {
        let started = Instant::now();
        let sheet = self.sheet(sheets, &self.path).expect("validated view");
        let full = std::mem::take(&mut self.full);
        let (components, paint) =
            self.primary
                .snapshot(&self.sim, &self.path, sheet, full, &mut self.windows);
        let mirror = if let Some(path) = &self.mirror {
            let sheet = self.sheet(sheets, path).expect("validated mirror");
            let full = std::mem::take(&mut self.mirror_full) || full;
            let (components, paint) =
                self.secondary
                    .snapshot(&self.sim, path, sheet, full, &mut self.windows);
            Some(RawMirror {
                full,
                circuit: sheet.name.clone(),
                root_circuit: None,
                instance_path: path.clone(),
                components,
                paint,
            })
        } else {
            None
        };
        let mut peripheral = self.panel.snapshot(&self.sim, self.clock.ticks);
        peripheral.limit_reached = self.limit_reached;
        let memory = self.page.as_ref().map(|page| {
            let mut page = page.clone();
            for (i, word) in page.words.iter_mut().enumerate() {
                *word = self
                    .sim
                    .memory(&self.path, &page.component_id, page.offset + i as u32)
                    .expect("validated RAM page");
            }
            page
        });
        RawFrame {
            peripheral,
            mirror,
            full,
            circuit: sheet.name.clone(),
            root_circuit: None,
            instance_path: self.path.clone(),
            command_sequence: self.sequence,
            clock: self.clock.clone(),
            components,
            memory,
            trace_hidden: self.trace.hidden(&self.path),
            trace: self.trace.take(),
            paint,
            timing: Timing {
                capture_ms: started.elapsed().as_secs_f64() * 1000.,
                encode_ms: 0.,
            },
        }
    }

    pub fn deadline(&self) -> Option<Instant> {
        if self.remaining > 0 {
            Some(Instant::now())
        } else {
            self.timer.as_ref().map(Playback::deadline)
        }
    }

    fn running(&mut self, play: bool) {
        self.clock.running = play;
        self.timer = play.then(|| Playback::new(Instant::now(), self.clock.frequency));
        self.clock.actual_frequency = 0.;
        self.remaining = 0;
        self.limit_reached = false;
    }

    fn capture(&mut self, cause: &str) {
        self.windows.follow(&self.sim);
        self.trace.sample(&self.sim, self.clock.ticks, cause);
        if self.panel.capture(&self.sim, self.clock.ticks) {
            if self.remaining != 0 {
                self.running(false);
            }
            self.limit_reached = false;
        }
    }

    fn ticks(&mut self, count: usize) -> Result<(), SimError> {
        for _ in 0..count {
            self.sim.tick().map_err(failure)?;
            self.clock.ticks += 1;
            let stepping = self.remaining > 0;
            self.capture("tick");
            if stepping && self.remaining == 0 {
                break;
            }
            if self.remaining > 0 {
                self.remaining -= 1;
                if self.remaining == 0 {
                    self.running(false);
                    self.limit_reached = true;
                    break;
                }
            }
        }
        Ok(())
    }

    pub fn advance(&mut self, command_waiting: bool) -> Result<bool, SimError> {
        // Explicit frame stepping runs independently of the playback rate.
        // Like the original runtime, yield to pending commands every 32 ticks.
        if self.remaining != 0 {
            if command_waiting {
                return Ok(false);
            }
            self.ticks(32)?;
            return Ok(true);
        }
        let Some(timer) = &mut self.timer else {
            return Ok(false);
        };
        let count = timer.take(Instant::now());
        if count == 0 {
            return Ok(false);
        }
        self.ticks(count)?;
        if let Some(timer) = &mut self.timer {
            timer.completed(Instant::now(), count, &mut self.clock.actual_frequency);
        }
        Ok(true)
    }

    pub fn apply(&mut self, action: &Action, sheets: &[Circuit]) -> Result<(), SimError> {
        match action {
            Action::Navigate { path, keep_trace } => {
                self.sheet(sheets, path)?;
                for id in std::mem::take(&mut self.held) {
                    self.sim.button(&self.path, &id, false).map_err(failure)?;
                }
                self.panel.capture(&self.sim, self.clock.ticks);
                self.path.clone_from(path);
                if !keep_trace {
                    self.trace.start(&self.sim, path, &[])?;
                }
                self.page = None;
                self.full = true;
            }
            Action::Mirror(path) => {
                if let Some(p) = path {
                    self.sheet(sheets, p)?;
                }
                self.mirror.clone_from(path);
                self.mirror_full = true;
            }
            Action::Compatibility => return Err(compatibility()),
            Action::Vector(values) => {
                if !self.path.is_empty() {
                    return Err(Code::ParentInput.into());
                }
                let pins = values
                    .iter()
                    .map(|(id, v)| (id.as_str(), u32::from(*v)))
                    .collect::<Vec<_>>();
                self.sim
                    .set_inputs(&pins)
                    .map_err(|_| Code::InputNotOperable)?;
                self.capture("inputs");
            }
            Action::Elapsed(n) => self.ticks(*n)?,
            Action::Command(cmd) => self.command(cmd, sheets)?,
        }
        self.sequence += 1;
        Ok(())
    }

    fn command(&mut self, cmd: &Command, sheets: &[Circuit]) -> Result<(), SimError> {
        use Command::*;
        match cmd {
            Play => self.running(true),
            Pause => self.running(false),
            ToggleClock => self.running(!self.clock.running),
            Tick => {
                self.running(false);
                self.ticks(1)?;
            }
            Reset => {
                if self.remaining != 0 {
                    self.running(false);
                }
                self.sim.reset().map_err(failure)?;
                self.held.clear();
                self.windows = view::Windows::default();
                self.clock.ticks = 0;
                self.clock.actual_frequency = 0.;
                self.limit_reached = false;
                self.remaining = 0;
                if let Some(timer) = &mut self.timer {
                    timer.reset_rate();
                }
                self.panel.reset();
                self.trace.reset();
                self.capture("reset");
            }
            TogglePropagation
            | Step
            | Configure {
                automatic: Some(false),
                ..
            } => return Err(compatibility()),
            Configure { frequency, .. } => {
                if let Some(f) = frequency {
                    frequency_in_range(*f)?;
                    self.clock.frequency = *f;
                    if self.clock.running {
                        self.timer = Some(Playback::new(Instant::now(), *f));
                        self.clock.actual_frequency = 0.;
                    }
                }
            }
            Peripheral {
                generation,
                display,
                commit,
                pins,
            } => {
                self.panel.bind(
                    &self.sim,
                    self.sheet(sheets, &[])?,
                    *generation,
                    display,
                    commit,
                    pins,
                    self.clock.ticks,
                )?;
                if self.remaining != 0 {
                    self.running(false);
                }
                self.limit_reached = false;
            }
            NextFrame { generation } => {
                self.panel.validate_next(*generation)?;
                if self.clock.running {
                    return Err(Code::PeripheralNotReady.into());
                }
                self.running(true);
                self.remaining = 1024;
            }
            Drive { generation, values } => {
                let pins = self.panel.drive(&self.sim, *generation, values)?;
                self.sim.set_inputs(&pins).map_err(failure)?;
                self.capture("input");
            }
            PinPulse {
                generation,
                component_id,
            } => {
                self.panel
                    .validate_pulse(&self.sim, *generation, component_id)?;
                for v in [1, 0] {
                    self.sim.set(component_id, v).map_err(failure)?;
                    self.capture("pulse");
                }
            }
            Input { component_id, bits } => {
                if !self.path.is_empty() {
                    return Err(Code::ParentInput.into());
                }
                let value = input_value(&self.sim, component_id, bits)?;
                self.sim.set(component_id, value).map_err(failure)?;
                self.capture("input");
            }
            Poke { component_id, x, y } => {
                let part = self
                    .sheet(sheets, &self.path)?
                    .components
                    .iter()
                    .find(|p| p.id == *component_id)
                    .ok_or(Code::InputNotOperable)?;
                if part.name == "Clock" && part.library.is_some() {
                    if !view::clock_hit(part, *x, *y) {
                        return Err(Code::InputOutside.into());
                    }
                    self.sim
                        .poke_clock(&self.path, component_id)
                        .ok_or(Code::InputNotOperable)?
                        .map_err(failure)?;
                } else {
                    if !self.path.is_empty() {
                        return Err(Code::ParentInput.into());
                    }
                    if self.sim.instrument(component_id) != Some("Input") {
                        return Err(Code::InputNotOperable.into());
                    }
                    let width = self
                        .sim
                        .port(&[], component_id, 0)
                        .ok_or(Code::InputNotOperable)?
                        .width();
                    let bit = view::poke_bit(part, width, *x, *y).ok_or(Code::InputOutside)?;
                    let old = self.sim.input(component_id).ok_or(Code::InputNotOperable)?;
                    self.sim
                        .set(component_id, old ^ (1 << bit))
                        .map_err(failure)?;
                }
                self.capture("poke");
            }
            Button {
                component_id,
                value,
            } => {
                let down = *value == ButtonValue::Pressed;
                if down || self.held.contains(component_id) {
                    self.button(component_id, down, "button")?;
                }
            }
            Pulse { component_id } => {
                self.button(component_id, true, "pulse")?;
                self.button(component_id, false, "pulse")?;
            }
            Trace { signals } => {
                self.trace.start(&self.sim, &self.path, signals)?;
                self.trace.sample(&self.sim, self.clock.ticks, "start");
            }
            TraceStop => self.trace.stop(),
            Memory {
                component_id,
                offset,
                count,
            }
            | MemoryWrite {
                component_id,
                offset,
                count,
                ..
            } => {
                let (address_bits, data_bits) = self
                    .sim
                    .ram_size(&self.path, component_id)
                    .ok_or(Code::NotRam)?;
                let length = 1u32 << address_bits;
                if *offset >= length || !(1..=128).contains(count) {
                    return Err(Code::MemoryAddress.into());
                }
                if let MemoryWrite {
                    address,
                    expected,
                    value,
                    ..
                } = cmd
                {
                    let old = self
                        .sim
                        .memory(&self.path, component_id, *address)
                        .ok_or(Code::MemoryAddress)?;
                    if data_bits < 32 && *value >= 1 << data_bits {
                        return Err(Code::MemoryWidth.into());
                    }
                    if old != *expected {
                        return Err(Code::MemoryWordChanged.into());
                    }
                    self.sim
                        .write_ram(&self.path, component_id, *address, *value)
                        .map_err(failure)?;
                    self.capture("memory-write");
                }
                self.page = Some(MemoryPage {
                    component_id: component_id.clone(),
                    offset: *offset,
                    address_bits: address_bits.into(),
                    data_bits: data_bits.into(),
                    length,
                    storage: MemoryStorage::Runtime,
                    words: vec![0; (*count).min(length - *offset) as usize],
                });
            }
        }
        Ok(())
    }

    fn button(&mut self, id: &str, down: bool, cause: &str) -> Result<(), SimError> {
        self.sim
            .button(&self.path, id, down)
            .map_err(|_| Code::InputNotOperable)?;
        if down {
            self.held.insert(id.into());
        } else {
            self.held.remove(id);
        }
        self.capture(cause);
        Ok(())
    }
}

fn input_value(sim: &Clocked, id: &str, bits: &str) -> Result<u32, SimError> {
    if sim.instrument(id) != Some("Input") {
        return Err(Code::InputNotOperable.into());
    }
    let width = sim.port(&[], id, 0).ok_or(Code::InputNotOperable)?.width();
    if bits.len() != usize::from(width) || !bits.bytes().all(|b| matches!(b, b'0' | b'1')) {
        return Err(Code::InputFormat.into());
    }
    u32::from_str_radix(bits, 2).map_err(|_| Code::InputFormat.into())
}

#[cfg(test)]
mod tests;
