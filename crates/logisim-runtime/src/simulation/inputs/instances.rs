//! A child instance is wholly owned by the region containing its outer
//! terminals. Never use a definition name or a bare component id as its key.
use super::{
    Components, Control, InputCircuit, Line, LiveComponent, RawFrame, RawPaint, Result, protocol,
    samples::Sample,
};
use crate::{evaluation::InputLayout, simulation::model::ClockState};
use std::{collections::BTreeMap, str::Lines};

pub(super) type Views = BTreeMap<Vec<String>, (usize, String)>;

pub(super) struct Reader<'a> {
    pub lines: Lines<'a>,
    pub layout: Option<InputLayout>,
    pub loose: Option<RawPaint>,
    pub count: usize,
    pub views: Views,
}

impl Reader<'_> {
    pub fn frame(&mut self, tick: u64, circuit: &str, path: &[String]) -> Result<RawFrame> {
        Self::read(&mut self.lines, tick, circuit, path)
    }

    fn read(lines: &mut Lines<'_>, tick: u64, circuit: &str, path: &[String]) -> Result<RawFrame> {
        match protocol::parse(lines.next().ok_or("缺少输入画面")?)? {
            Line::Frame(frame)
                if frame.full
                    && frame.circuit == circuit
                    && frame.instance_path == path
                    && frame.clock.automatic
                    && crate::simulation::registry::frequency_in_range(frame.clock.frequency)
                        .is_ok()
                    && !frame.clock.pending
                    && !frame.clock.running
                    && !frame.clock.oscillating
                    && frame.clock.ticks == tick
                    && frame.clock.failure.is_none()
                    && frame.memory.is_none()
                    && frame.trace.as_ref().is_some_and(|t| {
                        t.full
                            && !t.recording
                            && t.total == 0
                            && t.dropped == 0
                            && t.samples.is_empty()
                            && t.signals.is_empty()
                    })
                    && frame.command_sequence == 0 =>
            {
                Ok(*frame)
            }
            _ => Err("输入画面不可用".to_string()),
        }
    }

    pub fn split(
        &mut self,
        parts: Vec<(String, LiveComponent)>,
        paint: RawPaint,
        clock: &ClockState,
    ) -> Result<Vec<Pictures>> {
        let (samples, loose) = Sample::split(self.layout.as_ref(), self.count, parts, paint)?;
        // A loose wire must keep its geometry and native color across
        // every input, clock phase and reset, including any junctions.
        if let Some(first) = &self.loose {
            if first.wires != loose.wires || first.dots != loose.dots {
                return Err("独立连线的画面发生变化".into());
            }
        } else {
            self.loose = Some(loose);
        }
        let mut regions = samples
            .into_iter()
            .map(|root| Pictures {
                root,
                views: BTreeMap::new(),
            })
            .collect::<Vec<_>>();
        for (path, (index, name)) in &self.views {
            let frame = Self::read(&mut self.lines, clock.ticks, name, path)?;
            if frame.clock != *clock {
                return Err("子电路时钟与根电路不同".into());
            }
            let child = Sample::whole(frame.components, frame.paint)?;
            regions[*index].views.insert(path.clone(), child);
        }
        Ok(regions)
    }
}

pub(super) struct Pictures {
    pub root: Sample,
    pub(super) views: BTreeMap<Vec<String>, Sample>,
}

fn components(levels: BTreeMap<String, Vec<String>>) -> Components {
    levels
        .into_iter()
        .map(|(id, ports)| {
            (
                id,
                LiveComponent {
                    display: None,
                    axes: None,
                    control: None,
                    input: None,
                    ports,
                },
            )
        })
        .collect()
}

impl Pictures {
    pub fn sheet(&self, path: &[String]) -> Option<&Sample> {
        if path.is_empty() {
            Some(&self.root)
        } else {
            self.views.get(path)
        }
    }

