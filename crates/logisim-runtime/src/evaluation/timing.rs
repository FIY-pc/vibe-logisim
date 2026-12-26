//! The compiled simulator samples simultaneous edges after settling the
//! combinational logic. An ITA propagation delay can change the answer if a
//! stimulus also reaches the sampling clock. Admit only a direct, common
//! clock with the same number of instance crossings to each storage element.
use super::{Result, hierarchy::Element};
use logisim_core::{Arithmetic, Id, Kind};
use logisim_sim::{
    Simulator,
    combinational::{CompiledCircuit, Port, Source},
};
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Timing {
    pub stateful: bool,
    pub clock_pin: Option<Id>,
    // State inputs are boundaries, not expression inputs. Check them on
    // the synchronized network in addition to the compiled expression DAG.
    connections: Vec<(Port, Port)>,
}

fn clock_port(kind: Kind) -> Option<usize> {
    match kind {
        Kind::Ram => Some(4),
        k if k.is_storage() => Some(2),
        _ => None,
    }
}

/// An individual event settles after one assignment. A batch may change a
/// clock pin and data together, before either has propagated.
#[derive(Clone, Copy)]
pub(super) enum Stimulus {
    Individual,
    Batch,
}

impl Timing {
    pub fn check(
        parts: &[Element<'_>],
        ids: &[Id],
        drives: &BTreeMap<u32, Source>,
        stimulus: Stimulus,
    ) -> Result<Self> {
        let mut timing = Self::default();
        if !parts
            .iter()
            .any(|p| p.component.kind.is_sequential() || p.component.kind == Kind::Ram)
        {
            return Ok(timing);
        }
        timing.stateful = true;
        let by_id: BTreeMap<_, _> = ids.iter().copied().zip(parts).collect();
        // Follow only the buffers inserted at child boundaries. User gates,
        // including nominally transparent buffers, have actual timing.
        let origin = |mut net| -> Result<_> {
            if !drives.contains_key(&net) {
                return Ok(None);
            }
            for depth in 0..=64 {
                let source = *drives.get(&net).ok_or("子电路输入悬空")?;
                let owner = by_id[&source.port.0];
                if !owner.link {
                    return Ok(Some((source, depth, owner)));
                }
                net = *owner.ends[1]
                    .bits
                    .get(usize::from(source.bit))
                    .ok_or("子电路引脚位宽不匹配")?;
            }
            // Sibling instances in series need not be deeply nested. An
            // unresolved source is not equivalent to an unconnected input.
            Err("时序信号跨越过多子电路边界".into())
        };

        let batch = matches!(stimulus, Stimulus::Batch)
            && parts
                .iter()
                .filter(|p| {
                    matches!(p.component.kind, Kind::Button)
                        || (p.component.kind == Kind::Pin && !p.component.output)
                })
                .nth(1)
                .is_some();
        let mut domain = None;
        for (&id, part) in &by_id {
            let component = &part.component;
            let Some(clock_input) = clock_port(component.kind) else {
                continue;
            };
            for (i, end) in part.ends.iter().enumerate() {
                if component.drives_port(i) {
                    continue;
                }
                let Some(source) = drives.get(&end.bits[0]) else {
                    let optional = match component.kind {
                        Kind::Register => i >= 3,
                        Kind::Ram => i == 6,
                        Kind::FlipFlop(_) => i >= part.ends.len() - 2,
                        Kind::Counter => {
                            i >= 3
                                || (i == 1
                                    && part.ends[3].bits.iter().all(|n| !drives.contains_key(n)))
                        }
                        _ => false,
                    };
                    if optional {
                        continue;
                    }
                    return Err("存储元件的输入悬空".into());
                };
                if !end.bits.iter().enumerate().all(|(bit, net)| {
                    drives.get(net)
                        == Some(&Source {
                            port: source.port,
                            bit: bit as u8,
                        })
                }) || by_id[&source.port.0]
                    .component
                    .port_width(source.port.1)
                    .map(usize::from)
                    != Some(end.bits.len())
                {
                    return Err("存储元件的分线输入需要原版仿真".into());
                }
                timing.connections.push(((id, i), source.port));
            }

            let (source, depth, owner) =
                origin(part.ends[clock_input].bits[0])?.ok_or("无法确认时钟")?;
            if !matches!(owner.component.kind, Kind::Pin | Kind::Clock) || owner.component.bits != 1
            {
                return Err("派生时钟需要原版仿真".into());
            }
            let clock = (source.port, depth);
            if domain.replace(clock).is_some_and(|other| other != clock) {
                return Err("不同时钟或跨层时钟需要原版仿真".into());
            }
            if owner.component.kind == Kind::Pin {
                timing.clock_pin = Some(source.port.0);
            }
            let controls = match component.kind {
                Kind::Register => 4..7,
                Kind::Counter => 6..part.ends.len(),
                Kind::Ram => 6..7,
                Kind::FlipFlop(_) => (part.ends.len() - 2)..part.ends.len(),
                _ => return Err("未核对的存储元件".into()),
            };
            let mut asynchronous_pin = None;
            for i in controls {
                let net = part.ends[i].bits[0];
                let Some((source, control_depth, driver)) = origin(net)? else {
                    continue;
                };
                let level = match driver.component.kind {
                    Kind::Power => true,
                    Kind::Ground => false,
                    Kind::Constant if driver.component.bits == 1 => {
                        driver.component.constant & 1 == 1
                    }
                    Kind::Pin
                        if component.kind != Kind::Counter
                            && !(component.kind == Kind::Register && i == 4) =>
                    {
                        // One assignment can release CLR before PRE reaches
                        // the storage element through another instance. ITA
                        // latches that pulse. Settling both first loses it.
                        // A pin assignment also changes all bus bits at once.
                        if let Some((pin, other, other_depth)) = asynchronous_pin
                            && other != net
                            && (pin == source.port || (batch && other_depth != control_depth))
                        {
                            return Err("预置和清零经不同路径同时变化，需要原版仿真".into());
                        }
                        asynchronous_pin = Some((source.port, net, control_depth));
                        continue;
                    }
                    _ => return Err("动态片选或派生异步信号需要原版仿真".into()),
                };
                if component.kind == Kind::Register
                    && i == 4
                    && level != component.sequential.select_high
                {
                    return Err("高阻态寄存器需要原版仿真".into());
                }
                // The ITA counter stops before LOAD when disabled. Its
                // carry on preset/clear differs from the compiled model.
                if component.kind == Kind::Counter && level != (i == 8) {
                    return Err("此计数器控制模式需要原版仿真".into());
                }
            }
            // With a direct pin clock, ITA samples the old value behind
            // even one inverter when data and clock change together. A
            // compiled edge would sample the new value after settling.
            // A built-in oscillator always ticks separately from a set.
            if batch && owner.component.kind == Kind::Pin {
                for (i, end) in part.ends.iter().enumerate() {
                    if component.drives_port(i) || i == clock_input {
                        continue;
                    }
                    let Some((_, input_depth, driver)) = origin(end.bits[0])? else {
                        continue;
                    };
                    match driver.component.kind {
                        Kind::Pin if input_depth == depth => {}
                        Kind::Constant
                        | Kind::Power
                        | Kind::Ground
                        | Kind::Clock
                        | Kind::Register
                        | Kind::Counter => {}
                        _ => return Err("同时改变外部时钟和延迟输入需要原版仿真".into()),
                    }
                }
            }
        }
        if let Some((clock, _)) = domain {
            // A second oscillator can change data on the same tick as
            // the sampling edge, even without driving a second register.
            if parts
                .iter()
                .filter(|p| p.component.kind == Kind::Clock)
                .count()
                > 1
            {
                return Err("多个内置时钟需要原版仿真".into());
            }
            for part in parts {
                if part.link || part.component.kind == Kind::Pin {
                    continue;
                }
                for (i, end) in part.ends.iter().enumerate() {
                    if part.component.drives_port(i) || clock_port(part.component.kind) == Some(i) {
                        continue;
                    }
                    for &net in &end.bits {
                        if origin(net)?.is_some_and(|(s, _, _)| s.port == clock) {
                            return Err("时钟同时参与数据计算，需要原版仿真".into());
                        }
                    }
                }
            }
        }
        Ok(timing)
    }

    pub fn verify(&self, simulator: &Simulator) -> Result<()> {
        if self.connections.is_empty() {
            return Ok(());
        }
        let mut nets = BTreeMap::new();
        for (index, net) in simulator.signal_nets().enumerate() {
            if net.width_mismatch {
                return Err("计算图位宽不同".into());
            }
            for &port in net.ports {
                nets.insert(port, index);
            }
        }
        for (port, source) in &self.connections {
            if !nets.contains_key(port) || nets.get(port) != nets.get(source) {
                return Err("计算图的存储元件连接不同".into());
            }
        }
        Ok(())
    }
}

/// ITA stops on the 1000th queued time step, even for an acyclic network
/// whose final Boolean value is obvious. Bound the event horizon along
/// actual dependencies, not by the number of parallel gates in a sheet.
pub(super) fn check_propagation(
    parts: &[Element<'_>],
    ids: &[Id],
    compiled: &CompiledCircuit,
) -> Result<()> {
    const LIMIT: usize = 1000;
    let by_id: BTreeMap<_, _> = ids.iter().copied().zip(parts).collect();
    let mut arrivals = BTreeMap::<Id, (usize, usize)>::new();
    let mut horizon = 1;
    let mut events = parts.len();
    for node in compiled.analysis().regions.iter().flat_map(|r| &r.nodes) {
        let part = by_id[&node.component];
        let width = usize::from(part.component.bits);
        // Upper bounds on setPort delays in both bundled versions.
        let delay = match part.component.kind {
            _ if part.link => 2,
            Kind::Rom => 10,
            Kind::Plexer(_) => 3,
            Kind::Arithmetic(Arithmetic::Multiplier | Arithmetic::Divider) => width * (width + 2),
            Kind::Arithmetic(Arithmetic::Shifter) => 3 * width,
            Kind::Arithmetic(Arithmetic::BitAdder) => 12,
            Kind::Arithmetic(_) => width + 4,
            Kind::Constant
            | Kind::Power
            | Kind::Ground
            | Kind::Gate(_)
            | Kind::BitExtender
            | Kind::Parity(_)
            | Kind::ControlledBuffer
            | Kind::ControlledInverter => 1,
            _ => return Err("无法核对传播延迟".into()),
        };
        let (mut latest, mut count) = (0, 1usize);
        for input in &node.inputs {
            for source in input.bits.iter().flat_map(|bit| &bit.sources) {
                // Regions are topologically ordered. External pins, clocks
                // and storage outputs are boundaries of this pass.
                let (at, n) = arrivals.get(&source.port.0).copied().unwrap_or((1, 1));
                latest = latest.max(at);
                count = (count + n).min(LIMIT);
            }
        }
        latest += delay;
        arrivals.insert(node.component, (latest, count));
        horizon = horizon.max(latest);
        events += count;
    }
    // Allow for final pin updates. With direct, edge-triggered storage
    // include propagation both to and from the sampling edge and a final
    // storage update (register and counter delays are at most eight).
    let bound = if parts.iter().any(|p| p.component.kind.is_storage()) {
        2 * (horizon + 8) + 2
    } else if parts.iter().any(|p| p.link) {
        horizon + 2
    } else {
        // A single wide multiply can have a delay above the limit but few
        // actual events. Each source event can also schedule a pin update.
        (horizon + 2).min(2 * events + 2)
    };
    if bound >= LIMIT {
        return Err("可能达到原版传播步数上限".into());
    }
    Ok(())
}
