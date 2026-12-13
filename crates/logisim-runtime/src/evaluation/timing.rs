//! The compiled simulator samples simultaneous edges after settling the
//! combinational logic. An ITA propagation delay can change the answer if a
//! stimulus also reaches the sampling clock. Admit only a direct, common
//! clock with the same number of instance crossings to each storage element.
use super::{Result, hierarchy::Element};
use logisim_core::{Id, Kind};
use logisim_sim::{
    Simulator,
    combinational::{Port, Source},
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

impl Timing {
    pub fn check(
        parts: &[Element<'_>],
        ids: &[Id],
        drives: &BTreeMap<u32, Source>,
    ) -> Result<Self> {
        let mut timing = Self::default();
        if !parts.iter().any(|p| p.component.kind.is_sequential()) {
            return Ok(timing);
        }
        timing.stateful = true;
        let by_id: BTreeMap<_, _> = ids.iter().copied().zip(parts).collect();
        // Follow only the buffers inserted at child boundaries. User gates,
        // including nominally transparent buffers, have actual timing.
        let origin = |mut net| {
            for depth in 0..=64 {
                let source = *drives.get(&net)?;
                let owner = by_id[&source.port.0];
                if !owner.link {
                    return Some((source, depth, owner));
                }
                net = *owner.ends[1].bits.get(usize::from(source.bit))?;
            }
            None
        };

        let mut domain = None;
        for (&id, part) in &by_id {
            let component = &part.component;
            if !component.kind.is_storage() {
                continue;
            }
            for (i, end) in part.ends.iter().enumerate() {
                if component.drives_port(i) {
                    continue;
                }
                let Some(source) = drives.get(&end.bits[0]) else {
                    let optional = match component.kind {
                        Kind::Register => i >= 3,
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

            let (source, depth, owner) = origin(part.ends[2].bits[0]).ok_or("无法确认时钟")?;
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
                Kind::Counter => 6..9,
                Kind::FlipFlop(_) => (part.ends.len() - 2)..part.ends.len(),
                _ => return Err("未核对的存储元件".into()),
            };
            for i in controls {
                let Some((_, _, driver)) = origin(part.ends[i].bits[0]) else {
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
                    if part.component.drives_port(i) || (part.component.kind.is_storage() && i == 2)
                    {
                        continue;
                    }
                    if end
                        .bits
                        .iter()
                        .any(|&net| origin(net).is_some_and(|(s, _, _)| s.port == clock))
                    {
                        return Err("时钟同时参与数据计算，需要原版仿真".into());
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
