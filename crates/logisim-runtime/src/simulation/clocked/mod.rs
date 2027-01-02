//! One stateful simulation owns the clock, both canvases, the latched
//! peripheral and the waveform. Once started it must never be reconstructed
//! from a pin vector: that would lose registers, RAM and input history.
mod panel;
mod roots;
use roots::{LAUNCH, Machine};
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
    evaluation::clocked::{Clocked, Issue, MouseSource, OutputChange},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
    time::Instant,
};
use tokio::sync::Mutex;
use vibe_circuit_document::{Circuit, Revision};

pub(super) const SLICE: std::time::Duration = std::time::Duration::from_millis(8);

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

impl Native {
    /// Use a built-in circuit reader only with the standard component
    /// semantics. A user-supplied runtime can redefine even a familiar tool.
    pub fn verify_builtin_simulation(&mut self, revision: &Revision) -> crate::Result<()> {
        if !self.builtin(revision) {
            self.pinned_runtime(revision)?;
        }
        Ok(())
    }
}

impl Clocked {
    /// Compile against the same verified register-file adapter as the workbench.
    /// External code is never loaded. An unrecognized reachable part fails compilation.
    pub fn compile_checked(source: &Revision, root: &str) -> crate::Result<Self> {
        let libraries = LibrarySnapshot::read(source)?;
        let desc = bank(source, &libraries);
        Self::for_simulation(source, root, desc.as_deref(), &BTreeMap::new()).map_err(|e| e.message)
    }

