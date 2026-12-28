//! Sample every settled state even when the screen skips intermediate ticks.
//! Only the run's TraceRing keeps samples after publication.
use super::{Clocked, Code, SimError};
use crate::simulation::{
    model::{TraceDelta, TraceKey, TraceSample, TraceSignal},
    run::SAMPLES,
};

#[derive(Default)]
pub(super) struct Trace {
    id: String,
    signals: Vec<TraceSignal>,
    path: Vec<String>,
    recording: bool,
    total: u64,
    pending: Vec<TraceSample>,
    full: bool,
    changed: bool,
}

impl Trace {
    pub(super) fn hidden(&self, different_root: bool, path: &[String]) -> bool {
        !self.signals.is_empty() && (different_root || self.path != path)
    }

    pub(super) fn affected(&self, change: &super::OutputChange) -> bool {
        self.signals
            .iter()
            .any(|s| change.affects(&self.path, &s.component_id, s.port as usize))
    }

    // The run's ring already owns the samples. Keep appending to it.
    pub(super) fn resume(path: &[String], trace: TraceDelta) -> Self {
        Self {
            id: trace.id,
            recording: trace.recording,
            signals: trace.signals,
            total: trace.total,
            path: path.to_vec(),
            ..Self::default()
        }
    }

    pub fn reset(&mut self) {
        self.id = uuid::Uuid::new_v4().to_string();
        self.total = 0;
        self.pending.clear();
        self.full = true;
    }

    pub fn start(
        &mut self,
        sim: &Clocked,
        path: &[String],
        keys: &[TraceKey],
    ) -> Result<(), SimError> {
        if keys.len() > 32 {
            return Err(Code::TraceLimit.into());
        }
        let mut signals = Vec::with_capacity(keys.len());
        for (i, key) in keys.iter().enumerate() {
            if keys[..i].contains(key) {
                return Err(Code::TracePort.into());
            }
            let width = sim
                .port(path, &key.component_id, key.port as usize)
                .ok_or(Code::TracePort)?
                .width();
            signals.push(TraceSignal {
                id: format!("{}:{}", key.component_id, key.port),
                component_id: key.component_id.clone(),
                port: key.port,
                width: u32::from(width),
            });
        }
        self.reset();
        self.path = path.to_vec();
        self.signals = signals;
        self.recording = !keys.is_empty();
        Ok(())
    }

    pub fn stop(&mut self) {
        self.recording = false;
        self.changed = true;
    }

    pub fn sample(&mut self, sim: &Clocked, tick: u64, cause: &str) {
        if !self.recording {
            return;
        }
        self.pending.push(TraceSample {
            sample: self.total,
            tick,
            cause: cause.into(),
            values: self
                .signals
                .iter()
                .map(|s| {
                    sim.port(&self.path, &s.component_id, s.port as usize)
                        .expect("trace validated on immutable instance")
                        .binary()
                        .replace('X', "x")
                })
                .collect(),
        });
        self.total += 1;
    }

    pub fn take(&mut self) -> Option<TraceDelta> {
        if !self.full && !self.changed && self.pending.is_empty() {
            return None;
        }
        self.changed = false;
        let full = std::mem::take(&mut self.full);
        Some(TraceDelta {
            id: self.id.clone(),
            recording: self.recording,
            total: self.total,
            dropped: self.total.saturating_sub(SAMPLES as u64),
            full,
            signals: if full { self.signals.clone() } else { vec![] },
            samples: std::mem::take(&mut self.pending),
        })
    }
}
