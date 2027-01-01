//! The run, if there is one. A start ends the current run, starts the new one
//! and announces it once it shows its first frame. Every subscriber gets the
//! run's whole state first and then each of its frames in order.
mod roots;

use super::{
    error::{Code, SimError},
    inputs::{Action, Inputs},
    model::{
        Command, EndReason, EndedInfo, Frame, IndependentInputs, LiveEngine, RefreshInputs,
        RunInfo, SimulationEvent, TraceDelta,
    },
    paint::{PaintEvent, Routes},
    protocol::{self, View},
    run::{Backend, Deadlines, Ended, Events, Io, OnEnd, Run, now_ms},
    startup::{self, Preparing},
};
use crate::{
    LibrarySnapshot as Dependencies, Native,
    process::{StderrCapture, java_path},
    runtime::Launcher,
    xml,
};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, Weak},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout},
    sync::broadcast,
};
use vibe_circuit_document::{Document, DocumentView, Revision, Workspace, digest};
use xmltree::Element;

/// The deepest subcircuit path an instance may have.
const MAX_DEPTH: usize = 64;
/// Events a subscriber may fall behind by before it starts over with the
/// whole state.
const BACKLOG: usize = 256;

/// A document as of one revision: what the runtime loads, and its parsed view.
pub struct RunDocument {
    pub revision: Revision,
    pub view: DocumentView,
}

/// The process that runs circuit checks: the same class and protocol as a run,
/// started with `--verify` so it serves requests instead of holding a run.
/// Checks never become the run and never touch its clock.
struct Check {
    child: Child,
    input: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    runtime: PathBuf,
    runtime_hash: String,
    dependencies: Option<Dependencies>,
    /// Held so the pipe keeps draining; the tail goes to diagnostics.
    _stderr: StderrCapture,
}

enum Spawner {
    Java,
    /// Tests: builds the process side from the start element.
    #[cfg(test)]
    Fake(Box<dyn Fn(&str) -> Io + Send + Sync>),
}

async fn fingerprint(revision: &Revision) -> Option<Dependencies> {
    if revision
        .libraries()
        .iter()
        .all(|(_, desc)| desc.starts_with('#'))
    {
        return Some(Dependencies::default());
    }
    let revision = revision.clone();
    tokio::task::spawn_blocking(move || Dependencies::read(&revision))
        .await
        .ok()?
        .ok()
}

struct RefreshSource {
    run_id: String,
    dependencies: Dependencies,
    playing: bool,
}

#[derive(Default)]
struct Current {
    // Only a stable source and library set can identify the values seen
    // by another request. A failed fingerprint never interrupts the run.
    // Retain the immutable source for comparison across edits, undo and redo.
    source: Option<(Revision, Option<Dependencies>)>,
    roots: roots::Roots,
    run: Option<Arc<Run>>,
    last_ended: Option<EndedInfo>,
    refreshable: Option<RefreshSource>,
    preparing: Option<Preparing>,
    /// A reload can keep the same document id and component anchors.
    opening: Option<uuid::Uuid>,
}

enum Start<'a> {
    Replace(Option<&'a str>),
    Reuse,
    Refresh {
        previous: &'a str,
        automatic: bool,
        pins: &'a BTreeMap<String, String>,
        independent: &'a [IndependentInputs],
    },
}

