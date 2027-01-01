//! The compiled simulator samples simultaneous edges after settling the
//! combinational logic. An ITA propagation delay can change the answer if a
//! stimulus also reaches the sampling clock. Require direct clock paths
//! and bound their skew before assuming simultaneous state updates.
use super::{Result, hierarchy::Element};
use logisim_core::{Arithmetic, Id, Kind};
use logisim_sim::{
    Simulator,
    combinational::{CompiledCircuit, Port, Source},
};
use std::collections::{BTreeMap, BTreeSet};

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
pub(super) enum Stimulus<'a> {
    Individual,
    Batch,
    /// Direct document expansion keeps native splitters in the simulator.
    /// These whole buses must never be mistaken for unconnected controls.
    Clocked {
        split: &'a BTreeSet<u32>,
        displays_only: bool,
    },
}

impl Timing {
    pub fn check(
        parts: &[Element<'_>],
        ids: &[Id],
        drives: &BTreeMap<u32, Source>,
        stimulus: Stimulus<'_>,
    ) -> Result<Self> {
        Self::check_with(parts, ids, drives, stimulus, |_, why| why.to_owned())
    }

    pub fn check_with<E: From<String> + From<&'static str>>(
        parts: &[Element<'_>],
        ids: &[Id],
        drives: &BTreeMap<u32, Source>,
        stimulus: Stimulus<'_>,
        describe: impl Fn(Id, &str) -> E,
    ) -> std::result::Result<Self, E> {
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
        let split =
            |net| matches!(stimulus, Stimulus::Clocked { split,.. } if split.contains(&net));
        let origin = |mut net, control: bool| -> Result<_> {
            for depth in 0..=64 {
                if control && split(net) {
                    return Err("存储元件的分线控制信号需要原版仿真".into());
                }
                let Some(&source) = drives.get(&net) else {
                    // A floating data bus is not the oscillator. Its
                    // actual four-state value stays in the solver.
                    if depth == 0 || !control {
                        return Ok(None);
                    }
                    return Err("子电路输入悬空".into());
                };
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

        let batch = !matches!(stimulus, Stimulus::Individual)
            && parts
                .iter()
                .filter(|p| {
                    matches!(p.component.kind, Kind::Button)
                        || (p.component.kind == Kind::Pin && !p.component.output)
                })
                .nth(1)
                .is_some();
        let mut clocks = parts
            .iter()
            .filter(|p| p.component.kind == Kind::Clock)
            .map(|p| {
                (
                    p.component.sequential.low_ticks,
                    p.component.sequential.high_ticks,
                )
            });
        let clock_count = clocks.clone().count();
        // A repeated subcircuit may carry its own local oscillator. Prove
        // that all clocks drive only screen Clk inputs and every screen
        // samples locally. Keep the real oscillators separate for pokes.
        let local_displays = matches!(
            stimulus,
            Stimulus::Clocked {
                displays_only: true,
                ..
            }
        ) && clock_count > 1
            && clocks
                .next()
                .is_some_and(|first| clocks.all(|c| c == first));
        let mut domains = BTreeSet::new();
        let (mut earliest, mut latest) = (usize::MAX, 0);
        for (&id, part) in &by_id {
            let component = &part.component;
            let Some(clock_input) = clock_port(component.kind) else {
                continue;
            };
            let explain = |reason: &str| describe(id, reason);
            let control = |net| origin(net, true).map_err(|why| explain(&why));
            let (source, depth, owner) = control(part.ends[clock_input].bits[0])?
                .ok_or_else(|| explain("无法确认时钟来源"))?;
            if !matches!(owner.component.kind, Kind::Pin | Kind::Button | Kind::Clock)
                || owner.component.bits != 1
            {
                return Err(explain(
                    "使用逻辑电路产生的时钟（派生时钟），高速引擎暂不支持这种接法",
                ));
            }
            let oscillator = owner.component.kind == Kind::Clock;
            earliest = earliest.min(depth);
            latest = latest.max(depth);
            // Both ITA readers delay each instance pin by one propagation
            // unit. A flip-flop is the earliest state output (5), ahead of
            // register/counter (8) and RAM (10). All samples must finish
            // before any updated data can arrive. External pins/buttons
            // can change data in the same batch and require equal depth.
            domains.insert(source.port);
            if (local_displays && (!oscillator || depth != 0))
                || (!local_displays && domains.len() > 1)
                || latest - earliest >= 5
                || ((!oscillator || !matches!(stimulus, Stimulus::Clocked { .. }))
                    && earliest != latest)
            {
                return Err(explain(
                    "不同时钟或跨层时钟的到达时间可能不同，需要原版仿真",
                ));
            }
            if owner.component.kind == Kind::Pin {
                timing.clock_pin = Some(source.port.0);
            }
            let inactive = |i: usize| -> std::result::Result<bool, E> {
                Ok(match control(part.ends[i].bits[0])? {
                    None => true,
                    Some((_, _, driver)) => match driver.component.kind {
                        Kind::Ground => true,
                        Kind::Constant => {
                            driver.component.bits == 1 && driver.component.constant & 1 == 0
                        }
                        _ => false,
                    },
                })
            };
            for (i, end) in part.ends.iter().enumerate() {
                if component.drives_port(i) {
                    continue;
                }
                if split(end.bits[0]) {
                    // The actual synchronized graph resolves individual
                    // bits. A dedicated oscillator cannot change a split
                    // data bus until after this edge was sampled. Never
                    // extend that argument to asynchronous controls.
                    let data = match component.kind {
                        Kind::Register => matches!(i, 1 | 3),
                        Kind::Counter => i == 1,
                        Kind::FlipFlop(_) => (3..part.ends.len() - 2).contains(&i),
                        Kind::Ram => matches!(i, 1 | 2 | 3 | 5),
                        _ => false,
                    };
                    if oscillator && data {
                        continue;
                    }
                    return Err(explain("存储元件的分线输入需要原版仿真"));
                }
                let Some(source) = drives.get(&end.bits[0]) else {
                    let optional = match component.kind {
                        Kind::Register => i >= 3,
                        // An unconnected select or store pin enables
                        // the port. The separate RAM kernel treats X as
                        // enabled, just like the native memory component.
                        Kind::Ram => matches!(i, 3 | 5 | 6),
                        Kind::FlipFlop(_) => i >= part.ends.len() - 2,
                        Kind::Counter => i >= 3 || (i == 1 && inactive(3)?),
                        _ => false,
                    };
                    if optional {
                        continue;
                    }
                    return Err(explain("存储元件的输入悬空"));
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
                    return Err(explain("存储元件的分线输入需要原版仿真"));
                }
                timing.connections.push(((id, i), source.port));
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
                let Some((source, control_depth, driver)) = control(net)? else {
                    continue;
                };
                if component.kind == Kind::Counter {
                    // ITA forces carry low during clear. This is also the
                    // compiled result when counting up towards a nonzero
                    // maximum. Old counters reverse via Load, new via Down.
                    let up = inactive(if component.sequential.counter_old {
                        3
                    } else {
                        4
                    })?;
                    let simple_clear = i == 7 && up && component.sequential.counter_max != 0;
                    // A disabled native counter holds carry and ignores
                    // Load. With no Down or Load path these agree as well.
                    let simple_enable = i == 8 && up && inactive(3)?;
                    if (simple_clear || simple_enable)
                        && matches!(driver.component.kind, Kind::Button | Kind::Pin)
                    {
                        continue;
                    }
                }
                let level = match driver.component.kind {
                    Kind::Power => true,
                    Kind::Ground => false,
                    Kind::Constant if driver.component.bits == 1 => {
                        driver.component.constant & 1 == 1
                    }
                    Kind::Pin | Kind::Button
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
                            return Err(explain("预置和清零经不同路径同时变化，需要原版仿真"));
                        }
                        asynchronous_pin = Some((source.port, net, control_depth));
                        continue;
                    }
                    _ => return Err(explain("动态片选或派生异步信号需要原版仿真")),
                };
                if component.kind == Kind::Register
                    && i == 4
                    && level != component.sequential.select_high
                {
                    return Err(explain("高阻态寄存器需要原版仿真"));
                }
                // The ITA counter stops before LOAD when disabled. Its
                // carry on preset/clear differs from the compiled model.
                if component.kind == Kind::Counter && level != (i == 8) {
                    return Err(explain("此计数器控制模式需要原版仿真"));
                }
            }
            // With a direct pin clock, ITA samples the old value behind
            // even one inverter when data and clock change together. A
            // compiled edge would sample the new value after settling.
            // A built-in oscillator always ticks separately from a set.
            if batch && matches!(owner.component.kind, Kind::Pin | Kind::Button) {
                for (i, end) in part.ends.iter().enumerate() {
                    if component.drives_port(i) || i == clock_input {
                        continue;
                    }
                    let Some((_, input_depth, driver)) = control(end.bits[0])? else {
                        continue;
                    };
                    match driver.component.kind {
                        Kind::Pin | Kind::Button if input_depth == depth => {}
                        Kind::Constant
                        | Kind::Power
                        | Kind::Ground
                        | Kind::Clock
                        | Kind::Register
                        | Kind::Counter => {}
                        _ => return Err(explain("同时改变外部时钟和延迟输入需要原版仿真")),
                    }
                }
            }
        }
        if !domains.is_empty() {
            // A second oscillator can change data on the same tick as
            // the sampling edge, even without driving a second register.
            if clock_count > 1 && clock_count != domains.len() {
                return Err("多个内置时钟需要原版仿真".into());
            }
            for part in parts {
                if part.link
                    || matches!(
                        part.component.kind,
                        Kind::Pin | Kind::Probe | Kind::Led | Kind::HexDisplay | Kind::SevenSegment
                    )
                {
                    continue;
                }
                for (i, end) in part.ends.iter().enumerate() {
                    if part.component.drives_port(i) || clock_port(part.component.kind) == Some(i) {
                        continue;
                    }
                    for &net in &end.bits {
                        if origin(net, false)?.is_some_and(|(s, _, _)| domains.contains(&s.port)) {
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
