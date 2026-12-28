//! The built-in runtime keeps the current pin values and the corresponding
//! clock phases. When using a checked netlist from the compatibility reader,
//! every table entry must agree with the original drawing before it is shown.
//! In both cases an input change touches only its own connected region.
mod builtin;
mod eligibility;
mod instances;
mod panel;
pub(super) mod playback;
mod prediction;
mod samples;
mod waveform;
use super::{
    model::{ClockState, Command, Control, LiveComponent, Peripheral, Timing},
    paint::RawPaint,
    protocol::{self, Line, RawFrame, RawMirror},
};
use crate::{LibrarySnapshot, Native, Reply, Result, evaluation::InputCircuit, xml};
use instances::{Pictures, Reader, Views};
use playback::Playback;
use std::{
    collections::BTreeMap,
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use vibe_circuit_document::{Circuit, Revision};
use waveform::Waveform;

pub(super) enum Action {
    Command(Command),
    Vector(BTreeMap<String, bool>),
    Navigate {
        path: Vec<String>,
        keep_trace: bool,
    },
    Mirror(Option<Vec<String>>),
    Independent {
        root: String,
        path: Vec<String>,
        view: protocol::View,
    },
    #[cfg(test)]
    Compatibility,
    Elapsed(usize),
}

impl Action {
    fn ticks(&self) -> usize {
        match self {
            Self::Elapsed(n) => *n,
            Self::Command(Command::Tick) => 1,
            _ => 0,
        }
    }
}

struct Region {
    circuit: InputCircuit,
    pictures: Vec<Pictures>,
    index: usize,
    reset_index: usize,
    local: Option<Box<builtin::Scene>>,
}

struct Change {
    index: usize,
    // Allocate actual values only for input edits on locally drawn regions.
    inputs: Option<BTreeMap<String, String>>,
}

impl Change {
    fn phase(index: usize) -> Self {
        Self {
            index,
            inputs: None,
        }
    }

    fn set(&mut self, region: &Region, id: &str, bits: &str) -> Option<()> {
        if region.local.is_some() {
            let levels = self.inputs.get_or_insert_with(|| region.levels());
            *levels.get_mut(id)? = region.circuit.pins[id].stimulus(bits)?;
        } else {
            self.index = region.circuit.pins[id].set(self.index, bits)?;
        }
        Some(())
    }
}

impl Region {
    fn levels(&self) -> BTreeMap<String, String> {
        let root = &self.pictures[self.picture_index(self.index)].root.ports;
        self.circuit
            .pins
            .keys()
            .map(|id| (id.clone(), root[id].input.clone().expect("verified pin")))
            .collect()
    }

    fn picture_index(&self, index: usize) -> usize {
        if self.local.is_some() {
            index % self.circuit.period
        } else {
            index
        }
    }
}

pub(super) struct Inputs {
    period: usize,
    regions: Vec<Region>,
    loose: RawPaint,
    pin_regions: BTreeMap<String, usize>,
    timed: Vec<usize>,
    playback: Option<Playback>,
    root: String,
    views: Views,
    waveform: Waveform,
    panel: Option<Peripheral>,
    pub resume_trace: bool,
    resume_reset: bool,
    pub path: Vec<String>,
    pub mirror: Option<Vec<String>>,
    pub clock: ClockState,
    pub sequence: u64,
    pub digest: String,
}

type Components = BTreeMap<String, LiveComponent>;
type Update = (Vec<(String, LiveComponent)>, RawPaint);

const MAX_BYTES: usize = 1024 * 1024;

impl Native {
    // Do not start a second editor, replace a worker with dependencies or
    // change its held revisions for this optional optimization.
    async fn input_pictures(
        &mut self,
        revision: &Revision,
        runtime: &Path,
        init: &str,
        selection: eligibility::Selection,
    ) -> Result<(String, Vec<u8>, bool)> {
        let digest = self.evaluation_runtime(revision)?;
        let worker = self
            .worker
            .as_mut()
            .filter(|w| {
                !w.awaiting && w.runtime == runtime && w.dependencies == LibrarySnapshot::default()
            })
            .ok_or("兼容桥尚未就绪")?;
        let mut session = xmltree::Element::parse(init.as_bytes()).map_err(|e| e.to_string())?;
        session
            .attributes
            .insert("expandedSize".into(), selection.size.to_string());
        // Without explicit stimuli, the initial frame is already the
        // native reset state. Otherwise request a second, independent
        // sample of the root and every child with those stimuli removed.
        let restored = session.get_child("pin").is_some();
        if restored {
            session
                .attributes
                .insert("resetPicture".into(), "true".into());
        }
        let operations = std::iter::once(session)
            .chain(selection.views.into_values())
            .collect();
        let op = xml("input-pictures", &[], operations);
        let (line, _) = worker.line(revision, &op, true)?;
        match worker.exchange(&line).await? {
            Reply::Ok(bytes) => Ok((digest, bytes, restored)),
            _ => {
                // An older adapter may have treated this as a normal load.
                worker.forget(revision.document());
                Err("原版未能提供输入画面".into())
            }
        }
    }
}

impl Inputs {
    pub async fn prepare(
        native: &Arc<Mutex<Native>>,
        revision: &Revision,
        runtime: &Path,
        root: &Circuit,
        definitions: &[Circuit],
        init: &str,
    ) -> Option<(Self, RawFrame)> {
        if revision.bytes().len() > MAX_BYTES {
            return None;
        }
        let selection = eligibility::select(root, definitions)?;
        let size = selection.size;
        let (digest, bytes, restored) = {
            let mut native = native.try_lock().ok()?;
            tokio::time::timeout(
                Duration::from_secs(2),
                native.input_pictures(revision, runtime, init, selection),
            )
            .await
            .ok()?
            .ok()?
        };
        let revision = revision.clone();
        let root = root.name.clone();
        tokio::task::spawn_blocking(move || {
            Self::checked(&revision, root, digest, bytes, size, restored)
        })
        .await
        .ok()?
        .ok()
    }

    fn checked(
        revision: &Revision,
        root: String,
        digest: String,
        bytes: Vec<u8>,
        expanded_size: usize,
        restored: bool,
    ) -> Result<(Self, RawFrame)> {
        let mut lines = std::str::from_utf8(&bytes)
            .map_err(|_| "输入画面编码无效")?
            .lines();
        let nets = lines.next().ok_or("缺少连接信息")?;
        let plan = InputCircuit::compile(revision, &root, nets.as_bytes(), &digest)?;
        let circuits = plan.circuits;
        let count = circuits.len();
        let mut views = Views::new();
        for (i, circuit) in circuits.iter().enumerate() {
            for (path, view) in &circuit.views {
                if views.insert(path.clone(), (i, view.name.clone())).is_some() {
                    return Err("实例属于多个分组".into());
                }
            }
        }
        let mut reader = Reader {
            lines,
            layout: plan.layout,
            loose: None,
            count,
            views,
        };
        let first = reader.frame(0, &root, &[])?;
        let passes = circuits
            .iter()
            .map(|c| {
                if c.period > 1 {
                    c.combinations.max(2 * c.period)
                } else {
                    c.combinations
                }
            })
            .max()
            .ok_or("未找到电路")?;
        if expanded_size * passes > 12288 {
            return Err("输入画面超出加速范围".into());
        }
        let initial = reader.split(first.components.clone(), first.paint.clone(), &first.clock)?;
        let mut pin_regions = BTreeMap::new();
        let mut regions = Vec::with_capacity(count);
        let mut timed = Vec::new();
        for (i, (circuit, sample)) in circuits.into_iter().zip(&initial).enumerate() {
            for pin in circuit.pins.keys() {
                pin_regions.insert(pin.clone(), i);
            }
            if circuit.period > 1 {
                timed.push(i);
            }
            regions.push(Region::new(circuit, sample)?);
        }
        if pin_regions.is_empty() && timed.is_empty() {
            return Err("缺少可操作的引脚或时钟".into());
        }
        for pass in 0..passes {
            let tick = if timed.is_empty() { 0 } else { pass as u64 };
            let mut frame = reader.frame(tick, &root, &[])?;
            let samples = reader.split(frame.components, frame.paint, &frame.clock)?;
            frame.clock.ticks = 0;
            if frame.clock != first.clock {
                return Err("输入画面时钟变化".into());
            }
            for ((region, sample), initial) in regions.iter_mut().zip(samples).zip(&initial) {
                region.record(pass, sample, initial)?;
            }
        }
        // A restored pin is not necessarily its power-on value. When
        // the extra reset picture would exceed the budget, other checked
        // actions can still use Rust. Only reset requires the original runtime.
        let resume_reset =
            plan.resume_reset && (!restored || expanded_size * (passes + 1) <= 12288);
        if restored && resume_reset {
            let reset = reader.frame(0, &root, &[])?;
            if reset.clock != first.clock {
                return Err("复位后的时钟设置变化".into());
            }
            let samples = reader.split(reset.components, reset.paint, &reset.clock)?;
            for (region, sample) in regions.iter_mut().zip(samples) {
                region.check_reset(&sample)?;
            }
        }
        if reader.lines.next().is_some() {
            return Err("输入组合数不一致".into());
        }
        for &i in &timed {
            let region = &mut regions[i];
            initial[i].verify(&mut region.circuit, region.index)?;
        }
        let inputs = Self {
            period: plan.period,
            regions,
            pin_regions,
            timed,
            playback: None,
            root,
            views: reader.views,
            loose: reader.loose.unwrap_or_default(),
            waveform: Waveform::default(),
            panel: None,
            resume_trace: plan.resume_trace,
            resume_reset,
            path: Vec::new(),
            mirror: None,
            clock: first.clock.clone(),
            sequence: 0,
            digest,
        };
        Ok((inputs, first))
    }
}

impl Inputs {
    pub fn pins(&self) -> BTreeMap<String, String> {
        self.regions.iter().flat_map(Region::levels).collect()
    }

    // A storage-free launch is periodic at a fixed assignment. Transfer
    // just its phase, never replay elapsed wall time or a history of clicks.
    pub(super) fn phase(&self) -> Option<u64> {
        self.panel
            .is_none()
            .then(|| self.clock.ticks % self.period as u64)
    }

    pub(super) fn agrees(&self, sim: &crate::evaluation::clocked::Clocked) -> bool {
        self.regions.iter().all(|region| {
            let pictures = &region.pictures[region.picture_index(region.index)];
            std::iter::once((&[][..], &pictures.root))
                .chain(
                    pictures
                        .views
                        .iter()
                        .map(|(path, view)| (path.as_slice(), view)),
                )
                .all(|(path, view)| {
                    view.ports.iter().all(|(id, part)| {
                        part.ports.iter().enumerate().all(|(i, level)| {
                            sim.port(path, id, i)
                                .is_some_and(|v| v.binary().replace('X', "x") == *level)
                        })
                    })
                })
        })
    }

    pub async fn wait_tick(&self) {
        match &self.playback {
            Some(timer) => tokio::time::sleep_until(timer.deadline().into()).await,
            None => std::future::pending().await,
        }
    }

    /// Settle the clock before applying a command, even between pictures.
    /// The last committed phase remains available on a failed check.
    pub fn advance(&mut self) -> Result<Option<RawFrame>> {
        let Some(timer) = &mut self.playback else {
            return Ok(None);
        };
        let ticks = timer.take(Instant::now());
        if ticks == 0 {
            return Ok(None);
        }
        self.apply(&Action::Elapsed(ticks))
            .map(Some)
            .ok_or_else(|| "时钟画面未能通过核对".into())
    }

    fn assignments(&self, action: &Action) -> Option<BTreeMap<usize, Change>> {
        if !self.path.is_empty()
            && matches!(
                action,
                Action::Vector(_) | Action::Command(Command::Input { .. } | Command::Poke { .. })
            )
        {
            // Input pins in an instance belong to the parent. In particular,
            // never use a coincident root id to handle a child poke.
            return None;
        }
        let mut changes = BTreeMap::new();
        match action {
            Action::Command(
                Command::Pause
                | Command::Configure {
                    automatic: None | Some(true),
                    ..
                },
            ) => {}
            Action::Command(Command::Reset) if self.resume_reset => {
                for (i, region) in self.regions.iter().enumerate() {
                    let mut change = Change::phase(region.reset_index);
                    if region.local.is_some() {
                        let pins = region
                            .circuit
                            .pins
                            .iter()
                            .map(|(id, pin)| (id.clone(), pin.initial()))
                            .collect();
                        if pins != region.levels() {
                            change.inputs = Some(pins);
                        }
                    }
                    if change.inputs.is_some() || region.index != region.reset_index {
                        changes.insert(i, change);
                    }
                }
            }
            Action::Command(Command::Play | Command::ToggleClock) => {}
            Action::Command(Command::Tick) | Action::Elapsed(_) => {
                // The drawing needs only the final phase. The waveform
                // below still samples every edge, including whole periods.
                let ticks = action.ticks();
                for &i in &self.timed {
                    let region = &self.regions[i];
                    let period = region.circuit.period;
                    let start = region.index - region.index % period;
                    let index = start + (region.index + ticks) % period;
                    if index != region.index {
                        changes.insert(i, Change::phase(index));
                    }
                }
            }
            Action::Vector(vector)
                if self.playback.is_none() && vector.keys().eq(self.pin_regions.keys()) =>
            {
                for (id, &high) in vector {
                    let i = self.pin_regions[id];
                    let region = &self.regions[i];
                    if region.circuit.pins[id].width != 1 {
                        return None;
                    }
                    let change = changes
                        .entry(i)
                        .or_insert_with(|| Change::phase(region.index));
                    change.set(region, id, if high { "1" } else { "0" })?;
                }
            }
            Action::Command(Command::Drive { values, .. }) if self.panel.is_some() => {
                for (id, bits) in values {
                    let i = *self.pin_regions.get(id)?;
                    let region = &self.regions[i];
                    changes
                        .entry(i)
                        .or_insert_with(|| Change::phase(region.index))
                        .set(region, id, bits)?;
                }
            }
            Action::Command(Command::Input { component_id, bits }) => {
                let &i = self.pin_regions.get(component_id)?;
                let region = &self.regions[i];
                let mut change = Change::phase(region.index);
                change.set(region, component_id, bits)?;
                changes.insert(i, change);
            }
            Action::Command(Command::Poke { component_id, x, y }) => {
                // Reject coordinates outside the verified hit bounds.
                let &i = self.pin_regions.get(component_id)?;
                let region = &self.regions[i];
                let pin = &region.circuit.pins[component_id];
                let [left, top, width, height] = pin.bounds;
                if *x <= left
                    || *y <= top
                    || *x >= left.checked_add(width)?
                    || *y >= top.checked_add(height)?
                {
                    return None;
                }
                if let Some(scene) = &region.local {
                    // Unused cells in the high row of a partial byte are inert.
                    let Some(bit) = scene.pin_bit(component_id, pin.bounds, *x, *y) else {
                        return Some(changes);
                    };
                    let mut levels = region.levels();
                    let bits = levels.get_mut(component_id)?;
                    let index = bits.len().checked_sub(bit + 1)?;
                    let next = pin.next(bits.as_bytes()[index])?;
                    bits.replace_range(index..=index, &char::from(next).to_string());
                    changes.insert(
                        i,
                        Change {
                            index: region.index,
                            inputs: Some(levels),
                        },
                    );
                } else {
                    changes.insert(i, Change::phase(pin.poke(region.index)));
                }
            }
            _ => return None,
        }
        Some(changes)
    }

    fn picture(&self, path: &[String]) -> Option<Update> {
        let mut changed = Vec::new();
        let (regions, mut paint) = if path.is_empty() {
            (&self.regions[..], self.loose.clone())
        } else {
            let &(i, _) = self.views.get(path)?;
            (&self.regions[i..=i], RawPaint::default())
        };
        for region in regions {
            let sheet = region
                .pictures
                .get(region.picture_index(region.index))?
                .sheet(path)?;
            changed.extend(sheet.ports.iter().map(|(id, c)| (id.clone(), c.clone())));
            paint.components.extend_from_slice(&sheet.paint.components);
            paint.wires.extend_from_slice(&sheet.paint.wires);
            paint.dots.extend_from_slice(&sheet.paint.dots);
        }
        Some((changed, paint))
    }

    fn name(&self, path: &[String]) -> &str {
        self.views.get(path).map_or(&self.root, |(_, name)| name)
    }

    // Both panes sample the same committed phase. A region can own the
    // passive instance even if it contributes nothing to the active one.
    fn append_delta(
        update: &mut Update,
        path: &[String],
        before: &Pictures,
        after: &Pictures,
    ) -> Option<()> {
        let Some(next) = after.sheet(path) else {
            return Some(());
        };
        let last = before.sheet(path)?;
        let delta = next.paint.changes_from(&last.paint);
        update.1.components.extend(delta.components);
        update.1.wires.extend(delta.wires);
        update.1.dots.extend(delta.dots);
        update.0.extend(
            next.ports
                .iter()
                .filter(|(id, c)| last.ports.get(*id) != Some(*c))
                .map(|(id, c)| (id.clone(), c.clone())),
        );
        Some(())
    }

    fn propagate(&mut self, action: &Action, mirror: &mut Update) -> Option<Update> {
        let changes = self.assignments(action)?;
        let mut update = Update::default();
        let mut drawings = BTreeMap::new();
        for (&i, change) in &changes {
            let index = change.index;
            let region = &mut self.regions[i];
            let pictures = if let Some(scene) = &region.local {
                let phases = if let Some(levels) = &change.inputs {
                    drawings
                        .entry(i)
                        .or_insert(scene.draw(&mut region.circuit, levels).ok()?)
                } else {
                    &region.pictures
                };
                phases.get(region.picture_index(index))?
            } else {
                let picture = region.pictures.get(index)?;
                picture.verify(&mut region.circuit, index).ok()?;
                picture
            };
            let last = &region.pictures[region.picture_index(region.index)];
            Self::append_delta(&mut update, &self.path, last, pictures)?;
            if let Some(path) = &self.mirror {
                Self::append_delta(mirror, path, last, pictures)?;
            }
        }
        // A vector commits only after every touched region agreed.
        for (i, pictures) in drawings {
            self.regions[i].pictures = pictures;
        }
        for (i, change) in changes {
            self.regions[i].index = change.index;
        }
        Some(update)
    }

    pub(super) fn hidden_trace_path(&self) -> Option<&[String]> {
        self.waveform.path().filter(|path| *path != self.path)
    }

    // None hands the still untouched command and the previous settled
    // assignment to the compatibility runtime.
    fn apply(&mut self, action: &Action) -> Option<RawFrame> {
        let start = Instant::now();
        let mut mirror = Update::default();
        let ((changed, paint), trace) = match action {
            Action::Navigate { path, keep_trace } => {
                let picture = self.picture(path)?;
                self.path.clone_from(path);
                (picture, (!keep_trace).then(|| self.waveform.clear()))
            }
            Action::Mirror(path) => {
                if let Some(path) = path {
                    mirror = self.picture(path)?;
                }
                self.mirror.clone_from(path);
                (Update::default(), None)
            }
            #[cfg(test)]
            Action::Compatibility => return None,
            Action::Independent { .. } => return None,
            Action::Command(Command::Peripheral { .. }) if self.panel.is_some() => {
                (Update::default(), None)
            }
            Action::Command(Command::Reset) => {
                let update = self.propagate(action, &mut mirror)?;
                if let Some(panel) = &mut self.panel {
                    panel.generation = panel.generation.wrapping_add(1);
                }
                self.clock.ticks = 0;
                self.clock.actual_frequency = 0.0;
                if let Some(timer) = &mut self.playback {
                    timer.reset_rate();
                }
                (update, Some(self.waveform.reset(&self.regions)))
            }
            Action::Command(Command::Trace { signals }) if self.resume_trace => {
                let trace =
                    self.waveform
                        .start(&self.regions, &self.path, signals, self.clock.ticks)?;
                (Update::default(), Some(trace))
            }
            Action::Command(Command::TraceStop) if self.resume_trace => {
                (Update::default(), self.waveform.stop())
            }
            _ => {
                let update = self.propagate(action, &mut mirror)?;
                let trace = self
                    .waveform
                    .capture(&self.regions, self.clock.ticks, action);
                (update, trace)
            }
        };
        let full = matches!(action, Action::Navigate { .. });
        self.clock.ticks += action.ticks() as u64;
        match action {
            Action::Command(Command::Pause | Command::Tick) => self.playback = None,
            Action::Command(Command::ToggleClock) if self.clock.running => self.playback = None,
            Action::Command(Command::Play | Command::ToggleClock) => {
                self.clock.actual_frequency = 0.0;
                self.playback = Some(Playback::new(start, self.clock.frequency));
            }
            Action::Command(Command::Configure {
                frequency: Some(frequency),
                ..
            }) => {
                self.clock.frequency = *frequency;
                self.clock.actual_frequency = 0.0;
                if self.clock.running {
                    self.playback = Some(Playback::new(start, *frequency));
                }
            }
            _ => {}
        }
        self.clock.running = self.playback.is_some();
        if !self.clock.running {
            self.clock.actual_frequency = 0.;
        } else if let (Action::Elapsed(ticks), Some(timer)) = (action, &mut self.playback) {
            timer.completed(Instant::now(), *ticks, &mut self.clock.actual_frequency);
        }
        if !matches!(action, Action::Elapsed(_)) {
            self.sequence += 1;
        }
        Some(RawFrame {
            full,
            peripheral: self.panel_snapshot(),
            root_circuit: None,
            mirror: self.mirror.as_ref().map(|path| RawMirror {
                full: matches!(action, Action::Mirror(_)),
                circuit: self.name(path).into(),
                root_circuit: None,
                instance_path: path.clone(),
                components: mirror.0,
                paint: mirror.1,
            }),
            circuit: self.name(&self.path).into(),
            instance_path: self.path.clone(),
            command_sequence: self.sequence,
            clock: self.clock.clone(),
            components: changed,
            paint,
            memory: None,
            trace_hidden: self.hidden_trace_path().is_some(),
            trace,
            timing: Timing {
                capture_ms: start.elapsed().as_secs_f64() * 1000.0,
                encode_ms: 0.0,
            },
        })
    }
}