struct Shared {
    launcher: Launcher,
    workspace: Option<Arc<tokio::sync::Mutex<Workspace>>>,
    reconciling: tokio::sync::Mutex<()>,
    spawner: Spawner,
    deadlines: Deadlines,
    /// Held by starts only: one process starts at a time.
    starts: tokio::sync::Mutex<()>,
    /// Checks run one at a time on their own process.
    checks: tokio::sync::Mutex<Option<Check>>,
    /// Locked before a run's own state, never after.
    current: Mutex<Current>,
    events: Events,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Current> {
        self.current.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// Called by a run once it ended: the run's last event.
    fn ended(&self, run: &Run) {
        let Some(ended) = run.ended() else {
            return;
        };
        let removed = {
            let mut current = self.lock();
            // A run that never started (a failed start) leaves no trace.
            let removed = current
                .run
                .take_if(|current| std::ptr::eq(Arc::as_ptr(current), run));
            if removed.is_some() {
                current.roots = roots::Roots::default();
                let loaded = current.source.take().and_then(|(_, deps)| deps);
                current.last_ended = Some(ended.info.clone());
                let info = run.info();
                current.refreshable = loaded
                    .filter(|deps| {
                        ended.info.reason_code == EndReason::RevisionChanged && deps.complete()
                    })
                    .map(|dependencies| RefreshSource {
                        run_id: info.run_id,
                        dependencies,
                        playing: run.was_playing(),
                    });
                if current.refreshable.is_none() {
                    current.preparing = None;
                } else if info.engine != Some(LiveEngine::Rust)
                    && current.preparing.is_none()
                    && self.workspace.is_some()
                    && matches!(self.spawner, Spawner::Java)
                {
                    current.preparing = Preparing::begin(self.launcher.clone(), info.runtime);
                }
                let _ = self.events.send(Arc::new(SimulationEvent::Ended {
                    ended: ended.info.clone(),
                }));
            }
            removed
        };
        drop(removed);
    }
    /// The events a new subscriber starts with: the run's start and whole
    /// state, or how the last run ended. Taken under the run's lock, so that
    /// the subscription gets every later frame and none twice.
    fn subscribe(self: &Arc<Self>) -> Subscription {
        let current = self.lock();
        let (initial, events) = match &current.run {
            Some(run) => {
                let (whole, events) = run.whole(|| self.events.subscribe());
                (whole.into_iter().flatten().collect(), events)
            }
            None => (
                current
                    .last_ended
                    .iter()
                    .map(|ended| {
                        Arc::new(SimulationEvent::Ended {
                            ended: ended.clone(),
                        })
                    })
                    .collect(),
                self.events.subscribe(),
            ),
        };
        Subscription {
            registry: Arc::downgrade(self),
            initial,
            events,
        }
    }
}

/// The folder relative libraries of a revision resolve in, as the runtime
/// reads it; empty for a document without a file.
fn directory(revision: &Revision) -> String {
    revision
        .directory()
        .map(|d| java_path(d).to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn failed(detail: impl Into<String>) -> SimError {
    SimError::new(Code::StartFailed).with_detail(detail)
}

/// Why a run that ended before its first frame did not start.
fn start_error(ended: &Ended) -> SimError {
    let error = match &ended.cause {
        Some(cause) if cause.code != Code::Internal => cause.clone(),
        _ => SimError::new(Code::StartFailed),
    };
    match &ended.info.detail {
        Some(detail) => error.with_detail(detail.clone()),
        None => error,
    }
}

pub(super) fn frequency_in_range(frequency: f64) -> Result<(), SimError> {
    if frequency.is_finite() && frequency >= super::MIN_CLOCK_FREQUENCY {
        Ok(())
    } else {
        Err(Code::FrequencyRange.into())
    }
}

/// Component ids resolve from the requested root or, by default, the launch root.
fn view_line(
    run: &Run,
    root: Option<&str>,
    instance_path: &[String],
    view: View,
) -> Result<String, SimError> {
    if instance_path.len() > MAX_DEPTH {
        return Err(Code::PathTooDeep.into());
    }
    let circuits = run.circuits();
    let definition = |name: &str| circuits.iter().find(|circuit| circuit.name == name);
    let info = run.info();
    let alternate = root.filter(|&name| name != info.root_circuit);
    let root = alternate.unwrap_or(&info.root_circuit);
    let mut circuit = definition(root).ok_or(Code::UnknownCircuit)?;
    // A wired child always refers to real instance state. An alternate root
    // must not bypass parent-driven inputs, even with an ambiguous path.
    if alternate.is_some() {
        let definitions: BTreeMap<_, _> = circuits.iter().map(|c| (c.name.as_str(), c)).collect();
        let mut pending = vec![info.root_circuit.as_str()];
        let mut seen = std::collections::BTreeSet::new();
        while let Some(name) = pending.pop() {
            if name == root {
                return Err(SimError::new(Code::NotSubcircuit)
                    .with_message("请通过实际的子电路实例查看这张图。"));
            }
            if seen.insert(name)
                && let Some(parent) = definitions.get(name)
            {
                pending.extend(
                    parent
                        .components
                        .iter()
                        .filter(|part| part.library.is_none())
                        .map(|part| part.name.as_str()),
                );
            }
        }
    }
    let mut instances = Vec::with_capacity(instance_path.len());
    for id in instance_path {
        let instance = circuit
            .components
            .iter()
            .find(|component| component.id == *id)
            .ok_or_else(|| {
                SimError::new(Code::ComponentMissing).with_message("找不到子电路实例")
            })?;
        circuit = definition(&instance.name)
            .filter(|_| instance.library.is_none())
            .ok_or(Code::NotSubcircuit)?;
        instances.push(instance);
    }
    protocol::view_line(
        alternate,
        &circuit.name,
        &instances,
        &circuit.components,
        view,
    )
}

/// Owns the run. Clones share it.
#[derive(Clone)]
pub struct SimulationRegistry(Arc<Shared>, Choice);
#[derive(Clone)]
enum Choice {
    Default,
    Compatibility,
    Auto(Arc<tokio::sync::Mutex<Native>>),
}

/// A storage-free run may move once to an ordinary session, keeping the same
/// command queue and immutable revision. No relative dependencies are
/// eligible. Recheck the loaded runtime before restoring the root pins.
pub(super) struct Resume {
    registry: Weak<Shared>,
    pub(super) revision: Revision,
    pub(super) bank: Option<String>,
    pub(super) runtime: Option<PathBuf>,
}

impl Resume {
    pub async fn open(
        &self,
        inputs: &Inputs,
        run: &Run,
        command_waiting: bool,
    ) -> Result<Io, SimError> {
        let registry = SimulationRegistry(
            self.registry.upgrade().ok_or(Code::SessionEnded)?,
            Choice::Default,
        );
        let runtime = self.runtime.as_ref().ok_or(Code::RuntimeUnavailable)?;
        let bytes = tokio::fs::read(runtime)
            .await
            .map_err(|_| Code::RuntimeUnavailable)?;
        if digest(&bytes) != inputs.digest {
            return Err(Code::RuntimeUnavailable.into());
        }
        let root_name = run.info().root_circuit;
        let root = run
            .circuits()
            .iter()
            .find(|c| c.name == root_name)
            .ok_or(Code::UnknownCircuit)?;
        let view = (!inputs.path.is_empty())
            .then(|| view_line(run, None, &inputs.path, View::Navigate))
            .transpose()?;
        let mirror = inputs
            .mirror
            .as_deref()
            .map(|path| view_line(run, None, path, View::Mirror))
            .transpose()?;
        let init = protocol::init_document(
            self.revision.name(),
            &directory(&self.revision),
            &root.name,
            inputs.clock.frequency,
            run.circuits(),
            &self.revision.libraries(),
            Some(protocol::Restore {
                automatic: true,
                pins: &inputs.pins(),
                independent: &[],
                view: view.as_deref(),
                mirror: mirror.as_deref(),
                trace: inputs.resume_trace.then(|| run.waveform()).as_ref(),
                trace_view: inputs
                    .hidden_trace_path()
                    .map(|path| view_line(run, None, path, View::Trace))
                    .transpose()?
                    .as_deref(),
                ticks: inputs.clock.ticks,
                clock: inputs.clock.running.then_some(if command_waiting {
                    protocol::ResumeClock::BeforeCommand
                } else {
                    protocol::ResumeClock::Playing
                }),
            }),
        )?;
        registry
            .spawn(runtime, &init, self.revision.bytes(), None)
            .await
    }
}

impl SimulationRegistry {
    pub fn new(launcher: Launcher) -> Self {
        Self::with(launcher, Spawner::Java, Deadlines::default(), None)
    }

    /// Validate the opening instance again before announcing a first
    /// frame. No workspace lock is held during runtime startup.
    pub fn for_workspace(
        launcher: Launcher,
        workspace: Arc<tokio::sync::Mutex<Workspace>>,
    ) -> Self {
        Self::with(
            launcher,
            Spawner::Java,
            Deadlines::default(),
            Some(workspace),
        )
    }

    /// Select automatic input propagation for this start only. The
    /// underlying registry, identity checks and event stream stay shared.
    pub fn automatic(&self, native: Arc<tokio::sync::Mutex<Native>>) -> Self {
        Self(self.0.clone(), Choice::Auto(native))
    }

    /// An explicit request for the original engine must never substitute Rust.
    pub fn compatibility(&self) -> Self {
        Self(self.0.clone(), Choice::Compatibility)
    }

    /// An optional hint from the simulation menu. Do not wait for an
    /// editor operation, start, or refresh. Neither the document nor its
    /// dependencies go to a process until a real start takes it.
    pub fn prepare_start(&self, id: &str, revision: &str, circuit: &str, active: bool) {
        if !active {
            self.0.lock().preparing.take_if(|p| {
                p.menu
                    .as_ref()
                    .is_some_and(|m| m.document == id && m.revision == revision)
            });
            return;
        }
        let (Some(workspace), Ok(_start)) = (&self.0.workspace, self.0.starts.try_lock()) else {
            return;
        };
        let Ok(guard) = workspace.try_lock() else {
            return;
        };
        let Ok(doc) = guard.get(id) else { return };
        if doc.revision() != revision || !matches!(self.0.spawner, Spawner::Java) {
            return;
        }
        {
            let current = self.0.lock();
            if current.run.is_some() || current.preparing.as_ref().is_some_and(|p| !p.finished()) {
                return;
            }
        }
        if matches!(self.1, Choice::Auto(_))
            && !Inputs::anticipate_fallback(doc, circuit, self.0.launcher.facts().prefer_builtin())
        {
            return;
        }
        let snapshot = doc.snapshot();
        let launcher = &self.0.launcher;
        let Ok((_, kind)) = launcher
            .facts()
            .runtime_for_version(snapshot.source_version().as_deref())
        else {
            return;
        };
        if let Some(mut process) = Preparing::begin(launcher.clone(), kind) {
            process.menu = Some(startup::Menu::new(doc));
            self.0.lock().preparing = Some(process);
        }
    }

    fn with(
        launcher: Launcher,
        spawner: Spawner,
        deadlines: Deadlines,
        workspace: Option<Arc<tokio::sync::Mutex<Workspace>>>,
    ) -> Self {
        Self(
            Arc::new(Shared {
                launcher,
                workspace,
                reconciling: tokio::sync::Mutex::new(()),
                spawner,
                deadlines,
                starts: tokio::sync::Mutex::new(()),
                checks: tokio::sync::Mutex::new(None),
                current: Mutex::new(Current::default()),
                events: broadcast::channel(BACKLOG).0,
            }),
            Choice::Default,
        )
    }

    /// The run, unless it ended.
    async fn source_guard(
        &self,
        revision: &Revision,
        path: &Option<PathBuf>,
    ) -> Result<Option<tokio::sync::MutexGuard<'_, Workspace>>, SimError> {
        let Some(workspace) = &self.0.workspace else {
            return Ok(None);
        };
        let guard = workspace.lock().await;
        let matches = guard
            .get(revision.document())
            .is_ok_and(|doc| &doc.path == path && revision.is_current(doc));
        if !matches {
            return Err(SimError::new(Code::SessionEnded)
                .with_message("启动仿真时文件已改变，请在当前电路重新启动。"));
        }
        Ok(Some(guard))
    }

    fn current(&self) -> Option<Arc<Run>> {
        let current = self.0.lock().run.clone();
        current.filter(|run| run.ended().is_none())
    }

    // Pick the handle and check its identity together. A concurrent
    // restart can end a command, but must never redirect it to a new run.
    fn target(&self, id: Option<&str>) -> Option<Arc<Run>> {
        self.current()
            .filter(|run| id.is_none_or(|id| run.info().run_id == id))
    }

    /// Availability concerns the file's own version, not the last worker.
    pub fn compatibility_available(&self, revision: &Revision) -> bool {
        self.0
            .launcher
            .facts()
            .runtime_for_version(revision.source_version().as_deref())
            .is_ok()
    }

    pub fn run(&self) -> Option<RunInfo> {
        self.current().map(|run| run.info())
    }

    /// Starts a run of `circuit` of the document, its clock at `frequency`
    /// (2 Hz otherwise), and ends the current run first. Returns once the run
    /// showed its first frame; subscribers have its whole state by then.
    pub async fn start(
        &self,
        document: RunDocument,
        circuit: &str,
        frequency: Option<f64>,
    ) -> Result<RunInfo, SimError> {
        self.start_replacing(document, circuit, frequency, None)
            .await
    }

    /// An optional expected run binds a confirmed restart to this opening
    /// and revision. Keep that run until its replacement has a first frame.
    pub async fn start_replacing(
        &self,
        document: RunDocument,
        circuit: &str,
        frequency: Option<f64>,
        previous: Option<&str>,
    ) -> Result<RunInfo, SimError> {
        Ok(self
            .start_run(document, circuit, frequency, Start::Replace(previous))
            .await?
            .info())
    }

    /// Resume interactive editing, never replacing a run started in the meantime.
    pub async fn refresh<'a>(
        &self,
        document: RunDocument,
        circuit: &str,
        previous: &str,
        frequency: f64,
        automatic: bool,
        inputs: impl Into<RefreshInputs<'a>>,
    ) -> Result<RunInfo, SimError> {
        let inputs = inputs.into();
        let mode = Start::Refresh {
            previous,
            automatic,
            pins: inputs.primary,
            independent: inputs.independent,
        };
        Ok(self
            .start_run(document, circuit, Some(frequency), mode)
            .await?
            .info())
    }

    /// Apply an entire binary assignment to the root of this revision.
    /// Reuse the matching run, or start when idle. Never replace another run.
    pub async fn set_inputs(
        &self,
        document: RunDocument,
        circuit: &str,
        pins: &std::collections::BTreeMap<String, bool>,
        frequency: Option<f64>,
    ) -> Result<(u64, u64), SimError> {
        let (run, sequence) = self
            .set_inputs_with_run(document, circuit, pins, frequency)
            .await?;
        Ok((run.started_at, sequence))
    }

    /// Return the exact run that accepted the assignment so the caller
    /// can correlate it with asynchronous frames, even across a restart.
    pub async fn set_inputs_with_run(
        &self,
        document: RunDocument,
        circuit: &str,
        pins: &std::collections::BTreeMap<String, bool>,
        frequency: Option<f64>,
    ) -> Result<(RunInfo, u64), SimError> {
        let line = protocol::input_vector(circuit, pins)?;
        let definition = document
            .view
            .circuits
            .iter()
            .find(|c| c.name == circuit)
            .ok_or(Code::UnknownCircuit)?;
        let mut count = 0;
        for part in &definition.components {
            if part.name == "Pin"
                && !part.attributes.get("output").is_some_and(|v| v == "true")
                && document
                    .view
                    .libraries
                    .iter()
                    .any(|l| Some(&l.id) == part.library.as_ref() && l.descriptor == "#Wiring")
            {
                if !pins.contains_key(&part.id)
                    || part.attributes.get("width").is_some_and(|w| w != "1")
                {
                    return Err(Code::InputFormat.into());
                }
                count += 1;
            }
        }
        if count != pins.len() {
            return Err(Code::InputNotOperable.into());
        }
        let run = self
            .start_run(document, circuit, frequency, Start::Reuse)
            .await?;
        // A concurrent replacement can end this handle but cannot redirect it.
        let sequence = run.send_action(line, Action::Vector(pins.clone())).await?;
        Ok((run.info(), sequence))
    }

    async fn start_run(
        &self,
        document: RunDocument,
        circuit: &str,
        frequency: Option<f64>,
        mode: Start<'_>,
    ) -> Result<Arc<Run>, SimError> {
        let frequency = frequency.unwrap_or(super::DEFAULT_CLOCK_FREQUENCY);
        frequency_in_range(frequency)?;
        let RunDocument { revision, mut view } = document;
        // Text is already painted by the editor from the current revision.
        // Don't let the engine's old picture cover a changed annotation.
        // Keep the complete original bytes when loading the circuit.
        if let Some(base) = revision.annotation_library() {
            for sheet in &mut view.circuits {
                sheet
                    .components
                    .retain(|part| part.library.as_ref() != Some(&base) || part.name != "Text");
            }
        }
        let definition = view
            .circuits
            .iter()
            .find(|candidate| candidate.name == circuit)
            .ok_or(Code::UnknownCircuit)?;
        let init = protocol::init_document(
            revision.name(),
            &directory(&revision),
            circuit,
            frequency,
            &view.circuits,
            &revision.libraries(),
            match mode {
                Start::Refresh {
                    automatic,
                    pins,
                    independent,
                    ..
                } => Some(protocol::Restore {
                    automatic,
                    pins,
                    independent,
                    ticks: 0,
                    clock: None,
                    view: None,
                    mirror: None,
                    trace: None,
                    trace_view: None,
                }),
                _ => None,
            },
        )?;
        let source = revision.source_version();
        let (runtime, kind) = match self
            .0
            .launcher
            .facts()
            .runtime_for_version(source.as_deref())
        {
            Ok((path, kind)) => (Some(path), kind),
            Err(message) if matches!(self.1, Choice::Compatibility) => {
                return Err(SimError::new(Code::RuntimeUnavailable).with_message(message));
            }
            Err(_) => {
                let kind = if source.is_some_and(|s| s.starts_with("2.15.")) {
                    crate::RuntimeKind::Legacy
                } else {
                    crate::RuntimeKind::Current
                };
                (None, kind)
            }
        };
        let _start = self.0.starts.lock().await;
        let (current, opening) = {
            let active = self.0.lock();
            if let Start::Replace(Some(previous)) = mode
                && !(active.run.as_ref().is_some_and(|run| {
                    let info = run.info();
                    info.run_id == previous
                        && info.document_id == view.id
                        && info.revision == view.revision
                        && info.document_path == view.path
                }) && active
                    .source
                    .as_ref()
                    .is_some_and(|(source, _)| revision.has_identity(&source.identity())))
            {
                return Err(SimError::new(Code::SessionEnded)
                    .with_message("当前电路或运行已变化，请重新确认。"));
            }
            if let Start::Refresh { previous, .. } = mode
                && (active.run.is_some()
                    || active
                        .refreshable
                        .as_ref()
                        .map(|source| source.run_id.as_str())
                        != Some(previous)
                    || !active.last_ended.as_ref().is_some_and(|ended| {
                        ended.document_id == view.id && ended.root_circuit == circuit
                    }))
            {
                return Err(Code::SessionEnded.into());
            }
            (active.run.clone(), active.opening)
        };
        let guarded = matches!(mode, Start::Replace(Some(_)));
        if (guarded || matches!(mode, Start::Refresh { .. }))
            && let Some(opening) = opening
        {
            let source = self.source_guard(&revision, &view.path).await?;
            if !source.as_ref().is_some_and(|workspace| {
                workspace
                    .get(&view.id)
                    .is_ok_and(|doc| doc.instance() == opening)
            }) {
                return Err(SimError::new(Code::SessionEnded)
                    .with_message("文件已重新载入，请在当前电路重新启动仿真。"));
            }
        }
        let expected = current.as_ref().filter(|_| guarded).cloned();
        if let Some(current) = current {
            if matches!(mode, Start::Reuse) {
                let info = current.info();
                if info.document_id != view.id
                    || info.revision != view.revision
                    || info.document_path != view.path
                    || (info.root_circuit != circuit && !current.shows_standalone(circuit))
                {
                    return Err(SimError::new(Code::InputNotOperable)
                        .with_message("另一电路正在仿真。请先停止它，再重现这组输入。"));
                }
                // Do not send a replay to a stale JVM, or stop the
                // simulation the user may still want to inspect.
                let dependencies = fingerprint(&revision).await;
                let _source = self.source_guard(&revision, &view.path).await?;
                let active = self.0.lock();
                if !active
                    .run
                    .as_ref()
                    .is_some_and(|run| Arc::ptr_eq(run, &current))
                    || !active.source.as_ref().is_some_and(|(source, loaded)| {
                        revision.has_identity(&source.identity())
                            && loaded.as_ref().is_some_and(|deps| deps.complete())
                            && loaded == &dependencies
                    })
                {
                    return Err(SimError::new(Code::InputNotOperable).with_message(
                        "电路或组件库与运行中的仿真不一致。请先检查当前现场，再重新启动仿真。",
                    ));
                }
                return Ok(current);
            }
            let _source = self.source_guard(&revision, &view.path).await?;
            if !guarded {
                current.end(EndReason::Replaced, None, None);
            }
        }
        let before = fingerprint(&revision).await;
        // The edit may have stopped the old run before its dependency
        // watcher noticed a replacement. Check again before sending inputs.
        let play = if let Start::Refresh { automatic, .. } = mode {
            let mut active = self.0.lock();
            let Some(source) = active.refreshable.as_ref().filter(|source| {
                before
                    .as_ref()
                    .is_some_and(|new| source.dependencies.same_targets(new))
            }) else {
                active.refreshable = None;
                active.preparing = None;
                return Err(
                    SimError::new(Code::SessionEnded).with_message("元件库已变化，未恢复旧输入。")
                );
            };
            automatic && source.playing
        } else {
            false
        };
        let preparing = self
            .0
            .lock()
            .preparing
            .take()
            .filter(|p| match (&p.menu, &mode) {
                (Some(menu), Start::Replace(_)) => {
                    menu.document == revision.document() && revision.has_identity(&menu.source)
                }
                (None, Start::Refresh { .. }) => true,
                _ => false,
            });
        let manual = matches!(
            mode,
            Start::Refresh {
                automatic: false,
                ..
            }
        );
        let inputs_to_restore = match mode {
            Start::Refresh {
                pins, independent, ..
            } => Some(RefreshInputs {
                primary: pins,
                independent,
            }),
            _ => None,
        };
        let restore = inputs_to_restore.map(|i| i.primary);
        let independent = inputs_to_restore.map_or(&[][..], |i| i.independent);
        // Retain the lightweight input path (including its original-engine
        // handover) for storage-free circuits. A miss there is not a reason
        // to exclude counters, memories, peripherals or multi-bit inputs.
        let mut inputs = None;
        let mut clocked = None;
        let mut fallback_reason = None;
        let mut fallback_target = None;
        if runtime.is_none() && matches!(self.1, Choice::Default) {
            if !independent.is_empty() {
                return Err(Code::RuntimeUnavailable.into());
            }
            if manual {
                return Err(SimError::new(Code::RuntimeUnavailable)
                    .with_message("手动传播需要 Logisim 兼容运行时。"));
            }
            inputs = Some(
                Inputs::builtin(&revision, circuit, frequency, restore)
                    .await
                    .map_err(|error| {
                        let message = if kind == crate::RuntimeKind::Legacy {
                            crate::runtime::LEGACY_HELP.to_string()
                        } else {
                            error
                        };
                        SimError::new(Code::RuntimeUnavailable).with_message(message)
                    })?,
            );
        } else if let Choice::Auto(native) = &self.1 {
            if manual {
                fallback_reason =
                    Some("手动逐步传播需要原版。可在「仿真」菜单重新开启自动传播。".into());
            } else {
                let digest = if runtime.is_some() {
                    native.lock().await.evaluation_runtime(&revision).ok()
                } else {
                    None
                };
                if independent.is_empty()
                    && (digest.is_some() || runtime.is_none())
                    && let Ok((mut session, first)) =
                        Inputs::builtin(&revision, circuit, frequency, restore).await
                {
                    if let Some(digest) = digest {
                        session.digest = digest;
                    }
                    inputs = Some((session, first));
                }
                // A verified input picture can hand off at the exact gate
                // propagation step. Keep it for eligible shared buses before
                // choosing a stateful machine without that capability.
                if inputs.is_none()
                    && independent.is_empty()
                    && let Some(path) = &runtime
                {
                    inputs =
                        Inputs::prepare(native, &revision, path, definition, &view.circuits, &init)
                            .await;
                }
                if inputs.is_none() {
                    let result =
                        match &before {
                            Some(deps) => {
                                super::clocked::Session::prepare(
                                    native,
                                    &revision,
                                    deps,
                                    circuit,
                                    frequency,
                                    inputs_to_restore,
                                )
                                .await
                            }
                            None => Err(SimError::new(Code::InputNotOperable)
                                .with_message("无法核对元件库")),
                        };
                    match result {
                        Ok(session) => clocked = Some(session),
                        Err(error) => {
                            fallback_reason =
                                Some(super::clocked::explain(circuit, &error.message));
                            fallback_target = error.fallback_target;
                        }
                    }
                }
            }
        }
        let stateful = clocked.is_some();
        let (backend, engine) = if let Some(mut session) = clocked {
            let first = session.frame(&view.circuits);
            (
                Backend::Clocked(Box::new((session, first))),
                Some(LiveEngine::Rust),
            )
        } else if let Some((session, first)) = inputs {
            let resume = Resume {
                bank: before
                    .as_ref()
                    .and_then(|deps| super::clocked::bank(&revision, deps)),
                registry: Arc::downgrade(&self.0),
                revision: revision.clone(),
                runtime,
            };
            (
                Backend::Inputs(Box::new((session, first, resume))),
                Some(LiveEngine::Rust),
            )
        } else {
            let io = self
                .spawn(
                    runtime.as_deref().ok_or_else(|| {
                        if kind == crate::RuntimeKind::Legacy {
                            return SimError::new(Code::RuntimeUnavailable)
                                .with_message(crate::runtime::LEGACY_HELP);
                        }
                        SimError::new(Code::RuntimeUnavailable).with_message(format!(
                            "{}。请用包含原版 Logisim 的完整版打开。",
                            fallback_reason.as_deref().unwrap_or("当前仿真")
                        ))
                    })?,
                    &init,
                    revision.bytes(),
                    preparing,
                )
                .await?;
            (
                Backend::Java(Box::new(io)),
                (!matches!(self.1, Choice::Default)).then_some(LiveEngine::Compatibility),
            )
        };
        let info = RunInfo {
            run_id: uuid::Uuid::new_v4().to_string(),
            document_id: view.id,
            document_name: view.name,
            document_path: view.path.clone(),
            revision: view.revision,
            root_circuit: circuit.into(),
            runtime: kind,
            engine,
            fallback_reason,
            fallback_target,
            started_at: now_ms(),
        };
        let registry = Arc::downgrade(&self.0);
        let on_end: OnEnd = Box::new(move |run| {
            if let Some(registry) = registry.upgrade() {
                registry.ended(run);
            }
        });
        let run = Run::spawn(
            info,
            view.circuits,
            backend,
            self.0.deadlines,
            self.0.events.clone(),
            on_end,
        );
        let ready = run.first_frame().await;
        if !ready && run.ended().is_none() {
            let detail = "no frame before the start deadline".to_owned();
            run.end(EndReason::Failed, None, Some(detail));
            return Err(Code::StartTimeout.into());
        }
        let after = fingerprint(&revision).await;
        let loaded = before.filter(|deps| Some(deps) == after.as_ref());
        if loaded.is_none() && (guarded || stateful || matches!(mode, Start::Refresh { .. })) {
            self.0.lock().refreshable = None;
            run.end(EndReason::DependenciesChanged, None, None);
            return Err(Code::SessionEnded.into());
        }
        // Start the clock before publishing the replacement. The first
        // visible frame has the intended state, and no delayed toggle can
        // override a later pause or target another run.
        if play && run.can_play() {
            run.send_action(
                protocol::command_line(&Command::Play)?,
                Action::Command(Command::Play),
            )
            .await?;
        }
        {
            let source = self.source_guard(&revision, &view.path).await?;
            // Starts are serialized, but a stop or edit can still win while
            // the replacement boots. Never revive it after an explicit stop.
            if let Some(old) = expected
                && run.ended().is_none()
                && !old.end(EndReason::Replaced, None, None)
            {
                run.end(EndReason::Replaced, None, None);
                return Err(Code::SessionEnded.into());
            }
            let mut current = self.0.lock();
            if run.announce() {
                current.opening = source.as_ref().and_then(|workspace| {
                    workspace
                        .get(revision.document())
                        .ok()
                        .map(Document::instance)
                });
                current.roots = roots::Roots::launch(&revision, circuit);
                for pane in independent {
                    current.roots.claim_running(&pane.circuit);
                }
                current.source = Some((revision, loaded));
                current.refreshable = None;
                current.run = Some(run.clone());
                return Ok(run);
            }
        }
        Err(run
            .ended()
            .map_or_else(|| Code::StartFailed.into(), start_error))
    }

    /// Starts the run's process; its first line is the start element and the
    /// document's bytes.
    async fn spawn(
        &self,
        runtime: &Path,
        init: &str,
        text: &[u8],
        preparing: Option<Preparing>,
    ) -> Result<Io, SimError> {
        match &self.0.spawner {
            Spawner::Java => {
                let launcher = &self.0.launcher;
                let classes = launcher.classes(runtime).await.map_err(failed)?;
                let prepared = match preparing {
                    Some(start) => start.claim(runtime, &classes).await,
                    None => None,
                };
                let mut io = match prepared {
                    Some(io) => io,
                    None => startup::launch(
                        launcher
                            .command_with_classes("CircuitSession", runtime, &classes)
                            .map_err(failed)?,
                    )
                    .map_err(failed)?,
                };
                let mut line = B64.encode(init);
                line.push('\t');
                B64.encode_string(text, &mut line);
                line.push('\n');
                // The first-frame watchdog only starts after this write.
                // Bound a child that stops reading, including a prepared one.
                tokio::time::timeout(self.0.deadlines.first_frame, async {
                    io.input.write_all(line.as_bytes()).await?;
                    io.input.flush().await
                })
                .await
                .map_err(|_| SimError::new(Code::StartTimeout))?
                .map_err(|error| failed(error.to_string()))?;
                Ok(io)
            }
            #[cfg(test)]
            Spawner::Fake(spawn) => Ok(spawn(init)),
        }
    }

    /// Sends a command to the run; returns the run's command sequence after
    /// it. A frame with at least that sequence shows its effect.
    pub async fn command(&self, command: Command) -> Result<u64, SimError> {
        self.command_for(None, command).await
    }

    /// When supplied, only the identified run may receive the command.
    pub async fn command_for(&self, id: Option<&str>, command: Command) -> Result<u64, SimError> {
        if let Command::Configure {
            frequency: Some(frequency),
            ..
        } = command
        {
            frequency_in_range(frequency)?;
        }
        let line = protocol::command_line(&command)?;
        let run = self.target(id).ok_or(Code::SessionEnded)?;
        if matches!(
            command,
            Command::Peripheral { .. }
                | Command::Drive { .. }
                | Command::Mouse { .. }
                | Command::PinPulse { .. }
                | Command::NextFrame { .. }
        ) {
            if id.is_none() {
                return Err(Code::SessionEnded.into());
            }
            self.check_peripheral(&run).await?;
        }
        run.send_action(line, Action::Command(command)).await
    }

    // An unchanged document may reference a replaced or removed library.
    async fn check_peripheral(&self, run: &Arc<Run>) -> Result<(), SimError> {
        let Some(workspace) = &self.0.workspace else {
            return Ok(());
        };
        let info = run.info();
        let revision = workspace
            .lock()
            .await
            .get(&info.document_id)
            .map_err(|_| SimError::from(Code::SessionEnded))?
            .snapshot();
        // Pointer events can arrive between a drawing commit and the
        // editor request's reconciliation. Check that edit under the same
        // rules before treating a changed identity as a different machine.
        let changed = self
            .0
            .lock()
            .source
            .as_ref()
            .is_some_and(|(source, _)| !revision.has_identity(&source.identity()));
        if changed {
            self.reconcile_workspace().await;
        }
        let checked = fingerprint(&revision).await;
        let _guard = self.source_guard(&revision, &info.document_path).await?;
        let invalid = {
            let current = self.0.lock();
            if !current
                .run
                .as_ref()
                .is_some_and(|active| Arc::ptr_eq(active, run))
            {
                return Err(Code::SessionEnded.into());
            }
            // Only an edit may arm a refresh. A replaced library must
            // never receive the old run's stimuli via an automatic restart.
            match &current.source {
                Some((source, _)) if !revision.has_identity(&source.identity()) => {
                    Some(EndReason::RevisionChanged)
                }
                Some((_, loaded))
                    if checked.as_ref().is_some_and(Dependencies::complete)
                        && *loaded == checked =>
                {
                    None
                }
                _ => Some(EndReason::DependenciesChanged),
            }
        };
        if let Some(reason) = invalid {
            run.end(reason, None, None);
            return Err(Code::PeripheralChanged.into());
        }
        Ok(())
    }

    async fn view_request(
        &self,
        run: &Arc<Run>,
        root: Option<&str>,
        path: &[String],
        view: View,
    ) -> Result<String, SimError> {
        let line = view_line(run, root, path, view);
        let Some(root) = root else { return line };
        let rust = run.info().engine == Some(LiveEngine::Rust);
        let mut checked = None;
        loop {
            let (revision, bank) = {
                let mut current = self.0.lock();
                if !current.run.as_ref().is_some_and(|r| Arc::ptr_eq(r, run)) {
                    return Err(Code::SessionEnded.into());
                }
                if !current.roots.stale(root) {
                    if line.is_ok() {
                        current.roots.reserve(root);
                    }
                    return line;
                }
                let Some((source, libraries)) = current.source.as_ref() else {
                    break;
                };
                if matches!(source.circuit(root), Ok(None)) {
                    return Err(Code::UnknownCircuit.into());
                }
                if !rust {
                    break;
                }
                if let Some((identity, result)) = checked.take()
                    && source.has_identity(&identity)
                {
                    result?;
                    break;
                }
                (
                    source.clone(),
                    libraries
                        .as_ref()
                        .and_then(|s| super::clocked::bank(source, s)),
                )
            };
            // Editing a refused sheet does not give it state. If it still
            // cannot join, keep the running machine and its entire history.
            // Recheck both the session and revision after the worker returns.
            let identity = revision.identity();
            let result = super::clocked::Session::compile_root(revision, root, bank)
                .await
                .map(drop);
            checked = Some((identity, result));
        }
        // A disconnected sheet changed while it had no state. Loading it
        // now requires a fresh session. Never bind a new id to the old VM.
        run.end(EndReason::RevisionChanged, None, None);
        Err(Code::SessionEnded.into())
    }

    async fn send_view(
        &self,
        run: &Arc<Run>,
        line: String,
        action: Action,
    ) -> Result<u64, SimError> {
        let Action::Independent { root, .. } = &action else {
            return run.send_action(line, action).await;
        };
        let name = root.clone();
        let result = run.send_action(line, action).await;
        let mut current = self.0.lock();
        if current.run.as_ref().is_some_and(|r| Arc::ptr_eq(r, run)) {
            // Only a definite refusal before joining is safe to release.
            let refused = matches!(&result, Err(e) if e.code == Code::InputNotOperable);
            current.roots.finish(&name, !refused);
        }
        result
    }

    /// Shows a subcircuit instance of the run: `instance_path` holds component
    /// ids from the root circuit; an empty path returns to the root. The
    /// runtime releases held buttons, clears the waveform and the shown memory
    /// page, and its next frame is full. Returns the command sequence after it.
    pub async fn navigate(&self, instance_path: Vec<String>) -> Result<u64, SimError> {
        self.navigate_for(None, None, instance_path).await
    }

    /// Do not navigate a replacement using a path from the previous run.
    pub async fn navigate_for(
        &self,
        id: Option<&str>,
        root: Option<&str>,
        instance_path: Vec<String>,
    ) -> Result<u64, SimError> {
        self.navigate_pane_for(id, root, instance_path, false).await
    }

    /// A pane focus change keeps the recording bound to the original instance.
    pub async fn navigate_pane_for(
        &self,
        id: Option<&str>,
        root: Option<&str>,
        instance_path: Vec<String>,
        keep_trace: bool,
    ) -> Result<u64, SimError> {
        let run = self.target(id).ok_or(Code::SessionEnded)?;
        let view = if keep_trace {
            View::Focus
        } else {
            View::Navigate
        };
        let line = self.view_request(&run, root, &instance_path, view).await?;
        let action = if let Some(name) = root.filter(|n| *n != run.info().root_circuit) {
            Action::Independent {
                root: name.into(),
                path: instance_path,
                view: if keep_trace {
                    View::Focus
                } else {
                    View::Navigate
                },
            }
        } else {
            Action::Navigate {
                path: instance_path,
                keep_trace,
            }
        };
        self.send_view(&run, line, action).await
    }

    /// A second view reads the existing instance without moving the interactive
    /// one. Only the run that owns the requested path may answer.
    pub async fn mirror_for(
        &self,
        id: &str,
        root: Option<&str>,
        instance_path: Option<Vec<String>>,
    ) -> Result<u64, SimError> {
        let run = self.target(Some(id)).ok_or(Code::SessionEnded)?;
        let line = match &instance_path {
            Some(path) => self.view_request(&run, root, path, View::Mirror).await?,
            None => "<mirror-stop/>\n".to_owned(),
        };
        let action = match (instance_path, root) {
            (Some(path), Some(name)) if name != run.info().root_circuit => Action::Independent {
                root: name.into(),
                path,
                view: View::Mirror,
            },
            (path, _) => Action::Mirror(path),
        };
        self.send_view(&run, line, action).await
    }

    /// Ends the run because the user stopped it. False when there is none.
    pub fn stop(&self) -> bool {
        self.stop_for(None)
    }

    /// A late stop for a previous run leaves its replacement running.
    pub fn stop_for(&self, id: Option<&str>) -> bool {
        {
            let mut current = self.0.lock();
            if id.is_none()
                || current
                    .refreshable
                    .as_ref()
                    .map(|source| source.run_id.as_str())
                    == id
            {
                current.preparing = None;
            }
        }
        self.target(id)
            .is_some_and(|run| run.end(EndReason::Stopped, None, None))
    }

    pub fn end(&self, reason: EndReason) -> bool {
        self.current()
            .is_some_and(|run| run.end(reason, None, None))
    }

    /// For detached documents with revision-only tracking. A desktop
    /// workspace uses `reconcile_workspace` to also follow file identity.
    pub fn reconcile(&self, revision_of: impl FnOnce(&str) -> Option<String>) -> bool {
        let Some(run) = self.current() else {
            return false;
        };
        let info = run.info();
        let reason = match revision_of(&info.document_id) {
            None => EndReason::DocumentClosed,
            Some(revision) if revision != info.revision => EndReason::RevisionChanged,
            Some(_) => return false,
        };
        run.end(reason, None, None)
    }

    /// Follow the same running source across a save or move. A relative
    /// path rewrite also needs proof that every library still resolves
    /// to the loaded file. No workspace lock spans that disk check.
    pub async fn reconcile_workspace(&self) -> bool {
        let Some(workspace) = &self.0.workspace else {
            return false;
        };
        {
            let mut current = self.0.lock();
            // A menu or edit may have left a blank JVM but no active run.
            // Avoid taking the workspace lock at all in the idle case.
            if current.run.is_none() && current.preparing.as_ref().is_none_or(Preparing::finished) {
                current.preparing = None;
                return false;
            }
        }
        let _serial = self.0.reconciling.lock().await;
        let guard = workspace.lock().await;
        let (run, source) = {
            let mut current = self.0.lock();
            let (Some(run), Some((source, _))) = (&current.run, &current.source) else {
                let valid = match current.preparing.as_ref().and_then(|p| p.menu.as_ref()) {
                    Some(menu) => guard.get(&menu.document).is_ok_and(|doc| {
                        doc.instance() == menu.opening && menu.source.matches(doc)
                    }),
                    None => current.last_ended.as_ref().is_some_and(|ended| {
                        guard
                            .get(&ended.document_id)
                            .is_ok_and(|doc| Some(doc.instance()) == current.opening)
                    }),
                };
                if !valid {
                    current.preparing = None;
                }
                return false;
            };
            (run.clone(), source.clone())
        };
        let info = run.info();
        let Ok(doc) = guard.get(&info.document_id) else {
            return run.end(EndReason::DocumentClosed, None, None);
        };
        let identity = source.identity();
        let same_source = identity.matches(doc);
        if same_source && info.document_path == doc.path {
            run.relocate(doc);
            return false;
        }
        let revision = doc.snapshot();
        // Even unchanged descriptors may resolve differently after a move.
        let affected = if same_source || identity.rebased_to(doc) {
            Some(BTreeSet::new())
        } else {
            source.affected_roots(&revision)
        };
        // Only consult a wire edit's provenance when a live root is
        // affected. A skipped revision cannot provide a direct link.
        let unaffected = affected
            .as_ref()
            .is_some_and(|a| self.0.lock().roots.allows(a));
        let route = if unaffected {
            None
        } else {
            source.rewired_sheet(&revision).and_then(|name| {
                let current = self.0.lock();
                let origin = current.roots.original(&name)?.clone();
                let dependencies = current.source.as_ref()?.1.clone()?;
                Some((name, origin, dependencies))
            })
        };
        let attributes =
            !unaffected && run.clocked().is_some() && source.attribute_sheet(&revision).is_some();
        let Some(affected) = affected.filter(|_| unaffected || route.is_some() || attributes)
        else {
            // Most edits to a Rust run will stay in Rust. Only reserve a
            // blank process when the next circuit looks likely to need it.
            if info.engine == Some(LiveEngine::Rust)
                && matches!(self.0.spawner, Spawner::Java)
                && Inputs::anticipate_fallback(
                    doc,
                    &info.root_circuit,
                    self.0.launcher.facts().prefer_builtin(),
                )
            {
                let mut current = self.0.lock();
                if current.opening == Some(doc.instance())
                    && current.run.as_ref().is_some_and(|r| Arc::ptr_eq(r, &run))
                {
                    current.preparing = Preparing::begin(self.0.launcher.clone(), info.runtime);
                }
            }
            return run.end(EndReason::RevisionChanged, None, None);
        };
        // Even changes outside this machine need the original dependencies.
        drop(guard);
        let wiring = if let Some((name, origin, deps)) = route {
            let next = revision.clone();
            tokio::task::spawn_blocking(move || {
                Routes::between(&origin, &next, &name, &deps).map(|routes| (name, routes))
            })
            .await
            .ok()
            .flatten()
        } else {
            None
        };
        let outputs = if attributes {
            let next = revision.clone();
            let root = info.root_circuit.clone();
            let desc = self
                .0
                .lock()
                .source
                .as_ref()
                .and_then(|(_, deps)| super::clocked::bank(&next, deps.as_ref()?));
            tokio::task::spawn_blocking(move || {
                crate::evaluation::clocked::OutputChange::prepare(
                    &source,
                    &next,
                    &root,
                    desc.as_deref(),
                )
            })
            .await
            .ok()
            .flatten()
        } else {
            None
        };
        let checked = tokio::time::timeout(Duration::from_secs(10), fingerprint(&revision))
            .await
            .ok()
            .flatten();
        let guard = workspace.lock().await;
        let Ok(doc) = guard.get(&info.document_id) else {
            return run.end(EndReason::DocumentClosed, None, None);
        };
        // A concurrent edit or close has its own reconciliation. Never
        // apply the old check to the new source or replace a newer run.
        if !revision.is_current(doc) {
            return false;
        }
        // If the session has to be discarded after synchronization, keep
        // exclusive ownership until run.end has made that decision final.
        let mut session = match (run.clocked(), outputs.as_ref()) {
            (Some(machine), Some(_)) => Some(machine.lock().await),
            _ => None,
        };
        {
            let mut current = self.0.lock();
            if !current
                .run
                .as_ref()
                .is_some_and(|active| Arc::ptr_eq(active, &run))
            {
                return false;
            }
            // A second root may have been requested during the disk check.
            let unchanged = current.roots.allows(&affected);
            if let Some((source, Some(loaded))) = &mut current.source
                && let Some(new) = checked
                && loaded.same_targets(&new)
                && (unchanged
                    || wiring.is_some_and(|(name, routes)| run.reroute(doc, name, routes))
                    || outputs
                        .zip(session.as_deref_mut())
                        .is_some_and(|(change, s)| run.revise_outputs(doc, s, change)))
            {
                *source = revision.clone();
                *loaded = new;
                if unchanged {
                    current.roots.advance(affected, &revision);
                    run.relocate(doc);
                }
                current.opening = Some(doc.instance());
                return false;
            }
        }
        run.end(EndReason::RevisionChanged, None, None)
    }

    /// The run's newest state in Logisim's long form, with its waveform.
    pub fn frame(&self) -> Option<(RunInfo, Frame, TraceDelta)> {
        self.current()?.record()
    }

    /// Read only a page of signals, never the waveform or memory. A run
    /// started with other library content cannot answer for this document.
    pub fn signal_page(
        &self,
        doc: &Document,
        dependencies: &Dependencies,
        ids: Option<&[String]>,
        offset: usize,
        limit: usize,
    ) -> Option<(RunInfo, Frame, usize)> {
        let (run, info) = {
            let current = self.0.lock();
            let (source, deps) = current.source.as_ref()?;
            let run = current.run.as_ref()?;
            let info = run.info();
            if !source.identity().matches(doc)
                || deps.as_ref() != Some(dependencies)
                || info.document_id != doc.id
                || info.document_path != doc.path
                || info.revision != doc.revision()
            {
                return None;
            }
            (run.clone(), info)
        };
        let (frame, total) = run.signal_page(ids, offset, limit)?;
        Some((info, frame, total))
    }

    /// Prepares one image of the expected instance. A token belongs to the
    /// run that created it. A different document, instance or run cannot
    /// complete this capture, even if it has the same tick and command count.
    pub fn prepare_picture(
        &self,
        expected: &RunInfo,
        root: &str,
        circuit: &str,
        path: &[String],
        token: String,
    ) -> Option<PaintEvent> {
        self.current()?
            .prepare_picture(expected, root, circuit, path, token)
    }

    pub fn take_picture(&self, token: &str) -> Option<(RunInfo, Frame, TraceDelta)> {
        self.current()?.take_picture(token)
    }

    /// The run's events: its whole state first, then every frame and its end.
    pub fn subscribe(&self) -> Subscription {
        self.0.subscribe()
    }

    /// Runs one bounded check on a revision and returns its result document.
    /// `operation` is a `simulate` or `trace` element exactly as the batch
    /// checker reads it.
    ///
    /// The check process is separate from the current run: the check cannot
    /// stall the run's clock or frames, and an interactive run is never
    /// replaced or interrupted. Every check loads the revision afresh inside
    /// that process, because trace program stimuli mutate ROM contents.
    pub async fn verify(
        &self,
        revision: &Revision,
        operation: Element,
    ) -> Result<Element, SimError> {
        let runtime = self
            .0
            .launcher
            .facts()
            .runtime_for_version(revision.source_version().as_deref())
            .map_err(|message| SimError::new(Code::RuntimeUnavailable).with_message(message))?
            .0;
        let runtime_hash = digest(&std::fs::read(&runtime).map_err(|error| {
            SimError::new(Code::RuntimeUnavailable).with_detail(error.to_string())
        })?);
        let request = xml(
            "request",
            &[
                ("name", revision.name().into()),
                ("directory", directory(revision)),
            ],
            vec![operation],
        );
        let mut bytes = Vec::new();
        request
            .write(&mut bytes)
            .map_err(|error| SimError::new(Code::Internal).with_detail(error.to_string()))?;
        let mut line = B64.encode(bytes);
        line.push('\t');
        B64.encode_string(revision.bytes(), &mut line);
        line.push('\n');

        let mut checks = self.0.checks.lock().await;
        let dependencies = fingerprint(revision).await;
        // Own the process until a whole reply has been consumed. Cancellation
        // while writing or reading drops it, so the next caller cannot
        // accidentally receive a result belonging to another document.
        // Logisim also caches external libraries across loads in one JVM.
        let reusable = checks.as_mut().is_some_and(|cached| {
            cached.runtime == runtime
                && cached.runtime_hash == runtime_hash
                && dependencies.is_some()
                && cached.dependencies == dependencies
                && matches!(cached.child.try_wait(), Ok(None))
        });
        let mut check = if reusable {
            checks.take().unwrap()
        } else {
            *checks = None;
            self.start_check(&runtime, &runtime_hash).await?
        };
        let reply = async {
            check
                .input
                .write_all(line.as_bytes())
                .await
                .map_err(|error| failed(error.to_string()))?;
            check
                .input
                .flush()
                .await
                .map_err(|error| failed(error.to_string()))?;
            let line = tokio::time::timeout(Duration::from_secs(120), check.lines.next_line())
                .await
                .map_err(|_| SimError::new(Code::Unresponsive))?
                .map_err(|error| failed(error.to_string()))?
                .ok_or_else(|| failed("校验进程在处理请求时退出"))?;
            let (status, payload) = line
                .split_once('\t')
                .ok_or_else(|| failed("无效的校验响应"))?;
            let payload = B64
                .decode(payload)
                .map_err(|error| failed(error.to_string()))?;
            if status != "ok" {
                return Err(SimError::new(Code::Internal)
                    .with_detail(String::from_utf8_lossy(&payload).into_owned()));
            }
            Element::parse(payload.as_slice()).map_err(|error| failed(error.to_string()))
        }
        .await;
        if reply.is_ok() {
            if fingerprint(revision).await != dependencies {
                return Err(SimError::new(Code::TraceChanged)
                    .with_message("校验期间组件库已改变，请重新核对。"));
            }
            if dependencies.is_some() {
                check.dependencies = dependencies;
                *checks = Some(check);
            }
        }
        reply
    }

    async fn start_check(&self, runtime: &Path, runtime_hash: &str) -> Result<Check, SimError> {
        let mut command = self
            .0
            .launcher
            .command("CircuitSession", runtime)
            .await
            .map_err(failed)?;
        let mut child = command
            .arg("--verify")
            .arg(java_path(runtime))
            .arg(runtime_hash)
            .spawn()
            .map_err(|error| {
                SimError::new(Code::RuntimeUnavailable).with_detail(error.to_string())
            })?;
        let (Some(stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err(failed("the check process has no standard streams"));
        };
        Ok(Check {
            child,
            input: stdin,
            lines: BufReader::new(stdout).lines(),
            runtime: runtime.to_owned(),
            runtime_hash: runtime_hash.to_owned(),
            dependencies: None,
            _stderr: StderrCapture::start(stderr),
        })
    }

    /// Stops the run and waits briefly for its process to go.
    pub async fn shutdown(&self) {
        self.0.lock().preparing = None;
        // The check process is killed with its handle, not kept alive by it.
        self.0.checks.lock().await.take();
        let current = self.0.lock().run.clone();
        if let Some(run) = current {
            run.end(EndReason::Stopped, None, None);
            let _ = tokio::time::timeout(Duration::from_secs(2), run.exit()).await;
        }
    }
}

/// Simulation events for one listener, in order. A listener that falls
/// behind by more than the backlog starts over with the whole state.
pub struct Subscription {
    registry: Weak<Shared>,
    initial: VecDeque<Arc<SimulationEvent>>,
    events: broadcast::Receiver<Arc<SimulationEvent>>,
}

impl Subscription {
    /// The next event; None once the registry is gone.
    pub async fn next(&mut self) -> Option<Arc<SimulationEvent>> {
        loop {
            if let Some(event) = self.initial.pop_front() {
                return Some(event);
            }
            match self.events.recv().await {
                Ok(event) => return Some(event),
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    *self = self.registry.upgrade()?.subscribe();
                }
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    mod continuity;
    use super::*;
    use crate::{
        runtime::RuntimeFacts,
        simulation::{
            model::FrameEvent,
            protocol::tests::frame_line,
            run::tests::{Fake, WAIT, ack, attribute, fake},
        },
    };
    use tokio::{sync::mpsc, task::JoinHandle, time::timeout};
    use vibe_circuit_document::Document;

    const CIRCUIT: &str = concat!(
        r##"<project source="2.16.1.4" version="1.0"><lib desc="#Wiring" name="0"/><main name="main"/>"##,
        r#"<circuit name="main"><comp lib="0" loc="(100,100)" name="Pin"/><comp loc="(300,200)" name="cell"/></circuit>"#,
        r#"<circuit name="cell"><comp lib="0" loc="(100,100)" name="Pin"/></circuit></project>"#,
    );

    /// One started runtime process: its start file and its fake end.
    struct Spawned {
        init: String,
        fake: Fake,
    }

    struct Harness {
        registry: SimulationRegistry,
        spawned: mpsc::UnboundedReceiver<Spawned>,
        document: Document,
        _dir: tempfile::TempDir,
    }

    impl Harness {
        fn new(deadlines: Deadlines) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let runtime = dir.path().join("runtime.jar");
            std::fs::write(&runtime, b"").unwrap();
            let facts = RuntimeFacts::new(dir.path().into(), Some(runtime));
            let launcher = Launcher::new(facts, dir.path().join("state"));
            let (sender, spawned) = mpsc::unbounded_channel();
            let spawner = Spawner::Fake(Box::new(move |init: &str| {
                let (io, fake) = fake();
                let init = init.to_owned();
                sender.send(Spawned { init, fake }).unwrap();
                io
            }));
            let document = Document::from_bytes(
                "test.circ".into(),
                Some(dir.path().join("test.circ")),
                CIRCUIT.into(),
                true,
            )
            .unwrap();
            Self {
                registry: SimulationRegistry::with(launcher, spawner, deadlines, None),
                spawned,
                document,
                _dir: dir,
            }
        }
        fn start(
            &self,
            circuit: &str,
            frequency: Option<f64>,
        ) -> JoinHandle<Result<RunInfo, SimError>> {
            let registry = self.registry.clone();
            let document = RunDocument {
                revision: self.document.snapshot(),
                view: self.document.view().unwrap(),
            };
            let circuit = circuit.to_owned();
            tokio::spawn(async move { registry.start(document, &circuit, frequency).await })
        }
        async fn spawned(&mut self) -> Spawned {
            timeout(WAIT, self.spawned.recv()).await.unwrap().unwrap()
        }
        /// Starts a run of `circuit` that has shown its first frame.
        async fn started(&mut self, circuit: &str) -> Fake {
            let start = self.start(circuit, None);
            let mut spawned = self.spawned().await;
            assert!(spawned.fake.line(&frame_line(true, 1)).await);
            timeout(WAIT, start).await.unwrap().unwrap().unwrap();
            spawned.fake
        }
        /// The id of the component of `circuit` named `name`.
        fn id(&self, circuit: &str, name: &str) -> String {
            let view = self.document.view().unwrap();
            let circuit = view.circuits.iter().find(|c| c.name == circuit).unwrap();
            let component = circuit.components.iter().find(|c| c.name == name);
            component.unwrap().id.clone()
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelling_a_check_discards_its_private_pipe() {
        use std::process::Stdio;
        let h = Harness::new(Deadlines::default());
        let runtime = h._dir.path().join("runtime.jar");
        let revision = h.document.snapshot();
        // First accept a complete request and return a valid reply. Signal
        // only once the next request has been consumed, then block on stdin.
        let script = r#"
            read -r first || exit 1
            printf 'ok\t%s\n' "$1"
            read -r second || exit 2
            echo received >&2
            read -r third
        "#;
        let mut child = tokio::process::Command::new("/bin/sh")
            .args(["-c", script, "verifier", &B64.encode("<result/>")])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut signals = BufReader::new(child.stderr.take().unwrap()).lines();
        *h.registry.0.checks.lock().await = Some(Check {
            input: child.stdin.take().unwrap(),
            lines: BufReader::new(child.stdout.take().unwrap()).lines(),
            child,
            runtime,
            runtime_hash: digest(b""),
            dependencies: fingerprint(&revision).await,
            _stderr: StderrCapture::start(tokio::io::empty()),
        });
        let verify = || h.registry.verify(&revision, Element::new("simulate"));
        let first = timeout(WAIT, verify()).await.unwrap().unwrap();
        assert_eq!(first.name, "result");
        assert!(h.registry.0.checks.lock().await.is_some());
        tokio::select! {
            result = verify() => panic!("unexpected reply {result:?}"),
            signal = timeout(WAIT, signals.next_line()) => {
                assert_eq!(signal.unwrap().unwrap().as_deref(), Some("received"));
            }
        }
        assert!(h.registry.0.checks.lock().await.is_none());
        assert!(
            timeout(WAIT, signals.next_line())
                .await
                .unwrap()
                .unwrap()
                .is_none()
        );
    }

    async fn next(events: &mut Subscription) -> Arc<SimulationEvent> {
        timeout(WAIT, events.next()).await.unwrap().unwrap()
    }

    fn frame(event: &Arc<SimulationEvent>) -> &FrameEvent {
        match &**event {
            SimulationEvent::Frame(frame) => frame,
            _ => panic!("not a frame"),
        }
    }

    fn started(event: &Arc<SimulationEvent>) -> &RunInfo {
        match &**event {
            SimulationEvent::Run { run } => run,
            _ => panic!("not a run"),
        }
    }

    fn ended(event: &Arc<SimulationEvent>) -> EndReason {
        match &**event {
            SimulationEvent::Ended { ended } => ended.reason_code,
            _ => panic!("not an end"),
        }
    }

    async fn refused(start: JoinHandle<Result<RunInfo, SimError>>) -> SimError {
        timeout(WAIT, start).await.unwrap().unwrap().unwrap_err()
    }

    #[tokio::test]
    async fn closing_the_menu_or_the_document_discards_only_its_own_blank_process() {
        for close in [true, false] {
            let mut h = Harness::new(Deadlines::default());
            let mut docs = Workspace::default();
            let doc = docs.insert(h.document.clone()).unwrap();
            let workspace = Arc::new(tokio::sync::Mutex::new(docs));
            Arc::get_mut(&mut h.registry.0).unwrap().workspace = Some(workspace.clone());
            let (mut preparing, dropped) = Preparing::stalled();
            preparing.menu = Some(startup::Menu::new(&h.document));
            h.registry.0.lock().preparing = Some(preparing);
            h.registry.reconcile_workspace().await;
            h.registry
                .prepare_start("other", &doc.revision, "main", false);
            h.registry.prepare_start(&doc.id, "stale", "main", false);
            assert!(h.registry.0.lock().preparing.is_some());
            assert!(h.registry.run().is_none());
            if close {
                workspace.lock().await.close(&doc.id, true).unwrap();
                h.registry.reconcile_workspace().await;
            } else {
                h.registry
                    .prepare_start(&doc.id, &doc.revision, "main", false);
            }
            assert!(h.registry.0.lock().preparing.is_none());
            assert!(timeout(WAIT, dropped).await.unwrap().is_err());
        }
    }

    #[tokio::test]
    async fn a_close_or_matching_stop_cancels_preparation_between_runs() {
        for close in [true, false] {
            let mut h = Harness::new(Deadlines::default());
            let mut documents = Workspace::default();
            let doc = documents.insert(h.document.clone()).unwrap();
            let workspace = Arc::new(tokio::sync::Mutex::new(documents));
            Arc::get_mut(&mut h.registry.0).unwrap().workspace = Some(workspace.clone());
            let _a = h.started("main").await;
            let run = h.registry.run().unwrap();
            assert!(h.registry.end(EndReason::RevisionChanged));
            assert!(h.registry.run().is_none());
            let (preparing, dropped) = Preparing::stalled();
            h.registry.0.lock().preparing = Some(preparing);
            h.registry.reconcile_workspace().await;
            assert!(!h.registry.stop_for(Some("unrelated")));
            h.registry
                .prepare_start(&doc.id, &doc.revision, "main", false);
            assert!(h.registry.0.lock().preparing.is_some());
            if close {
                workspace.lock().await.close(&doc.id, true).unwrap();
                h.registry.reconcile_workspace().await;
            } else {
                assert!(!h.registry.stop_for(Some(&run.run_id)));
            }
            assert!(h.registry.0.lock().preparing.is_none());
            assert!(timeout(WAIT, dropped).await.unwrap().is_err());
        }
    }

    #[tokio::test]
    async fn late_first_frame_cannot_attach_to_a_reopened_or_round_tripped_file() {
        for close in [true, false] {
            let mut h = Harness::new(Deadlines::default());
            let path = h.document.path.clone().unwrap();
            std::fs::write(&path, CIRCUIT).unwrap();
            let mut documents = Workspace::default();
            let opened = documents.open(&path).unwrap();
            h.document = documents.get(&opened.id).unwrap().clone();
            let workspace = Arc::new(tokio::sync::Mutex::new(documents));
            Arc::get_mut(&mut h.registry.0).unwrap().workspace = Some(workspace.clone());
            let events = h.registry.subscribe();
            let pending = h.start("main", None);
            let mut spawned = h.spawned().await;
            {
                let mut w = workspace.try_lock().unwrap();
                if close {
                    w.close(&opened.id, false).unwrap();
                    w.open(&path).unwrap();
                } else {
                    w.save(
                        &opened.id,
                        &opened.revision,
                        Some(&path.with_file_name("copy.circ")),
                    )
                    .unwrap();
                    let old = std::fs::read(&path).unwrap();
                    w.save_checked(
                        &opened.id,
                        &opened.revision,
                        Some(&path),
                        Some(&digest(&old)),
                    )
                    .unwrap();
                }
                let doc = w.get(&opened.id).unwrap();
                assert_eq!(doc.path, opened.path);
                assert_eq!(doc.revision(), opened.revision);
                assert_ne!(doc.instance(), h.document.instance());
                assert_eq!(h.document.revision_identity().matches(doc), !close);
            }
            assert!(spawned.fake.line(&frame_line(true, 1)).await);
            assert_eq!(refused(pending).await.code, Code::SessionEnded);
            timeout(WAIT, &mut spawned.fake.killed)
                .await
                .unwrap()
                .unwrap();
            assert!(h.registry.run().is_none());
            assert!(events.events.is_empty());
        }
    }

    #[tokio::test]
    async fn relocation_updates_subscribers_without_restarting_or_losing_a_frame() {
        let mut h = Harness::new(Deadlines::default());
        let workspace = Arc::new(tokio::sync::Mutex::new(Workspace::default()));
        workspace.lock().await.insert(h.document.clone()).unwrap();
        Arc::get_mut(&mut h.registry.0).unwrap().workspace = Some(workspace.clone());
        let _process = h.started("main").await;
        let mut events = h.registry.subscribe();
        let original = started(&next(&mut events).await).clone();
        let first = frame(&next(&mut events).await).clone();
        h.registry
            .prepare_picture(&original, "main", "main", &[], "before-move".into())
            .unwrap();
        let path = h.document.path.clone().unwrap();
        let copy = path.with_file_name("copy.circ");
        h.document.save(&original.revision, Some(&copy)).unwrap();
        workspace.lock().await.insert(h.document.clone()).unwrap();
        assert!(!h.registry.reconcile_workspace().await);
        let moved = started(&next(&mut events).await).clone();
        assert_eq!(moved.document_path, h.document.path);
        assert_eq!(moved.started_at, original.started_at);
        assert_eq!(moved.run_id, original.run_id);
        assert_eq!(moved.revision, original.revision);
        assert!(h.registry.take_picture("before-move").is_none());
        assert!(
            h.registry
                .prepare_picture(&original, "main", "main", &[], "stale".into())
                .is_none()
        );
        h.registry
            .prepare_picture(&moved, "main", "main", &[], "after-move".into())
            .unwrap();
        assert_eq!(h.registry.take_picture("after-move").unwrap().0, moved);
        assert_eq!(h.registry.run(), Some(moved.clone()));
        assert!(!h.registry.reconcile_workspace().await);
        assert!(events.events.is_empty());
        let mut fresh = h.registry.subscribe();
        assert_eq!(started(&next(&mut fresh).await), &moved);
        assert_eq!(frame(&next(&mut fresh).await), &first);
    }

    #[tokio::test]
    async fn signal_pages_require_the_original_source_and_libraries() {
        let mut h = Harness::new(Deadlines::default());
        let _process = h.started("main").await;
        let deps = Dependencies::default();
        let before = h.registry.frame().unwrap();
        let (_, page, total) = h
            .registry
            .signal_page(&h.document, &deps, None, 1, 1)
            .unwrap();
        assert_eq!(total, 2);
        assert_eq!(page.components, before.1.components[1..]);
        assert!(page.memory.is_none());
        let ids = ["b".to_owned(), "b".to_owned()];
        let (_, page, total) = h
            .registry
            .signal_page(&h.document, &deps, Some(&ids), 0, 10)
            .unwrap();
        assert_eq!(total, 1);
        assert_eq!(page.components[0].id, "b");
        let mut changed = deps.clone();
        changed
            .contents
            .insert(PathBuf::from("part.circ"), "changed".into());
        assert!(
            h.registry
                .signal_page(&h.document, &changed, None, 0, 10)
                .is_none()
        );
        let mut other = Document::from_bytes(
            "test.circ".into(),
            h.document.path.clone(),
            CIRCUIT.into(),
            true,
        )
        .unwrap();
        other.id = h.document.id.clone();
        assert_eq!(other.revision(), h.document.revision());
        assert!(h.registry.signal_page(&other, &deps, None, 0, 10).is_none());
        assert_eq!(h.registry.frame().unwrap(), before);
    }

    #[tokio::test]
    async fn subscribers_get_the_whole_state_then_each_frame() {
        let mut h = Harness::new(Deadlines::default());
        let mut early = h.registry.subscribe();
        // The frequency chosen before the run is in its start file.
        let start = h.start("main", Some(8.0));
        let mut a = h.spawned().await;
        assert_eq!(attribute(&a.init, "frequency"), "8");
        assert!(a.fake.line(&frame_line(true, 1)).await);
        let run = timeout(WAIT, start).await.unwrap().unwrap().unwrap();
        assert_eq!(h.registry.run().unwrap().started_at, run.started_at);
        assert_eq!(started(&next(&mut early).await).root_circuit, "main");
        let first = next(&mut early).await;
        let first = frame(&first);
        assert!(first.full && first.command_sequence == 1);
        assert_eq!(first.components.len(), 2);
        assert_eq!(first.paint.wires.len(), 1);
        // Later frames carry what changed.
        assert!(a.fake.line(&frame_line(false, 2)).await);
        let second = next(&mut early).await;
        let second = frame(&second);
        assert!(!second.full && second.command_sequence == 2);
        assert_eq!(second.components.keys().collect::<Vec<_>>(), ["b"]);
        // A new subscriber, such as a reloaded page, starts with the whole state.
        let mut late = h.registry.subscribe();
        started(&next(&mut late).await);
        let whole = next(&mut late).await;
        let whole = frame(&whole);
        assert!(whole.full && whole.command_sequence == 2);
        assert_eq!(whole.components["a"].input.as_deref(), Some("1"));
        assert_eq!(whole.components["b"].ports, ["00000011", "-"]);
        assert_eq!(whole.paint.wires.keys().collect::<Vec<_>>(), ["#006400"]);
        assert!(whole.trace.as_ref().is_some_and(|trace| trace.full));
        // A start ends the current run first; subscribers see its end, then the new run.
        let start = h.start("cell", None);
        let mut b = h.spawned().await;
        timeout(WAIT, &mut a.fake.killed).await.unwrap().unwrap();
        assert!(b.fake.line(&frame_line(true, 1)).await);
        timeout(WAIT, start).await.unwrap().unwrap().unwrap();
        for events in [&mut early, &mut late] {
            assert_eq!(ended(&next(events).await), EndReason::Replaced);
            assert_eq!(started(&next(events).await).root_circuit, "cell");
            assert!(frame(&next(events).await).full);
        }
        // After the run ends, a new subscriber learns how.
        assert!(h.registry.stop());
        assert!(!h.registry.stop());
        let mut after = h.registry.subscribe();
        assert_eq!(ended(&next(&mut after).await), EndReason::Stopped);
        assert_eq!(ended(&next(&mut early).await), EndReason::Stopped);
    }

    #[tokio::test]
    async fn confirmed_restart_only_replaces_the_expected_run_after_a_frame() {
        let mut h = Harness::new(Deadlines::default());
        let _live = h.started("main").await;
        let first = h.registry.run().unwrap();
        let restart = |h: &Harness, previous: String| {
            let registry = h.registry.clone();
            let document = RunDocument {
                revision: h.document.snapshot(),
                view: h.document.view().unwrap(),
            };
            tokio::spawn(async move {
                registry
                    .start_replacing(document, "main", None, Some(&previous))
                    .await
            })
        };
        let failed = restart(&h, first.run_id.clone());
        let mut launch = h.spawned().await;
        assert_eq!(h.registry.run().unwrap(), first);
        assert!(
            launch
                .fake
                .line(r#"<start-error error="failure" code="UNKNOWN_CIRCUIT" message="x"/>"#)
                .await
        );
        assert_eq!(refused(failed).await.code, Code::UnknownCircuit);
        assert_eq!(h.registry.run().unwrap(), first);

        let pending = restart(&h, first.run_id.clone());
        let mut launch = h.spawned().await;
        assert_eq!(h.registry.run().unwrap(), first);
        assert!(launch.fake.line(&frame_line(true, 1)).await);
        let second = timeout(WAIT, pending).await.unwrap().unwrap().unwrap();
        assert_ne!(second.run_id, first.run_id);
        assert_eq!(
            refused(restart(&h, first.run_id)).await.code,
            Code::SessionEnded
        );
        assert_eq!(h.registry.run().unwrap(), second);

        let late = restart(&h, second.run_id.clone());
        let mut launch = h.spawned().await;
        assert!(h.registry.stop_for(Some(&second.run_id)));
        assert!(launch.fake.line(&frame_line(true, 1)).await);
        assert_eq!(refused(late).await.code, Code::SessionEnded);
        assert!(h.registry.run().is_none());
    }

    #[tokio::test]
    async fn failed_starts_say_why() {
        let mut h = Harness::new(Deadlines {
            first_frame: Duration::from_millis(300),
            ..Deadlines::default()
        });
        let _a = h.started("main").await;
        // Refused before anything starts: the current run goes on.
        assert_eq!(
            refused(h.start("nowhere", None)).await.code,
            Code::UnknownCircuit
        );
        assert_eq!(
            refused(h.start("main", Some(0.1))).await.code,
            Code::FrequencyRange
        );
        assert!(h.registry.run().is_some());
        let mut events = h.registry.subscribe();
        started(&next(&mut events).await);
        frame(&next(&mut events).await);

        // The runtime cannot open the circuit.
        let start = h.start("main", None);
        let mut spawned = h.spawned().await;
        let line = r#"<start-error error="com.cburch.logisim.file.SessionError: x" code="UNKNOWN_CIRCUIT" message="x"/>"#;
        assert!(spawned.fake.line(line).await);
        assert_eq!(refused(start).await.code, Code::UnknownCircuit);
        // The process exits first.
        let start = h.start("main", None);
        h.spawned().await.fake.close();
        let error = refused(start).await;
        assert_eq!(error.code, Code::StartFailed);
        assert!(error.detail().is_some());
        // Its first frame fails.
        let start = h.start("main", None);
        let mut spawned = h.spawned().await;
        let line = r#"<frame-error failure="java.lang.Error: x" failureCode="CLOCK_FAILURE"/>"#;
        assert!(spawned.fake.line(line).await);
        assert_eq!(refused(start).await.code, Code::ClockFailure);
        // No frame in time.
        let start = h.start("main", None);
        let mut spawned = h.spawned().await;
        assert_eq!(refused(start).await.code, Code::StartTimeout);
        timeout(WAIT, &mut spawned.fake.killed)
            .await
            .unwrap()
            .unwrap();

        // Only the run that had started ended for subscribers.
        assert_eq!(ended(&next(&mut events).await), EndReason::Replaced);
        assert!(h.registry.run().is_none());
        let quiet = timeout(Duration::from_millis(50), events.next()).await;
        assert!(quiet.is_err());
    }

    #[tokio::test]
    async fn queued_controls_never_move_to_a_restart_of_the_same_file() {
        let mut h = Harness::new(Deadlines::default());
        let _first = h.started("main").await;
        let first = h.registry.run().unwrap();
        let mut replacement = h.started("main").await;
        let actual = h.registry.run().unwrap();
        assert_eq!(first.document_id, actual.document_id);
        assert_eq!(first.revision, actual.revision);
        assert_ne!(first.run_id, actual.run_id);
        let old = Some(first.run_id.as_str());
        let rejected = h
            .registry
            .command_for(old, Command::Tick)
            .await
            .unwrap_err();
        assert_eq!(rejected.code, Code::SessionEnded);
        let rejected = h
            .registry
            .navigate_for(old, None, vec![])
            .await
            .unwrap_err();
        assert_eq!(rejected.code, Code::SessionEnded);
        assert!(!h.registry.stop_for(old));
        let registry = h.registry.clone();
        let id = actual.run_id.clone();
        let tick =
            tokio::spawn(async move { registry.command_for(Some(&id), Command::Tick).await });
        assert_eq!(replacement.command().await, "<tick/>");
        assert!(replacement.line(&ack(2)).await);
        assert_eq!(timeout(WAIT, tick).await.unwrap().unwrap().unwrap(), 2);
        assert!(h.registry.stop_for(Some(&actual.run_id)));
    }

    #[tokio::test]
    async fn commands_and_navigation_go_to_the_run() {
        let mut h = Harness::new(Deadlines::default());
        let none = h.registry.command(Command::Tick).await.unwrap_err();
        assert_eq!(none.code, Code::SessionEnded);
        let none = h.registry.navigate(Vec::new()).await.unwrap_err();
        assert_eq!(none.code, Code::SessionEnded);
        let mut fake = h.started("main").await;
        let registry = h.registry.clone();
        let tick = tokio::spawn(async move { registry.command(Command::Tick).await });
        assert_eq!(fake.command().await, "<tick/>");
        assert!(fake.line(&ack(2)).await);
        assert_eq!(timeout(WAIT, tick).await.unwrap().unwrap().unwrap(), 2);
        let configure = Command::Configure {
            frequency: Some(0.1),
            automatic: None,
        };
        let error = h.registry.command(configure).await.unwrap_err();
        assert_eq!(error.code, Code::FrequencyRange);
        // Instances are named by component ids from the root circuit.
        let cell = h.id("main", "cell");
        let registry = h.registry.clone();
        let path = vec![cell.clone()];
        let navigate = tokio::spawn(async move { registry.navigate(path).await });
        let line = fake.command().await;
        assert!(
            line.starts_with(r#"<view circuit="cell"><instance id=""#),
            "{line}"
        );
        assert_eq!(attribute(&line, "id"), cell);
        assert!(fake.line(&ack(3)).await);
        assert_eq!(timeout(WAIT, navigate).await.unwrap().unwrap().unwrap(), 3);
        let refused = |path: Vec<String>| {
            let registry = h.registry.clone();
            async move { registry.navigate(path).await.unwrap_err().code }
        };
        assert_eq!(
            refused(vec![h.id("main", "Pin")]).await,
            Code::NotSubcircuit
        );
        assert_eq!(refused(vec!["c0".into()]).await, Code::ComponentMissing);
        assert_eq!(refused(vec![cell.clone(); 65]).await, Code::PathTooDeep);
        assert!(h.registry.stop());
        let ended = h.registry.command(Command::Tick).await.unwrap_err();
        assert_eq!(ended.code, Code::SessionEnded);
    }

    #[tokio::test]
    async fn reconcile_ends_runs_of_closed_or_changed_documents() {
        let mut h = Harness::new(Deadlines::default());
        let mut events = h.registry.subscribe();
        assert!(!h.registry.reconcile(|_| None));
        let _a = h.started("main").await;
        let view = h.document.view().unwrap();
        assert!(!h.registry.reconcile(|_| Some(view.revision.clone())));
        assert!(h.registry.reconcile(|_| Some("another".into())));
        let _b = h.started("main").await;
        assert!(h.registry.reconcile(|id| (id != view.id).then(String::new)));
        let mut reasons = Vec::new();
        for _ in 0..6 {
            if let SimulationEvent::Ended { ended } = &*next(&mut events).await {
                reasons.push(ended.reason_code);
            }
        }
        assert_eq!(
            reasons,
            [EndReason::RevisionChanged, EndReason::DocumentClosed]
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_subscriber_that_falls_behind_starts_over_with_the_whole_state() {
        let mut h = Harness::new(Deadlines::default());
        let mut fake = h.started("main").await;
        let mut events = h.registry.subscribe();
        let total = BACKLOG as u64 + 50;
        for sequence in 2..=total {
            assert!(fake.line(&frame_line(false, sequence)).await);
        }
        timeout(WAIT, async {
            while h
                .registry
                .frame()
                .is_none_or(|(_, frame, _)| frame.command_sequence < total)
            {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        started(&next(&mut events).await);
        assert_eq!(frame(&next(&mut events).await).command_sequence, 1);
        started(&next(&mut events).await);
        let whole = next(&mut events).await;
        assert!(frame(&whole).full);
        assert_eq!(frame(&whole).command_sequence, total);
    }

    const SMOKE: &str = r##"<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<project source="SOURCE" version="1.0">
  <lib desc="#Wiring" name="0"/>
  <main name="main"/>
  <circuit name="main">
    <a name="circuit" val="main"/>
    <wire from="(100,100)" to="(200,100)"/>
    <wire from="(100,200)" to="(200,200)"/>
    <comp lib="0" loc="(100,100)" name="Pin"/>
    <comp lib="0" loc="(200,100)" name="Pin">
      <a name="facing" val="west"/>
      <a name="output" val="true"/>
    </comp>
    <comp lib="0" loc="(100,200)" name="Clock"/>
    <comp lib="0" loc="(200,200)" name="Pin">
      <a name="facing" val="west"/>
      <a name="output" val="true"/>
    </comp>
  </circuit>
</project>
"##;

    /// The value of a component's first port in a frame, as Logisim shows it.
    fn port(frame: &Frame, id: &str) -> Option<String> {
        let component = frame
            .components
            .iter()
            .find(|component| component.id == id)?;
        Some(component.ports.first()?.signal.bits.clone())
    }

    /// The newest frame once it shows the command with `sequence`.
    async fn frame_after(registry: &SimulationRegistry, sequence: u64) -> Frame {
        timeout(WAIT, async {
            loop {
                if let Some((_, frame, _)) = registry.frame()
                    && frame.command_sequence >= sequence
                {
                    break frame;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    #[ignore = "starts JVMs"]
    async fn cancelled_verification_cannot_answer_for_another_document() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap();
        let state = tempfile::tempdir().unwrap();
        let registry = SimulationRegistry::new(Launcher::new(
            RuntimeFacts::new(root, None),
            state.path().into(),
        ));
        let source = r##"<project source="2.16.1.4" version="1.0">
            <lib desc="#Wiring" name="0"/><main name="main"/><circuit name="main">
            <comp lib="0" loc="(100,100)" name="Pin"><a name="label" val="in"/></comp>
            <comp lib="0" loc="(200,100)" name="Pin"><a name="facing" val="west"/>
            <a name="output" val="true"/><a name="label" val="OUT_LABEL"/></comp>
            <wire from="(100,100)" to="(200,100)"/></circuit></project>"##;
        let revision = |label: &str| {
            Document::from_bytes(
                "check.circ".into(),
                None,
                source.replace("OUT_LABEL", label).into(),
                false,
            )
            .unwrap()
            .snapshot()
        };
        let check = |v: &str| {
            xml(
                "simulate",
                &[("circuit", "main".into())],
                vec![xml(
                    "vector",
                    &[],
                    vec![xml(
                        "input",
                        &[("name", "in".into()), ("value", v.into())],
                        vec![],
                    )],
                )],
            )
        };
        let first = revision("left");
        registry.verify(&first, check("0")).await.unwrap();
        assert!(registry.0.checks.lock().await.is_some());
        // The warm process accepts the first write synchronously. Cancel
        // exactly when the request yields control waiting for its reply.
        tokio::select! {
            biased;
            _ = registry.verify(&first, check("1")) => panic!("expected a pending read"),
            _ = std::future::ready(()) => {}
        }
        assert!(registry.0.checks.lock().await.is_none());
        let next = registry
            .verify(&revision("right"), check("0"))
            .await
            .unwrap();
        let out = next
            .get_child("vector")
            .unwrap()
            .get_child("output")
            .unwrap();
        assert_eq!(out.attributes["name"], "right");
        assert_eq!(out.attributes["value"], "0");
        registry.shutdown().await;
    }

    /// Runs the real runtimes: a run starts at 4 Hz, an input drives the
    /// output, then a tick, a step, a refused poke and a stop; a circuit the
    /// runtime cannot open reports why. Needs a JDK and both runtimes in
    /// `.workbench-cache`.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "starts JVMs"]
    async fn runtime_smoke() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap();
        let state = tempfile::tempdir().unwrap();
        let registry = SimulationRegistry::new(Launcher::new(
            RuntimeFacts::new(root, None),
            state.path().into(),
        ));
        for source in ["2.16.1.4", "2.15.0"] {
            let files = tempfile::tempdir().unwrap();
            let xml = SMOKE.replace("SOURCE", source);
            let document = Document::from_bytes(
                "smoke.circ".into(),
                Some(files.path().join("smoke.circ")),
                xml.into(),
                true,
            )
            .unwrap();
            let view = document.view().unwrap();
            let id = |name: &str, x: i32, y: i32| {
                view.circuits[0]
                    .components
                    .iter()
                    .find(|c| c.name == name && c.location.x == x && c.location.y == y)
                    .unwrap()
                    .id
                    .clone()
            };
            let (input, output, clock_output) = (
                id("Pin", 100, 100),
                id("Pin", 200, 100),
                id("Pin", 200, 200),
            );
            let mut events = registry.subscribe();
            let started = std::time::Instant::now();
            let document = RunDocument {
                revision: document.snapshot(),
                view: view.clone(),
            };
            let run = registry.start(document, "main", Some(4.0)).await.unwrap();
            let start_ms = started.elapsed().as_millis();
            let command = Command::Input {
                component_id: input.clone(),
                bits: "1".into(),
            };
            registry.command(command).await.unwrap();
            // The first frame has the whole picture; the output follows the
            // input in a later one and the wire to it takes its color.
            let mut first = None;
            let mut wire = None;
            let mut value = None;
            let followed = timeout(WAIT, async {
                loop {
                    let event = events.next().await.unwrap();
                    let SimulationEvent::Frame(frame) = &*event else {
                        continue;
                    };
                    if first.is_none() {
                        assert!(frame.full);
                        first = Some(frame.paint.clone());
                    }
                    if let Some((color, _)) = frame
                        .paint
                        .wires
                        .iter()
                        .find(|(_, wires)| wires.chunks(4).any(|w| w == [100, 100, 200, 100]))
                    {
                        wire = Some(color.clone());
                    }
                    if let Some(component) = frame.components.get(&output) {
                        value = component.ports.first().cloned();
                    }
                    if value.as_deref() == Some("1") {
                        break frame.command_sequence;
                    }
                }
            })
            .await
            .unwrap();
            let first = first.unwrap();
            let wires: usize = first.wires.values().map(|w| w.len() / 4).sum();
            assert_eq!((wires, first.components.len()), (2, 4));
            assert_eq!(wire.as_deref(), Some("#00d200"));
            let tick = registry.command(Command::Tick).await.unwrap();
            let clock = frame_after(&registry, tick).await.clock;
            assert_eq!((clock.ticks, clock.frequency), (1, 4.0));
            let step = registry.command(Command::Step).await.unwrap();
            assert!(step > tick);
            let poke = Command::Poke {
                component_id: output.clone(),
                x: 200,
                y: 100,
            };
            let refused = registry.command(poke).await.unwrap_err();
            assert_eq!(refused.code, Code::InputNotOperable);
            assert_eq!(refused.message, "请选择这次运行中的可操作输入");
            let latest = frame_after(&registry, step).await;
            assert_eq!(port(&latest, &output).as_deref(), Some("1"));
            let clock_value = port(&latest, &clock_output);
            assert!(registry.stop());
            let ended = timeout(WAIT, async {
                loop {
                    if let SimulationEvent::Ended { ended } = &*events.next().await.unwrap() {
                        break ended.clone();
                    }
                }
            })
            .await
            .unwrap();
            assert_eq!(ended.reason_code, EndReason::Stopped);
            println!(
                "source {source}: runtime {:?}, started in {start_ms} ms, output 1 at command \
                 {followed}, ticks {}, clock output {clock_value:?}, first picture {} bytes, \
                 run ended {:?}",
                run.runtime,
                clock.ticks,
                serde_json::to_string(&first).unwrap().len(),
                ended.reason_code,
            );
        }
        // A circuit the file does not have: the runtime reports it while starting.
        let xml = SMOKE.replace("SOURCE", "2.16.1.4");
        let shown = xml.replace(r#"name="main""#, r#"name="elsewhere""#);
        let loaded = Document::from_bytes("smoke.circ".into(), None, xml.into(), true).unwrap();
        let shown = Document::from_bytes("smoke.circ".into(), None, shown.into(), true).unwrap();
        let document = RunDocument {
            revision: loaded.snapshot(),
            view: shown.view().unwrap(),
        };
        let started = std::time::Instant::now();
        let error = registry
            .start(document, "elsewhere", None)
            .await
            .unwrap_err();
        assert_eq!(error.code, Code::UnknownCircuit);
        println!(
            "unknown circuit: {:?} {} in {} ms (detail: {:?})",
            error.code,
            error.message,
            started.elapsed().as_millis(),
            error.detail()
        );
        assert!(registry.run().is_none());
    }
}
