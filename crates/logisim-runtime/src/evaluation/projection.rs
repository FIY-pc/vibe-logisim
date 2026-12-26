//! Compile an electrical copy, never an import/export of the user's drawing.
//! Network::compile joins wire ends to through-segments. In the original
//! runtime a single split at a crossing may already have been *merged*.
//! Keep each component apart and use private tunnel labels for the actual
//! bit nets. Check the resulting driver of every input bit before execution.
use super::{
    Plan, Result,
    hierarchy::{Element, Expanded},
    terminals::{Driver, Drives},
    timing::{Stimulus, Timing},
};
use logisim_core::{Arithmetic, Bit, Circuit, Component, Kind, Point};
use logisim_sim::combinational::{BoundaryReason, CompiledCircuit, Port, Source};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct Wiring<'a> {
    circuit: Circuit,
    labels: BTreeMap<&'a [u32], String>,
    split: BTreeSet<&'a [u32]>,
    next_x: i32,
}
impl<'a> Wiring<'a> {
    fn new(parts: &'a [Element<'_>]) -> Self {
        // Whole buses only need one common label. Insert splitters where
        // a bit also occurs at a different offset or in a different bus.
        let mut wiring = Self::default();
        let mut owners = BTreeMap::new();
        for end in parts.iter().flat_map(|p| &p.ends) {
            let bus = end.bits.as_slice();
            for (offset, &bit) in bus.iter().enumerate() {
                if let Some((other, index)) = owners.insert(bit, (bus, offset))
                    && (index != offset || bus != other)
                {
                    wiring.split.insert(bus);
                    wiring.split.insert(other);
                }
            }
        }
        wiring
    }

    fn position(&mut self) -> Point {
        self.next_x -= 1024;
        Point::new(self.next_x, 0)
    }

    fn tunnel(&mut self, at: Point, width: u8, label: String) {
        let mut tunnel = Component::new(Kind::Tunnel, at);
        tunnel.bits = width;
        tunnel.label = label;
        self.circuit.add_component(tunnel);
    }

    fn attach(&mut self, point: Point, bits: &'a [u32]) {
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
            if self.split.contains(bits) {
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
            }
            self.labels.insert(bits, label.clone());
            label
        };
        self.tunnel(point, width, label);
    }
}

pub(super) enum Mode {
    Isolated,
    // Every visible and internal port must match the original simulator
    // for every input assignment and phase before this plan can be used.
    Interactive,
}

