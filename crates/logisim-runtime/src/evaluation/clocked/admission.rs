//! Project the *expanded* SDK circuit onto the same timing proof as the
//! workbench. The generated instance buffers are transparent to provenance,
//! while a real buffer in the document is still a derived clock.
use super::super::{
    hierarchy::Element,
    model::End,
    timing::{Stimulus, Timing},
};
use crate::Result;
use logisim_core::{Circuit, Id, Kind};
use logisim_sim::{Simulator, combinational::Source};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn check(
    circuit: Circuit,
    boundaries: &BTreeSet<Id>,
    simulator: &Simulator,
) -> Result<()> {
    let storage = |kind: Kind| kind.is_storage() || kind == Kind::Ram;
    if !circuit.components.iter().any(|c| storage(c.kind)) {
        return Ok(());
    }
    let mut nets = BTreeMap::new();
    for (index, net) in simulator.signal_nets().enumerate() {
        if net.width_mismatch {
            return Err("计算图位宽不同".into());
        }
        // The core supports at most 32 bits per bus.
        let first = index as u32 * 32;
        for &port in net.ports {
            nets.insert(port, first..first + u32::from(net.value.width()));
        }
    }
    let mut parts = vec![];
    let mut ids = vec![];
    let mut drives = BTreeMap::new();
    let mut split = BTreeSet::new();
    for component in circuit
        .components
        .into_iter()
        .filter(|c| c.kind != Kind::Tunnel)
    {
        let mut ends = vec![];
        for i in 0..component.ports().len() {
            let port = (component.id, i);
            let bits: Vec<_> = nets
                .get(&port)
                .ok_or("端口未连接到计算图")?
                .clone()
                .collect();
            if component.kind == Kind::Splitter {
                split.insert(bits[0]);
            } else if component.drives_port(i) {
                for (bit, &net) in bits.iter().enumerate() {
                    if drives
                        .insert(
                            net,
                            Source {
                                port,
                                bit: bit as u8,
                            },
                        )
                        .is_some()
                    {
                        return Err("多源驱动的时序电路需要原版仿真".into());
                    }
                }
            }
            ends.push(End {
                bits,
                pin: None,
                direction: String::new(),
            });
        }
        ids.push(component.id);
        parts.push(Element {
            name: "",
            link: boundaries.contains(&component.id),
            component,
            ends,
        });
    }
    // signal_nets exposes whole buses. A control driven by a branch of
    // a splitter must not silently count as an unconnected optional pin.
    if parts.iter().any(|p| {
        storage(p.component.kind)
            && p.ends
                .iter()
                .enumerate()
                .any(|(i, end)| !p.component.drives_port(i) && split.contains(&end.bits[0]))
    }) {
        return Err("存储元件的分线输入需要原版仿真".into());
    }
    Timing::check(&parts, &ids, &drives, Stimulus::Batch)?.verify(simulator)
}
