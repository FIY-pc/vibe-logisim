//! The run: local input propagation or a CircuitSession process. A writer feeds stdin from a
//! queue, a reader task parses its stdout, lays every frame over the newest
//! state and hands it to the subscribers, a supervisor owns the process and a
//! watchdog ends a run that stops responding. State sits behind a std mutex
//! that is held for microseconds, never across an await.
use super::{
    error::{Code, SimError},
    inputs::{Action, Inputs},
    model::{
        ClockState, Command, ComponentState, EndReason, EndedInfo, Frame, FrameEvent,
        LiveComponent, LiveEngine, MemoryPage, MirrorFrame, RunInfo, SimulationEvent, Timing,
        TraceDelta, TraceSample, TraceSignal,
    },
    paint::{PaintEvent, Picture, Routes},
    protocol::{self, Line, RawFrame},
    registry::Resume,
};
use crate::process::{StderrCapture, exit_failure};
use std::{
    collections::{BTreeMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard, OnceLock, Weak},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::Child,
    sync::{Notify, broadcast, mpsc, oneshot, watch},
    time::MissedTickBehavior,
};
use vibe_circuit_document::Circuit;

/// The longest output line accepted; a full frame carries the whole picture
/// as vector ops.
const LINE_LIMIT: u64 = 16_000_000;
/// Kept waveform samples, as many as the runtime keeps.
pub(super) const SAMPLES: usize = 512;

/// Milliseconds since the Unix epoch.
pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Deadlines {
    /// How often the watchdog looks.
    pub tick: Duration,
    /// No acknowledgement, or no frame while the clock runs, for this long ends the run.
    pub unresponsive: Duration,
    /// A start fails when its first frame takes longer.
    pub first_frame: Duration,
}

impl Default for Deadlines {
    fn default() -> Self {
        Self {
            tick: Duration::from_secs(1),
            unresponsive: Duration::from_secs(20),
            first_frame: Duration::from_secs(30),
        }
    }
}

/// The process side of a run.
pub(super) enum Backend {
    Java(Box<Io>),
    Clocked(Box<(super::clocked::Session, RawFrame)>),
    Inputs(Box<(Inputs, RawFrame, Resume)>),
}

struct Request {
    line: String,
    action: Action,
}

pub(crate) struct Io {
    pub input: Box<dyn AsyncWrite + Send + Unpin>,
    pub output: Box<dyn AsyncRead + Send + Unpin>,
    pub process: Process,
}

pub(crate) enum Process {
    Native {
        child: Child,
        stderr: StderrCapture,
    },
    /// Tests: told when the run kills the process.
    #[cfg(test)]
    Fake(oneshot::Sender<()>),
}

pub(crate) struct Ended {
    pub info: EndedInfo,
    /// The runtime failure that ended the run, when it reported one.
    pub cause: Option<SimError>,
}

/// Called once when a run ends, after its waiting commands were answered.
pub(crate) type OnEnd = Box<dyn Fn(&Run) + Send + Sync>;

pub(crate) type Events = broadcast::Sender<Arc<SimulationEvent>>;

struct Waiter {
    sent_at: Instant,
    reply: oneshot::Sender<Result<u64, SimError>>,
    /// Only commands that change the playback mode carry an intent.
    continuous: Option<bool>,
}

/// The waveform as far as frames delivered it. Samples are contiguous and end
/// at `total`.
#[derive(Default)]
struct TraceRing {
    id: String,
    recording: bool,
    total: u64,
    signals: Vec<TraceSignal>,
    samples: VecDeque<TraceSample>,
}

impl TraceRing {
    fn update(&mut self, delta: &TraceDelta) {
        if delta.full || delta.id != self.id {
            *self = Self {
                id: delta.id.clone(),
                signals: delta.signals.clone(),
                ..Self::default()
            };
        }
        for sample in &delta.samples {
            if sample.sample < self.total {
                continue;
            }
            if sample.sample > self.total {
                // Samples before this one are gone; keep a contiguous tail.
                self.samples.clear();
            }
            self.total = sample.sample + 1;
            self.samples.push_back(sample.clone());
            if self.samples.len() > SAMPLES {
                self.samples.pop_front();
            }
        }
        if delta.total > self.total {
            self.samples.clear();
            self.total = delta.total;
        }
        self.recording = delta.recording;
    }
    fn whole(&self) -> TraceDelta {
        TraceDelta {
            id: self.id.clone(),
            recording: self.recording,
            total: self.total,
            dropped: self
                .samples
                .front()
                .map_or(self.total, |sample| sample.sample),
            full: true,
            signals: self.signals.clone(),
            samples: self.samples.iter().cloned().collect(),
        }
    }
}

/// Distinct instances can have identical component ids and distinct values.
/// Each picture therefore owns its own op numbers and subscription baseline.
#[derive(Default)]
struct LatestMirror {
    circuit: String,
    root_circuit: Option<String>,
    instance_path: Vec<String>,
    components: BTreeMap<String, LiveComponent>,
    picture: Picture,
}

impl LatestMirror {
    fn apply(&mut self, raw: protocol::RawMirror) -> MirrorFrame {
        if raw.full {
            self.components.clear();
            self.circuit.clone_from(&raw.circuit);
            self.root_circuit.clone_from(&raw.root_circuit);
            self.instance_path.clone_from(&raw.instance_path);
        }
        let components: BTreeMap<_, _> = raw.components.into_iter().collect();
        self.components.extend(components.clone());
        let paint = self.picture.apply(raw.full, raw.paint);
        if !raw.full && self.picture.worn() {
            self.picture.renumber();
            return self.whole();
        }
        MirrorFrame {
            full: raw.full,
            circuit: raw.circuit,
            root_circuit: raw.root_circuit,
            instance_path: raw.instance_path,
            components,
            paint,
        }
    }

    fn whole(&self) -> MirrorFrame {
        MirrorFrame {
            full: true,
            circuit: self.circuit.clone(),
            root_circuit: self.root_circuit.clone(),
            instance_path: self.instance_path.clone(),
            components: self.components.clone(),
            paint: self.picture.event(),
        }
    }
}

/// The run's newest whole state: every frame laid over the previous ones.
#[derive(Default)]
struct Latest {
    routes: BTreeMap<String, Arc<Routes>>,
    run_id: String,
    peripheral: super::model::Peripheral,
    mirror: Option<LatestMirror>,
    circuit: String,
    root_circuit: Option<String>,
    instance_path: Vec<String>,
    command_sequence: u64,
    clock: Option<ClockState>,
    timing: Timing,
    at: u64,
    components: BTreeMap<String, LiveComponent>,
    memory: Option<MemoryPage>,
    picture: Picture,
    trace: TraceRing,
    // Frames, new subscribers and kept observations only expose signals
    // on the shown instance. Keep sampling the original in the same ring.
    empty_trace: Option<TraceRing>,
}

impl Latest {
    fn shown_trace(&self) -> TraceDelta {
        self.empty_trace.as_ref().unwrap_or(&self.trace).whole()
    }

    fn record(&self) -> Option<(Frame, TraceDelta)> {
        let frame = Frame {
            command_sequence: self.command_sequence,
            circuit: self.circuit.clone(),
            root_circuit: self.root_circuit.clone(),
            instance_path: self.instance_path.clone(),
            clock: self.clock.clone()?,
            components: self
                .components
                .iter()
                .map(|(id, live)| ComponentState::of(id, live))
                .collect(),
            memory: self.memory.clone(),
            timing: self.timing,
            at: self.at,
        };
        Some((frame, self.shown_trace()))
    }