    fn for_simulation(
        source: &Revision,
        root: &str,
        bank: Option<&str>,
        pins: &BTreeMap<String, String>,
    ) -> Result<Self, SimError> {
        let sim = Self::for_run(source, root, bank, pins)
            .map_err(|issue| unsupported(source, root, issue))?;
        if sim.has_bank() {
            let launch = source
                .circuit_view(root)
                .map_err(|e| unsupported(source, root, e.to_string().into()))?
                .ok_or_else(|| unsupported(source, root, "找不到仿真电路".into()))?;
            if !sim.admits_bank(&launch) {
                return Err(unsupported(source, root, "寄存器堆电路需要原版仿真".into()));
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

fn unsupported(source: &Revision, root: &str, issue: Issue) -> SimError {
    let mut error = SimError::new(Code::InputNotOperable).with_message(issue.message);
    error.fallback_target = issue.part.map(|part| {
        Box::new(super::FallbackTarget {
            document_id: source.document().into(),
            revision: source.revision().into(),
            root_circuit: root.into(),
            circuit: part.circuit,
            component_id: part.id,
            reason: part.reason,
        })
    });
    error
}

pub(super) fn explain(circuit: &str, reason: &str) -> String {
    if reason.starts_with('「') {
        reason.to_owned()
    } else {
        format!("「{circuit}」{reason}")
    }
}

fn failure(detail: String) -> SimError {
    SimError::new(Code::ClockFailure)
        .with_message(
            "高速引擎无法继续计算，仿真已停止。可在「仿真 → 仿真引擎」选择原版后重启仿真。没有该选项时，可用完整版打开。",
        )
        .with_detail(detail)
}

fn compatibility() -> SimError {
    SimError::new(Code::InputNotOperable).with_message(
        "这项操作需要原版，当前仿真已保留。请在「仿真 → 仿真引擎」选择原版后重启仿真。没有该选项时，可用完整版打开。",
    )
}

pub(super) struct Session {
    source: Revision,
    bank: Option<String>,
    machines: Vec<Machine>,
    active: Vec<usize>,
    focus: usize,
    trace_root: usize,
    clock: ClockState,
    timer: Option<Playback>,
    remaining: usize,
    limit_reached: bool,
    path: Vec<String>,
    mirror: Option<(usize, Vec<String>)>,
    primary: view::View,
    secondary: view::View,
    full: bool,
    mirror_full: bool,
    panel: panel::Panel,
    trace: trace::Trace,
    held: BTreeSet<String>,
    // Only the active canvas owns these buttons and validity signals.
    // Explicit panel drives do not acquire a focus-dependent lifetime.
    held_mice: BTreeMap<String, [MouseSource; 2]>,
    page: Option<MemoryPage>,
    pub sequence: u64,
}

impl Session {
    pub async fn prepare(
        native: &Arc<Mutex<Native>>,
        revision: &Revision,
        dependencies: &LibrarySnapshot,
        root: &str,
        frequency: f64,
        restore: Option<super::RefreshInputs<'_>>,
    ) -> Result<Self, SimError> {
        native
            .lock()
            .await
            .verify_builtin_simulation(revision)
            .map_err(|reason| SimError::new(Code::InputNotOperable).with_message(reason))?;
        let desc = bank(revision, dependencies);
        let source = revision.clone();
        let name = root.to_owned();
        let pins = restore.map(|r| r.primary.clone()).unwrap_or_default();
        let independent = restore.map(|r| r.independent.to_vec()).unwrap_or_default();
        tokio::task::spawn_blocking(move || {
            let sim = Clocked::for_simulation(&source, &name, desc.as_deref(), &pins)?;
            let mut session = Self::new(sim, frequency, source, desc);
            // Every visible independent root must be ready before playback.
            // Failing one of them selects compatibility for the whole refresh.
            for pane in independent {
                let other = Clocked::for_simulation(
                    &session.source,
                    &pane.circuit,
                    session.bank.as_deref(),
                    &pane.pins,
                )
                .map_err(|error| {
                    let reason = explain(&pane.circuit, &error.message);
                    error.with_message(reason)
                })?;
                let index = session.machines.len();
                session.machines.push(Machine::new(other));
                if pane.mirror {
                    session.mirror = Some((index, Vec::new()));
                } else {
                    session.focus = index;
                    session.trace_root = index;
                }
            }
            session.refresh_active();
            Ok(session)
        })
        .await
        .map_err(|_| SimError::new(Code::InputNotOperable).with_message("未能创建高速仿真"))?
    }

    fn new(sim: Clocked, frequency: f64, source: Revision, bank: Option<String>) -> Self {
        let mut trace = trace::Trace::default();
        trace.reset();
        Self {
            source,
            bank,
            machines: vec![Machine::new(sim)],
            active: vec![LAUNCH],
            focus: LAUNCH,
            trace_root: LAUNCH,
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
            primary: view::View::default(),
            secondary: view::View::default(),
            full: true,
            mirror_full: true,
            panel: panel::Panel::default(),
            trace,
            held: BTreeSet::new(),
            held_mice: BTreeMap::new(),
            page: None,
            sequence: 0,
        }
    }

    fn sheet<'a>(
        &self,
        sheets: &'a [Circuit],
        root: usize,
        path: &[String],
    ) -> Result<&'a Circuit, SimError> {
        let name = self.machines[root]
            .sim
            .sheet_name(path)
            .ok_or(Code::NotSubcircuit)?;
        sheets
            .iter()
            .find(|sheet| sheet.name == name)
            .ok_or(Code::UnknownCircuit.into())
    }

    /// Hold the clock at a settled boundary. Only restart a waveform when
    /// one of its observed values now has a different meaning.
    pub(super) fn revise_outputs(&mut self, change: OutputChange) -> bool {
        // An edit of a shared definition may affect multiple stateful expansions.
        if self.machines.len() != 1 || self.remaining != 0 || self.panel.affected(&change) {
            return false;
        }
        let retrace = self.trace.affected(&change);
        if !self.machines[LAUNCH].sim.revise_outputs(change) {
            return false;
        }
        if retrace {
            self.trace.reset();
            self.trace.sample(
                &self.machines[self.trace_root].sim,
                self.clock.ticks,
                "start",
            );
        }
        self.full = true;
        true
    }

    pub fn frame(&mut self, sheets: &[Circuit]) -> RawFrame {
        let started = Instant::now();
        let sheet = self
            .sheet(sheets, self.focus, &self.path)
            .expect("validated view");
        let full = std::mem::take(&mut self.full);
        let machine = &mut self.machines[self.focus];
        let (components, paint) =
            self.primary
                .snapshot(&machine.sim, &self.path, sheet, full, &mut machine.windows);
        let mirror = if let Some((root, path)) = &self.mirror {
            let sheet = self.sheet(sheets, *root, path).expect("validated mirror");
            let full = std::mem::take(&mut self.mirror_full) || full;
            let machine = &mut self.machines[*root];
            let (components, paint) =
                self.secondary
                    .snapshot(&machine.sim, path, sheet, full, &mut machine.windows);
            Some(RawMirror {
                full,
                circuit: sheet.name.clone(),
                root_circuit: self.alternate(*root),
                instance_path: path.clone(),
                components,
                paint,
            })
        } else {
            None
        };
        let mut peripheral = self
            .panel
            .snapshot(&self.machines[LAUNCH].sim, self.clock.ticks);
        peripheral.limit_reached = self.limit_reached;
        let memory = self.page.as_ref().map(|page| {
            let mut page = page.clone();
            for (i, word) in page.words.iter_mut().enumerate() {
                *word = self.machines[self.focus]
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
            root_circuit: self.alternate(self.focus),
            instance_path: self.path.clone(),
            command_sequence: self.sequence,
            clock: self.clock.clone(),
            components,
            memory,
            trace_hidden: self.trace.hidden(self.focus != self.trace_root, &self.path),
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
        for &root in &self.active {
            let machine = &mut self.machines[root];
            machine.windows.follow(&machine.sim);
        }
        if self.active.contains(&self.trace_root) || cause == "reset" {
            self.trace
                .sample(&self.machines[self.trace_root].sim, self.clock.ticks, cause);
        }
        if self
            .panel
            .capture(&self.machines[LAUNCH].sim, self.clock.ticks)
        {
            if self.remaining != 0 {
                self.running(false);
            }
            self.limit_reached = false;
        }
    }

    fn ticks(&mut self, count: usize) -> Result<(), SimError> {
        for _ in 0..count {
            for &root in &self.active {
                let sim = &mut self.machines[root].sim;
                if sim.has_clocks() {
                    sim.tick().map_err(failure)?;
                }
            }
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
        let start = Instant::now();
        let due = timer.take(start);
        if due == 0 {
            return Ok(false);
        }
        // A tick of a large design can cost hundreds of microseconds.
        // Yield before an entire high-frequency batch blocks input and
        // repaint. A queued command waits for at most one more edge.
        let mut count = 0;
        let chunk = if command_waiting { 1 } else { 4 };
        loop {
            let step = (due - count).min(chunk);
            self.ticks(step)?;
            count += step;
            if command_waiting || count == due || start.elapsed() >= SLICE {
                break;
            }
        }
        if let Some(timer) = &mut self.timer {
            timer.defer(due - count);
            timer.completed(Instant::now(), count, &mut self.clock.actual_frequency);
        }
        Ok(true)
    }

    pub fn apply(&mut self, action: &Action, sheets: &[Circuit]) -> Result<(), SimError> {
        match action {
            Action::Navigate { path, keep_trace } => {
                self.focus_on(sheets, LAUNCH, path, *keep_trace)?
            }
            Action::Mirror(path) => self.show_mirror(sheets, LAUNCH, path.as_deref())?,
            Action::Independent { root, path, view } => {
                let index = self.find_root(root).ok_or(Code::UnknownCircuit)?;
                match view {
                    super::protocol::View::Mirror => self.show_mirror(sheets, index, Some(path))?,
                    super::protocol::View::Focus => self.focus_on(sheets, index, path, true)?,
                    super::protocol::View::Navigate => self.focus_on(sheets, index, path, false)?,
                    super::protocol::View::Trace => return Err(compatibility()),
                }
            }
            #[cfg(test)]
            Action::Compatibility => return Err(compatibility()),
            Action::Vector(values) => {
                if !self.path.is_empty() {
                    return Err(Code::ParentInput.into());
                }
                let pins = values
                    .iter()
                    .map(|(id, v)| (id.as_str(), u32::from(*v)))
                    .collect::<Vec<_>>();
                self.machines[self.focus]
                    .sim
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
                for machine in &mut self.machines {
                    machine.sim.reset().map_err(failure)?;
                    machine.windows = view::Windows::default();
                }
                self.refresh_active();
                self.held.clear();
                self.held_mice.clear();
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
                    &self.machines[LAUNCH].sim,
                    self.sheet(sheets, LAUNCH, &[])?,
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
            Mouse {
                root_circuit,
                instance_path,
                component_id,
                x,
                y,
                buttons,
                valid,
            } => {
                let sim = &mut self.machines[self.focus].sim;
                if sim.sheet_name(&[]) != Some(root_circuit.as_str()) || instance_path != &self.path
                {
                    return Err(Code::InputNotOperable.into());
                }
                let ports = *sim
                    .mouse(&self.path, component_id)
                    .ok_or(Code::InputNotOperable)?;
                if !self.clock.automatic
                    || self.clock.pending
                    || self.clock.oscillating
                    || self.clock.failure.is_some()
                {
                    return Err(Code::PeripheralNotReady.into());
                }
                // Validate all four channels before scheduling any edge.
                let drives = ports
                    .into_iter()
                    .zip([x, y, buttons, valid])
                    .map(|(port, bits)| port.drive(bits).ok_or(Code::InputFormat))
                    .collect::<Result<Vec<_>, _>>()?;
                sim.set_drives(drives).map_err(failure)?;
                if valid == "1" || buttons.contains('1') {
                    self.held_mice
                        .insert(component_id.clone(), [ports[2], ports[3]]);
                } else {
                    self.held_mice.remove(component_id);
                }
                self.capture("input");
            }
            Drive { generation, values } => {
                let pins = self
                    .panel
                    .drive(&self.machines[LAUNCH].sim, *generation, values)?;
                self.machines[LAUNCH]
                    .sim
                    .set_drives(pins)
                    .map_err(failure)?;
                self.capture("input");
            }
            PinPulse {
                generation,
                component_id,
            } => {
                self.panel
                    .validate_pulse(&self.machines[LAUNCH].sim, *generation, component_id)?;
                for v in [1, 0] {
                    self.machines[LAUNCH]
                        .sim
                        .set(component_id, v)
                        .map_err(failure)?;
                    self.capture("pulse");
                }
            }
            Input { component_id, bits } => {
                if !self.path.is_empty() {
                    return Err(Code::ParentInput.into());
                }
                let sim = &mut self.machines[self.focus].sim;
                if !sim.is_input_pin(component_id) {
                    return Err(Code::InputNotOperable.into());
                }
                sim.set_bits(component_id, bits)
                    .ok_or(Code::InputFormat)?
                    .map_err(failure)?;
                self.capture("input");
            }
            Poke { component_id, x, y } => {
                let part = self
                    .sheet(sheets, self.focus, &self.path)?
                    .components
                    .iter()
                    .find(|p| p.id == *component_id)
                    .ok_or(Code::InputNotOperable)?;
                if part.name == "Clock" && part.library.is_some() {
                    if !view::clock_hit(part, *x, *y) {
                        return Err(Code::InputOutside.into());
                    }
                    self.machines[self.focus]
                        .sim
                        .poke_clock(&self.path, component_id)
                        .ok_or(Code::InputNotOperable)?
                        .map_err(failure)?;
                } else {
                    if !self.path.is_empty() {
                        return Err(Code::ParentInput.into());
                    }
                    if self.machines[self.focus].sim.instrument(component_id) != Some("Input") {
                        return Err(Code::InputNotOperable.into());
                    }
                    let width = self.machines[self.focus]
                        .sim
                        .port(&[], component_id, 0)
                        .ok_or(Code::InputNotOperable)?
                        .width();
                    let bit = view::poke_bit(part, width, *x, *y).ok_or(Code::InputOutside)?;
                    self.machines[self.focus]
                        .sim
                        .toggle_bit(component_id, bit)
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
                self.trace
                    .start(&self.machines[self.focus].sim, &self.path, signals)?;
                self.trace_root = self.focus;
                self.trace.sample(
                    &self.machines[self.trace_root].sim,
                    self.clock.ticks,
                    "start",
                );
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
                let (address_bits, data_bits) = self.machines[self.focus]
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
                    let old = self.machines[self.focus]
                        .sim
                        .memory(&self.path, component_id, *address)
                        .ok_or(Code::MemoryAddress)?;
                    if data_bits < 32 && *value >= 1 << data_bits {
                        return Err(Code::MemoryWidth.into());
                    }
                    if old != *expected {
                        return Err(Code::MemoryWordChanged.into());
                    }
                    self.machines[self.focus]
                        .sim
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
        self.machines[self.focus]
            .sim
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

#[cfg(test)]
mod tests;

/// Capture one instance from its current stable state, with private cursors.
/// Reading the drawing neither clocks the circuit nor changes another view.
pub(crate) fn schematic_frame(
    sim: &crate::evaluation::clocked::Clocked,
    path: &[String],
    circuit: &vibe_circuit_document::Circuit,
) -> (Vec<(String, super::LiveComponent)>, super::paint::RawPaint) {
    view::View::default().snapshot(sim, path, circuit, true, &mut view::Windows::default())
}
