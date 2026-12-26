//! Keep the original sampling boundaries even when several clock edges
//! share one picture. Only the run's existing TraceRing retains history.
use super::{Action, Command, Region};
use crate::simulation::{
    model::{TraceDelta, TraceKey, TraceSample, TraceSignal},
    run::SAMPLES,
};

struct Signal {
    region: usize,
    metadata: TraceSignal,
    path: Vec<String>,
}

impl Signal {
    fn select(regions: &[Region], path: &[String], key: &TraceKey) -> Option<Self> {
        let (region, source) = regions.iter().enumerate().find(|(_, r)| {
            r.pictures[0]
                .sheet(path)
                .is_some_and(|s| s.ports.contains_key(&key.component_id))
        })?;
        let mut width = None;
        for picture in &source.pictures {
            let component = picture.sheet(path)?.ports.get(&key.component_id)?;
            let bits = component.ports.get(key.port as usize)?;
            if !(1..=32).contains(&bits.len())
                || !bits.bytes().all(|b| matches!(b, b'0' | b'1' | b'x' | b'E'))
                || width.replace(bits.len()).is_some_and(|n| n != bits.len())
            {
                return None;
            }
        }
        Some(Self {
            region,
            path: path.into(),
            metadata: TraceSignal {
                id: format!("{}:{}", key.component_id, key.port),
                component_id: key.component_id.clone(),
                port: key.port,
                width: width? as u32,
            },
        })
    }

    fn value(&self, regions: &[Region], back: usize) -> String {
        let source = &regions[self.region];
        let index = earlier(source.index, source.circuit.period, back);
        source.pictures[source.picture_index(index)]
            .sheet(&self.path)
            .expect("checked trace instance")
            .ports[&self.metadata.component_id]
            .ports[self.metadata.port as usize]
            .clone()
    }
}

// No input changes during a batch. Stay within the current assignment
// while stepping back from the final settled phase, even at a wrap.
fn earlier(index: usize, period: usize, back: usize) -> usize {
    let phase = index % period;
    index - phase + (phase + period - back % period) % period
}

#[derive(Default)]
pub(super) struct Waveform {
    id: String,
    signals: Vec<Signal>,
    recording: bool,
    total: u64,
}

impl Waveform {
    pub fn path(&self) -> Option<&[String]> {
        self.signals.first().map(|signal| signal.path.as_slice())
    }

    pub fn clear(&mut self) -> TraceDelta {
        *self = Self {
            id: uuid::Uuid::new_v4().to_string(),
            ..Self::default()
        };
        self.delta(true, Vec::new())
    }

    pub fn start(
        &mut self,
        regions: &[Region],
        path: &[String],
        keys: &[TraceKey],
        tick: u64,
    ) -> Option<TraceDelta> {
        if keys.len() > 32 {
            return None;
        }
        if keys.is_empty() {
            return Some(self.clear());
        }
        // Validate before changing the current selection. On rejection
        // the original runtime must still see the previous waveform.
        let mut signals = Vec::with_capacity(keys.len());
        for (i, key) in keys.iter().enumerate() {
            if keys[..i].contains(key) {
                return None;
            }
            signals.push(Signal::select(regions, path, key)?);
        }
        self.id = uuid::Uuid::new_v4().to_string();
        self.signals = signals;
        self.recording = true;
        self.total = 0;
        let sample = self.sample(regions, tick, "start", 0);
        Some(self.delta(true, vec![sample]))
    }

    pub fn reset(&mut self, regions: &[Region]) -> TraceDelta {
        self.id = uuid::Uuid::new_v4().to_string();
        self.total = 0;
        let samples = if self.recording {
            vec![self.sample(regions, 0, "reset", 0)]
        } else {
            Vec::new()
        };
        self.delta(true, samples)
    }

    pub fn stop(&mut self) -> Option<TraceDelta> {
        if !self.recording {
            return None;
        }
        self.recording = false;
        Some(self.delta(false, Vec::new()))
    }

    pub fn capture(
        &mut self,
        regions: &[Region],
        before: u64,
        action: &Action,
    ) -> Option<TraceDelta> {
        if !self.recording {
            return None;
        }
        let cause = match action {
            Action::Command(Command::Tick) | Action::Elapsed(_) => "tick",
            Action::Command(Command::Poke { .. }) => "poke",
            Action::Command(Command::Input { .. } | Command::Drive { .. }) => "input",
            Action::Vector(_) => "inputs",
            _ => return None,
        };
        let ticks = action.ticks();
        let end = before + ticks as u64;
        let samples = (0..ticks.max(1))
            .rev()
            .map(|back| self.sample(regions, end - back as u64, cause, back))
            .collect();
        Some(self.delta(false, samples))
    }

    fn sample(&mut self, regions: &[Region], tick: u64, cause: &str, back: usize) -> TraceSample {
        let sample = self.total;
        self.total += 1;
        TraceSample {
            sample,
            tick,
            cause: cause.into(),
            values: self
                .signals
                .iter()
                .map(|s| s.value(regions, back))
                .collect(),
        }
    }

    fn delta(&self, full: bool, samples: Vec<TraceSample>) -> TraceDelta {
        TraceDelta {
            id: self.id.clone(),
            recording: self.recording,
            total: self.total,
            dropped: self.total.saturating_sub(SAMPLES as u64),
            full,
            signals: if full {
                self.signals.iter().map(|s| s.metadata.clone()).collect()
            } else {
                Vec::new()
            },
            samples,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_edge_uses_the_same_input_vector_across_periods() {
        for period in [1, 2, 3, 4, 7, 12, 32] {
            for assignment in [0, 1, 2, 17] {
                let base = period * assignment;
                for first in 0..period {
                    for ticks in [1, 2, period, period + 1, 410] {
                        let end = base + (first + ticks) % period;
                        for edge in 1..=ticks {
                            assert_eq!(
                                earlier(end, period, ticks - edge),
                                base + (first + edge) % period
                            );
                        }
                    }
                }
            }
        }
    }
}
