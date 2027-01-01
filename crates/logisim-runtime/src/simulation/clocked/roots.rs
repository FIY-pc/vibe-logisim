//! A pane shows either a path in the launched circuit or an independent
//! circuit. Only the latter owns separate memory and oscillator phases.
use super::{Action, Circuit, Clocked, Code, Session, SimError, failure, view};
use crate::simulation::{inputs::Inputs, registry::Resume, run::Run};
use std::collections::BTreeMap;

pub(super) const LAUNCH: usize = 0;

pub(super) struct Machine {
    pub(super) sim: Clocked,
    pub(super) windows: view::Windows,
}

impl Machine {
    pub(super) fn new(sim: Clocked) -> Self {
        Self {
            sim,
            windows: view::Windows::default(),
        }
    }
}

impl Session {
    // Keep the inexpensive, region-local evaluator until the first request
    // for a separate circuit or a panel. Only that evaluator may be resumed from pins:
    // a machine with storage is kept alive instead, including when hidden.
    pub(in crate::simulation) async fn extend(
        start: &Resume,
        inputs: &Inputs,
        run: &Run,
        action: &Action,
    ) -> Result<Self, SimError> {
        let phase = inputs.phase().ok_or_else(super::compatibility)?;
        let source = start.revision.clone();
        let bank = start.bank.clone();
        let root = run.info().root_circuit;
        let pins = inputs.pins();
        let frequency = inputs.clock.frequency;
        let mut session = tokio::task::spawn_blocking(move || {
            let mut sim = Clocked::for_simulation(&source, &root, bank.as_deref(), &pins)
                .map_err(|error| split_error(&root, error))?;
            for _ in 0..phase {
                sim.tick().map_err(|reason| {
                    split_error(
                        &root,
                        SimError::new(Code::InputNotOperable).with_message(reason),
                    )
                })?;
            }
            Ok::<_, SimError>(Self::new(sim, frequency, source, bank))
        })
        .await
        .map_err(|_| super::compatibility())??;
        if !inputs.agrees(&session.machines[LAUNCH].sim) {
            return Err(super::compatibility());
        }
        session.open_root(action).await?;
        session.sequence = inputs.sequence;
        session.clock = inputs.clock.clone();
        session.running(inputs.clock.running);
        session.path.clone_from(&inputs.path);
        session.mirror = inputs.mirror.as_ref().map(|path| (LAUNCH, path.clone()));
        session.trace = super::trace::Trace::resume(
            inputs.hidden_trace_path().unwrap_or(&inputs.path),
            run.waveform(),
        );
        session.apply(action, run.circuits())?;
        Ok(session)
    }

    pub(super) fn find_root(&self, name: &str) -> Option<usize> {
        self.machines
            .iter()
            .position(|machine| machine.sim.sheet_name(&[]) == Some(name))
    }

    pub(super) fn alternate(&self, index: usize) -> Option<String> {
        if index == LAUNCH {
            return None;
        }
        self.machines[index].sim.sheet_name(&[]).map(str::to_owned)
    }

    // Never speculate about the other definitions at start. Like the original
    // runtime, initialize a disconnected root at power on when first shown,
    // even if the launch clock is already at T100. The registry guards revision
    // and library identity before handing us a new view.
    pub(in crate::simulation) async fn open_root(
        &mut self,
        action: &Action,
    ) -> Result<(), SimError> {
        let Action::Independent { root, .. } = action else {
            return Ok(());
        };
        if self.find_root(root).is_some() {
            return Ok(());
        }
        let sim = Self::compile_root(self.source.clone(), root, self.bank.clone()).await?;
        self.machines.push(Machine::new(sim));
        Ok(())
    }

    pub(in crate::simulation) async fn compile_root(
        revision: vibe_circuit_document::Revision,
        root: &str,
        bank: Option<String>,
    ) -> Result<Clocked, SimError> {
        let name = root.to_owned();
        let result = tokio::task::spawn_blocking(move || {
            Clocked::for_simulation(&revision, &name, bank.as_deref(), &BTreeMap::new())
        })
        .await
        .map_err(|_| {
            SimError::new(Code::InputNotOperable).with_message("无法打开这张电路，当前仿真已保留。")
        })?;
        result.map_err(|error| split_error(root, error))
    }

    pub(super) fn refresh_active(&mut self) {
        // The launch root also drives panels when neither pane shows it.
        self.active.clear();
        self.active.push(LAUNCH);
        if self.focus != LAUNCH {
            self.active.push(self.focus);
        }
        if let Some((root, _)) = &self.mirror
            && !self.active.contains(root)
        {
            self.active.push(*root);
        }
    }

    fn moved(&mut self) {
        // Focus swaps send two requests. While both panes temporarily show
        // the same instance keep the prior roots ticking, as CircuitSession does.
        if !self
            .mirror
            .as_ref()
            .is_some_and(|(r, p)| *r == self.focus && p == &self.path)
        {
            self.refresh_active();
        }
    }

    pub(super) fn show_mirror(
        &mut self,
        sheets: &[Circuit],
        root: usize,
        path: Option<&[String]>,
    ) -> Result<(), SimError> {
        if let Some(path) = path {
            self.sheet(sheets, root, path)?;
        }
        self.mirror = path.map(|p| (root, p.to_vec()));
        self.moved();
        self.mirror_full = true;
        Ok(())
    }

    pub(super) fn focus_on(
        &mut self,
        sheets: &[Circuit],
        root: usize,
        path: &[String],
        keep_trace: bool,
    ) -> Result<(), SimError> {
        self.sheet(sheets, root, path)?;
        for id in std::mem::take(&mut self.held) {
            self.machines[self.focus]
                .sim
                .button(&self.path, &id, false)
                .map_err(failure)?;
            self.capture("button");
        }
        if !self.held_mice.is_empty() {
            let releases = std::mem::take(&mut self.held_mice)
                .into_values()
                .flatten()
                .map(|port| port.release());
            self.machines[self.focus]
                .sim
                .set_drives(releases)
                .map_err(failure)?;
            self.capture("input");
        }
        self.focus = root;
        self.path = path.to_vec();
        self.moved();
        if !keep_trace {
            self.trace.start(&self.machines[root].sim, path, &[])?;
            self.trace_root = root;
        }
        self.page = None;
        self.full = true;
        Ok(())
    }
}

fn split_error(root: &str, error: SimError) -> SimError {
    let cause = super::explain(root, error.message.trim_end_matches('。'));
    error.with_message(format!("{cause}。当前仿真已保留。"))
}