    pub fn verify(&self, circuit: &mut InputCircuit, index: usize) -> Result<Components> {
        let inputs = circuit
            .pins
            .iter()
            .map(|(id, pin)| (id.clone(), pin.level(index).to_owned()))
            .collect();
        let calculated = Self::calculate(circuit, index, &inputs)?;
        self.root.verify(&calculated.root.ports)?;
        if self.views.len() != calculated.views.len() {
            return Err("子电路实例数量不符".into());
        }
        for (path, sample) in calculated.views {
            self.views
                .get(&path)
                .ok_or("缺少子电路画面")?
                .verify(&sample.ports)?;
        }
        Ok(calculated.root.ports)
    }

    pub fn calculate(
        circuit: &mut InputCircuit,
        index: usize,
        inputs: &BTreeMap<String, String>,
    ) -> Result<Self> {
        let levels = circuit.evaluate(index, inputs)?;
        let mut root = components(levels.root);
        for id in &circuit.clocks {
            root.get_mut(id).ok_or("缺少时钟端口")?.control = Some(Control::Clock);
        }
        for (id, bits) in inputs {
            let part = root.get_mut(id).ok_or("缺少输入端口")?;
            part.control = Some(Control::Input);
            part.input = Some(bits.clone());
        }
        let mut result = Self {
            root: Sample {
                ports: root,
                ..Default::default()
            },
            views: BTreeMap::new(),
        };
        for (path, values) in levels.views {
            let mut child = components(values);
            // Paths are ordered with parents first. The child receives
            // the parent stimulus even if another driver shares its wire.
            let (instance, parent) = path.split_last().ok_or("缺少子电路路径")?;
            let outer = result
                .sheet(parent)
                .and_then(|sheet| sheet.ports.get(instance))
                .ok_or("缺少父电路实例")?;
            for (id, &index) in &circuit.views[&path].parent_ports {
                let value = outer.ports.get(index).ok_or("缺少父电路端口")?;
                let pin = child.get_mut(id).ok_or("缺少子电路输入")?;
                if !matches!(pin.ports.as_slice(), [wire] if wire.len() == value.len()) {
                    return Err("子电路输入端口不符".into());
                }
                pin.control = Some(Control::ParentInput);
                pin.input = Some(value.clone());
            }
            result.views.insert(
                path,
                Sample {
                    ports: child,
                    ..Default::default()
                },
            );
        }
        Ok(result)
    }

    pub fn compare(&self, other: &Self, values: bool) -> Result<()> {
        let check = |a: &Sample, b: &Sample| -> Result<()> {
            if !a.paint.same_geometry(&b.paint) {
                return Err("输入画面几何信息变化".into());
            }
            if values {
                a.compare(b)?;
            }
            Ok(())
        };
        check(&self.root, &other.root)?;
        for (path, child) in &self.views {
            check(child, other.views.get(path).ok_or("子电路画面不同")?)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loose_wires_and_dots_must_remain_unchanged() {
        let wire = [20, 0, 30, 0];
        let dot = [30, 0];
        let mut layout = InputLayout::default();
        layout.wires.insert(wire, None);
        layout.dots.insert(dot, None);
        let mut reader = Reader {
            layout: Some(layout),
            count: 1,
            views: Views::new(),
            lines: "".lines(),
            loose: None,
        };
        let clock = ClockState {
            ticks: 0,
            automatic: true,
            running: false,
            pending: false,
            frequency: 1.0,
            actual_frequency: 0.0,
            oscillating: false,
            failure: None,
        };
        let mut sample = |color, dots| {
            reader.split(
                Vec::new(),
                RawPaint {
                    wires: vec![(wire, color)],
                    dots,
                    ..RawPaint::default()
                },
                &clock,
            )
        };
        let frames = sample(1, vec![(dot, 1)]).unwrap();
        assert!(frames[0].root.paint.wires.is_empty());
        assert!(frames[0].root.paint.dots.is_empty());
        assert!(sample(1, vec![(dot, 1)]).is_ok());
        assert!(sample(2, vec![(dot, 1)]).is_err());
        assert!(sample(1, vec![(dot, 2)]).is_err());
        assert!(sample(1, vec![]).is_err());
    }
}
