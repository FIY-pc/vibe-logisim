//! Compile an electrical copy, never an import/export of the user's drawing.
//! Network::compile joins wire ends to through-segments. In the original
//! runtime a single split at a crossing may already have been *merged*.
//! Keep each component apart and use private tunnel labels for the actual
//! bit nets. Check the resulting driver of every input bit before execution.
use super::{Plan, Result, model::Part};
use logisim_core::{Circuit, Component, Kind, Point};
use logisim_sim::combinational::{BoundaryReason, CompiledCircuit, Port, Source};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct Wiring {
    circuit: Circuit,
    labels: BTreeMap<Vec<u32>, String>,
    next_x: i32,
}
impl Wiring {
    fn position(&mut self) -> Point {
        self.next_x += 1024;
        Point::new(self.next_x, 0)
    }

    fn tunnel(&mut self, at: Point, width: u8, label: String) {
        let mut tunnel = Component::new(Kind::Tunnel, at);
        tunnel.bits = width;
        tunnel.label = label;
        self.circuit.add_component(tunnel);
    }

    fn attach(&mut self, point: Point, bits: &[u32]) {
        if let [net] = bits {
            self.tunnel(point, 1, format!("n{net}"));
            return;
        }
        let width = bits.len() as u8;
        let label = if let Some(label) = self.labels.get(bits) {
            label.clone()
        } else {
            // One canonical splitter per distinct ordered bus. A reversed,
            // repeated or sliced bit can be shared across several buses.
            let label = format!("b{}", self.labels.len());
            let mut splitter = Component::new(Kind::Splitter, self.position());
            splitter.bits = width;
            splitter.splitter.fanout = width;
            splitter.splitter.distribute(width, false);
            let ports = splitter.ports();
            self.circuit.add_component(splitter);
            self.tunnel(ports[0], width, label.clone());
            for (&net, &port) in bits.iter().zip(&ports[1..]) {
                self.tunnel(port, 1, format!("n{net}"));
            }
            self.labels.insert(bits.to_vec(), label.clone());
            label
        };
        self.tunnel(point, width, label);
    }
}

pub(super) fn compile(parts: &[Part]) -> Result<Plan> {
    let mut wiring = Wiring::default();
    let mut inputs = BTreeMap::new();
    let mut outputs = BTreeMap::new();
    let mut names = BTreeSet::new();
    let mut drives = BTreeMap::new();
    let mut reads = BTreeMap::<Port, &[u32]>::new();
    let mut logic = BTreeSet::new();
    let mut budget = 65_536usize;
    if parts.len() > 8192 {
        return Err("电路超出加速范围".into());
    }
    for part in parts {
        let Some(component) = part.component(wiring.position())? else {
            continue;
        };
        let points = component.ports();
        if points.len() != part.ends.len() {
            return Err("元件端口数量不同".into());
        }
        let id = wiring.circuit.add_component(component.clone());
        if component.kind == Kind::Pin {
            if component.label.is_empty() || !names.insert(component.label.clone()) {
                return Err("引脚需要唯一的标签".into());
            }
            if component.output {
                outputs.insert(component.label.clone(), &part.ends[0].bits);
            } else {
                inputs.insert(component.label.clone(), (id, component.bits));
            }
        } else {
            logic.insert(id);
        }
        for (i, (&point, end)) in points.iter().zip(&part.ends).enumerate() {
            budget = budget
                .checked_sub(end.bits.len())
                .ok_or("电路位数超出加速范围")?;
            let driver = component.drives_port(i);
            if end.direction != if driver { "output" } else { "input" }
                || component.port_width(i).map(usize::from) != Some(end.bits.len())
                || !(1..=32).contains(&end.bits.len())
            {
                return Err(format!("{} 的端口方向或位宽不匹配", part.name));
            }
            let port = (id, i);
            if driver {
                for (bit, &net) in end.bits.iter().enumerate() {
                    let source = Source {
                        port,
                        bit: bit as u8,
                    };
                    if drives.insert(net, source).is_some() {
                        return Err("同一位有多个驱动端".into());
                    }
                }
            } else if component.kind != Kind::Pin {
                reads.insert(port, &end.bits);
            }
            wiring.attach(point, &end.bits);
        }
    }

    let compiled = CompiledCircuit::new(&wiring.circuit);
    let analysis = compiled.analysis();
    if analysis
        .boundaries
        .iter()
        .any(|b| b.reason != BoundaryReason::ExternalInput)
    {
        return Err("反馈或有状态元件需要原版仿真".into());
    }
    for node in analysis.regions.iter().flat_map(|r| &r.nodes) {
        if !logic.remove(&node.component) {
            return Err("计算图中出现额外元件".into());
        }
        for input in &node.inputs {
            let bits = reads.remove(&input.port).ok_or("计算图中出现额外端口")?;
            if bits.len() != input.bits.len() {
                return Err("计算图位宽不同".into());
            }
            for (net, bit) in bits.iter().zip(&input.bits) {
                let source = drives.get(net).ok_or("逻辑输入悬空")?;
                if bit.sources.as_slice() != [*source] {
                    return Err("计算图位连接不同".into());
                }
            }
        }
    }
    if !logic.is_empty() || !reads.is_empty() {
        return Err("计算图缺少元件或端口".into());
    }
    // Output pins observe a resolved net. Only single-driver nets reach
    // here. A bare output has no driver and must stay unknown.
    let outputs = outputs
        .into_iter()
        .map(|(name, bits)| {
            (
                name,
                bits.iter().map(|bit| drives.get(bit).copied()).collect(),
            )
        })
        .collect();
    Ok(Plan {
        compiled,
        inputs,
        outputs,
    })
}