    /// Lays a frame over the state; returns the frame as subscribers get it.
    fn apply(&mut self, raw: RawFrame) -> FrameEvent {
        if raw.full {
            self.components.clear();
        }
        let mut components = BTreeMap::new();
        for (id, component) in raw.components {
            self.components.insert(id.clone(), component.clone());
            components.insert(id, component);
        }
        if raw.full {
            self.picture.routes = self.routes.get(&raw.circuit).cloned();
        }
        let paint = self.picture.apply(raw.full, raw.paint);
        let memory = (raw.full || raw.memory != self.memory)
            .then(|| raw.memory.clone())
            .flatten();
        self.memory = raw.memory;
        if let Some(trace) = &raw.trace {
            self.trace.update(trace);
        }
        if raw.trace_hidden {
            self.empty_trace.get_or_insert_with(|| TraceRing {
                id: uuid::Uuid::new_v4().to_string(),
                ..Default::default()
            });
        } else {
            self.empty_trace = None;
        }
        self.circuit.clone_from(&raw.circuit);
        self.root_circuit.clone_from(&raw.root_circuit);
        self.instance_path.clone_from(&raw.instance_path);
        self.peripheral.clone_from(&raw.peripheral);
        let mirror = match raw.mirror {
            Some(part) => {
                let mirror = self.mirror.get_or_insert_with(Default::default);
                if part.full {
                    mirror.picture.routes = self.routes.get(&part.circuit).cloned();
                }
                Some(mirror.apply(part))
            }
            None => {
                self.mirror = None;
                None
            }
        };
        self.command_sequence = raw.command_sequence;
        self.clock = Some(raw.clock.clone());
        self.timing = raw.timing;
        self.at = now_ms();
        if !raw.full && self.picture.worn() {
            // Subscribers start over with the picture whole and numbered anew.
            self.picture.renumber();
            return self.whole(&raw.clock);
        }
        FrameEvent {
            run_id: self.run_id.clone(),
            peripheral: raw.peripheral,
            mirror,
            full: raw.full,
            circuit: raw.circuit,
            root_circuit: raw.root_circuit,
            instance_path: raw.instance_path,
            command_sequence: raw.command_sequence,
            clock: raw.clock,
            components,
            memory,
            trace: if raw.full {
                Some(self.shown_trace())
            } else if raw.trace_hidden {
                None
            } else {
                raw.trace
            },
            paint,
            timing: raw.timing,
        }
    }
    /// The whole state as one full frame.
    fn whole(&self, clock: &ClockState) -> FrameEvent {
        FrameEvent {
            run_id: self.run_id.clone(),
            peripheral: self.peripheral.clone(),
            mirror: self.mirror.as_ref().map(LatestMirror::whole),
            full: true,
            circuit: self.circuit.clone(),
            root_circuit: self.root_circuit.clone(),
            instance_path: self.instance_path.clone(),
            command_sequence: self.command_sequence,
            clock: clock.clone(),
            components: self.components.clone(),
            memory: self.memory.clone(),
            trace: Some(self.shown_trace()),
            paint: self.picture.event(),
            timing: self.timing,
        }
    }
}

/// At most one uncommitted observation per run. A new view invalidates
/// a pending picture, even if the same instance is entered again later.
struct Prepared {
    token: String,
    at: Instant,
    frame: Frame,
    trace: TraceDelta,
}

impl Prepared {
    fn expired(&self) -> bool {
        self.at.elapsed() >= Duration::from_secs(30)
    }
}

struct State {
    info: RunInfo,
    prepared: Option<Prepared>,
    // A finite next-frame step also reports a running clock. Only an
    // explicit request to run continuously may carry across a rebuild.
    continuous: bool,
    waiting: VecDeque<Waiter>,
    last_ack_at: Instant,
    last_frame_at: Instant,
    /// Subscribers know of the run: its frames go to them.
    announced: bool,
    latest: Latest,
}

impl State {
    // A queued pause wins even before its frame. If a command is refused,
    // popping it reveals the last accepted mode or a newer queued request.
    fn wants_playback(&self) -> bool {
        self.waiting
            .iter()
            .rev()
            .find_map(|w| w.continuous)
            .unwrap_or(self.continuous)
    }
}

pub(crate) struct Run {
    circuits: Vec<Circuit>,
    deadlines: Deadlines,
    state: Mutex<State>,
    commands: mpsc::UnboundedSender<Request>,
    // The worker and a proved output edit both operate between whole
    // commands. Neither holds this guard while waiting for a clock edge.
    clocked: OnceLock<Box<tokio::sync::Mutex<super::clocked::Session>>>,
    ended: OnceLock<Ended>,
    kill: Mutex<Option<oneshot::Sender<()>>>,
    exited: watch::Receiver<bool>,
    /// Set once the first frame arrived or the run ended.
    ready: watch::Sender<bool>,
    events: Events,
    on_end: OnEnd,
}

