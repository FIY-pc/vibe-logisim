//! Start from an immutable document, without a process, an exported
//! netlist or a cache of pictures from the compatibility runtime.
use super::{
    ClockState, InputCircuit, Inputs, Pictures, RawFrame, RawPaint, Region, Result, Revision,
    Timing, Views, Waveform, samples::Sample,
};
use crate::{
    builtin::{Library, Part, color},
    simulation::paint::{Drawing, rgba},
};
use serde_json::value::to_raw_value;
use std::{collections::BTreeMap, sync::Arc, time::Instant};

/// Local drawings are produced for the current input only. Keep the phases
/// of that assignment for waveform sampling across a batch of clock edges.
#[derive(Default)]
pub(super) struct Scene {
    root: Layer,
    views: BTreeMap<Vec<String>, Arc<Layer>>,
}

#[derive(Default)]
struct Layer {
    parts: BTreeMap<String, (Part, Vec<u32>)>,
    wires: Vec<([i32; 4], u32)>,
    dots: Vec<([i32; 2], u32)>,
}

impl Layer {
    fn size(&self) -> usize {
        self.parts.len() + self.wires.len() + self.dots.len()
    }

    fn draw(&self, sample: &mut Sample) -> Result<()> {
        if sample.ports.len() != self.parts.len() {
            return Err("电路与元件不匹配".into());
        }
        let mut colors = BTreeMap::new();
        for (id, live) in &sample.ports {
            let (part, nets) = self.parts.get(id).ok_or("缺少元件")?;
            if nets.len() != live.ports.len() {
                return Err("端口数量不一致".into());
            }
            for (&net, level) in nets.iter().zip(&live.ports) {
                if colors
                    .insert(net, level.as_str())
                    .is_some_and(|other| other != level)
                {
                    return Err("同一网络的端口值不一致".into());
                }
            }
            let (ops, _) = part.drawing(&live.ports, live.input.as_deref());
            let ops = ops
                .iter()
                .map(to_raw_value)
                .collect::<serde_json::Result<_>>()
                .map_err(|e| e.to_string())?;
            sample
                .paint
                .components
                .push(Drawing(vec![id.clone()], Arc::new(ops)));
        }
        let fill = |net| rgba(color(colors.get(&net).copied().unwrap_or("-")));
        for &(wire, net) in &self.wires {
            sample.paint.wires.push((wire, fill(net)?));
        }
        for &(point, net) in &self.dots {
            sample.paint.dots.push((point, fill(net)?));
        }
        Ok(())
    }
}

impl Scene {
    pub fn pin_bit(&self, id: &str, bounds: [i32; 4], x: i32, y: i32) -> Option<usize> {
        self.root.parts.get(id)?.0.pin_bit(bounds, x, y)
    }
    pub fn draw(
        &self,
        circuit: &mut InputCircuit,
        inputs: &BTreeMap<String, String>,
    ) -> Result<Vec<Pictures>> {
        (0..circuit.period)
            .map(|index| {
                let mut pictures = Pictures::calculate(circuit, index, inputs)?;
                self.root.draw(&mut pictures.root)?;
                for (path, sample) in &mut pictures.views {
                    self.views
                        .get(path)
                        .ok_or("找不到子电路画面")?
                        .draw(sample)?;
                }
                Ok(pictures)
            })
            .collect()
    }
}

impl Inputs {
    pub(in crate::simulation) async fn builtin(
        revision: &Revision,
        root: &str,
        frequency: f64,
        pins: Option<&BTreeMap<String, String>>,
    ) -> Result<(Self, RawFrame)> {
        let revision = revision.clone();
        let name = root.to_string();
        let pins = pins.cloned().unwrap_or_default();
        tokio::task::spawn_blocking(move || Self::load(&revision, name, frequency, pins))
            .await
            .map_err(|_| "未能启动内置仿真")?
    }