pub(super) fn compile(expanded: Expanded<'_>, mode: Mode) -> Result<Plan> {
    let parts = &expanded.elements;
    let mut wiring = Wiring::new(parts);
    let mut inputs = BTreeMap::new();
    let mut outputs = BTreeMap::new();
    let mut names = BTreeSet::new();
    let mut drives = Drives::default();
    let mut reads = BTreeMap::<Port, &[u32]>::new();
    let mut logic = BTreeSet::new();
    let mut optional = BTreeSet::new();
    let mut constants = BTreeMap::new();
    let mut ids = Vec::with_capacity(parts.len());
    for part in parts {
        let component = &part.component;
        let points = component.ports();
        if points.len() != part.ends.len() {
            return Err("元件端口数量不同".into());
        }
        let id = wiring.circuit.add_component(component.clone());
        ids.push(id);
        match component.kind {
            Kind::Constant => constants.insert(id, component.constant),
            Kind::Power => constants.insert(id, u32::MAX),
            Kind::Ground => constants.insert(id, 0),
            _ => None,
        };
        if component.kind == Kind::Pin {
            if component.label.is_empty() || !names.insert(component.label.clone()) {
                return Err("引脚需要唯一的标签".into());
            }
            if component.output {
                outputs.insert(component.label.clone(), &part.ends[0].bits);
            } else {
                inputs.insert(component.label.clone(), (id, component.bits));
            }
        } else if !component.kind.is_sequential() {
            logic.insert(id);
        }
        for (i, (&point, end)) in points.iter().zip(&part.ends).enumerate() {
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
                    drives.add(net, source);
                }
            } else if component.kind != Kind::Pin && !component.kind.is_sequential() {
                if (component.kind == Kind::Rom && i == 2)
                    || (i == 3
                        && matches!(
                            component.kind,
                            Kind::Arithmetic(
                                Arithmetic::Adder
                                    | Arithmetic::Subtractor
                                    | Arithmetic::Multiplier
                                    | Arithmetic::Divider
                            )
                        ))
                {
                    optional.insert(port);
                }
                reads.insert(port, &end.bits);
            }
            wiring.attach(point, &end.bits);
        }
    }

    let mut disabled = BTreeMap::new();
    let mut rom_inputs = BTreeSet::new();
    for (part, &id) in parts.iter().zip(&ids) {
        if part.component.kind.is_controlled() {
            // Direction, width and port count have been checked above.
            let control = drives
                .single
                .get(&part.ends[2].bits[0])
                .ok_or("三态使能端悬空")?;
            let off = if part.component.bus.negate_control {
                Bit::One
            } else {
                Bit::Zero
            };
            disabled.insert(id, (*control, off));
        } else if part.component.kind == Kind::Rom {
            for net in &part.ends[1].bits {
                rom_inputs.insert(*drives.single.get(net).ok_or("ROM 地址悬空或有多路驱动")?);
            }
            let control = match drives.driver(&part.ends[2].bits[0]) {
                Driver::Floating => continue, // An unconnected select enables the ROM.
                Driver::Shared(_) => return Err("ROM 片选有多路驱动".into()),
                Driver::Single(source) => source,
            };
            let high = part.component.memory.select_high;
            if constants
                .get(&control.port.0)
                .is_some_and(|level| ((level >> control.bit) & 1 != 0) == high)
            {
                continue;
            }
            rom_inputs.insert(control);
            disabled.insert(id, (control, if high { Bit::Zero } else { Bit::One }));
        }
    }
    // Child boundaries, controls and storage inputs all count as loads.
    // In particular a multiply driven carry must not look like a missing
    // (optional) carry when checking the compiled arithmetic below.
    if drives.has_shared() || !disabled.is_empty() {
        for net in parts
            .iter()
            .filter(|p| p.component.kind != Kind::Pin)
            .flat_map(|p| &p.ends)
            .filter(|e| e.direction == "input")
            .flat_map(|e| &e.bits)
        {
            if matches!(mode, Mode::Interactive) {
                // Bound source expansion before the compiled graph builds
                // a dependency for each driver at each consumer.
                if drives.sources(net).len() > 32 {
                    return Err("同一位上的驱动过多".into());
                }
                continue;
            }
            match drives.driver(net) {
                Driver::Shared(_) => return Err("多驱动信号接入其他逻辑，需要原版仿真".into()),
                Driver::Single(source) if disabled.contains_key(&source.port.0) => {
                    return Err("三态输出接入其他逻辑，需要原版仿真".into());
                }
                _ => (),
            }
        }
    }

    let compiled = CompiledCircuit::new(&wiring.circuit);
    let analysis = compiled.analysis();
    if analysis.boundaries.iter().any(|b| {
        !matches!(
            b.reason,
            BoundaryReason::ExternalInput | BoundaryReason::State
        )
    }) {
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
            // A floating carry/borrow or high operand contributes zero.
            // A floating ROM select leaves it active. Never fill a partial bus.
            if optional.contains(&input.port)
                && bits.iter().all(|bit| !drives.single.contains_key(bit))
                && input.bits.iter().all(|bit| bit.sources.is_empty())
            {
                continue;
            }
            for (net, bit) in bits.iter().zip(&input.bits) {
                let sources = drives.sources(net);
                if sources.is_empty() {
                    return Err("逻辑输入悬空".into());
                }
                if bit.pull != Bit::Unknown || bit.sources.as_slice() != sources {
                    return Err("计算图位连接不同".into());
                }
            }
        }
    }
    if !logic.is_empty() || !reads.is_empty() {
        return Err("计算图缺少元件或端口".into());
    }
    let outputs = outputs
        .into_iter()
        .map(|(name, bits)| (name, bits.iter().map(|bit| drives.driver(bit)).collect()))
        .collect();
    let timing = Timing::check(parts, &ids, &drives.single, Stimulus::Individual)?;
    let batch_error = if timing.stateful {
        Timing::check(parts, &ids, &drives.single, Stimulus::Batch).err()
    } else {
        None
    };
    super::timing::check_propagation(parts, &ids, &compiled)?;
    Ok(Plan {
        compiled,
        circuit: wiring.circuit,
        timing,
        batch_error,
        ports: expanded.ports,
        drives,
        disabled,
        rom_inputs: rom_inputs.into_iter().collect(),
        roms: expanded
            .roms
            .into_iter()
            .map(|(name, i)| (name, ids[i]))
            .collect(),
        inputs,
        outputs,
    })
}