impl Run {
    pub(super) fn spawn(
        info: RunInfo,
        circuits: Vec<Circuit>,
        backend: Backend,
        deadlines: Deadlines,
        events: Events,
        on_end: OnEnd,
    ) -> Arc<Self> {
        let (commands, queue) = mpsc::unbounded_channel();
        let (kill, killed) = oneshot::channel();
        let (exit, exited) = watch::channel(false);
        let now = Instant::now();
        let run = Arc::new(Self {
            circuits,
            deadlines,
            state: Mutex::new(State {
                info: info.clone(),
                waiting: VecDeque::new(),
                last_ack_at: now,
                last_frame_at: now,
                announced: false,
                continuous: false,
                prepared: None,
                latest: Latest {
                    run_id: info.run_id.clone(),
                    ..Default::default()
                },
            }),
            commands,
            clocked: OnceLock::new(),
            ended: OnceLock::new(),
            kill: Mutex::new(Some(kill)),
            exited,
            ready: watch::channel(false).0,
            events,
            on_end,
        });
        let weak = Arc::downgrade(&run);
        match backend {
            Backend::Java(io) => serve(weak.clone(), *io, queue, killed, exit, None, 0),
            Backend::Clocked(session) => {
                let (session, first) = *session;
                run.clocked
                    .get_or_init(|| Box::new(tokio::sync::Mutex::new(session)));
                run.frame(first);
                tokio::spawn(simulate(weak.clone(), queue, killed, exit));
            }
            Backend::Inputs(session) => {
                let (inputs, first, resume) = *session;
                run.frame(first);
                tokio::spawn(propagate(weak.clone(), inputs, resume, queue, killed, exit));
            }
        }
        tokio::spawn(watchdog(weak, deadlines.tick));
        run
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn info(&self) -> RunInfo {
        self.lock().info.clone()
    }

    /// A save, move or display drawing edit can change the document
    /// without changing the running circuitry. Publish just the new
    /// identity, leaving the frame, inputs and trace in place.
    pub(crate) fn relocate(&self, doc: &vibe_circuit_document::Document) {
        let mut state = self.lock();
        if self.ended.get().is_some()
            || (state.info.document_name == doc.name()
                && state.info.document_path == doc.path
                && doc.check(&state.info.revision).is_ok())
        {
            return;
        }
        // An in-flight capture belongs to the path and revision shown
        // when it was prepared. Keep the live state, discard only the token.
        state.prepared = None;
        doc.name().clone_into(&mut state.info.document_name);
        state.info.document_path.clone_from(&doc.path);
        state.info.revision = doc.revision();
        if state.announced {
            let _ = self.events.send(Arc::new(SimulationEvent::Run {
                run: state.info.clone(),
            }));
        }
    }

    pub(super) fn clocked(&self) -> Option<&tokio::sync::Mutex<super::clocked::Session>> {
        self.clocked.get().map(Box::as_ref)
    }

    /// Session ownership is held by reconciliation through publication or
    /// termination. No partially changed simulator can emit another frame.
    pub(super) fn revise_outputs(
        &self,
        doc: &vibe_circuit_document::Document,
        session: &mut super::clocked::Session,
        change: crate::evaluation::clocked::OutputChange,
    ) -> bool {
        let mut state = self.lock();
        if !self.stable(&state)
            || !state.latest.routes.is_empty()
            || !session.revise_outputs(change)
        {
            return false;
        }
        state.last_frame_at = Instant::now();
        state.latest.apply(session.frame(&self.circuits));
        self.republish(&mut state, doc)
    }

    fn stable(&self, state: &State) -> bool {
        self.ended.get().is_none()
            && state.announced
            && state.waiting.is_empty()
            && state
                .latest
                .clock
                .as_ref()
                .is_some_and(|c| c.automatic && !c.pending && !c.oscillating && c.failure.is_none())
    }

    /// Publish the new revision and a complete repaint under the frame
    /// lock. An omitted segment in a delta would leave a ghost wire.
    pub(super) fn reroute(
        &self,
        doc: &vibe_circuit_document::Document,
        name: String,
        routes: Routes,
    ) -> bool {
        let mut state = self.lock();
        if !self.stable(&state) {
            return false;
        }
        let view = &mut state.latest;
        let primary = (view.circuit == name).then_some(&mut view.picture);
        let mirror = view
            .mirror
            .as_mut()
            .filter(|m| m.circuit == name)
            .map(|m| &mut m.picture);
        if (primary.is_none() && mirror.is_none())
            || primary.as_ref().is_some_and(|p| !routes.matches(p))
            || mirror.as_ref().is_some_and(|p| !routes.matches(p))
        {
            return false;
        }
        let routes = Arc::new(routes);
        for picture in primary.into_iter().chain(mirror) {
            picture.routes = Some(routes.clone());
        }
        view.routes.insert(name, routes);
        self.republish(&mut state, doc)
    }

    fn republish(&self, state: &mut State, doc: &vibe_circuit_document::Document) -> bool {
        state.prepared = None;
        state.info.revision = doc.revision();
        if let Some(events) = self.whole_events(state) {
            for event in events {
                let _ = self.events.send(event);
            }
            return true;
        }
        false
    }

    pub(super) fn was_playing(&self) -> bool {
        let state = self.lock();
        state.wants_playback()
            && state.latest.clock.as_ref().is_some_and(|clock| {
                clock.running && clock.automatic && !clock.oscillating && clock.failure.is_none()
            })
    }

    pub(super) fn can_play(&self) -> bool {
        self.lock().latest.clock.as_ref().is_some_and(|clock| {
            !clock.running && clock.automatic && !clock.oscillating && clock.failure.is_none()
        })
    }

    pub(crate) fn ended(&self) -> Option<&Ended> {
        self.ended.get()
    }

    pub(crate) fn circuits(&self) -> &[Circuit] {
        &self.circuits
    }

    /// Ends the run once: answers waiting commands, kills the process and runs
    /// the end hook. Later calls change nothing.
    pub(crate) fn end(
        &self,
        reason: EndReason,
        cause: Option<SimError>,
        detail: Option<String>,
    ) -> bool {
        let detail = detail.or_else(|| cause.as_ref().and_then(|c| c.detail().map(str::to_owned)));
        let info = self.info();
        // A stateful run can fail between commands or during an input.
        // Both the final event and any pending request need the same recovery
        // instructions. Keep raw runtime diagnostics out of the message.
        let clock_failure = cause
            .as_ref()
            .filter(|e| {
                reason == EndReason::Failed
                    && info.engine == Some(LiveEngine::Rust)
                    && e.code == Code::ClockFailure
            })
            .cloned();
        let ended = Ended {
            info: EndedInfo {
                run_id: info.run_id,
                document_id: info.document_id,
                root_circuit: info.root_circuit,
                reason_code: reason,
                message: clock_failure
                    .as_ref()
                    .map(|e| e.message.clone())
                    .or_else(|| reason.message().map(str::to_owned)),
                at: now_ms(),
                detail,
            },
            cause,
        };
        if self.ended.set(ended).is_err() {
            return false;
        }
        // From here on the reader hands no frame on: it looks at `ended` under this lock.
        let waiting = {
            let mut state = self.lock();
            // The revision-change hook reads the intent after waiters drain.
            state.continuous = state.wants_playback();
            std::mem::take(&mut state.waiting)
        };
        let error = clock_failure.unwrap_or_else(|| {
            SimError::new(match reason {
                EndReason::Unresponsive => Code::Unresponsive,
                _ => Code::SessionEnded,
            })
        });
        for waiter in waiting {
            let _ = waiter.reply.send(Err(error.clone()));
        }
        self.kill();
        self.ready.send_replace(true);
        (self.on_end)(self);
        true
    }

    fn kill(&self) {
        let kill = self.kill.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(kill) = kill {
            let _ = kill.send(());
        }
    }

    #[cfg(test)]
    pub(crate) async fn send(&self, line: String) -> Result<u64, SimError> {
        self.send_action(line, Action::Compatibility).await
    }

    /// Sends one line and waits for its acknowledgement: the command sequence
    /// after it, or why the runtime refused it. The process answers lines in
    /// the order they were written, so the waiters queue in that order too.
    pub(super) async fn send_action(&self, line: String, action: Action) -> Result<u64, SimError> {
        let (reply, answer) = oneshot::channel();
        {
            let mut state = self.lock();
            let continuous = match &action {
                Action::Command(Command::Play) => Some(true),
                Action::Command(Command::ToggleClock) => {
                    Some(!state.latest.clock.as_ref().is_some_and(|c| c.running))
                }
                Action::Command(
                    Command::Pause
                    | Command::Tick
                    | Command::Step
                    | Command::NextFrame { .. }
                    | Command::TogglePropagation
                    | Command::Configure {
                        automatic: Some(false),
                        ..
                    },
                ) => Some(false),
                _ => None,
            };
            if self.ended.get().is_some() || self.commands.send(Request { line, action }).is_err() {
                return Err(Code::SessionEnded.into());
            }
            state.waiting.push_back(Waiter {
                sent_at: Instant::now(),
                reply,
                continuous,
            });
        }
        answer
            .await
            .unwrap_or_else(|_| Err(Code::SessionEnded.into()))
    }

    /// Answers the oldest waiting command. False when nobody waits: the
    /// process acknowledged a line it was never sent.
    fn acknowledge(&self, result: Result<u64, SimError>) -> bool {
        let waiter = {
            let mut state = self.lock();
            state.last_ack_at = Instant::now();
            let Some(waiter) = state.waiting.pop_front() else {
                return false;
            };
            if result.is_ok()
                && let Some(continuous) = waiter.continuous
            {
                state.continuous = continuous;
            }
            waiter
        };
        let _ = waiter.reply.send(result);
        true
    }

    /// Lays a frame over the newest state and, once the run is announced,
    /// hands it to the subscribers in the same critical section, so that a
    /// subscription taken meanwhile has it either in its whole state or as
    /// its next event.
    fn frame(&self, raw: RawFrame) {
        {
            let mut state = self.lock();
            if self.ended.get().is_some() {
                return;
            }
            state.last_frame_at = Instant::now();
            if raw.full || state.prepared.as_ref().is_some_and(Prepared::expired) {
                state.prepared = None;
            }
            let event = state.latest.apply(raw);
            if state.announced {
                let _ = self
                    .events
                    .send(Arc::new(SimulationEvent::Frame(Box::new(event))));
            }
        }
        self.ready
            .send_if_modified(|ready| !std::mem::replace(ready, true));
    }

    /// Waits for the first frame. False when the run ended first or the deadline passed.
    pub(crate) async fn first_frame(&self) -> bool {
        let mut ready = self.ready.subscribe();
        let arrived = ready.wait_for(|&ready| ready);
        matches!(
            tokio::time::timeout(self.deadlines.first_frame, arrived).await,
            Ok(Ok(_))
        ) && self.ended.get().is_none()
    }

    /// Waits until the process is gone.
    pub(crate) async fn exit(&self) {
        let mut exited = self.exited.clone();
        let _ = exited.wait_for(|&exited| exited).await;
    }

    /// The run's start and whole state, unless it has not shown a frame or ended.
    fn whole_events(&self, state: &State) -> Option<[Arc<SimulationEvent>; 2]> {
        if self.ended.get().is_some() {
            return None;
        }
        let clock = state.latest.clock.as_ref()?;
        Some([
            Arc::new(SimulationEvent::Run {
                run: state.info.clone(),
            }),
            Arc::new(SimulationEvent::Frame(Box::new(state.latest.whole(clock)))),
        ])
    }

    /// Tells the subscribers of the run, with its whole state; its frames go
    /// to them from then on. False when it ended first.
    pub(crate) fn announce(&self) -> bool {
        let mut state = self.lock();
        let Some(events) = self.whole_events(&state) else {
            return false;
        };
        for event in events {
            let _ = self.events.send(event);
        }
        state.announced = true;
        true
    }

    /// The run's start and whole state for a new subscriber, and what `then`
    /// gives, under the lock frames are handed on under, so that no frame
    /// falls between the two.
    pub(crate) fn whole<T>(
        &self,
        then: impl FnOnce() -> T,
    ) -> (Option<[Arc<SimulationEvent>; 2]>, T) {
        let state = self.lock();
        let events = state.announced.then(|| self.whole_events(&state)).flatten();
        (events, then())
    }

    /// Copy only the requested port values under the frame lock. Format
    /// them after releasing it so a reader cannot stall a running clock.
    pub(crate) fn signal_page(
        &self,
        ids: Option<&[String]>,
        offset: usize,
        limit: usize,
    ) -> Option<(Frame, usize)> {
        let ids = ids.map(|v| v.iter().collect::<std::collections::BTreeSet<_>>());
        let state = self.lock();
        if self.ended().is_some() {
            return None;
        }
        let latest = &state.latest;
        let mut frame = Frame {
            command_sequence: latest.command_sequence,
            circuit: latest.circuit.clone(),
            root_circuit: latest.root_circuit.clone(),
            instance_path: latest.instance_path.clone(),
            clock: latest.clock.clone()?,
            components: Vec::new(),
            memory: None,
            timing: latest.timing,
            at: latest.at,
        };
        let values = &latest.components;
        let mut selected = Vec::new();
        let add = |(id, live): (&String, &LiveComponent)| selected.push((id.clone(), live.clone()));
        let total = if let Some(ids) = ids {
            let found: Vec<_> = ids
                .into_iter()
                .filter_map(|id| values.get_key_value(id))
                .collect();
            found.iter().skip(offset).take(limit).copied().for_each(add);
            found.len()
        } else {
            values.iter().skip(offset).take(limit).for_each(add);
            values.len()
        };
        drop(state);
        frame.components = selected
            .iter()
            .map(|(id, live)| ComponentState::of(id, live))
            .collect();
        Some((frame, total))
    }

    // Called by the propagation task between frames. No need to clone
    // component states or drawings when resuming the same waveform.
    pub(super) fn waveform(&self) -> TraceDelta {
        self.lock().latest.trace.whole()
    }

    /// The newest state in Logisim's long form and the waveform, for keeping.
    pub(crate) fn record(&self) -> Option<(RunInfo, Frame, TraceDelta)> {
        let state = self.lock();
        let (frame, trace) = state.latest.record()?;
        Some((state.info.clone(), frame, trace))
    }

    /// The Java session rechecks the root when applying a complete input vector.
    pub(crate) fn shows_standalone(&self, circuit: &str) -> bool {
        let state = self.lock();
        let latest = &state.latest;
        latest.instance_path.is_empty() && latest.root_circuit.as_deref() == Some(circuit)
    }

    /// Freeze the readings and the picture under the same lock. The renderer
    /// can finish at its own pace while the live clock and event stream run.
    pub(crate) fn prepare_picture(
        &self,
        expected: &RunInfo,
        root: &str,
        circuit: &str,
        path: &[String],
        token: String,
    ) -> Option<PaintEvent> {
        let mut state = self.lock();
        let latest = &state.latest;
        if &state.info != expected
            || latest
                .root_circuit
                .as_deref()
                .unwrap_or(&state.info.root_circuit)
                != root
            || latest.circuit != circuit
            || latest.instance_path != path
            || self.ended.get().is_some()
        {
            return None;
        }
        let (frame, trace) = latest.record()?;
        let picture = latest.picture.event();
        state.prepared = Some(Prepared {
            token,
            frame,
            trace,
            at: Instant::now(),
        });
        Some(picture)
    }

    pub(crate) fn take_picture(&self, token: &str) -> Option<(RunInfo, Frame, TraceDelta)> {
        let mut state = self.lock();
        if self.ended.get().is_some() || state.prepared.as_ref()?.token != token {
            return None;
        }
        let kept = state.prepared.take()?;
        (!kept.expired()).then(|| (state.info.clone(), kept.frame, kept.trace))
    }

    /// Why the run counts as unresponsive, if it does.
    fn stalled(&self) -> Option<String> {
        let state = self.lock();
        let now = Instant::now();
        let limit = self.deadlines.unresponsive;
        if let Some(oldest) = state.waiting.front() {
            // Commands are pipelined: any acknowledgement counts as progress.
            let waited = now.duration_since(oldest.sent_at.max(state.last_ack_at));
            return (waited >= limit)
                .then(|| format!("no acknowledgement for {} ms", waited.as_millis()));
        }
        let running = state
            .latest
            .clock
            .as_ref()
            .is_some_and(|clock| clock.running);
        let quiet = now.duration_since(state.last_frame_at);
        (running && quiet >= limit)
            .then(|| format!("no frame for {} ms while the clock runs", quiet.as_millis()))
    }
}

impl Drop for Run {
    fn drop(&mut self) {
        self.kill();
    }
}

// A next-frame step and a clock which is behind schedule are already ready.
// Registering a timer for "now" rounds it up to the next timer tick. In a
// frame step that can add a wait after every 32 simulated edges. The queue
// still takes priority and the simulation task yields at its slice boundary.
async fn wait_for_clock(deadline: Option<Instant>) {
    match deadline {
        None => std::future::pending().await,
        Some(at) if at > Instant::now() => tokio::time::sleep_until(at.into()).await,
        Some(_) => {}
    }
}

// Process commands and elapsed oscillator edges on a single ordered queue.
// A command failure leaves the live machine intact. A solver failure cannot
// be handed off without a complete snapshot of internal state.
async fn simulate(
    run: Weak<Run>,
    mut queue: mpsc::UnboundedReceiver<Request>,
    mut killed: oneshot::Receiver<()>,
    exit: watch::Sender<bool>,
) {
    let mut last_yield = Instant::now();
    loop {
        let deadline = {
            let Some(current) = run.upgrade() else { break };
            let session = current.clocked().expect("clocked backend").lock().await;
            session.deadline()
        };
        let request = tokio::select! {
            biased;
            _ = &mut killed => break,
            item = queue.recv() => match item {Some(item)=>Some(item),None=>break},
            _ = wait_for_clock(deadline) => None,
        };
        let Some(current) = run.upgrade() else { break };
        let mut session = current.clocked().expect("clocked backend").lock().await;
        if current.ended().is_some() {
            break;
        }
        match session.advance(request.is_some()) {
            Ok(true) => current.frame(session.frame(current.circuits())),
            Ok(false) => {}
            Err(error) => {
                drop(session);
                current.end(EndReason::Failed, Some(error), None);
                break;
            }
        }
        if let Some(request) = request {
            let applied = session
                .open_root(&request.action)
                .await
                .and_then(|_| session.apply(&request.action, current.circuits()));
            match applied {
                Ok(()) => {
                    current.frame(session.frame(current.circuits()));
                    current.acknowledge(Ok(session.sequence));
                }
                Err(e) if e.code == Code::ClockFailure => {
                    drop(session);
                    current.end(EndReason::Failed, Some(e), None);
                    break;
                }
                Err(e) => {
                    current.acknowledge(Err(e));
                }
            }
        }
        // If simulation is slower than the selected rate, another timer
        // can already be ready. Give the executor a chance to deliver
        // commands and publish the frame before the next batch of edges.
        // Keep cheap circuits running between these time slices too.
        // At full speed a batch of 512 simple ticks can take less than 1 ms.
        if last_yield.elapsed() >= super::clocked::SLICE
            && session.deadline().is_some_and(|at| at <= Instant::now())
        {
            drop(session);
            drop(current);
            tokio::task::yield_now().await;
            last_yield = Instant::now();
        }
    }
    exit.send_replace(true);
}

/// The same ordered queue crosses the one-way handover to Java. Restore
/// the settled root and the selected instance before the pending command.
async fn propagate(
    run: Weak<Run>,
    mut inputs: Inputs,
    resume: Resume,
    mut queue: mpsc::UnboundedReceiver<Request>,
    mut killed: oneshot::Receiver<()>,
    exit: watch::Sender<bool>,
) {
    loop {
        let request = tokio::select! {
            biased;
            _ = &mut killed => break,
            item = queue.recv() => match item {Some(item)=>Some(item),None=>break},
            _ = inputs.wait_tick() => None,
        };
        let Some(current) = run.upgrade() else { break };
        if current.ended().is_some() {
            break;
        }
        if let Ok(elapsed) = inputs.advance() {
            if let Some(frame) = elapsed {
                current.frame(frame);
            }
            let Some(command) = &request else { continue };
            let split = matches!(command.action, Action::Independent { .. });
            if split || matches!(command.action, Action::Command(Command::Peripheral { .. })) {
                match super::clocked::Session::extend(&resume, &inputs, &current, &command.action)
                    .await
                {
                    Ok(mut session) => {
                        if current.ended().is_some() {
                            break;
                        }
                        let sequence = session.sequence;
                        let first = session.frame(current.circuits());
                        current
                            .clocked
                            .get_or_init(|| Box::new(tokio::sync::Mutex::new(session)));
                        current.frame(first);
                        current.acknowledge(Ok(sequence));
                        drop(current);
                        drop(inputs);
                        drop(resume);
                        return simulate(run, queue, killed, exit).await;
                    }
                    Err(error) if split => {
                        current.acknowledge(Err(error));
                        continue;
                    }
                    // A panel unsupported by the stateful evaluator can still
                    // use the original renderer with the same stimuli.
                    Err(_) => {}
                }
            }
            let standalone = resume.runtime.is_none().then(|| current.circuits());
            match inputs.request(&command.action, standalone) {
                Ok(Some(frame)) => {
                    current.frame(frame);
                    current.acknowledge(Ok(inputs.sequence));
                    continue;
                }
                Err(error) => {
                    current.acknowledge(Err(error));
                    continue;
                }
                Ok(None) => {}
            }
            if resume.runtime.is_none() {
                current.acknowledge(Err(SimError::new(Code::InputNotOperable)
                    .with_message("这项操作需要 Logisim 兼容运行时，当前仿真仍然保留。")));
                continue;
            }
        }
        if resume.runtime.is_none() {
            current.end(
                EndReason::Failed,
                Some(
                    SimError::new(Code::RuntimeUnavailable)
                        .with_message("内置仿真无法继续推进时钟。"),
                ),
                None,
            );
            break;
        };
        let io = tokio::select! {
            biased;
            _ = &mut killed=>break,
            result=resume.open(&inputs,&current,request.is_some())=>match result {
                Ok(io)=>io,
                Err(error)=>{current.end(EndReason::Failed,Some(error),None);break;}
            }
        };
        {
            let mut state = current.lock();
            if current.ended().is_some() {
                break;
            }
            state.info.engine = Some(LiveEngine::Compatibility);
            state.info.fallback_reason = Some(
                match request.as_ref().map(|r| &r.action) {
                    Some(Action::Command(
                        Command::Step
                        | Command::TogglePropagation
                        | Command::Configure {
                            automatic: Some(false),
                            ..
                        },
                    )) => "手动逐步传播需要原版。可在「仿真」菜单重新开启自动传播。",
                    Some(Action::Command(Command::Poke { .. })) => "这个元件的交互需要原版。",
                    _ => "当前操作需要原版，已接续原有输入和时钟进度。",
                }
                .to_owned(),
            );
            if state.announced {
                let _ = current.events.send(Arc::new(SimulationEvent::Run {
                    run: state.info.clone(),
                }));
            }
        }
        serve(run, io, queue, killed, exit, request, inputs.sequence);
        return;
    }
    exit.send_replace(true);
}

fn serve(
    run: Weak<Run>,
    io: Io,
    queue: mpsc::UnboundedReceiver<Request>,
    killed: oneshot::Receiver<()>,
    exit: watch::Sender<bool>,
    first: Option<Request>,
    offset: u64,
) {
    let eof = Arc::new(Notify::new());
    tokio::spawn(write(io.input, queue, first));
    tokio::spawn(read(run.clone(), io.output, eof.clone(), offset));
    tokio::spawn(supervise(run, io.process, killed, eof, exit));
}

async fn write(
    mut input: Box<dyn AsyncWrite + Send + Unpin>,
    mut queue: mpsc::UnboundedReceiver<Request>,
    mut first: Option<Request>,
) {
    // A failed write means the process is gone; the supervisor reports that.
    loop {
        let pending = match first.take() {
            Some(item) => Some(item),
            None => queue.recv().await,
        };
        let Some(request) = pending else { return };
        if input.write_all(request.line.as_bytes()).await.is_err() || input.flush().await.is_err() {
            return;
        }
    }
}

async fn read(
    run: Weak<Run>,
    output: Box<dyn AsyncRead + Send + Unpin>,
    eof: Arc<Notify>,
    offset: u64,
) {
    let mut output = BufReader::with_capacity(1 << 16, output);
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = (&mut output)
            .take(LINE_LIMIT + 1)
            .read_until(b'\n', &mut line)
            .await;
        let Some(run) = run.upgrade() else {
            break;
        };
        if run.ended().is_some() {
            break;
        }
        match read {
            Ok(0) | Err(_) => break,
            Ok(_) if line.last() != Some(&b'\n') => {
                if line.len() as u64 > LINE_LIMIT {
                    let detail = format!("an output line exceeded {LINE_LIMIT} bytes");
                    run.end(EndReason::Failed, None, Some(detail));
                }
                // Otherwise the process stopped mid-line while exiting.
                break;
            }
            Ok(_) => {}
        }
        let parsed = std::str::from_utf8(&line)
            .map_err(|error| error.to_string())
            .and_then(|text| protocol::parse(text.trim_end_matches(['\n', '\r'])));
        match parsed {
            Err(reason) => {
                // The line itself may carry circuit content; diagnostics keep its shape only.
                let detail = format!("invalid output ({reason}; {} bytes)", line.len());
                run.end(EndReason::Failed, None, Some(detail));
                break;
            }
            Ok(Line::Ack(result)) => {
                if !run.acknowledge(result.map(|seq| seq.saturating_add(offset))) {
                    let detail = "an acknowledgement without a command".to_owned();
                    run.end(EndReason::Failed, None, Some(detail));
                    break;
                }
            }
            Ok(Line::Frame(mut raw)) => {
                raw.command_sequence = raw.command_sequence.saturating_add(offset);
                run.frame(*raw)
            }
            Ok(Line::FrameError(cause)) => {
                run.end(EndReason::FrameError, Some(cause), None);
                break;
            }
            Ok(Line::StartError(cause)) => {
                run.end(EndReason::Failed, Some(cause), None);
                break;
            }
        }
    }
    eof.notify_one();
}