    fn load(
        revision: &Revision,
        root: String,
        frequency: f64,
        mut pins: BTreeMap<String, String>,
    ) -> Result<(Self, RawFrame)> {
        let start = Instant::now();
        let design = Library::simulation(revision, &root)?;
        let plan = InputCircuit::builtin(&design)?;
        let (sheet, mut nets) = design.root;
        let mut children = BTreeMap::new();
        for (name, (child, mut nets)) in design.children {
            let mut layer = Layer {
                wires: nets.paint,
                dots: nets.dots.into_iter().collect(),
                ..Default::default()
            };
            for (id, part) in child.parts {
                let ports = nets.ports.remove(&id).ok_or("缺少子电路网络")?;
                layer.parts.insert(id, (part, ports));
            }
            children.insert(name, Arc::new(layer));
        }
        let layout = plan.layout.ok_or("缺少网络分组")?;
        let mut scenes: Vec<_> = (0..plan.circuits.len()).map(|_| Scene::default()).collect();
        let mut owners = BTreeMap::new();
        for (id, part) in sheet.parts {
            let i = *layout.components.get(&id).ok_or("元件未分组")?;
            let ports = nets.ports.remove(&id).ok_or("缺少网络")?;
            owners.extend(ports.iter().map(|&net| (net, i)));
            scenes[i].root.parts.insert(id, (part, ports));
        }
        let mut loose = RawPaint::default();
        let isolated = rgba(color("-"))?;
        for (line, net) in nets.paint {
            if let Some(&i) = owners.get(&net) {
                scenes[i].root.wires.push((line, net));
            } else {
                loose.wires.push((line, isolated));
            }
        }
        for (p, net) in nets.dots {
            if let Some(&i) = owners.get(&net) {
                scenes[i].root.dots.push((p, net));
            } else {
                loose.dots.push((p, isolated));
            }
        }
        let mut regions = Vec::with_capacity(scenes.len());
        let mut timed = Vec::new();
        let mut pin_regions = BTreeMap::new();
        let mut budget = 65536;
        let mut views = Views::new();
        for (i, (mut circuit, mut scene)) in plan.circuits.into_iter().zip(scenes).enumerate() {
            let mut size = scene.root.size();
            for (path, view) in &circuit.views {
                let layer = children.get(&view.name).ok_or("缺少子电路定义")?;
                size += layer.size();
                scene.views.insert(path.clone(), layer.clone());
                if views.insert(path.clone(), (i, view.name.clone())).is_some() {
                    return Err("子电路路径重复".into());
                }
            }
            budget = usize::checked_sub(budget, circuit.period.saturating_mul(size))
                .ok_or("时钟画面超出内置仿真范围")?;
            if circuit.period > 1 {
                timed.push(i);
            }
            let mut levels = BTreeMap::new();
            for (id, pin) in &circuit.pins {
                pin_regions.insert(id.clone(), i);
                let bits = if let Some(value) = pins.remove(id) {
                    pin.stimulus(&value).ok_or("无法恢复输入值")?
                } else {
                    pin.initial()
                };
                levels.insert(id.clone(), bits);
            }
            let pictures = scene.draw(&mut circuit, &levels)?;
            regions.push(Region {
                circuit,
                pictures,
                index: 0,
                reset_index: 0,
                local: Some(Box::new(scene)),
            });
        }
        if !pins.is_empty() {
            return Err("输入引脚已更改，无法恢复输入值".into());
        }
        let mut inputs = Self {
            period: plan.period,
            regions,
            pin_regions,
            timed,
            playback: None,
            root,
            views,
            loose,
            waveform: Waveform::default(),
            panel: None,
            resume_trace: true,
            resume_reset: true,
            path: Vec::new(),
            mirror: None,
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
            sequence: 0,
            digest: String::new(),
        };
        let (components, paint) = inputs.picture(&[]).ok_or("无法显示初始画面")?;
        let first = RawFrame {
            peripheral: Default::default(),
            root_circuit: None,
            mirror: None,
            full: true,
            circuit: inputs.root.clone(),
            instance_path: vec![],
            command_sequence: 0,
            clock: inputs.clock.clone(),
            components,
            paint,
            memory: None,
            trace_hidden: false,
            trace: Some(inputs.waveform.clear()),
            timing: Timing {
                capture_ms: start.elapsed().as_secs_f64() * 1000.,
                encode_ms: 0.,
            },
        };
        Ok((inputs, first))
    }
}