async fn supervise(
    run: Weak<Run>,
    process: Process,
    mut kill: oneshot::Receiver<()>,
    eof: Arc<Notify>,
    exit: watch::Sender<bool>,
) {
    match process {
        Process::Native {
            mut child,
            mut stderr,
        } => {
            enum Wake {
                Kill,
                Eof,
                Exit,
            }
            let wake = tokio::select! {
                biased;
                _ = &mut kill => Wake::Kill,
                _ = eof.notified() => Wake::Eof,
                _ = child.wait() => Wake::Exit,
            };
            if !matches!(wake, Wake::Kill) {
                if matches!(wake, Wake::Exit) {
                    // The reader takes the last lines first: a start failure reports its cause there.
                    let _ = tokio::time::timeout(Duration::from_secs(1), eof.notified()).await;
                }
                let detail = exit_failure(&mut child, &mut stderr, "原生运行进程已退出").await;
                if let Some(run) = run.upgrade() {
                    run.end(EndReason::Exited, None, Some(detail));
                }
            }
            let _ = child.kill().await;
        }
        #[cfg(test)]
        Process::Fake(killed) => {
            let requested = tokio::select! {
                biased;
                _ = &mut kill => true,
                _ = eof.notified() => false,
            };
            if requested {
                let _ = killed.send(());
            } else if let Some(run) = run.upgrade() {
                let detail = "the process closed its output".to_owned();
                run.end(EndReason::Exited, None, Some(detail));
            }
        }
    }
    exit.send_replace(true);
}

async fn watchdog(run: Weak<Run>, period: Duration) {
    let mut interval = tokio::time::interval(period);
    interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        interval.tick().await;
        let Some(run) = run.upgrade() else {
            return;
        };
        if run.ended().is_some() {
            return;
        }
        if let Some(detail) = run.stalled() {
            run.end(EndReason::Unresponsive, None, Some(detail));
            return;
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::{
        runtime::RuntimeKind,
        simulation::{model::Command, protocol::tests::frame_line},
    };
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::{
        io::{DuplexStream, Lines},
        time::timeout,
    };

    pub(crate) const WAIT: Duration = Duration::from_secs(60);

    #[tokio::test]
    async fn only_due_clock_work_runs_on_the_first_poll() {
        async fn ready(at: Option<Instant>) -> bool {
            tokio::select! {
                biased;
                _ = wait_for_clock(at) => true,
                _ = std::future::ready(()) => false,
            }
        }
        assert!(ready(Some(Instant::now())).await);
        assert!(!ready(Some(Instant::now() + WAIT)).await);
        assert!(!ready(None).await);
    }

    /// The runtime end of a run: what the host wrote, and its output.
    pub(crate) struct Fake {
        commands: Lines<BufReader<DuplexStream>>,
        output: Option<DuplexStream>,
        pub killed: oneshot::Receiver<()>,
    }

    impl Fake {
        /// Writes one output line; false once the host stopped reading.
        pub(crate) async fn line(&mut self, line: &str) -> bool {
            let Some(output) = self.output.as_mut() else {
                return false;
            };
            output.write_all(line.as_bytes()).await.is_ok() && output.write_all(b"\n").await.is_ok()
        }
        pub(crate) async fn command(&mut self) -> String {
            timeout(WAIT, self.commands.next_line())
                .await
                .expect("a command")
                .unwrap()
                .expect("a command line")
        }
        pub(crate) fn close(&mut self) {
            self.output = None;
        }
    }

    pub(crate) fn fake() -> (Io, Fake) {
        let (input, commands) = tokio::io::duplex(1 << 16);
        let (output, reader) = tokio::io::duplex(1 << 20);
        let (kill, killed) = oneshot::channel();
        let io = Io {
            input: Box::new(input),
            output: Box::new(reader),
            process: Process::Fake(kill),
        };
        let fake = Fake {
            commands: BufReader::new(commands).lines(),
            output: Some(output),
            killed,
        };
        (io, fake)
    }

    pub(crate) fn ack(sequence: u64) -> String {
        format!(
            r#"<ack circuit="main" commandSequence="{sequence}" ticks="0" running="false" automatic="true" pending="false" frequency="2.0" actualFrequency="0.0" oscillating="false"/>"#
        )
    }

    pub(crate) fn attribute(line: &str, name: &str) -> String {
        line.split(&format!(" {name}=\""))
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .unwrap_or_else(|| panic!("{name} in {line}"))
            .to_owned()
    }

    fn spawn(deadlines: Deadlines) -> (Arc<Run>, Fake, Arc<AtomicUsize>) {
        let (io, fake) = fake();
        let ends = Arc::new(AtomicUsize::new(0));
        let counted = ends.clone();
        let info = RunInfo {
            fallback_reason: None,
            fallback_target: None,
            run_id: uuid::Uuid::new_v4().to_string(),
            document_id: "d1".into(),
            document_name: "test.circ".into(),
            document_path: None,
            revision: "r1".into(),
            root_circuit: "main".into(),
            runtime: RuntimeKind::Current,
            engine: None,
            started_at: now_ms(),
        };
        let on_end: OnEnd = Box::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
        });
        let events = broadcast::channel(16).0;
        let run = Run::spawn(
            info,
            Vec::new(),
            Backend::Java(Box::new(io)),
            deadlines,
            events,
            on_end,
        );
        (run, fake, ends)
    }

    fn input(run: &Arc<Run>, bits: &str) -> tokio::task::JoinHandle<Result<u64, SimError>> {
        let run = run.clone();
        let line = protocol::command_line(&Command::Input {
            component_id: "a".into(),
            bits: bits.into(),
        })
        .unwrap();
        tokio::spawn(async move { run.send(line).await })
    }

    async fn ended(run: &Run) -> EndReason {
        let mut ready = run.ready.subscribe();
        timeout(WAIT, ready.wait_for(|_| run.ended().is_some()))
            .await
            .expect("the run ends")
            .unwrap();
        run.ended().unwrap().info.reason_code
    }

    async fn sequence(run: &Run, sequence: u64) {
        timeout(WAIT, async {
            while run.lock().latest.command_sequence < sequence {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn pictures_bind_one_snapshot_even_when_ticks_or_commands_repeat() {
        let (run, mut fake, _) = spawn(Deadlines::default());
        assert!(fake.line(&frame_line(true, 1)).await);
        sequence(&run, 1).await;
        let expected = run.info();
        assert!(
            run.prepare_picture(&expected, "main", "other", &[], "bad".into())
                .is_none()
        );
        assert!(
            run.prepare_picture(&expected, "main", "main", &["c".into()], "bad".into())
                .is_none()
        );
        let picture = run
            .prepare_picture(&expected, "main", "main", &[], "first".into())
            .unwrap();
        assert!(picture.wires.contains_key("#00d200"));
        // Same tick, a later input. The token still names the original values.
        assert!(fake.line(&frame_line(false, 2)).await);
        sequence(&run, 2).await;
        assert!(run.take_picture("wrong").is_none());
        let (info, kept, _) = run.take_picture("first").unwrap();
        assert_eq!(info, expected);
        let (_, current, _) = run.record().unwrap();
        assert_eq!(kept.clock.ticks, current.clock.ticks);
        assert_ne!(kept.components, current.components);
        assert_eq!(kept.command_sequence, 1);
        assert!(run.take_picture("first").is_none());
        // A later tick can arrive with the same command sequence.
        run.prepare_picture(&expected, "main", "main", &[], "old".into())
            .unwrap();
        run.prepare_picture(&expected, "main", "main", &[], "new".into())
            .unwrap();
        assert!(run.take_picture("old").is_none());
        let line = frame_line(false, 2).replace("ticks=\"7\"", "ticks=\"8\"");
        assert!(fake.line(&line).await);
        assert!(fake.line(&frame_line(false, 3)).await);
        sequence(&run, 3).await;
        assert_eq!(run.take_picture("new").unwrap().1.clock.ticks, 7);
        run.prepare_picture(&expected, "main", "main", &[], "expired".into())
            .unwrap();
        run.lock().prepared.as_mut().unwrap().at -= Duration::from_secs(31);
        assert!(run.take_picture("expired").is_none());
        run.prepare_picture(&expected, "main", "main", &[], "before-view".into())
            .unwrap();
        assert!(fake.line(&frame_line(true, 4)).await);
        sequence(&run, 4).await;
        assert!(run.take_picture("before-view").is_none());
    }

    #[tokio::test]
    async fn refused_manual_propagation_keeps_a_clocked_run_playing_across_edits() {
        use crate::simulation::{RunDocument, SimulationRegistry};
        use crate::{Launcher, Native, RuntimeFacts};
        use vibe_circuit_document::{Document, Edit};

        let dir = tempfile::tempdir().unwrap();
        let launcher = Launcher::new(
            RuntimeFacts::standalone(dir.path().into()),
            dir.path().join("state"),
        );
        let native = Native::with_launcher(launcher.clone());
        let registry =
            SimulationRegistry::new(launcher).automatic(Arc::new(tokio::sync::Mutex::new(native)));
        let xml = r##"<project source="2.16.2.2" version="1.0">
            <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/>
            <main name="main"/><circuit name="main">
            <comp lib="w" name="Clock" loc="(280,220)"/>
            <comp lib="m" name="Counter" loc="(300,200)">
              <a name="width" val="4"/><a name="max" val="0xf"/>
            </comp></circuit></project>"##;
        let mut doc = Document::from_bytes("test.circ".into(), None, xml.into(), true).unwrap();
        let source = |doc: &Document| RunDocument {
            revision: doc.snapshot(),
            view: doc.view().unwrap(),
        };
        let run = registry.start(source(&doc), "main", None).await.unwrap();
        assert_eq!(run.engine, Some(LiveEngine::Rust));
        registry.command(Command::Play).await.unwrap();
        for command in [Command::Step, Command::TogglePropagation] {
            let error = registry.command(command).await.unwrap_err();
            assert_eq!(error.code, Code::InputNotOperable);
            assert!(registry.frame().unwrap().1.clock.running);
        }
        doc.edit(
            &run.revision,
            "main",
            Edit::Attributes {
                id: "c300_200".into(),
                values: BTreeMap::from([("max".into(), "0x7".into())]),
            },
        )
        .unwrap();
        assert!(registry.reconcile(|_| Some(doc.revision())));
        registry
            .refresh(
                source(&doc),
                "main",
                &run.run_id,
                2.,
                true,
                &BTreeMap::new(),
            )
            .await
            .unwrap();
        assert!(registry.frame().unwrap().1.clock.running);
        assert!(registry.stop());
    }

    #[tokio::test]
    async fn only_continuous_play_survives_an_edit_and_a_queued_pause_wins() {
        let refusal = r#"<ack error="unsupported" code="INPUT_NOT_OPERABLE"/>"#;
        for (command, continuous) in [
            (Command::Play, true),
            (Command::ToggleClock, true),
            (Command::NextFrame { generation: 1 }, false),
        ] {
            let (run, mut fake, _) = spawn(Deadlines::default());
            let first = frame_line(true, 0).replace(r#"running="true""#, r#"running="false""#);
            assert!(fake.line(&first).await);
            assert!(run.first_frame().await);
            let send = |command: Command| {
                let run = run.clone();
                let line = protocol::command_line(&command).unwrap();
                tokio::spawn(async move { run.send_action(line, Action::Command(command)).await })
            };
            let start = send(command);
            fake.command().await;
            assert!(fake.line(&frame_line(false, 1)).await);
            assert!(fake.line(&ack(1)).await);
            start.await.unwrap().unwrap();
            assert_eq!(run.was_playing(), continuous);
            // Refusing an earlier command must not erase a later pause.
            let step = send(Command::Step);
            fake.command().await;
            let pause = send(Command::Pause);
            fake.command().await;
            assert!(fake.line(refusal).await);
            assert!(step.await.unwrap().is_err());
            assert!(!run.was_playing());
            run.end(EndReason::RevisionChanged, None, None);
            assert!(pause.await.unwrap().is_err());
            assert!(!run.was_playing());
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn acks_answer_commands_in_order_while_frames_flow() {
        let (run, mut fake, _) = spawn(Deadlines::default());
        let commands: Vec<_> = ["1", "10", "11"]
            .into_iter()
            .map(|bits| (bits, input(&run, bits)))
            .collect();
        let mut lines = Vec::new();
        for _ in 0..3 {
            lines.push(fake.command().await);
        }
        assert!(fake.line(&frame_line(true, 1)).await);
        for sequence in 2..=10_000 {
            assert!(fake.line(&frame_line(false, sequence)).await);
        }
        sequence(&run, 10_000).await;
        assert!(commands.iter().all(|(_, command)| !command.is_finished()));
        // Each ack answers the line in its place: here its bits as the sequence.
        for line in &lines {
            let bits = attribute(line, "bits");
            assert!(
                fake.line(&ack(u64::from_str_radix(&bits, 2).unwrap()))
                    .await
            );
        }
        for (bits, command) in commands {
            let sequence = timeout(WAIT, command).await.unwrap().unwrap().unwrap();
            assert_eq!(sequence, u64::from_str_radix(bits, 2).unwrap());
        }
        // The newest state is the frames laid over each other.
        let (_, frame, trace) = run.record().unwrap();
        assert_eq!(frame.command_sequence, 10_000);
        assert_eq!(frame.components.len(), 2);
        assert_eq!(frame.components[1].ports[0].signal.bits, "0000 0011");
        assert!(trace.full && trace.samples.is_empty());
        // A refusal answers its own command and leaves the run going.
        let refused = input(&run, "1");
        fake.command().await;
        let line = r#"<ack error="com.cburch.logisim.file.SessionError: x" code="INPUT_NOT_OPERABLE" message="x"/>"#;
        assert!(fake.line(line).await);
        let error = timeout(WAIT, refused).await.unwrap().unwrap().unwrap_err();
        assert_eq!(error.code, Code::InputNotOperable);
        assert!(run.ended().is_none());
    }

    #[tokio::test]
    async fn clock_failure_explains_recovery_on_the_request_and_final_event() {
        let (run, mut fake, _) = spawn(Deadlines::default());
        run.lock().info.engine = Some(LiveEngine::Rust);
        let command = input(&run, "1");
        fake.command().await;
        let cause = SimError::new(Code::ClockFailure)
            .with_message("Restart with the original runtime")
            .with_detail("internal diagnostic");
        assert!(run.end(EndReason::Failed, Some(cause.clone()), None));
        let error = timeout(WAIT, command).await.unwrap().unwrap().unwrap_err();
        assert_eq!(error.message, cause.message);
        let info = &run.ended().unwrap().info;
        assert_eq!(info.message.as_deref(), Some(cause.message.as_str()));
        assert!(!serde_json::to_string(info).unwrap().contains("diagnostic"));
    }

    #[tokio::test]
    async fn a_stalled_or_broken_runtime_ends_the_run_once() {
        let deadlines = Deadlines {
            tick: Duration::from_millis(10),
            unresponsive: Duration::from_millis(150),
            first_frame: Duration::from_secs(1),
        };
        // No acknowledgement: the waiting command learns why.
        let (run, mut fake, ends) = spawn(deadlines);
        let command = input(&run, "1");
        fake.command().await;
        let error = timeout(WAIT, command).await.unwrap().unwrap().unwrap_err();
        assert_eq!(error.code, Code::Unresponsive);
        assert_eq!(ended(&run).await, EndReason::Unresponsive);
        timeout(WAIT, &mut fake.killed).await.unwrap().unwrap();
        let next = timeout(WAIT, input(&run, "1")).await.unwrap().unwrap();
        assert_eq!(next.unwrap_err().code, Code::SessionEnded);
        assert!(!run.end(EndReason::Stopped, None, None));
        assert_eq!(ends.load(Ordering::SeqCst), 1);

        // A paused run may be quiet; a running clock without frames is not.
        let (run, mut fake, _) = spawn(deadlines);
        let paused = frame_line(true, 1).replace(r#"running="true""#, r#"running="false""#);
        assert!(fake.line(&paused).await);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(run.ended().is_none());
        assert!(fake.line(&frame_line(false, 2)).await);
        assert_eq!(ended(&run).await, EndReason::Unresponsive);

        let (run, mut fake, _) = spawn(Deadlines::default());
        fake.close();
        assert_eq!(ended(&run).await, EndReason::Exited);

        let (run, mut fake, _) = spawn(Deadlines::default());
        assert!(fake.line("<frame garbage").await);
        assert_eq!(ended(&run).await, EndReason::Failed);
        let detail = run.ended().unwrap().info.detail.clone().unwrap();
        assert!(detail.starts_with("invalid output ("), "{detail}");

        let (run, mut fake, _) = spawn(Deadlines::default());
        assert!(fake.line(&ack(1)).await);
        assert_eq!(ended(&run).await, EndReason::Failed);

        let (run, mut fake, ends) = spawn(Deadlines::default());
        assert!(fake.line(&frame_line(true, 1)).await);
        let failure = r#"<frame-error failure="com.cburch.logisim.file.SessionError: x" failureCode="INSTANCE_NOT_READY"/>"#;
        assert!(fake.line(failure).await);
        assert_eq!(ended(&run).await, EndReason::FrameError);
        timeout(WAIT, &mut fake.killed).await.unwrap().unwrap();
        let ended = run.ended().unwrap();
        assert_eq!(ended.cause.as_ref().unwrap().code, Code::InstanceNotReady);
        assert_eq!(
            ended.info.message.as_deref(),
            Some("运行画面生成失败，已停止本次仿真")
        );
        assert_eq!(ends.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn waveform_samples_accumulate_across_frames() {
        let (run, mut fake, _) = spawn(Deadlines::default());
        let trace = |from: u64, total: u64, full: bool| {
            let signals = if full {
                r#"<signal key="a:0" width="1"/>"#
            } else {
                ""
            };
            let samples: String = (from..total)
                .map(|n| {
                    format!(
                        r#"<sample sequence="{n}" tick="{n}" cause="tick">{}</sample>"#,
                        n % 2
                    )
                })
                .collect();
            format!(
                r#"<trace id="t1" recording="true" total="{total}" dropped="0" full="{full}">{signals}{samples}</trace>"#
            )
        };
        let with = |line: String, trace: String| {
            line.replace(
                r#"<trace id="t0" recording="false" total="0" dropped="0" full="true"/>"#,
                "",
            )
            .replace("<paint>", &format!("{trace}<paint>"))
        };
        assert!(
            fake.line(&with(frame_line(true, 1), trace(0, 3, true)))
                .await
        );
        assert!(
            fake.line(&with(frame_line(false, 2), trace(3, 5, false)))
                .await
        );
        sequence(&run, 2).await;
        let (_, _, whole) = run.record().unwrap();
        assert!(whole.full && whole.signals.len() == 1);
        assert_eq!(
            whole.samples.iter().map(|s| s.sample).collect::<Vec<_>>(),
            [0, 1, 2, 3, 4]
        );
        // Samples before 600 are gone: a contiguous tail is kept.
        assert!(
            fake.line(&with(frame_line(false, 3), trace(600, 700, false)))
                .await
        );
        sequence(&run, 3).await;
        let (_, _, whole) = run.record().unwrap();
        assert_eq!(
            (whole.dropped, whole.total, whole.samples.len()),
            (600, 700, 100)
        );
    }
}
